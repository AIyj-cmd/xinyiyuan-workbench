import { randomBytes, createHash } from 'node:crypto';
import { existsSync, statSync, watch } from 'node:fs';
import { basename, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initChannelJournal,channelReceipts } from './resident-channel-admin-journal.mjs';
import { buildAgentPacket } from './agent.mjs';
import { RequestError } from './store.mjs';
import { batchSizes } from './platforms.mjs';
import { validBatchSize } from './baijiahao-plan.mjs';
import { scheduleConflictPreview } from './schedule-conflicts.mjs';
import { initChildControl, isChildPaused } from './resident-child-control.mjs';
import { launchQueueAgent } from './queue-agent.mjs';
import { failureNote } from './activity-log.mjs';
import { builtInChannels } from '../public/log-schema.mjs';
import { readPacket as readBaidu } from '../skills/xyy-publish-baijiahao/scripts/save-draft.mjs';
import { readPacket as readToutiao } from '../skills/xyy-publish-toutiao/scripts/save-draft.mjs';

const hash = key => createHash('sha256').update(key).digest('hex');
const bindingKey = b => b?.accountId || b?.accountName || '';
const readArticles = { baijiahao: readBaidu, toutiao: readToutiao };
const conflict = message => new RequestError(409, message);
const interrupted = '工作台恢复后自动接续原排期。';
const missingReceipts = '此批次曾收齐回执，当前回执库不完整。请先恢复本机的平台回执记录。';
const pendingNotice = '其余稿件已处理，部分提交的原发布页没有留下成功回执。';
const stoppedNotice = '主 Agent 已中断排期。';

function canRetry(message) {
  if(message?.startsWith(stoppedNotice))return false;
  return Boolean(message) && !/本批有任务已|已锁定其他账号|账号已变|账号不符|恢复此批次原绑定|请先.*绑定|请.*登录|扫码|验证码|安全验证|请完成.{0,6}验证|已达.*上限|达到.*上限|配额|内容重复|重复发布|违规|已删除的任务|从队列删除|请重新编排|标题重复|同名稿件|缺少可用作|回执库不完整|本机未找到 OpenCode|请先.*OpenAI API Key|OpenAI API 返回 HTTP (?:400|401|403|404)|OpenAI 未返回本任务|OpenAI 工具调用的参数|OpenAI 设置或网关响应|Python 3|未留下成功回执|没有留下成功回执/.test(message);
}

function runState(row, receipts, confirmed, total) {
  if (confirmed === total) return 'completed';
  if (row?.state === 'completed') return 'attention';
  if (receipts.length===total && receipts.every(r=>r.state!=='awaiting_receipt' || r.deferred)) return 'awaiting_results';
  if (row?.state==='waiting' && row.retry_count>0) return 'retrying';
  return row?.state || (receipts.length ? 'attention' : 'saved');
}

function releaseHistory(directory, platform) {
  if (!directory) return { receipts: [], accounts: [], targets: [] };
  const file = resolve(directory, platform + '-release.sqlite');
  if (!existsSync(file)) return { receipts: [], accounts: [], targets: [] };
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=3000');
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t=>t.name));
    const receipts = db.prepare('SELECT task, batch, position, state, platform_time AS platformAt FROM receipts ORDER BY position').all();
    if (tables.has('receipt_context')) {
      const columns = new Set(db.prepare('PRAGMA table_info(receipt_context)').all().map(c=>c.name));
      const confirmed = columns.has('confirmed_at') ? 'confirmed_at' : 'NULL';
      const deferred = columns.has('deferred') ? ',deferred' : '';
      const source = columns.has('receipt_source') ? ',receipt_source AS receiptSource' : '';
      const times = new Map(db.prepare(`SELECT task,reserved_at AS reservedAt,${confirmed} AS confirmedAt${deferred}${source} FROM receipt_context`)
        .all().map(({task,...times})=>[task,times]));
      for (const receipt of receipts) {
        const info=times.get(receipt.task);
        if (!info) continue;
        if (!info.deferred) delete info.deferred;
        if (!info.receiptSource) delete info.receiptSource;
        Object.assign(receipt,info);
      }
    }
    if (tables.has('publication_observations')) {
      const observed=new Map(db.prepare(`SELECT o.task,o.state,o.platform_at AS platformAt,o.observed_at AS observedAt
        FROM publication_observations o JOIN receipts r ON r.task=o.task
        AND r.state=o.original_state AND r.platform_time IS o.original_at`).all().map(({task,...value})=>[task,value]));
      for(const receipt of receipts) if(observed.has(receipt.task))receipt.observation=observed.get(receipt.task);
    }
    if (platform === 'toutiao' && tables.has('submission_settings')) {
      const off = new Set(db.prepare("SELECT task FROM submission_settings WHERE ad_mode='off'").all().map(r=>r.task));
      for (const receipt of receipts) if (receipt.state!=='manual' && off.has(receipt.task)) receipt.adLabel='不投放广告';
    }
    return {
      receipts,
      targets: tables.has('schedule_targets') ?
        db.prepare('SELECT batch,position,platform_at AS at FROM schedule_targets ORDER BY position').all() : [],
      accounts: db.prepare('SELECT batch,account FROM runs').all(),
    };
  } finally { db.close(); }
}

