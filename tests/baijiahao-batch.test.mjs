import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../lib/store.mjs';
import { batchPreview } from '../lib/baijiahao-plan.mjs';
import { openProgress } from '../skills/xyy-publish-baijiahao/scripts/release-progress.mjs';

function fixtures(t, size = 15) {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const drafts = Array.from({ length: size }, (_, i) =>
    store.createDraft({ title: '本地演练 ' + (i + 1), body: '隔离库正文 ' + (i + 1) })
  );
  return { store, drafts, ids: drafts.map(d => d.id) };
}

test('百家号首篇独立即时提交，十四个定时的预览从平台窗口起算', () => {
  const p = batchPreview('2026-12-31T23:50');
  assert.equal(p.mode, 'preview');
  assert.equal(p.submitted, 0);
  assert.equal(p.slots.length, 15);
  assert.deepEqual(
    p.slots.map(s => s.action),
    ['immediate', ...Array(14).fill('scheduled')]
  );
  assert.equal(p.slots[0].scheduledAt, null);
  assert.equal(p.scheduleFrom, 'platform-window');
  assert.ok(p.slots.every(s=>s.scheduledAt===null));
  assert.equal(p.slots[1].offsetMinutes,0);
  assert.equal(p.slots.at(-1).offsetMinutes,260);
  for (const s of p.slots.slice(2)) assert.equal(s.offsetMinutes, (s.position-2)*20);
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
    assert.throws(() => store.createBaijiahaoBatch({ draftIds: bad }));
    assert.equal(store.workspace().jobs.length, 0);
  }
  assert.throws(() => store.createBaijiahaoBatch({ draftIds: ids, firstAt: '2026-02-30T10:00' }));
  assert.equal(store.workspace().jobs.length, 0);
  const single = store.createJobs({ draftId: ids[7], platformIds: ['baijiahao'] }).jobs[0];
  store.updateJob(single.id, { status: 'prepared', note: '已有草稿' });
  const reversed = ids.toReversed();
  const input = { draftIds: reversed, firstAt: '2026-11-23T09:00' };
  const { batch, created } = store.createBaijiahaoBatch(input);
  assert.ok(created);
  assert.deepEqual(
    batch.slots.map(s => s.draftId),
    reversed
  );
  assert.equal(batch.slots[7].taskId, single.id);
  assert.deepEqual(store.createBaijiahaoBatch(input), { batch, created: false });
  assert.equal(store.workspace().jobs.find(j => j.id === single.id).status, 'prepared');
  assert.equal(store.workspace().jobs.length, 15);
  assert.equal(store.workspace().baijiahaoBatches.length, 1);
  store.updateDraft(ids[0], { ...drafts[0], title: '修改后的标题' });
  store.deleteDraft(ids[2]);
  assert.deepEqual(store.baijiahaoBatch(batch.id), batch);
  assert.equal(store.jobForPacket(batch.slots[14].taskId).snapshot.title, drafts[0].title);
});

