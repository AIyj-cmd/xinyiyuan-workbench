import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorkbenchServer } from '../server.mjs';
import { rebaseSavedBatch } from '../lib/baijiahao-plan.mjs';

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
    assert.equal(slot.offsetMinutes, 20 * i);
    assert.equal(slot.taskId, null);
  }
  assert.equal(plan.slots[1].scheduledAt, '2027-01-01T00:10+08:00');
  assert.equal(plan.slots.at(-1).scheduledAt, '2027-01-01T02:50+08:00');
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
  assert.equal(displayed.slots[1].scheduledAt, '2027-01-01T08:20+08:00');
  assert.equal(displayed.slots.at(-1).scheduledAt, '2027-01-01T11:00+08:00');
  const workspace = await read('workspace');
  assert.equal(workspace.jobs.length, 25);
  assert.deepEqual(workspace.platforms.filter(p => p.batchSize).map(p => [p.id, p.batchSize]),
    [['baijiahao', 15], ['toutiao', 10]]);
  assert.deepEqual(workspace.toutiaoBatches.map(b => b.id), [tt.id]);
  assert.deepEqual(workspace.baijiahaoBatches.map(b => b.id), [bj.id]);
  assert.equal((await read('jobs/' + tt.slots[0].taskId)).snapshot.title, '测试头条图文 1');
});

test('历史头条排期回看保留全部稿件，调整预览起点时计算跨年时刻', () => {
  const slots = Array.from({ length: 15 }, (_, i) => ({ title: '历史稿件 ' + (i + 1) }));
  const historic = { id: '旧批次', platformId: 'toutiao', slots };
  const rebased = rebaseSavedBatch(historic, '2026-12-31T23:50');
  assert.equal(rebased.id, historic.id);
  assert.deepEqual(rebased.slots.map(s => s.title), slots.map(s => s.title));
  assert.equal(rebased.slots.at(-1).scheduledAt, '2027-01-01T04:30+08:00');
});
