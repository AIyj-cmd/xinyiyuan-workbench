import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { batchPreview, intervalMinutes, isBatchId, rebaseSavedBatch, validBatchSize } from './baijiahao-plan.mjs';
import { batchSizes } from './platforms.mjs';
import { assertPublishingChildEnabled } from './publishing-child-gate.mjs';

export function agentSubmissionReceipt(slot,at=Date.now()) {
  return {observedTitle:slot.title,receiptState:slot.action==='scheduled' ? 'scheduled' : 'submitted',
    platformAt:slot.scheduledAt?.slice(0,16) || new Date(at+8*3600000).toISOString().slice(0,16),receiptSource:'agent_submit'};
}

function requireCurrentBatch(plan, platformId) {
  if (plan.removedTaskIds?.length) throw new Error('排期中的任务已从队列删除，请重新编排后再执行。');
  const size = batchSizes[platformId];
  if (plan.platformId !== platformId || !validBatchSize(platformId, plan.slots?.length, plan.source))
    throw new Error(`当前渠道每批需要 ${size} 篇稿件。请按当前篇数新建批次后再执行。`);
}

// This journal is used only by the separately invoked formal-release Agent.
export function openProgress(path, prefix = 'xyy-bjh') {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;');
  db.exec(
    'CREATE TABLE IF NOT EXISTS runs (batch TEXT PRIMARY KEY, account TEXT NOT NULL, session TEXT NOT NULL, profile TEXT NOT NULL, anchor TEXT) STRICT'
  );
  db.exec(
    'CREATE TABLE IF NOT EXISTS receipts (task TEXT PRIMARY KEY, batch TEXT NOT NULL REFERENCES runs(batch), position INTEGER NOT NULL, state TEXT NOT NULL, platform_time TEXT, submit_token TEXT, dialog_token TEXT, UNIQUE(batch, position)) STRICT'
  );
  db.exec('CREATE TABLE IF NOT EXISTS receipt_context (task TEXT PRIMARY KEY REFERENCES receipts(task), work_key TEXT, reserved_at TEXT NOT NULL,confirmed_at TEXT,deferred INTEGER NOT NULL DEFAULT 0) STRICT');
  if(!db.prepare('PRAGMA table_info(receipt_context)').all().some(c=>c.name==='receipt_source')){
    db.exec('BEGIN IMMEDIATE');
    try {
      if(!db.prepare('PRAGMA table_info(receipt_context)').all().some(c=>c.name==='confirmed_at'))db.exec('ALTER TABLE receipt_context ADD COLUMN confirmed_at TEXT');
      if(!db.prepare('PRAGMA table_info(receipt_context)').all().some(c=>c.name==='deferred'))db.exec('ALTER TABLE receipt_context ADD COLUMN deferred INTEGER NOT NULL DEFAULT 0');
      if(!db.prepare('PRAGMA table_info(receipt_context)').all().some(c=>c.name==='receipt_source'))db.exec('ALTER TABLE receipt_context ADD COLUMN receipt_source TEXT');
      db.exec('COMMIT');
    } catch(error){db.exec('ROLLBACK');throw error;}
  }
  db.exec('CREATE TABLE IF NOT EXISTS schedule_targets (task TEXT PRIMARY KEY, batch TEXT NOT NULL REFERENCES runs(batch), position INTEGER NOT NULL, platform_at TEXT NOT NULL, UNIQUE(batch,position)) STRICT');
  db.exec('CREATE TABLE IF NOT EXISTS schedule_siblings (batch TEXT PRIMARY KEY, first_batch TEXT NOT NULL) STRICT');
  const registerSibling=db.prepare('INSERT OR IGNORE INTO schedule_siblings(batch,first_batch) VALUES(?,?)');
  const siblingTail=db.prepare(`SELECT MAX(unixepoch(COALESCE(t.platform_at,r.platform_time||'+08:00',c.reserved_at))) AS seconds
    FROM schedule_siblings s JOIN runs u USING(batch) JOIN receipts r ON r.batch=s.batch
    LEFT JOIN schedule_targets t ON t.task=r.task LEFT JOIN receipt_context c ON c.task=r.task
    WHERE s.first_batch=(SELECT first_batch FROM schedule_siblings WHERE batch=?) AND s.batch<>? AND u.account=?
      AND (r.state<>'awaiting_receipt' OR r.submit_token IS NULL)`);
  db.exec('CREATE TABLE IF NOT EXISTS replaced_receipts (task TEXT NOT NULL,batch TEXT NOT NULL,position INTEGER NOT NULL,state TEXT NOT NULL,platform_time TEXT NOT NULL,work_key TEXT,reserved_at TEXT,reason TEXT NOT NULL,replaced_at TEXT NOT NULL,PRIMARY KEY(task,platform_time)) STRICT');
  db.exec('CREATE TABLE IF NOT EXISTS submission_settings (task TEXT PRIMARY KEY,ad_mode TEXT NOT NULL,observed_at TEXT NOT NULL) STRICT');
  const target = db.prepare('SELECT platform_at AS at FROM schedule_targets WHERE batch=? AND position=?');
  const contextByTask = db.prepare('SELECT work_key AS workKey, reserved_at AS reservedAt FROM receipt_context WHERE task=?');
  const getRun = db.prepare('SELECT * FROM runs WHERE batch=?');
  const entries = db.prepare(
    'SELECT r.task, r.position, r.state, r.platform_time AS platformAt,c.deferred FROM receipts r LEFT JOIN receipt_context c ON c.task=r.task WHERE r.batch=? ORDER BY r.position'
  );
  const next = (plan, run) => {
    const rows = entries.all(plan.id);
    const done = rows.filter(r => r.state !== 'awaiting_receipt').length;
    const slots = rebaseSavedBatch(plan, run.anchor).slots;
    const processed = new Set(rows.filter(r=>r.state!=='awaiting_receipt' || r.deferred).map(r=>r.position));
    const slot = slots.find(s=>!processed.has(s.position)) ?? null;
    const pending = slot && rows.find(row=>row.position===slot.position);
    const previous = slot && rows.find(row=>row.position===slot.position-1);
    if (slot?.action === 'scheduled') {
      const saved = target.get(plan.id, slot.position);
      // Previously submitted intents retain their original time when upgrading an existing journal.
      let at = saved?.at ?? null;
      if (!at && pending?.state === 'awaiting_receipt' && run.anchor) {
        const legacy = Date.parse(run.anchor + '+08:00') + ((slot.position-1)*20+480)*60000;
        at = new Date(legacy).toISOString().slice(0,16) + '+08:00';
      }
      slot.scheduledAt = at;
    }
    return {
      position: slot?.position ?? slots.length+1,
      slot,
      requiresReconciliation: pending?.state === 'awaiting_receipt',
      firstAt: run.anchor,
      previousTaskId:previous?.task ?? null,
      previousTitle:previous ? plan.slots[previous.position-1]?.title : null,
      replayedFirst:db.prepare('SELECT 1 AS found FROM replaced_receipts WHERE task=?').get(plan.slots[0].taskId)?.found === 1,
      displacedTitle:slot && db.prepare('SELECT 1 FROM replaced_receipts WHERE task=?').get(slot.taskId) ? plan.slots[slot.position]?.title : null,
      confirmedCount: done,
      pendingResults: rows.filter(r=>r.state==='awaiting_receipt' && r.deferred).length,
      manuallyPublished: rows.filter(r=>r.state==='manual').length,
      scheduledCount: rows.filter(r => r.state === 'scheduled').length,
      profile: run.profile,
      browserSession: prefix + '-release-' + plan.id,
      ...(pending ? contextByTask.get(pending.task) : {}),
    };
  };
  function recordReceipt(plan, slot, input, now) {
    if (input.observedTitle !== slot.title)
      throw new Error('需要当前篇的提交记录和平台显示的完整标题。');
    if (!input.platformAt) throw new Error('请提供平台显示的北京时间，精确到分钟。');
    batchPreview(input.platformAt, [], plan.platformId);
    if (slot.action === 'immediate') {
      if (!['submitted', 'published'].includes(input.receiptState))
        throw new Error('首篇需有平台的立即提交受理或已发布回执。');
      if (Date.parse(input.platformAt + ':00+08:00') > now + 60000)
        throw new Error('首篇回执时间不能在未来。');
      db.prepare('UPDATE runs SET anchor=? WHERE batch=?').run(input.platformAt, plan.id);
    } else if (input.receiptState !== 'scheduled' || input.platformAt + '+08:00' !== slot.scheduledAt) {
      throw new Error('定时回执的状态或时间与本篇计划不符。');
    }
    db.prepare('UPDATE receipt_context SET confirmed_at=?,receipt_source=?,deferred=0 WHERE task=?')
      .run(new Date(now).toISOString(),input.receiptSource==='agent_submit' ? 'agent_submit' : null,slot.taskId);
    db.prepare('UPDATE receipts SET state=?,platform_time=? WHERE task=?').run(
      input.receiptState,
      input.platformAt,
      slot.taskId
    );
  }
  return {
    close: () => db.close(),
    pendingTasks(batch) {
      return db.prepare(`SELECT r.task,r.position,c.reserved_at AS reservedAt FROM receipts r JOIN receipt_context c ON c.task=r.task
        WHERE r.batch=? AND r.state='awaiting_receipt' AND r.submit_token IS NULL AND c.deferred=1`).all(batch);
    },
    markManuallyPublished({batch,task,position,account,platformAt}) {
      const run=getRun.get(batch);
      if (run?.account!==account || !isBatchId(task) || !Number.isInteger(position) || position<2)
        throw new Error('手动已发稿件与排期不符。');
      const existing=db.prepare('SELECT state,task FROM receipts WHERE batch=? AND position=?').get(batch,position);
      if(existing?.state==='manual' && existing.task===task)return;
      if(existing)throw new Error('该篇已有其他提交记录。');
      db.prepare("INSERT INTO receipts(task,batch,position,state,platform_time) VALUES(?,?,?,'manual',?)").run(task,batch,position,platformAt??null);
    },
    reopenDeletedFirst({ batch, task, account, platformAt }, now = new Date()) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const run = getRun.get(batch), rows = entries.all(batch);
        const first = rows[0];
        if (run?.account !== account || rows.filter(r=>r.state!=='manual').length !== 1 || first?.task !== task || first.position !== 1 ||
            !['submitted','published'].includes(first.state) || first.platformAt !== platformAt)
          throw new Error('本批进度已变化，原回执与指定的已删首篇不符。');
        const context = contextByTask.get(task);
        db.prepare('INSERT INTO replaced_receipts VALUES(?,?,?,?,?,?,?,?,?)').run(task,batch,1,first.state,platformAt,context?.workKey??null,
          context?.reservedAt??null,'操作者已删除平台作品并要求重新发布',now.toISOString());
        db.prepare('DELETE FROM submission_settings WHERE task=?').run(task);
        db.prepare('DELETE FROM receipt_context WHERE task=?').run(task);
        db.prepare('DELETE FROM receipts WHERE task=?').run(task);
        db.prepare('UPDATE runs SET anchor=NULL WHERE batch=?').run(batch);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK');throw error; }
    },
    boundProfile(batch,account) {
      const run = getRun.get(batch);
      return run?.account === account ? run.profile : null;
    },
    consume(batch, input, dialog) {
      if (!isBatchId(input.ticket)) throw new Error('缺少本篇的一次性提交凭据。');
      const dialogTicket = dialog || input.finalControl ? null : randomUUID();
      const tokenColumn = dialog ? 'dialog_token' : 'submit_token';
      const change = db.prepare(`UPDATE receipts SET ${tokenColumn}=NULL${dialog ? '' : ', dialog_token=?'}
        WHERE batch=? AND position=? AND state='awaiting_receipt' AND ${tokenColumn}=?
        AND EXISTS (SELECT 1 FROM runs WHERE batch=? AND session=? AND account=?)`);
      const args = [batch, input.position, input.ticket, batch, input.session, input.account];
      db.exec('BEGIN IMMEDIATE');
      try {
        if (!change.run(...(dialog ? args : [dialogTicket, ...args])).changes)
          throw new Error('提交凭据已用过或不属于本篇，请核对平台结果。');
        if (!dialog && input.adMode === 'off') {
          const task = db.prepare('SELECT task FROM receipts WHERE batch=? AND position=?').get(batch,input.position).task;
          db.prepare('INSERT OR REPLACE INTO submission_settings VALUES(?,?,?)').run(task,'off',new Date().toISOString());
        }
        db.exec('COMMIT');
        return dialogTicket;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    apply(plan, input, now = Date.now()) {
      requireCurrentBatch(plan, plan.platformId);
      db.exec('BEGIN IMMEDIATE');
      try {
        let run = getRun.get(plan.id);
        if (input.action === 'authorize') {
          if (!input.account || !input.profile || !input.session)
            throw new Error('缺少已核验账号或 OpenCode 会话。');
          if (run && run.account !== input.account) throw new Error('本批次已锁定其他账号。');
          db.prepare(
            'INSERT INTO runs(batch,account,session,profile) VALUES(?,?,?,?) ON CONFLICT(batch) DO UPDATE SET session=excluded.session,profile=excluded.profile'
          ).run(plan.id, input.account, input.session, input.profile);
          if(plan.scheduleAfter?.length){
            const first=plan.scheduleAfter[0];
            for(const batch of [...plan.scheduleAfter,plan.id])registerSibling.run(batch,first);
          }
          run = getRun.get(plan.id);
        }
        if (!run || run.session !== input.session || run.account !== input.account)
          throw new Error('请在正式运行的 OpenCode 会话中确认此批次和账号。');
        const progress = next(plan, run);
        const slot = progress.slot;
        let ticket;
        if (input.action==='record-returned') {
          const pending = new Map(this.pendingTasks(plan.id).map(task=>[task.task,task]));
          for (const receipt of input.returned) {
            const stored = pending.get(receipt.task);
            if (!stored || stored.reservedAt!==receipt.reservedAt) continue;
            const slot = {...plan.slots[stored.position-1],scheduledAt:target.get(plan.id,stored.position)?.at || null};
            recordReceipt(plan,slot,receipt,now);
            pending.delete(receipt.task);
          }
        }
        if (input.action==='defer-receipt' || input.action==='retry-unsent') {
          if (!slot || slot.position!==input.position || !progress.requiresReconciliation)
            throw new Error('此篇的提交进度已变化。');
          const pending = db.prepare("SELECT submit_token FROM receipts WHERE task=? AND state='awaiting_receipt'").get(slot.taskId);
          if (input.action==='defer-receipt') {
            if (!pending || pending.submit_token) throw new Error('本篇还未使用提交凭据。');
            db.prepare('UPDATE receipt_context SET deferred=1 WHERE task=?').run(slot.taskId);
          } else {
            if (!pending?.submit_token) throw new Error('此篇已使用提交凭据。');
            db.prepare('DELETE FROM receipt_context WHERE task=?').run(slot.taskId);
            db.prepare("DELETE FROM receipts WHERE task=? AND submit_token IS NOT NULL").run(slot.taskId);
          }
        }
        if (input.action === 'set-target') {
          if (slot?.action !== 'scheduled' || input.position !== slot.position ||
              !Number.isInteger(input.minMinutes) || input.minMinutes < 0 || input.minMinutes > 7*1440 || progress.requiresReconciliation)
            throw new Error('当前篇次不适用新的定时设置。');
          const minute = 60000;
          const minimum = now + input.minMinutes * minute;
          const prior = db.prepare(`SELECT COALESCE(t.platform_at,r.platform_time||'+08:00') AS at FROM receipts r
            LEFT JOIN schedule_targets t ON t.task=r.task WHERE r.batch=? AND r.position<?
            AND (r.state='scheduled' OR (r.state='awaiting_receipt' AND r.submit_token IS NULL AND t.platform_at IS NOT NULL))
            ORDER BY r.position DESC LIMIT 1`).get(plan.id,slot.position);
          const sibling=siblingTail.get(plan.id,plan.id,run.account);
          const latest=Math.max(prior?.at?Date.parse(prior.at):0,(sibling.seconds??0)*1000);
          const afterPrior = latest ? Math.ceil(latest/minute)*minute + (plan.intervalMinutes ?? intervalMinutes)*minute : 0;
          const existing = slot.scheduledAt ? Date.parse(slot.scheduledAt) : 0;
          const chosen = existing > minimum && existing >= afterPrior ? existing :
            Math.max(Math.ceil(minimum/minute)*minute + minute, afterPrior);
          const beijing = new Date(chosen + 8*60*minute).toISOString().slice(0,16) + '+08:00';
          db.prepare('INSERT INTO schedule_targets(task,batch,position,platform_at) VALUES(?,?,?,?) ON CONFLICT(task) DO UPDATE SET platform_at=excluded.platform_at')
            .run(slot.taskId,plan.id,slot.position,beijing);
        }
        if (['reserve', 'confirm'].includes(input.action)) {
          if (!slot || input.position !== slot.position) throw new Error('篇次与当前进度不符。');
          if (input.action === 'reserve' && !progress.requiresReconciliation) {
            if (slot.action === 'scheduled' && !slot.scheduledAt) throw new Error('请先选择本篇的平台定时时间。');
            if (slot.scheduledAt && Date.parse(slot.scheduledAt) <= now)
              throw new Error('本篇的定时点已过，请暂停该批次并核对排期。');
            const claimed = db.prepare('SELECT batch FROM receipts WHERE task=?').get(slot.taskId);
            if (claimed) throw new Error('此稿件任务已有提交记录，请核对原批次。');
            ticket = randomUUID();
            db.prepare(
              "INSERT INTO receipts(task,batch,position,state,submit_token) VALUES(?,?,?,'awaiting_receipt',?)"
            ).run(slot.taskId, plan.id, slot.position, ticket);
            db.prepare('INSERT INTO receipt_context(task,work_key,reserved_at) VALUES(?,?,?)')
              .run(slot.taskId, input.workKey || null, new Date(now).toISOString());
          }
          if (input.action === 'confirm') {
            if (!progress.requiresReconciliation) throw new Error('缺少本篇的提交记录。');
            recordReceipt(plan,slot,input,now);
          }
        }
        const result = next(plan, getRun.get(plan.id));
        result.maySubmit = input.action === 'reserve' && !progress.requiresReconciliation;
        if (ticket) result.ticket = ticket;
        if (input.action === 'authorize' && result.requiresReconciliation) {
          const pending = db.prepare('SELECT dialog_token,submit_token FROM receipts WHERE task=?').get(result.slot.taskId);
          if (pending?.dialog_token) result.dialogTicket = pending.dialog_token;
          if (pending?.submit_token) result.pendingTicket = pending.submit_token;
        }
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

export async function runRelease(input, { platformId, name, prefix, readPacket, verifiedProfile, releaseBrowser, verifyReceipt, identifyDraft }) {
  const browserActions = [
    'open-draft',
    'prepare-editor','ready','dialog-ready','read-receipt','feedback','open-preview','schedule-slot','set-schedule',
    'tabs',
    'inspect',
    'choose',
    'fill-time',
    'submit',
    'confirm-dialog',
  ];
  if (
    !isBatchId(input.batchId) ||
    !['authorize', 'status', 'reserve', 'confirm','defer-receipt','retry-unsent','collect-returned', ...browserActions].includes(input.action)
  )
    throw new Error('批次参数无效。');
  if (input.action === 'authorize' && !process.env.WORKBENCH_QUEUE_TOKEN)
    assertPublishingChildEnabled(platformId+'-release');
  const port = Number(process.env.PORT || 4173);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('工作台端口无效。');
  async function get(path) {
    const res = await fetch('http://127.0.0.1:' + port + '/api/' + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) throw new Error('工作台无法读取正式批次或绑定账号。');
    return res.json();
  }
  const [plan, catalog] = await Promise.all([get(platformId + '/batches/' + input.batchId), get('platforms?catalog=1')]);
  requireCurrentBatch(plan, platformId);
  const binding = catalog.bindings.find(b => b.platformId === platformId && b.source === 'chrome');
  if (!binding) throw new Error(`请先核验并绑定${name}。`);
  const account = createHash('sha256')
    .update(binding.accountId || binding.accountName)
    .digest('hex');
  const dir = resolve(process.env.WORKBENCH_DATA_DIR || fileURLToPath(new URL('../.data', import.meta.url)));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const journal = openProgress(resolve(dir, platformId + '-release.sqlite'), prefix);
  try {
    if (input.action === 'authorize') {
      const articles = process.env.WORKBENCH_QUEUE_TOKEN ? plan.slots : await Promise.all(
        plan.slots.map(async slot => readPacket(await get('jobs/' + slot.taskId + '/packet'), slot.taskId))
      );
      if (new Set(articles.map(article => article.title)).size !== plan.slots.length) {
        throw new Error(`批次中有同名稿件，无法在${name}唯一核对，请更换稿件后重新编排。`);
      }
      const bound = process.env.WORKBENCH_QUEUE_TOKEN ? journal.boundProfile(plan.id,account) : null;
      input.profile = bound || await verifiedProfile(binding, prefix + '-check-' + randomUUID(), input.profile);
    }
    if (input.action==='collect-returned') {
      const current=journal.apply(plan,{...input,account,action:'status'});
      if (!current.pendingResults) return current;
      const pendingTasks=journal.pendingTasks(plan.id);
      const returned=await releaseBrowser(input,{...current,pendingTasks},null);
      return returned.length ? journal.apply(plan,{...input,account,action:'record-returned',returned}) : current;
    }
    if (browserActions.includes(input.action) || input.action === 'confirm') {
      const current = journal.apply(plan, { ...input, account, action: 'status' });
      if (!current.slot || (input.position !== undefined && input.position !== current.slot.position))
        throw new Error('当前篇次已变化。');
      if (input.action === 'confirm') {
        if (!input.platformAt || input.observedTitle !== current.slot.title)
          throw new Error('请先读取当前稿件的完整回执。');
        batchPreview(input.platformAt, [], platformId);
        await verifyReceipt(input, current);
      } else {
        if (['submit', 'confirm-dialog'].includes(input.action)) {
          if (!current.requiresReconciliation || !input.ticket || input.position !== current.slot.position)
            throw new Error('请先登记当前篇的提交意图。');
          if (current.slot.scheduledAt && Date.parse(current.slot.scheduledAt) <= Date.now())
            throw new Error('定时时刻已过，已停止提交。');
        }
        const needsBody = !['read-receipt','feedback'].includes(input.action);
        const article = needsBody ? readPacket(await get('jobs/' + current.slot.taskId + '/packet'), current.slot.taskId) : null;
        const context = {
          ...current, dataDir:dir, accountKey:binding.accountId || binding.accountName,
          ...(input.action==='prepare-editor' && {processedTasks:plan.slots.slice(0,current.slot.position-1).map(s=>s.taskId)}),
        };
        const result = await releaseBrowser(input, context, article, async (dialog, settings) => {
          const latest = await get(platformId + '/batches/' + input.batchId);
          requireCurrentBatch(latest, platformId);
          if (process.env.WORKBENCH_QUEUE_TOKEN) {
            const grant = await fetch('http://127.0.0.1:' + port + '/api/' + platformId + '/batches/' + input.batchId + '/grant?task=' + current.slot.taskId, {
              redirect: 'error', signal: AbortSignal.timeout(7000), headers: { Authorization: 'Bearer ' + process.env.WORKBENCH_QUEUE_TOKEN },
            });
            if (!grant.ok) throw new Error('本次队列委托已失效，请返回排期核对。');
          }
          const job = await get('jobs/' + current.slot.taskId);
          if (job.url || job.status === 'published') throw new Error('此任务已有发布记录，请先核对平台回执。');
          return journal.consume(plan.id, { ...input, account, adMode:settings?.adMode, finalControl:settings?.finalControl }, dialog);
        });
        const receipt = result?.finalSubmitted ? agentSubmissionReceipt(current.slot) :
          input.action === 'read-receipt' && input.record ? result : result?.receipt;
        if (receipt) {
          const progress = journal.apply(plan, { ...receipt, account, session:input.session, position:current.slot.position, action:'confirm' });
          return {...result,progress};
        }
        if (input.action === 'schedule-slot') {
          return journal.apply(plan, { ...input, account, action:'set-target', minMinutes:result.minMinutes });
        }
        return result;
      }
    }
    if (input.action === 'reserve') {
      const current = journal.apply(plan, { ...input, account, action: 'status' });
      const job = current.slot && await get('jobs/' + current.slot.taskId);
      if (!job || job.status === 'published' || job.url)
        throw new Error('当前任务已有发布记录或已失效，请核对平台记录。');
      if (identifyDraft && !current.requiresReconciliation) {
        const article = readPacket(await get('jobs/' + current.slot.taskId + '/packet'), current.slot.taskId);
        input.workKey = await identifyDraft(input, current, article);
      }
    }
    return journal.apply(plan, { ...input, account });
  } finally {
    journal.close();
  }
}