for (const [channel, size] of [['baijiahao', 15], ['toutiao', 10]]) test(`${channel} 首篇受理后确认 ${size - 1} 条定时回执，第 ${size} 篇结束`, t => {
  const { store, ids } = fixtures(t, size);
  const { batch } = store.createBatch(channel, { draftIds: ids, firstAt: '2026-11-22T09:00' });
  const ledger = openProgress(':memory:');
  t.after(() => ledger.close());
  const identity = { session: 'mock-session', account: 'mock-account', profile: 'mock-profile' };
  const now = Date.parse('2026-11-23T10:01:00+08:00');
  const step = (action, fields = {}, time = now) => ledger.apply(batch, { ...identity, action, ...fields }, time);
  assert.throws(() => step('reserve', { position: 1 }));
  assert.equal(step('authorize').position, 1);
  assert.throws(() => step('reserve', { position: 2 }));
  for (let i = 0; i < size; i++) {
    const position = i + 1;
    const expected = batch.slots[i];
    if (i > 0) {
      const target = step('set-target',{position,minMinutes:60}).slot.scheduledAt;
      assert.equal(step('set-target',{position,minMinutes:60}).slot.scheduledAt, target);
    }
    const r = step('reserve', { position });
    assert.ok(r.maySubmit && r.ticket);
    assert.equal(step('reserve', { position }).maySubmit, false);
    assert.equal(step('status').requiresReconciliation, true);
    const consume = (ticket, dialog) => ledger.consume(batch.id, { ...identity, position, ticket }, dialog);
    const dialog = consume(r.ticket, false);
    assert.throws(() => consume(r.ticket, false));
    consume(dialog, true);
    assert.throws(() => consume(dialog, true));
    const platformAt = i === 0 ? '2026-11-23T10:00' : r.slot.scheduledAt.slice(0, 16);
    const receipt = {
      position,
      observedTitle: expected.title,
      receiptState: i === 0 ? 'submitted' : 'scheduled',
      platformAt,
    };
    assert.throws(() => step('confirm', { ...receipt, observedTitle: '别的稿件' }));
    if (i === 1) {
      assert.equal(platformAt, '2026-11-23T11:02');
      assert.throws(() => step('confirm', { ...receipt, receiptState: 'published' }));
      assert.throws(() => step('confirm', { ...receipt, platformAt: '2026-11-23T10:21' }));
    }
    step('confirm', receipt);
    if (i === 0) assert.throws(() => step('reserve', { position: 2 }, Date.parse('2026-11-23T10:21:00+08:00')));
  }
  const done = step('status');
  assert.equal(done.confirmedCount, size);
  assert.equal(done.scheduledCount, size - 1);
  assert.equal(done.slot, null);
  assert.throws(() => step('reserve', { position: size + 1 }));
});

test('百家号按定时窗口选首个时段，长时间中断只顺延未提交的稿件', t => {
  const { store, ids } = fixtures(t);
  const { batch } = store.createBatch('baijiahao', {draftIds:ids});
  const journal = openProgress(':memory:');
  t.after(()=>journal.close());
  const identity = {session:'same-run',account:'bound-account',profile:'bound-chrome'};
  let now = Date.parse('2026-12-31T23:40:15+08:00');
  const apply = (action, fields={}) => journal.apply(batch,{...identity,action,...fields},now);
  apply('authorize');
  assert.equal(journal.boundProfile(batch.id,identity.account),identity.profile);
  assert.equal(journal.boundProfile(batch.id,'another-account'),null);
  apply('reserve',{position:1});
  apply('confirm',{position:1,observedTitle:batch.slots[0].title,receiptState:'submitted',platformAt:'2026-12-31T23:40'});
  assert.equal(apply('status').slot.scheduledAt,null);
  const pick = position => apply('set-target',{position,minMinutes:60}).slot.scheduledAt;
  assert.equal(pick(2),'2027-01-01T00:42+08:00');
  apply('reserve',{position:2});
  assert.throws(()=>pick(2));
  apply('confirm',{position:2,observedTitle:batch.slots[1].title,receiptState:'scheduled',platformAt:'2027-01-01T00:42'});
  assert.equal(pick(3),'2027-01-01T01:02+08:00');
  now = Date.parse('2027-01-01T01:30:15+08:00');
  assert.equal(pick(3),'2027-01-01T02:32+08:00');
  assert.equal(apply('status').scheduledCount,1);
});

