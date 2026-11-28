import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../lib/store.mjs';
import { scheduleAccountHash, scheduleConflictPreview } from '../lib/schedule-conflicts.mjs';
import { createWorkbenchServer } from '../server.mjs';

const day = '2030-01-07';
const at = time => day + 'T' + time;
const now = Date.parse(at('07:00') + '+08:00');
const emptyHistory = () => ({ accounts:[], receipts:[], targets:[] });

function fixture(t, database = ':memory:') {
  const store = openStore(database);
  t.after(() => store.close());
  let counter = 0;
  const bind = (platform, account) => store.bindVerifiedAccount(platform, { accountName:account,
    accountId:account, checkedAt:new Date().toISOString() });
  function save(platform, firstAt, size = 1, options = {}) {
    // Previous versions saved partial batches and continuation links in the same archive.
    const slots = Array.from({length:size}, (_, index) => {
      const draft = store.createDraft({ title:'隔离稿件 ' + ++counter, body:'仅用于本地排期测试。' });
      const [job] = store.createJobs({draftId:draft.id, platformIds:[platform]}).jobs;
      return {position:index + 1, taskId:job.id, draftId:draft.id, title:draft.title,
        action: index || options.scheduleAfter?.length ? 'scheduled' : 'immediate', scheduledAt:null};
    });
    const id = randomUUID();
    const batch = {id, slots, firstAt, platformId:platform, intervalMinutes:20,
      createdAt:new Date().toISOString(), scheduleFrom:'platform-window',
      scheduleAccountHash:scheduleAccountHash(store.verifiedBinding(platform)), ...options};
    store.db.prepare(`INSERT INTO ${platform}_batches(id,fingerprint,plan,created_at) VALUES(?,?,?,?)`)
      .run(id,id,JSON.stringify(batch),batch.createdAt);
    return batch;
  }
  return {store, bind, save, preview:(platform, firstAt, batchId, history = emptyHistory()) =>
    scheduleConflictPreview(store, platform, {firstAt, batchId}, history, now)};
}

for (const platform of ['baijiahao', 'toutiao']) test(platform + ' 跨日重叠、邻接间隔、同账号过滤及整批建议', t => {
  const f = fixture(t);
  f.bind(platform, '旧账号');
  f.save(platform, at('23:49'));
  f.bind(platform, '当前账号');
  f.save(platform, at('23:40'));
  const late = f.save(platform, '2030-01-08T00:15');
  f.save(platform, at('23:20'));
  const data = f.preview(platform, at('23:40'));
  assert.equal(data.accountName, '当前账号');
  assert.deepEqual(data.days, [day, '2030-01-08']);
  assert.equal(data.existing.length, 3);
  assert.equal(data.matches.filter(m => m.position === 1).length, 1);
  assert.equal(data.matches[0].difference, 0);
  assert.ok(data.matches.some(m => m.existing.batchId === late.id && m.difference === 5));
  assert.equal(data.nextFirstAt, '2030-01-08T00:35');
  assert.equal(f.preview(platform, data.nextFirstAt).matches.length, 0);
  assert.equal(f.preview(platform, null, late.id).existing.some(s => s.batchId === late.id), false);
});

test('按新时刻表检查冲突，删除单篇仍保留其他时段', t => {
  const f = fixture(t);
  f.bind('toutiao', '当前账号');
  const draftIds = Array.from({length:10}, (_, i) => f.store.createDraft({title:'上午稿 '+i, body:'正文'}).id);
  const {batch} = f.store.createBatch('toutiao', {firstAt:at('08:00'), draftIds});
  assert.equal(f.preview('toutiao', at('08:20')).matches.find(item => item.position === 1).existing.at, at('08:20'));
  f.store.deleteJob(batch.slots[1].taskId, '*');
  const after = f.preview('toutiao', at('08:20'));
  assert.equal(after.matches.some(item => item.position === 1), false);
  assert.equal(after.existing.length, 9);
  assert.ok(after.existing.every(slot => slot.source === '本地计划'));
});

