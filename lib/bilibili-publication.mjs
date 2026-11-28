import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { isBatchId } from './baijiahao-plan.mjs';
import { openStore, RequestError } from './store.mjs';
import { isChildPaused } from './resident-child-control.mjs';
import { initChannelJournal } from './resident-channel-admin-journal.mjs';
import { readPublicationReceipts } from './queue-execution.mjs';

const role = 'bilibili-operator';
const defaultDir = fileURLToPath(new URL('../.data/', import.meta.url));
const modes = ['draft', 'plan', 'publish', 'schedule'];
const conflict = message => new RequestError(409, message);
const hashAccount = binding => createHash('sha256').update(binding.accountId || binding.accountName).digest('hex');
const stamp = () => new Date().toISOString();

export function expectedBilibiliAccount(binding, expected) {
  const account = binding?.accountId || binding?.accountName;
  if (!account) throw conflict('请先在工作台绑定 B 站账号。');
  if (expected !== undefined && expected !== account) throw conflict('B 站的绑定账号与本次委托显示的账号不同，请核对后再操作。');
  return account;
}

export function freezeBilibiliAccount({dataDir,expectedAccount}) {
  const file = resolve(dataDir || process.env.WORKBENCH_DATA_DIR || defaultDir,'workbench.sqlite');
  if (!existsSync(file)) throw new RequestError(404,'找不到该工作台的本地数据库。');
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    const binding=db.prepare(`SELECT account_name AS accountName, account_id AS accountId
      FROM account_bindings JOIN platform_catalog ON id=platform_id
      WHERE platform_id='bilibili' AND source='chrome' AND enabled=1`).get();
    return expectedBilibiliAccount(binding,expectedAccount);
  } finally { db.close(); }
}