test('已点击但遗漏回执时接着处理其余稿件，延迟到达的本篇回执只计一次',t=>{
  const {store,ids}=fixtures(t);
  const {batch}=store.createBatch('baijiahao',{draftIds:ids});
  const journal=openProgress(':memory:');t.after(()=>journal.close());
  const identity={account:'a',session:'s',profile:'p'};
  const now=Date.parse('2030-01-01T10:00:00+08:00');
  const step=(action,fields={})=>journal.apply(batch,{...identity,action,...fields},now);
  step('authorize');step('reserve',{position:1});
  step('confirm',{position:1,observedTitle:batch.slots[0].title,receiptState:'published',platformAt:'2030-01-01T10:00'});
  step('set-target',{position:2,minMinutes:60});
  const unsent=step('reserve',{position:2});
  assert.throws(()=>step('defer-receipt',{position:2}));
  step('retry-unsent',{position:2});
  const attempt=step('reserve',{position:2});
  assert.notEqual(attempt.ticket,unsent.ticket);
  journal.consume(batch.id,{...identity,position:2,ticket:attempt.ticket,finalControl:true},false);
  assert.throws(()=>step('retry-unsent',{position:2}));
  const next=step('defer-receipt',{position:2});
  assert.equal(next.position,3);assert.equal(next.confirmedCount,1);assert.equal(next.pendingResults,1);
  assert.equal(Date.parse(step('set-target',{position:3,minMinutes:60}).slot.scheduledAt)-Date.parse(attempt.slot.scheduledAt),1200000);
  const [pending]=journal.pendingTasks(batch.id);
  const ack={...pending,observedTitle:attempt.slot.title,receiptState:'scheduled',platformAt:attempt.slot.scheduledAt.slice(0,16)};
  assert.equal(step('record-returned',{returned:[{...ack,reservedAt:'旧提交'}]}).confirmedCount,1);
  assert.throws(()=>step('record-returned',{returned:[{...ack,observedTitle:'旧文章'}]}));
  for(let i=0;i<2;i++) {
    const saved=step('record-returned',{returned:[ack]});
    assert.equal(saved.position,3);assert.equal(saved.confirmedCount,2);assert.equal(saved.pendingResults,0);
  }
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

for(const platform of ['baijiahao','toutiao'])test(platform+' 同一委托过审分批仅首批直发，续批从最近受理时刻和平台窗口续排',t=>{
  const {store,ids}=fixtures(t,6),journal=openProgress(':memory:');
  t.after(()=>journal.close());
  const identity={session:'isolated',account:'isolated-account',profile:'isolated-profile'};
  const minute=60_000;
  let now=Date.parse('2026-11-25T23:10:00+08:00');
  function plan(key,drafts,scheduleAfter=[]){
    return store.createBatch(platform,{draftIds:drafts,intervalMinutes:20,scheduleAfter},'batch:'+key).batch;
  }
  function apply(batch,action,fields={}){
    return journal.apply(batch,{action,...identity,...fields},now);
  }
  function submit(batch,expectedClock){
    const slot=apply(batch,'status').slot;
    const receipt=slot.action==='scheduled'?'scheduled':'submitted';
    const fields={position:slot.position};
    if(receipt==='scheduled'){
      const target=apply(batch,'set-target',{...fields,minMinutes:60}).slot.scheduledAt;
      assert.equal(target,expectedClock+'+08:00');
    }
    apply(batch,'reserve',fields);
    if(receipt==='scheduled')assert.throws(()=>apply(batch,'confirm',{...fields,observedTitle:slot.title,platformAt:expectedClock,receiptState:'published'}));
    return apply(batch,'confirm',{...fields,observedTitle:slot.title,platformAt:expectedClock,receiptState:receipt});
  }
  const first=plan('first',ids.slice(0,2));apply(first,'authorize');
  submit(first,'2026-11-25T23:10');submit(first,'2026-11-26T00:11');
  const later=plan('repair',ids.slice(2,4),[first.id]);
  assert.ok(later.slots.every(s=>s.action==='scheduled'));
  apply(later,'authorize');
  submit(later,'2026-11-26T00:31');
  assert.equal(submit(later,'2026-11-26T00:51').scheduledCount,2);
  const unrelated=plan('other',[ids[4]]);
  assert.equal(apply(unrelated,'authorize').slot.action,'immediate');
  const tomorrow=plan('next-day',[ids[5]],[first.id,later.id]);
  now+=24*60*minute;
  apply(tomorrow,'authorize');
  assert.equal(submit(tomorrow,'2026-11-27T00:11').scheduledCount,1);
});