export function readPublicationReceipts(db, dataDir) {
  return channelReceipts(db,Object.keys(batchSizes).flatMap(platform=>releaseHistory(dataDir,platform).receipts));
}

export function createQueueExecution(store, { dataDir, port, modelSettings, launch = launchQueueAgent, now = Date.now }) {
  initChildControl(store.db);
  initChannelJournal(store.db);
  store.db.exec('CREATE TABLE IF NOT EXISTS codex_release_batches (platform TEXT NOT NULL,batch TEXT NOT NULL,account TEXT NOT NULL,PRIMARY KEY(platform,batch)) STRICT');
  const codexBatch=store.db.prepare('SELECT 1 FROM codex_release_batches WHERE platform=? AND batch=? AND account=?');
  const active = new Map();
  let timer, receiptWatcher;
  let closed = false;
  const receipts = () => readPublicationReceipts(store.db,dataDir);
  // Agents can commit receipts in a separate process, including when the queue is idle.
  const journals = dataDir ? Object.keys(batchSizes).flatMap(platform=>
    ['', '-journal', '-wal'].map(suffix=>resolve(dataDir,platform+'-release.sqlite'+suffix))) : [];
  let processedRevision;
  let retirementError = '';
  function log(row,action,result,detail='') {
    store.logs.append({at:now(),source:'agent',module:'queue',action,result,ref:row.batch,
      detail:[builtInChannels[row.platform],detail].filter(Boolean).join(' · ')});
  }
  function applyReceiptChanges() {
    try {
      const revision = journals.map(path=>{
        const file=statSync(path,{bigint:true,throwIfNoEntry:false});
        return file ? [file.ino,file.size,file.mtimeNs,file.ctimeNs].join(':') : '';
      }).join('|');
      if (revision===processedRevision) return;
      const released=Object.keys(batchSizes).flatMap(platform=>releaseHistory(dataDir,platform).receipts.map(r=>({...r,platform})));
      store.retirePublishedDrafts(channelReceipts(store.db,released));
      store.logs.recordReceipts(released);
      processedRevision=revision;
      retirementError='';
    } catch(error) {
      if (error.message!==retirementError) console.error('同步稿件库发布回执失败，将在下一次队列更新时重试。',error.message);
      retirementError=error.message;
    }
  }
  function details(platform, id, history = releaseHistory(dataDir, platform)) {
    const plan = store.batch(platform, id);
    const row = store.queueRun(id);
    const receipts = history.receipts.filter(r => r.batch === id);
    const confirmed = receipts.filter(r => r.state !== 'awaiting_receipt').length;
    const complete = confirmed === plan.slots.length;
    const binding = store.verifiedBinding(platform);
    return { state: runState(row, receipts, confirmed, plan.slots.length),
      agentPaused: isChildPaused(store.db, platform+'-release'),
      invalidPlan: Boolean(plan.removedTaskIds?.length) || !validBatchSize(platform, plan.slots.length, plan.source),
      confirmed, targets: history.targets.filter(t=>t.batch===id), scheduled: receipts.filter(r => r.state === 'scheduled').length, receipts,
      total: plan.slots.length, model: row&&codexBatch.get(platform,id,row.account)?'Codex · OpenCode 发布工具':'OpenAI API · OpenCode 发布工具', accountName: row?.account_name || binding?.accountName || '',
      bindingKey: bindingKey(binding), due: row?.due ?? null,
      message: complete ? '' : row?.state === 'completed' ? missingReceipts : row?.message || (receipts.length && !row ? '本机已保存此前的提交进度。' : '') };
  }

  function check(platform, id) {
    store.requireActivePlatform(platform);
    const plan = store.batch(platform, id);
    if (plan.removedTaskIds?.length || !validBatchSize(platform, plan.slots.length, plan.source))
      throw conflict('此排期有已删除的任务或篇数已变，请重新编排。');
    const binding = store.verifiedBinding(platform);
    if (!binding) throw conflict('请先在「平台与 Skill」核验并确认绑定发稿账号。');
    const history = releaseHistory(dataDir, platform);
    const account = hash(bindingKey(binding));
    if (store.queueRun(id)?.state === 'completed' && details(platform, id, history).state !== 'completed')
      throw conflict(missingReceipts);
    if ([store.queueRun(id)?.account, history.accounts.find(r => r.batch === id)?.account].some(key => key && key !== account))
      throw conflict('账号已变更，请恢复此批次原绑定的账号。');
    const ids = new Set(plan.slots.map(s => s.taskId));
    if (history.receipts.some(r => r.batch !== id && ids.has(r.task)))
      throw conflict('本批有任务已在其他批次提交或等待回执，请查看原排期。');
    for (const other of store.queueRuns().filter(r => r.platform === platform && r.batch !== id && ['waiting','running'].includes(r.state))) {
      if (store.batch(platform, other.batch).slots.some(s => ids.has(s.taskId)))
        throw conflict('本批有任务已经委托给另一个排期，请查看原排期。');
    }
    const seenTitles = new Set(), images = new Set();
    const ownReceipts = new Set(history.receipts.filter(r => r.batch === id).map(r => r.task));
    for (const slot of plan.slots) {
      try {
        const job = store.jobForPacket(slot.taskId);
        if (job.platformId !== platform || ((job.status === 'published' || job.url) && !ownReceipts.has(job.id)))
          throw new Error('已有发布记录或渠道不符。');
        const article = readArticles[platform](buildAgentPacket(job), job.id);
        if (seenTitles.has(article.title)) throw new Error('稿件标题重复，平台无法唯一核对。');
        seenTitles.add(article.title);
        if (ownReceipts.has(job.id)) continue;
        if (platform === 'baijiahao' && !article.blocks?.some(b => b.image))
          throw new Error('正文缺少可用作百家号单图封面的首图。');
        for (const block of article.blocks || []) {
          if (block.image && !images.has(block.image)) { store.wordImage(block.image); images.add(block.image); }
        }
      } catch (error) { throw conflict('第 ' + slot.position + ' 篇《' + slot.title + '》：' + error.message); }
    }
    return { binding, account, plan };
  }

  async function run(row) {
    if (!store.transitionQueueRun(row.batch, 'waiting', 'running', '', process.pid)) return;
    const token = randomBytes(32).toString('hex');
    const controller = new AbortController();
    active.set(row.batch, { token, controller });
    let message = '', invalid = false, before = 0;
    try {
      const progress = details(row.platform, row.batch);
      before = progress.confirmed;
      // A prior worker can commit the last receipt just before the queue owner exits.
      if (progress.state === 'completed') return;
      const { account, plan } = check(row.platform, row.batch);
      if (row.account !== account) throw conflict('发稿账号已变化，请核对原账号。');
      const codexSelected=!!codexBatch.get(row.platform,row.batch,account);
      const scheduledCount = plan.slots.filter(slot => slot.action === 'scheduled').length;
      await launch({ platform: row.platform, batch: row.batch, size: plan.slots.length, scheduledCount, port: port(), account, token, dataDir, modelSettings, codexSelected, signal: controller.signal });
    } catch (e) { message = e.message; invalid = e instanceof RequestError; }
    finally {
      active.delete(row.batch);
      if (!closed) {
        applyReceiptChanges();
        let result;
        try { result = details(row.platform, row.batch); }
        catch { message = '本机回执暂时无法读取。'; }
        if (result?.state==='completed') {
          if(store.transitionQueueRun(row.batch,'running','completed'))log(row,'完成发布排期','success','已提交 '+result.confirmed+' 篇');
        } else if (result?.state==='awaiting_results') {
          if(store.transitionQueueRun(row.batch,'running','attention',pendingNotice))log(row,'排期有篇次缺少提交结果','warning');
        }
        else if (!invalid && canRetry(message)) {
          const attempt = (result?.confirmed>before ? 0 : row.retry_count || 0) + 1;
          const delay = Math.min(300000,5000 * 2**Math.min(attempt-1,6));
          store.retryQueueRun(row.batch,'running',now()+delay,attempt,message);
        } else if(store.transitionQueueRun(row.batch,'running','attention',message || 'Agent 结束时没有返回执行结果。')) {
          log(row,'发布排期未完成','failed',failureNote(message));
        }
        wake();
      }
    }
  }

  function tick() {
    if (closed) return;
    applyReceiptChanges();
    const rows = store.queueRuns();
    for(const [batch,{controller}] of active){
      if(store.queueRun(batch)?.message?.startsWith(stoppedNotice))controller.abort(new Error(stoppedNotice));
    }
    const busy = new Set(rows.filter(r => r.state === 'running').map(r => r.platform));
    for (const r of rows) {
      if (r.state !== 'waiting' || r.due > now() || busy.has(r.platform) || isChildPaused(store.db, r.platform+'-release')) continue;
      busy.add(r.platform);
      void run(r);
    }
    if (rows.some(row => row.state === 'waiting' || row.state === 'running')) wake(3000);
  }
  function wake(delay = 0) {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(tick, delay);
    timer.unref();
  }
  return {
    scheduleConflicts(platform, input) {
      return scheduleConflictPreview(store, platform, input, releaseHistory(dataDir, platform), now());
    },
    profileForMonitoring() {
      const profiles=new Set();
      for(const platform of Object.keys(batchSizes)) {
        const binding=store.verifiedBinding(platform),file=dataDir&&resolve(dataDir,platform+'-release.sqlite');
        if(!binding||!file||!existsSync(file))continue;
        const db=new DatabaseSync(file,{readOnly:true});
        try {
          if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='runs'").get())continue;
          if(!db.prepare('PRAGMA table_info(runs)').all().some(c=>c.name==='profile'))continue;
          const row=db.prepare("SELECT profile FROM runs WHERE account=? AND profile<>'' ORDER BY rowid DESC LIMIT 1").get(hash(bindingKey(binding)));
          if(row?.profile)profiles.add(row.profile);
        } finally {db.close();}
      }
      return profiles.size===1?[...profiles][0]:'';
    },
    start() {
      if (dataDir && !receiptWatcher) {
        const names = new Set(journals.map(path => basename(path)));
        receiptWatcher = watch(dataDir, { persistent:false }, (_event, name) => {
          if (!closed && (!name || names.has(name))) applyReceiptChanges();
        });
        receiptWatcher.on('error', error => console.error('发布回执文件监听失败。', error.message));
      }
      applyReceiptChanges();
      for (const r of store.queueRuns()) {
        if (r.state==='attention' && canRetry(r.message) && details(r.platform,r.batch).state==='attention') {
          store.retryQueueRun(r.batch,'attention',now(),1,r.message);
        }
        if (r.state!=='running') continue;
        let alive = false;
        if (r.owner) {
          try { process.kill(r.owner, 0); alive = true; } catch { /* Previous service exited. */ }
        }
        if (!alive) store.retryQueueRun(r.batch,'running',now(),1,interrupted);
      }
      wake();
    },
    close() {
      closed = true;
      receiptWatcher?.close();
      clearTimeout(timer);
      for (const [id, { controller }] of active) {
        store.retryQueueRun(id,'running',now(),1,interrupted);
        controller.abort();
      }
      active.clear();
    },
    details, receipts,
    nativeWorkIdentity(platform,receipt) {
      if(!dataDir || !Object.hasOwn(batchSizes,platform) || !receipt?.batch)return null;
      const path=resolve(dataDir,platform+'-release.sqlite');
      if(!existsSync(path))return null;
      const journal=new DatabaseSync(path,{readOnly:true});
      try{
        const run=journal.prepare('SELECT account FROM runs WHERE batch=?').get(receipt.batch);
        if(!run)return null;
        const hasContext=journal.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='receipt_context'").get();
        const workKey=hasContext && journal.prepare('SELECT work_key FROM receipt_context WHERE task=?').get(receipt.task)?.work_key;
        return {accountHash:run.account,workKey:workKey||null};
      }finally{journal.close();}
    },
    interrupt(platform,reason) {
      const stopped=[];
      for(const row of store.queueRuns()){
        if(row.platform!==platform||row.state!=='running')continue;
        if(!store.transitionQueueRun(row.batch,'running','attention',stoppedNotice+reason))continue;
        active.get(row.batch)?.controller.abort(new Error(reason));
        stopped.push(row.batch);
      }
      return stopped;
    },
    summaries() {
      const rows = store.queueRuns();
      const history = receipts();
      const batches = Object.keys(batchSizes).flatMap(platform => store.savedBatches(platform).map(b => {
        const receipts = history.filter(r => r.batch === b.id);
        const confirmed = receipts.filter(r => r.state !== 'awaiting_receipt').length;
        const row = rows.find(r => r.batch === b.id);
        const state = runState(row,receipts,confirmed,b.size);
        return { ...b, platform, confirmed, state, ...(['attention','retrying','awaiting_results'].includes(state) && {message:row?.message || ''}) };
      })).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return { batches, receipts: history };
    },
    preflight(platform, id) {
      const { binding, plan } = check(platform, id);
      return { checked: plan.slots.length, accountName: binding.accountName };
    },
    command(platform, id, input) {
      const result = store.queueTransaction(() => {
        const state = details(platform, id);
        if (input?.action === 'cancel' && store.cancelWaitingRun(id)) return details(platform, id);
        if (!['start','resume'].includes(input?.action)) throw conflict('此委托状态已变化，请刷新排期。');
        if (['waiting','retrying','running','completed','awaiting_results'].includes(state.state)) return state;
        if (input.action === 'resume' && state.state !== 'attention') throw conflict('排期状态已变化，请刷新。');
        const { binding, account, plan } = check(platform, id);
        if (input.account !== bindingKey(binding)) throw conflict('绑定账号已变化，请刷新排期。');
        if(input.executor==='codex'){
          store.db.prepare('INSERT OR REPLACE INTO codex_release_batches VALUES(?,?,?)').run(platform,id,account);
        }else{
          store.db.prepare('DELETE FROM codex_release_batches WHERE platform=? AND batch=?').run(platform,id);
        }
        const due = Math.max(now(), plan.firstAt ? Date.parse(plan.firstAt + '+08:00') : 0);
        store.startQueueRun({ batch:id, platform, account, accountName:binding.accountName, due });
        return details(platform, id);
      });
      wake();
      return result;
    },
    grant(platform, id, authorization, task) {
      const worker = active.get(id);
      const row = store.queueRun(id);
      if (!worker || worker.controller.signal.aborted || row?.state !== 'running' || row.platform !== platform ||
          authorization !== 'Bearer ' + worker.token || row.account !== hash(bindingKey(store.verifiedBinding(platform))))
        throw new RequestError(403, '批次委托不匹配。');
      const plan = store.batch(platform, id);
      if (plan.removedTaskIds?.length || (task !== null && !plan.slots.some(s => s.taskId === task)))
        throw conflict('此任务不在完整的已委托排期中。');
    },
  };
}