export function validateBilibiliInput({ taskId, mode, scheduledAt, profile, expectedAccount }) {
  if (!isBatchId(taskId) || !modes.includes(mode))
    throw new RequestError(400, '请选择 B 站队列任务和有效的操作。');
  if (profile !== undefined && (typeof profile !== 'string' || !/^[\w-]{1,64}$/.test(profile)))
    throw new RequestError(400, 'Chrome 配置名称无效。');
  if (expectedAccount !== undefined && (typeof expectedAccount!=='string' || !expectedAccount.trim() || expectedAccount.length>160))
    throw new RequestError(400,'B 站委托账号标识无效。');
  if (scheduledAt === undefined && mode !== 'schedule') return;
  if (!['plan','schedule'].includes(mode) || typeof scheduledAt !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(scheduledAt))
    throw new RequestError(400, '定时请填写北京时间 YYYY-MM-DDTHH:mm。');
  const parsed = new Date(scheduledAt+'Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,16) !== scheduledAt)
    throw new RequestError(400, '排期的日期或时间无效。');
}

function claim(db, account, taskId) {
  db.exec('CREATE TABLE IF NOT EXISTS bilibili_editor_leases (account TEXT PRIMARY KEY, task TEXT UNIQUE NOT NULL, pid INTEGER NOT NULL) STRICT');
  const busy = db.prepare('SELECT * FROM bilibili_editor_leases WHERE account=? OR task=?').all(account, taskId);
  for (const entry of busy) {
    try { process.kill(entry.pid, 0); }
    catch (err) {
      if (err.code === 'ESRCH') {
        db.prepare('DELETE FROM bilibili_editor_leases WHERE account=?').run(entry.account);
        continue;
      }
      if (err.code !== 'EPERM') throw err;
    }
    throw conflict('该账号或任务的 B 站子 Agent 正在工作，请等待原委托结束。');
  }
  db.prepare('INSERT INTO bilibili_editor_leases VALUES(?,?,?)').run(account, taskId, process.pid);
}

function normalizeReceipt(raw, mode, taskId, scheduledAt) {
  const status = raw?.status;
  const expected = mode === 'draft' ? ['verified_draft'] : mode === 'schedule' ? ['scheduled'] : ['submitted','published'];
  const id = String(raw?.remoteId || raw?.id || '');
  if (raw?.taskId!==taskId || raw?.platformId!=='bilibili' || !expected.includes(status) ||
      !id.trim() || id.length > 1024 || (mode === 'schedule' && raw.platformAt !== scheduledAt))
    throw conflict('平台回读没有提供与本次委托匹配的稿件标识和状态。');
  let url;
  if (raw.url) {
    try {
      const u = new URL(raw.url);
      const allowed = mode === 'draft' ? u.hostname === 'member.bilibili.com' :
        ['www.bilibili.com','bilibili.com'].includes(u.hostname) && /^\/(?:read\/cv\d+|opus\/\d+)\/?$/.test(u.pathname);
      if (allowed && u.protocol === 'https:' && !u.username && !u.password && !u.port) url = u.origin+u.pathname+(mode==='draft'?u.search:'');
    } catch { /* The remote ID remains usable when the management screen provides no public URL. */ }
  }
  const detail = String(raw.detail || raw.message || raw.platformStatus || ({
    verified_draft:'B 站草稿箱已回读。', submitted:'B 站已受理投稿。', published:'B 站已发布。', scheduled:'B 站已接受定时投稿。',
  })[status]).slice(0,1000);
  return { taskId, platformId:'bilibili', mode, status, state:status, id, remoteId:id, receiptId:String(raw.receiptId||id).slice(0,1024),
    detail, ...(url && {url}), ...(raw.platformStatus && {platformStatus:String(raw.platformStatus).slice(0,300)}),
    ...(status==='scheduled' && {platformAt:scheduledAt}) };
}

// Executed in the OpenCode tool's Node process. All entry points share the frozen job, account lock and journal.
export async function runBilibiliTask(options) {
  const { taskId, mode, scheduledAt, profile, runEditor, baseUrl, signal } = options;
  validateBilibiliInput(options);
  const dir = options.dataDir || process.env.WORKBENCH_DATA_DIR || defaultDir;
  const databasePath = resolve(dir,'workbench.sqlite');
  if (!options.store && !existsSync(databasePath)) throw new RequestError(404,'找不到该工作台的本地数据库。');
  const store = options.store || openStore(databasePath);
  const db = store.db;
  let locked = false;
  try {
    initChannelJournal(db);
    const job = store.jobForPacket(taskId);
    if (job.platformId !== 'bilibili') throw new RequestError(400,'队列任务所属渠道不是 B 站。');
    store.requireActivePlatform('bilibili');
    const binding = store.verifiedBinding('bilibili');
    expectedBilibiliAccount(binding,options.expectedAccount);
    if (isChildPaused(db,role)) throw conflict('B 站专栏子 Agent 已暂停接单。');
    if (mode === 'plan') {
      return {taskId, platformId:'bilibili', mode, status:'preview', submitted:0, title:job.snapshot.title, timeZone:'Asia/Shanghai',
        scheduledAt:scheduledAt||null, detail:scheduledAt ? '预演定时目标为北京时间 '+scheduledAt+'，实际可选时段以账号当时显示为准。' : '单篇立即投稿预演完成。'};
    }
    const account = hashAccount(binding);
    const find = operation => db.prepare('SELECT * FROM resident_channel_commands WHERE operation=? AND task=?').get(operation,taskId);
    const upsert = db.prepare(`INSERT INTO resident_channel_commands(action_id,platform,operation,task,account_hash,queued_at,state,result,received_at)
      VALUES(?, 'bilibili', ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(operation,task) DO UPDATE SET account_hash=excluded.account_hash,state=excluded.state,result=excluded.result,received_at=excluded.received_at`);
    const record = (operation, state, payload) => upsert.run('bilibili-'+operation+'-'+taskId,operation,taskId,account,stamp(),state,JSON.stringify(payload),state==='confirmed'?stamp():null);
    let inspectOnly = false;
    let submissionRemoteId;
    const previous = store.queueTransaction(()=>{
      const prior = find('publish');
      if (prior && prior.state !== 'skipped' && prior.account_hash !== account) throw conflict('当前账号与这条 B 站委托的原账号不同。');
      if (prior?.state === 'confirmed') {
        const receipt = JSON.parse(prior.result);
        if (receipt.mode !== mode || (mode==='schedule' && receipt.platformAt !== scheduledAt))
          throw conflict('本稿已经取得 B 站投稿回执，请查看原操作。');
        return {...receipt,reused:true};
      }
      if (job.status === 'published' || job.url) throw conflict('此任务已登记发布记录。');
      if (prior?.state === 'sending') {
        const intent = JSON.parse(prior.result || '{}');
        if (intent.mode !== mode || intent.scheduledAt !== scheduledAt) throw conflict('上次提交结果待核对，请按原方式和定时时刻续办。');
        inspectOnly = true;
        submissionRemoteId = intent.remoteId;
      }
      if (mode === 'schedule' && !inspectOnly && Date.parse(scheduledAt+'+08:00') <= Date.now())
        throw new RequestError(400,'定时提交请选择将来的北京时间。');
      const draft = find('draft');
      if (draft && draft.account_hash !== account) throw conflict('原草稿属于其他绑定账号，请核对。');
      claim(db,account,taskId);
      locked = true;
      return null;
    });
    if (previous) return previous;
    const onBeforeSubmit = ({draftRemoteId} = {}) => store.queueTransaction(()=>{
      if (inspectOnly || mode === 'draft') throw conflict('这次操作只允许回读或保存草稿。');
      const current = store.verifiedBinding('bilibili');
      if (!current || hashAccount(current)!==account) throw conflict('投稿前绑定账号已变化。');
      const latest = store.jobForPacket(taskId);
      if (latest.status==='published' || latest.url || JSON.stringify(latest.snapshot)!==JSON.stringify(job.snapshot))
        throw conflict('队列任务已变更，请重新核对。');
      signal?.throwIfAborted();
      if (find('publish')?.state === 'sending') throw conflict('这条任务已执行最终提交，请回读原操作。');
      record('publish','sending',{mode,scheduledAt,draftRemoteId});
    });
    // Keep the identified work even if the browser or network fails during the final public-page check.
    const onPlatformReceipt = ({remoteId,platformAt,platformStatus}) => store.queueTransaction(()=>{
      const row = find('publish');
      if (inspectOnly || row?.state !== 'sending' || row.account_hash !== account ||
          typeof remoteId !== 'string' || !/^\d{1,40}$/.test(remoteId))
        throw conflict('平台稿号与本次待回读的提交不符。');
      const intent = JSON.parse(row.result);
      if (intent.mode !== mode || (intent.remoteId && intent.remoteId !== remoteId) ||
          (mode === 'schedule' && scheduledAt !== platformAt)) throw conflict('平台回执与原提交不符。');
      record('publish','sending',{...intent,remoteId,platformAt,platformStatus});
    });
    signal?.throwIfAborted();
    let raw;
    try {
      raw = await runEditor({mode,taskId,article:job.snapshot,binding,profile,baseUrl,scheduledAt,signal,
        inspectOnly,submissionRemoteId,onBeforeSubmit,onPlatformReceipt});
    } catch (error) {
      if (error.rejected === true && !inspectOnly && find('publish')?.state === 'sending')
        record('publish','rejected',{mode,scheduledAt});
      throw error;
    }
    if (inspectOnly && !raw) throw conflict('上次提交尚未取得平台回执，请稍后按原任务核对稿件管理。');
    const receipt = normalizeReceipt(raw, mode, taskId, scheduledAt);
    if (submissionRemoteId && receipt.remoteId !== submissionRemoteId) throw conflict('查到的稿件号与原提交的稿件号不同。');
    store.queueTransaction(()=>{
      record(mode === 'draft' ? 'draft' : 'publish','confirmed',receipt);
      if (mode === 'draft') store.updateJob(taskId,{status:'prepared'});
      else store.retirePublishedDrafts(readPublicationReceipts(store.db,options.store ? options.dataDir : dir));
    });
    return receipt;
  } finally {
    try { if (locked) db.prepare('DELETE FROM bilibili_editor_leases WHERE task=? AND pid=?').run(taskId,process.pid); }
    finally { if (!options.store) store.close(); }
  }
}
