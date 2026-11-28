import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { batchSizes } from './platforms.mjs';
import { publicationState } from '../public/publication.mjs';
import { channelReceipts, readDraftReceipt } from './channel-receipts.mjs';
import { scheduleConflictPreview } from './schedule-conflicts.mjs';

function releaseHistory(directory, platform) {
  if (!directory) return { receipts: [], accounts: [], targets: [] };
  const file = resolve(directory, platform + '-release.sqlite');
  if (!existsSync(file)) return { receipts: [], accounts: [], targets: [] };
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=3000');
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t=>t.name));
    if (!tables.has('receipts')) return { receipts: [], accounts: [], targets: [] };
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
      accounts: tables.has('runs') ? db.prepare('SELECT batch,account FROM runs').all() : [],
    };
  } finally { db.close(); }
}

function batchProgress(total, receipts, row) {
  const states = receipts.map(receipt => publicationState(receipt.observation?.state || receipt.state));
  const confirmed = states.filter(state => state === 'published').length;
  if (confirmed === total) return { confirmed, state: 'completed' };
  if (states.includes('awaiting_receipt')) return { confirmed, state: 'awaiting_results' };
  if (row || states.length) return { confirmed, state: 'attention' };
  return { confirmed, state: 'saved' };
}

export function createPublicationHistory(store, { dataDir, now = Date.now }) {
  const read = platform => releaseHistory(dataDir, platform);
  const platforms = Object.keys(batchSizes);
  function nativeReceipts() {
    return platforms.flatMap(platform => read(platform).receipts.map(receipt => ({ ...receipt, platform })));
  }
  function receipts() {
    return channelReceipts(store.db, nativeReceipts());
  }
  function manualLinks(history) {
    return new Map(store.publicationJobs(history)
      .filter(job => job.publication.source === 'link')
      .map(job => [job.id, {state:'manual', confirmedAt:job.publication.at, url:job.url}]));
  }
  function batchReceipts(plan, platform, entries, links) {
    const results = new Map(entries.map(receipt => [receipt.task, receipt]));
    for (const slot of plan.slots) {
      if (links.has(slot.taskId)) results.set(slot.taskId, {
        task:slot.taskId, position:slot.position, platform, batch:plan.id, ...links.get(slot.taskId),
      });
    }
    return [...results.values()].sort((a,b) => a.position - b.position);
  }
  return {
    receipts,
    draftReceipt: task => readDraftReceipt(store.db, task),
    syncReceipts() {
      try {
        const released = nativeReceipts();
        store.retirePublishedDrafts(channelReceipts(store.db, released));
        store.logs.recordReceipts(released);
      } catch (error) {
        console.error('同步历史发布回执失败', error.message);
      }
    },
    scheduleConflicts(platform, input) {
      return scheduleConflictPreview(store, platform, input, read(platform), now());
    },
    details(platform, id) {
      const plan = store.batch(platform, id);
      const history = read(platform);
      const all = channelReceipts(store.db, history.receipts);
      const entries = batchReceipts(plan, platform, all.filter(receipt => receipt.batch === id), manualLinks(all));
      const row = store.queueRun(id);
      return {
        ...batchProgress(plan.slots.length, entries, row),
        total: plan.slots.length, receipts: entries,
        scheduled: entries.filter(receipt => receipt.state === 'scheduled').length,
        targets: history.targets.filter(target => target.batch === id),
        accountName: row?.account_name || '',
      };
    },
    summaries() {
      const history = receipts();
      const links = manualLinks(history);
      const runs = new Map(store.queueRuns().map(run => [run.batch, run]));
      const byBatch = Map.groupBy(history, receipt => receipt.batch);
      const batches = platforms.flatMap(platform => store.savedBatches(platform).map(batch => {
        let entries = byBatch.get(batch.id) || [];
        if (links.size) entries = batchReceipts(store.batch(platform, batch.id), platform, entries, links);
        return { ...batch, platform, ...batchProgress(batch.size, entries, runs.get(batch.id)) };
      })).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return { batches, receipts: history };
    },
  };
}
