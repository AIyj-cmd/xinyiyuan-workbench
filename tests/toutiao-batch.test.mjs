import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorkbenchServer } from '../server.mjs';
import { rebaseSavedBatch } from '../lib/baijiahao-plan.mjs';
import { openProgress } from '../lib/publishing-progress.mjs';
import { readPacket as toutiaoArticle } from '../skills/xyy-publish-toutiao/scripts/save-draft.mjs';
import { readPacket as baijiahaoArticle } from '../skills/xyy-publish-baijiahao/scripts/save-draft.mjs';
import { watchNotices } from '../skills/xyy-publish-toutiao/scripts/release-browser.mjs';
import { runInNewContext } from 'node:vm';

test('同名稿件重新进入预览时，只读取本次出现的提示', () => {
  const window = {};
  const document = { body: {} };
  class MutationObserver {
    constructor(callback) { this.notify = callback; }
    observe() {}
    disconnect() { this.disconnected = true; }
  }
  const begin = () => runInNewContext('(' + watchNotices.toString() + ')("同一篇")', { window, document, MutationObserver });
  const notice = { innerText: '保存失败', checkVisibility: () => true };
  const target = { nodeType: 1, closest: () => notice };
  begin();
  const first = window.__xyyArticleFeedback;
  first.observer.notify([{ target, addedNodes: [] }]);
  assert.ok(first.notes.has('保存失败'));
  begin();
  const retry = window.__xyyArticleFeedback;
  assert.ok(first.observer.disconnected);
  assert.equal(retry.notes.size, 0);
  retry.observer.notify([{ target: { nodeType: 1, closest: () => null, querySelectorAll: () => [notice] }, addedNodes: [] }]);
  assert.equal(retry.notes.size, 0);
  retry.observer.notify([{ target, addedNodes: [] }]);
  assert.ok(retry.notes.has('保存失败'));
});