test('平台回执和最新观察优先，已撤回、删除和其他批次的回执不占用时段', t => {
  const f = fixture(t), platform = 'toutiao';
  f.bind(platform, '发稿账号');
  const batch = f.save(platform, at('09:00'), 5);
  const history = emptyHistory();
  for (const [position, state] of [[1,'submitted'], [3,'scheduled'], [4,'scheduled'], [5,'manual']]) {
    history.receipts.push({batch:batch.id, task:batch.slots[position - 1].taskId, position, state,
      platformAt:position === 5 ? null : at('09:30'),
      ...(position === 3 && {observation:{state:'withdrawn'}}),
      ...(position === 4 && {observation:{state:'published', platformAt:at('10:40')}})});
  }
  history.targets.push({batch:batch.id, position:2, at:at('10:02') + '+08:00'});
  const other = f.save(platform, at('09:10'));
  history.receipts.push({batch:randomUUID(), task:other.slots[0].taskId, position:1, state:'scheduled', platformAt:at('10:00')});
  const removed = f.save(platform, at('09:20'));
  f.store.deleteJob(removed.slots[0].taskId, '*');
  const data = f.preview(platform, at('09:00'), null, history);
  assert.deepEqual(data.existing.map(s => [s.position,s.at,s.source]), [
    [1,at('09:30'),'平台回执'],[2,at('10:02'),'已选平台时段'],[4,at('10:40'),'平台回执'],
  ]);
});

test('未绑定、未定时和缺少账号的旧排期分别提示，平台回执账号优先于保存时账号', t => {
  const f = fixture(t), platform = 'baijiahao';
  assert.equal(f.preview(platform, null).accountName, null);
  f.save(platform, at('08:00'));
  f.bind(platform, '甲');
  f.save(platform, null);
  const switched = f.save(platform, at('08:10'));
  const history = emptyHistory();
  history.accounts.push({batch:switched.id, account:scheduleAccountHash({accountId:'乙'})});
  const data = f.preview(platform, '', null, history);
  assert.equal(data.proposedStart, at('07:00'));
  assert.equal(data.unattributed, 1);
  assert.equal(data.undated, 1);
  assert.deepEqual(data.existing, []);
  f.bind(platform, '乙');
  assert.equal(f.preview(platform, at('08:00'), null, history).existing[0].batchId, switched.id);
});

test('续排跟随同账号前批尾篇，已过的手动开始时间按现在预演', t => {
  const f = fixture(t), platform = 'toutiao';
  f.bind(platform, '发稿账号');
  const first = f.save(platform, at('07:00'), 2);
  const second = f.save(platform, null, 2, {scheduleAfter:[first.id], intervalMinutes:35});
  const third = f.save(platform, null, 1, {scheduleAfter:[first.id, second.id]});
  const history = emptyHistory();
  history.targets.push({batch:first.id, position:2, at:at('08:20') + '+08:00'});
  const data = f.preview(platform, at('06:30'), null, history);
  assert.equal(data.pastStart, true);
  assert.equal(data.proposedStart, at('07:00'));
  assert.deepEqual(data.existing.map(s => s.at), [at('07:00'),at('08:20'),at('08:55'),at('09:30'),at('09:50')]);
  assert.equal(data.existing[4].batchId, third.id);
  assert.equal(f.preview(platform, null, third.id, history).proposedStart, at('09:50'));
});

test('两个平台 GET 预览可查历史排期，校验输入且仅仅读取', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wb-schedule-preview-'));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const db = join(dir, 'test.sqlite');
  const f = fixture(t, db);
  const ids = {};
  for (const platform of ['baijiahao', 'toutiao']) {
    f.bind(platform, '隔离账号');
    ids[platform] = f.save(platform, at('09:00')).id;
  }
  const server = createWorkbenchServer({databasePath:db, now:() => now});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  for (const [platform, id] of Object.entries(ids)) {
    const address = 'http://127.0.0.1:' + server.address().port + '/api/' + platform + '/schedule-conflicts?';
    assert.equal((await (await fetch(address + 'firstAt=' + at('09:00'))).json()).matches[0].difference, 0);
    assert.equal((await (await fetch(address + 'batch=' + id)).json()).existing.length, 0);
    assert.equal((await fetch(address + 'firstAt=abc')).status, 400);
    assert.equal((await fetch(address + 'batch=invalid')).status, 400);
    assert.equal(f.store.queueRun(id), undefined);
  }
});
