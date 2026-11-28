import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../lib/store.mjs';
import { batchPreview } from '../lib/baijiahao-plan.mjs';

function fixtures(t, size = 15) {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const drafts = Array.from({ length: size }, (_, i) =>
    store.createDraft({ title: '本地演练 ' + (i + 1), body: '隔离库正文 ' + (i + 1) })
  );
  return { store, drafts, ids: drafts.map(d => d.id) };
}

test('百家号手工计划以首篇为基准，每二十分钟排一篇，跨年时间正确', () => {
  const p = batchPreview('2026-12-31T23:50');
  assert.equal(p.mode, 'preview');
  assert.equal(p.submitted, 0);
  assert.equal(p.slots.length, 15);
  assert.deepEqual(
    p.slots.map(s => s.action),
    ['immediate', ...Array(14).fill('scheduled')]
  );
  assert.equal(p.slots[0].scheduledAt, '2026-12-31T23:50+08:00');
  assert.equal(p.slots[1].scheduledAt, '2027-01-01T00:10+08:00');
  assert.equal(p.slots.at(-1).scheduledAt, '2027-01-01T04:30+08:00');
  for (const slot of p.slots) assert.equal(slot.offsetMinutes, (slot.position - 1) * 20);
  assert.ok(batchPreview().slots.every(s => s.scheduledAt === null));
  for (const invalid of ['2026-02-29T09:00', '2026-13-01T09:00', '2026-11-22T25:42', '2026-11-22T09:00Z'])
    assert.throws(() => batchPreview(invalid));
});

test('本地批次严格计数、顺序、整批回滚、复用单篇任务与不可变快照', t => {
  const { store, drafts, ids } = fixtures(t);
  for (const bad of [
    ids.slice(1),
    [...ids, ids[0]],
    [...ids.slice(0, -1), ids[0]],
    [...ids.slice(0, -1), '07133870-f8c9-49ff-932f-18ccd151aaba'],
  ]) {
    assert.throws(() => store.createBatch('baijiahao', { draftIds: bad }));
    assert.equal(store.workspace().jobs.length, 0);
  }
  assert.throws(() => store.createBatch('baijiahao', { draftIds: ids, firstAt: '2026-02-30T10:00' }));
  assert.equal(store.workspace().jobs.length, 0);
  const single = store.createJobs({ draftId: ids[7], platformIds: ['baijiahao'] }).jobs[0];
  store.updateJob(single.id, { status: 'prepared', note: '已有草稿' });
  const reversed = ids.toReversed();
  const input = { draftIds: reversed, firstAt: '2026-11-23T09:00' };
  const { batch, created } = store.createBatch('baijiahao', input);
  assert.ok(created);
  assert.deepEqual(
    batch.slots.map(s => s.draftId),
    reversed
  );
  assert.equal(batch.slots[7].taskId, single.id);
  assert.deepEqual(store.createBatch('baijiahao', input), { batch, created: false });
  assert.equal(store.workspace().jobs.find(j => j.id === single.id).status, 'prepared');
  assert.equal(store.workspace().jobs.length, 15);
  assert.equal(store.workspace().baijiahaoBatches.length, 1);
  store.updateDraft(ids[0], { ...drafts[0], title: '修改后的标题' });
  store.deleteDraft(ids[2]);
  assert.deepEqual(store.batch('baijiahao', batch.id), batch);
  assert.equal(store.job(batch.slots[14].taskId).snapshot.title, drafts[0].title);
});

test('选稿按编号自然升序，同一渠道已安排或已提交的版本跳过，其他渠道及新版仍可补入',t=>{
  const store=openStore(':memory:');
  t.after(()=>store.close());
  const titles=['10-十号','２-二号','01-一号','3-三号','12-十二号','11-十一号','9-九号','8-八号','7-七号','6-六号','5-五号','4-四号','专栏第10期','专栏第2期'];
  const drafts=titles.map(title=>store.createDraft({title,body:'正文 '+title}));
  store.createDraft({title:'空稿',body:''});
  const ordered=store.batchArticles('toutiao');
  assert.deepEqual(ordered.map(d=>d.title),[titles[2],titles[1],titles[3],titles[11],titles[10],titles[9],titles[8],
    titles[7],titles[6],titles[0],titles[5],titles[4],titles[13],titles[12]]);
  assert.ok(ordered.every(d=>d.canFill));
  const firstTen=ordered.slice(0,10).map(d=>d.id);
  store.createBatch('toutiao',{draftIds:firstTen,firstAt:null});
  const [submitted]=store.createJobs({draftId:drafts[5].id,platformIds:['toutiao']}).jobs;
  store.createJobs({draftId:drafts[4].id,platformIds:['toutiao']});
  const receipts=[{task:submitted.id,state:'scheduled',platformAt:'2026-12-03T12:00',confirmedAt:'2026-12-01T01:00Z'}];
  const available=()=>store.batchArticles('toutiao',receipts).filter(d=>d.canFill).map(d=>d.id);
  assert.deepEqual(available(),[drafts[4].id,drafts[13].id,drafts[12].id]);
  assert.ok(store.batchArticles('baijiahao',receipts).every(d=>d.canFill));
  store.updateDraft(drafts[5].id,{...drafts[5],body:'另一版本'});
  assert.deepEqual(available(),[drafts[5].id,drafts[4].id,drafts[13].id,drafts[12].id]);
  const before=store.workspace(receipts);
  store.batchArticles('toutiao',receipts);
  assert.deepEqual(store.workspace(receipts),before);
});