test('头条与百家号保存独立批次、任务与下载包，跨年预演不会创建任务', async t => {
  const server = createWorkbenchServer({ databasePath: ':memory:' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const request = (path, body) => fetch(base + path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const read = async (path, body) => {
    const response = await request(path, body);
    assert.ok(response.ok, path + ' HTTP ' + response.status);
    return response.json();
  };
  const plan = await read('toutiao/preview?firstAt=2026-12-31T23:50');
  assert.deepEqual([plan.platformId, plan.kind, plan.mode, plan.submitted, plan.timeZone],
    ['toutiao', 'xinyiyuan-toutiao-batch', 'preview', 0, 'Asia/Shanghai']);
  assert.equal(plan.slots.length, 10);
  for (const [i, slot] of plan.slots.entries()) {
    assert.equal(slot.action, i === 0 ? 'immediate' : 'scheduled');
    assert.equal(slot.offsetMinutes, 20 * Math.max(0,i-1));
    assert.equal(slot.taskId, null);
  }
  assert.equal(plan.slots[1].scheduledAt, null);
  assert.equal(plan.slots.at(-1).scheduledAt, null);
  assert.equal((await read('workspace')).jobs.length, 0);
  const ids = [];
  for (let i = 1; i <= 15; i++) ids.push((await read('drafts', { title: '测试头条图文 ' + i, body: '段落一。\n\n段落二。' })).id);
  const toutiaoIds = ids.slice(0, 10);
  for (const bad of [ids.slice(0, 9), ids.slice(0, 11), ids, [...ids.slice(0, 9), ids[0]]]) {
    assert.equal((await request('toutiao/batches', { draftIds: bad })).status, 400);
  }
  assert.equal((await request('baijiahao/batches', { draftIds: toutiaoIds })).status, 400);
  assert.equal((await read('workspace')).jobs.length, 0);
  const input = { draftIds: toutiaoIds, firstAt: '2026-12-31T23:50' };
  const { batch: tt } = await read('toutiao/batches', input);
  const { batch: bj } = await read('baijiahao/batches', { ...input, draftIds: ids });
  assert.notEqual(tt.id, bj.id);
  assert.equal((await read('toutiao/batches', input)).created, false);
  assert.deepEqual(tt.slots.map(s => s.draftId), toutiaoIds);
  assert.equal(new Set([...tt.slots, ...bj.slots].map(s => s.taskId)).size, 25);
  assert.equal((await request('baijiahao/batches/' + tt.id)).status, 404);
  assert.equal((await request('toutiao/batches/' + bj.id)).status, 404);
  const download = await request('toutiao/batches/' + tt.id + '?download=1&firstAt=2027-01-01T08:00');
  assert.match(download.headers.get('Content-Disposition'), /filename="toutiao-plan-/);
  const displayed = await download.json();
  assert.equal(displayed.platformId, 'toutiao');
  assert.equal(displayed.slots[1].scheduledAt, null);
  assert.equal(displayed.slots.at(-1).scheduledAt, null);
  const workspace = await read('workspace');
  assert.equal(workspace.jobs.length, 25);
  assert.deepEqual(workspace.platforms.filter(p => p.batchSize).map(p => [p.id, p.batchSize]),
    [['baijiahao', 15], ['toutiao', 10]]);
  assert.deepEqual(workspace.toutiaoBatches.map(b => b.id), [tt.id]);
  assert.deepEqual(workspace.baijiahaoBatches.map(b => b.id), [bj.id]);
  const ttPacket = await read('jobs/' + tt.slots[0].taskId + '/packet');
  const bjPacket = await read('jobs/' + bj.slots[0].taskId + '/packet');
  assert.equal(toutiaoArticle(ttPacket, ttPacket.taskId).title, '测试头条图文 1');
  assert.throws(() => toutiaoArticle(bjPacket, bjPacket.taskId));
  assert.throws(() => baijiahaoArticle(ttPacket, ttPacket.taskId));
  const long = '长'.repeat(31);
  assert.throws(() => toutiaoArticle({ ...ttPacket, article: { ...ttPacket.article, title: long } }, ttPacket.taskId));
  assert.equal(baijiahaoArticle({ ...bjPacket, article: { ...bjPacket.article, title: long } }, bjPacket.taskId).title, long);
});

test('历史头条排期回看保留全部稿件，正式执行按现行篇数校验', t => {
  const slots = Array.from({ length: 15 }, (_, i) => ({ title: '历史稿件 ' + (i + 1) }));
  const historic = { id: '旧批次', platformId: 'toutiao', slots };
  const rebased = rebaseSavedBatch(historic, '2026-12-31T23:50');
  assert.equal(rebased.id, historic.id);
  assert.deepEqual(rebased.slots.map(s => s.title), slots.map(s => s.title));
  assert.equal(rebased.slots.at(-1).scheduledAt, '2027-01-01T04:30+08:00');
  const ledger = openProgress(':memory:');
  t.after(() => ledger.close());
  assert.throws(() => ledger.apply(historic, { action: 'authorize' }), /10 篇/);
});

test('本人发布的第二篇计入批次，重发已删首篇后从第三篇继续', t => {
  const plan = {id:crypto.randomUUID(),platformId:'toutiao',slots:Array.from({length:10},(_,i)=>({
    position:i+1,title:'示例稿'+i,taskId:crypto.randomUUID(),draftId:crypto.randomUUID(),
  }))};
  const journal=openProgress(':memory:');
  t.after(()=>journal.close());
  const now=Date.parse('2026-11-23T15:30+08:00'),identity={account:'test',session:'test',profile:'chrome'};
  const step=(action,data={})=>journal.apply(plan,{...identity,action,...data},now);
  step('authorize');step('reserve',{position:1});
  step('confirm',{position:1,observedTitle:plan.slots[0].title,receiptState:'submitted',platformAt:'2026-11-23T15:12'});
  journal.markManuallyPublished({batch:plan.id,account:'test',position:2,task:plan.slots[1].taskId,platformAt:'2026-11-23T15:13'});
  journal.reopenDeletedFirst({batch:plan.id,account:'test',task:plan.slots[0].taskId,platformAt:'2026-11-23T15:12'});
  assert.equal(step('status').position,1);
  const {ticket}=step('reserve',{position:1});
  assert.equal(journal.consume(plan.id,{...identity,position:1,ticket,finalControl:true,adMode:'off'},false),null);
  assert.equal(step('authorize').dialogTicket,undefined);
  step('confirm',{position:1,observedTitle:plan.slots[0].title,receiptState:'submitted',platformAt:'2026-11-23T15:30'});
  assert.equal(step('status').position,3);
  assert.equal(step('status').manuallyPublished,1);
  assert.equal(step('set-target',{position:3,minMinutes:120}).slot.scheduledAt,'2026-11-23T17:31+08:00');
  assert.throws(()=>step('reserve',{position:2}));
});
