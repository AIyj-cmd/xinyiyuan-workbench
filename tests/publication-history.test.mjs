import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openStore } from '../lib/store.mjs';
import { createPublicationHistory } from '../lib/publication-history.mjs';

function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'wb-history-'));
  const store = openStore(':memory:');
  t.after(() => {
    store.close();
    rmSync(dataDir, {recursive:true, force:true});
  });
  return {dataDir, store, history:createPublicationHistory(store, {dataDir})};
}

test('空工作区读取回执不会创建历史库和任务', t => {
  const {dataDir, store, history} = fixture(t);
  assert.deepEqual(history.summaries(), {batches:[], receipts:[]});
  assert.equal(history.draftReceipt('missing'), null);
  history.syncReceipts();
  assert.deepEqual(readdirSync(dataDir), []);
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('resident_channel_commands','queue_runs')").get().n, 0);
});

test('已存平台回执可查询和同步，包含旧格式和撤回记录', t => {
  const {dataDir, store, history} = fixture(t);
  const drafts = Array.from({length:10}, (_, i) => store.createDraft({title:'稿件 '+i, body:'正文'}));
  const {batch} = store.createBatch('toutiao', {draftIds:drafts.map(draft => draft.id)});
  const task = batch.slots[0].taskId;
  const db = new DatabaseSync(join(dataDir, 'toutiao-release.sqlite'));
  db.exec(`CREATE TABLE receipts(task TEXT, batch TEXT, position INTEGER, state TEXT, platform_time TEXT);
    CREATE TABLE receipt_context(task TEXT,reserved_at TEXT);
    CREATE TABLE submission_settings(task TEXT,ad_mode TEXT);`);
  db.prepare('INSERT INTO receipts VALUES(?,?,?,?,?)').run(task, batch.id, 1, 'scheduled', '2030-01-02T09:00');
  db.prepare('INSERT INTO receipt_context VALUES(?,?)').run(task, '2030-01-01T12:00Z');
  db.prepare('INSERT INTO submission_settings VALUES(?,?)').run(task, 'off');
  db.close();
  const before = history.details('toutiao', batch.id);
  assert.equal(before.confirmed, 1);
  assert.equal(before.receipts[0].confirmedAt, null);
  assert.equal(before.receipts[0].adLabel, '不投放广告');
  history.syncReceipts();
  assert.equal(store.activeDraftIds().includes(drafts[0].id), false);
  store.db.exec(`CREATE TABLE resident_channel_commands
    (action_id TEXT,platform TEXT,operation TEXT,task TEXT,queued_at TEXT,state TEXT,result TEXT,received_at TEXT);`);
  const command = store.db.prepare('INSERT INTO resident_channel_commands VALUES(?,?,?,?,?,?,?,?)');
  command.run('single','bilibili','draft','b-draft',null,'confirmed','{"remoteId":"123"}','2030-01-01');
  command.run('single','bilibili','publish','b-post',null,'confirmed','{"state":"submitted","remoteId":"123"}','2030-01-01');
  command.run('single','bilibili','delete','b-post',null,'confirmed','{}','2030-01-02');
  assert.deepEqual(history.draftReceipt('b-draft'), {remoteId:'123', confirmedAt:'2030-01-01'});
  const receipt = history.receipts().find(entry => entry.task === 'b-post');
  assert.equal(receipt.remoteId, '123');
  assert.deepEqual(receipt.observation, {state:'withdrawn',observedAt:'2030-01-02'});
  assert.equal(history.summaries().batches[0].confirmed, 1);
  store.updateJob(batch.slots[1].taskId, {status:'published', url:'https://example.test/article'});
  assert.equal(history.details('toutiao', batch.id).receipts[1].state, 'manual');
  assert.equal(history.summaries().batches[0].confirmed, 2);
});
