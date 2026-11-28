import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openStore } from '../lib/store.mjs';
import { agentSubmissionReceipt, openProgress } from '../lib/publishing-progress.mjs';
import { createWorkbenchServer } from '../server.mjs';
import { pendingScheduleTime } from '../public/queue-execution.mjs';
import { assertPublishingChildEnabled } from '../lib/publishing-child-gate.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const account = 'isolated-test-account';
const minute = ms => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 16);
async function until(fn) {
  for (let i = 0; i < 100; i++) { if (await fn()) return; await delay(15); }
  assert.fail('timed out waiting for queue');
}

async function fixture(t, platform, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'workbench-queue-test-'));
  const db = join(dir, 'workbench.sqlite');
  const store = openStore(db);
  const size = options.residentSize ?? (platform === 'baijiahao' ? 15 : 10);
  const bytes = Buffer.from('isolated image fixture'), image = hash(bytes);
  const ids = Array.from({ length:size }, (_, i) => {
    const article = { title:'验收稿件 ' + (i + 1), body:'第 ' + (i + 1) + ' 篇正文。' };
    if (platform !== 'baijiahao') return store.createDraft(article).id;
    article.body += '\n\n![首图](/api/word-images/' + image + ')';
    return store.importWordDraft(hash(article.title), article, { images:[{hash:image, mime:'image/png',bytes}], imageCount:1, mediaVersion:2 }).draft.id;
  });
  function bind(id = account) {
    store.bindVerifiedAccount(platform, { accountId:id, accountName:'隔离验收账号', checkedAt:new Date().toISOString() });
  }
  if (!options.unbound) bind();
  const plan = store.createBatch(platform, {draftIds:ids, firstAt:options.firstAt || null, intervalMinutes:options.intervalMinutes}, options.residentSize && 'test-resident-batch').batch;
  let server, base;
  const launches = [];
  async function listen(launcher) {
    server = createWorkbenchServer({ databasePath: db, now: options.now, launchAgent: async args => {
      launches.push(args);
      if (launcher) await launcher(args);
    } });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    base = 'http://127.0.0.1:' + server.address().port + '/api/';
  }
  async function close() {
    if (server?.listening) await new Promise(r => server.close(r));
  }
  async function request(path = 'execution', data, headers) {
    return fetch(base + platform + '/batches/' + plan.id + '/' + path, {method:data ? 'POST' : 'GET',
      headers:{...(data ? {'Content-Type':'application/json'} : {}), ...headers}, body:data ? JSON.stringify(data) : undefined});
  }
  t.after(async () => { await close(); store.close(); rmSync(dir, {recursive:true,force:true}); });
  return {dir,store,plan,ids,bind,listen,close,request,launches, api:(path, options) => fetch(base + path, options),
    status:async () => (await request()).json(), command:(action, key = account) => request('execution',{action,account:key})};
}

for (const [platform,residentSize] of [['baijiahao'],['toutiao'],['baijiahao',1],['toutiao',3]]) test(platform + (residentSize ? ' 主 Agent '+residentSize+' 篇' : ' 手动满批') + ' 委托凭平台回执完成', async t => {
  const f = await fixture(t, platform, {residentSize, intervalMinutes:37});
  assert.equal(f.plan.intervalMinutes,residentSize ? 37 : 20);
  if (residentSize) {
    assert.equal(f.plan.source,'resident');
    assert.equal(f.plan.scheduleFrom,'platform-window');
    assert.equal(f.plan.slots.length,residentSize);
    const replay = f.store.createBatch(platform,{draftIds:f.ids,intervalMinutes:58},'test-resident-batch').batch;
    assert.equal(replay.id,f.plan.id);
    assert.equal(replay.intervalMinutes,37);
    assert.throws(()=>f.store.createBatch(platform,{draftIds:f.ids,source:'resident'}), /篇不同的稿件/);
  }
  const start = Date.now();
  let release;
  const gate = new Promise(r => { release = r; });
  await f.listen(async args => {
    await gate;
    const journal = openProgress(join(f.dir, platform + '-release.sqlite'));
    const identity = { session:'test', profile:'fixture', account:args.account };
    const step = (action, fields) => journal.apply(f.plan, { ...identity, action, ...fields }, start);
    try {
      step('authorize');
      for (const s of f.plan.slots) {
        if (s.position > 1) step('set-target',{position:s.position,minMinutes:60});
        const progress = step('reserve', {position:s.position});
        assert.ok(progress.ticket);
        step('confirm', {position:s.position, observedTitle:s.title, receiptState:s.position === 1 ? 'submitted' : 'scheduled',
          platformAt: s.position === 1 ? minute(start) : progress.slot.scheduledAt.slice(0,16)});
      }
    } finally { journal.close(); }
  });
  assert.equal((await f.status()).state, 'saved');
  assert.equal((await (await f.request('check')).json()).checked, f.ids.length);
  assert.equal(f.launches.length, 0);
  assert.equal((await f.request('execution', {action:'start',account}, {origin:'https://foreign.test'})).status, 403);
  assert.equal((await f.command('start','another-account')).status, 409);
  const responses = await Promise.all([f.command('start'),f.command('start')]);
  assert.ok(responses.every(r => r.ok));
  await until(() => f.launches.length > 0);
  assert.equal(f.launches.length, 1);
  assert.equal(f.launches[0].size,f.ids.length);
  const {token} = f.launches[0], headers = {Authorization:'Bearer ' + token};
  assert.equal((await f.request('grant', undefined, headers)).status, 204);
  assert.equal((await f.request('grant?task=' + f.ids[0], undefined, headers)).status, 409);
  assert.equal((await f.request('grant?task=' + f.plan.slots[0].taskId, undefined, headers)).status, 204);
  assert.equal((await f.request('grant')).status, 403);
  assert.equal((await f.status()).state, 'running');
  release();
  await until(async () => (await f.status()).state === 'completed');
  const summary = await f.status();
  assert.equal(summary.confirmed, f.ids.length);
  assert.equal(summary.scheduled, f.ids.length - 1);
  if (f.ids.length > 2) {
    const at = position => Date.parse(summary.receipts.find(r=>r.position===position).platformAt+'+08:00');
    assert.equal(at(3)-at(2),f.plan.intervalMinutes * 60_000);
  }
  assert.equal((await f.request('grant', undefined, headers)).status, 403);
  const filtered = await (await f.api('jobs?status=scheduled')).json();
  assert.equal(filtered.jobs.length, f.ids.length - 1);
  assert.equal(filtered.unfinished, 0);
  assert.equal((await (await f.api('queue/execution')).json()).batches[0].state,'completed');
  assert.equal((await f.command('start')).status, 200);
  assert.equal(f.launches.length, 1);
  await until(async()=> (await (await f.api('logs?source=agent&q='+encodeURIComponent('发布已提交')+'&ref='+f.plan.id)).json()).total===f.ids.length);
  const stages=await (await f.api('logs?source=agent&q='+encodeURIComponent('完成发布排期')+'&ref='+f.plan.id)).json();
  assert.equal(stages.rows[0].result,'success');
  assert.equal((await (await f.api('logs?source=agent&ref='+f.plan.id)).json()).total,f.ids.length+1);
});

for (const platform of ['baijiahao','toutiao']) test(platform+' 保存并委托只发一次请求，最终提交记已发布，普通保存只建排期',async t=>{
  const f=await fixture(t,platform);
  const now=Date.now();
  let run;
  const delegated=new Promise(resolve=>{run=resolve;});
  await f.listen(async({account})=>{
    await delegated;
    const j=openProgress(join(f.dir,platform+'-release.sqlite'));
    const identity={account,profile:'fixture',session:'isolated'};
    const execute=(action,fields={})=>j.apply(f.plan,{...identity,action,...fields},now);
    try {
      execute('authorize');
      for (const {position} of f.plan.slots.slice(0,2)) {
        if (position>1) execute('set-target',{position,minMinutes:60});
        const {slot,ticket}=execute('reserve',{position});
        j.consume(f.plan.id,{...identity,position,ticket,finalControl:true},false);
        execute('confirm',{position,...agentSubmissionReceipt(slot,now)});
      }
    } finally { j.close(); }
  });
  const post=body=>f.api(platform+'/batches',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  await post({draftIds:f.ids,firstAt:null});
  assert.equal(f.launches.length,0);
  const responses=await Promise.all([post({draftIds:f.ids,firstAt:null,delegateAccount:account}),post({draftIds:f.ids,firstAt:null,delegateAccount:account})]);
  run();
  for(const response of responses)assert.equal((await response.json()).batch.id,f.plan.id);
  await until(async()=>(await f.status()).confirmed===2);
  assert.equal(f.launches.length,1);
  for(const slot of f.plan.slots.slice(0,2)) {
    const job=await (await f.api('jobs/'+slot.taskId)).json();
    assert.equal(job.publication.state,'published');
    assert.equal(job.publication.receiptSource,'agent_submit');
  }
  assert.notEqual((await (await f.api('jobs/'+f.plan.slots[2].taskId)).json()).publication.state,'published');
});

test('未来批次可撤回，半途重启后 Agent 自动接续原委托', async t => {
  let time = Date.now();
  const firstAt = minute(time + 60 * 60_000);
  const f = await fixture(t,'toutiao',{ firstAt, now:()=>time });
  await f.listen();
  assert.equal((await (await f.command('start')).json()).state,'waiting');
  assert.equal((await (await f.command('cancel')).json()).state,'saved');
  assert.equal((await f.command('start')).status,200);
  await f.close();
  await f.listen();
  assert.equal((await f.status()).state,'waiting');
  assert.equal(f.launches.length,0);
  await f.close();
  time += 3_600_000;
  await f.listen(async args => {
    const journal = openProgress(join(f.dir,'toutiao-release.sqlite'));
    const fields = {account:args.account,session:'local',profile:'test'};
    journal.apply(f.plan,{...fields,action:'authorize'});
    journal.apply(f.plan,{...fields,action:'reserve',position:1});
    journal.close();
    await new Promise(r => args.signal.addEventListener('abort',r,{once:true}));
  });
  await until(async () => (await f.status()).receipts.length === 1);
  await f.close();
  await f.listen(() => { throw new Error('验收平台暂不可用'); });
  await until(async () => (await f.status()).state==='retrying');
  const result=await f.status();
  assert.equal(result.receipts[0].state,'awaiting_receipt');
  assert.equal(result.message,'验收平台暂不可用');
  assert.ok(result.due>time);
  assert.equal((await f.status()).confirmed,0);
  assert.equal(f.launches.length,2);
});

for (const deferred of [false, true]) test('重启接续排期，' + (deferred ? '待核对回执仍交给发布员' : '回执已齐直接结算'), async t => {
  const f = await fixture(t, 'toutiao', {residentSize:1});
  const identity = {account:hash(account), profile:'fixture', session:'interrupted'};
  f.store.startQueueRun({batch:f.plan.id, platform:'toutiao', account:identity.account, accountName:'隔离账号', due:0});
  assert.ok(f.store.transitionQueueRun(f.plan.id, 'waiting', 'running'));
  const journal = openProgress(join(f.dir, 'toutiao-release.sqlite'));
  try {
    const step = (action, fields) => journal.apply(f.plan, {...identity, action, ...fields});
    step('authorize');
    const {slot, ticket} = step('reserve', {position:1});
    journal.consume(f.plan.id, {...identity, position:1, ticket, finalControl:true}, false);
    if (deferred) step('defer-receipt', {position:1});
    else step('confirm', {position:1, ...agentSubmissionReceipt(slot)});
  } finally { journal.close(); }

  await f.listen();
  await until(() => f.store.queueRun(f.plan.id).state === (deferred ? 'attention' : 'completed'));
  assert.equal(f.launches.length, deferred ? 1 : 0);
  assert.equal((await f.status()).state, deferred ? 'awaiting_results' : 'completed');
});

test('核验账号、任务变更、重叠排期和空回执的处理', async t => {
  const f = await fixture(t,'toutiao',{unbound:true});
  await f.listen();
  assert.equal((await f.command('start')).status,409);
  f.bind();
  const other = f.store.createBatch('toutiao',{ draftIds:f.ids.toReversed(), firstAt:minute(Date.now()+8_000_000) }).batch;
  const endpoint = (await f.request()).url.replace(f.plan.id, other.id);
  await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'start',account})});
  assert.equal((await f.command('start')).status,409);
  await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'cancel'})});
  await f.command('start');
  await until(async () => (await f.status()).state === 'attention');
  assert.equal((await f.status()).confirmed,0);
  f.bind('changed-account');
  assert.equal((await f.command('resume','changed-account')).status,409);
  f.store.deleteJob(f.plan.slots[0].taskId);
  assert.equal((await f.request('check')).status,409);
});

test('后台收到回执自动移出原稿，保留多渠道未完稿、新版、队列图片和排期，重启可接续', async t => {
  const f = await fixture(t,'baijiahao');
  const [multi, scheduled, revised, awaiting, manual] = f.ids;
  const otherTask = f.store.createJobs({draftId:multi,platformIds:['zhihu']}).jobs[0];
  const unscheduled = f.store.createDraft({title:'未安排原稿',body:'正文'}).id;
  const saved = f.store.draft(scheduled);
  const original = f.store.jobForPacket(f.plan.slots[1].taskId).snapshot;
  const amended = f.store.updateDraft(revised,{...f.store.draft(revised),summary:'排期后保存的新版'});
  await f.listen();
  await delay(75); // Let the initial queue check finish before the external Agent creates its journal.
  const ledger=openProgress(join(f.dir,'baijiahao-release.sqlite'));
  t.after(()=>ledger.close());
  const now=Date.now();
  const identity={session:'isolated-receipts',profile:'fixture',account:hash(account)};
  const step=(action,values={})=>ledger.apply(f.plan,{...identity,action,...values},now);
  step('authorize');
  function reserve(position) {
    if (position>1) step('set-target',{position,minMinutes:60});
    return step('reserve',{position});
  }
  function confirm(position,slot) {
    step('confirm',{position,observedTitle:slot.title,receiptState:position===1?'submitted':'scheduled',
      platformAt:position===1?minute(now):slot.scheduledAt.slice(0,16)});
  }
  for (const position of [1,2,3]) confirm(position,reserve(position).slot);
  const pending=reserve(4).slot;
  ledger.markManuallyPublished({batch:f.plan.id,task:f.plan.slots[4].taskId,position:5,account:identity.account,platformAt:minute(now)});
  // No browser or API reads trigger retirement. Observe the database through a separate connection.
  for (let i=0;i<80 && f.store.activeDraftIds().includes(scheduled);i++) await delay(100);
  assert.ok(!f.store.activeDraftIds().includes(scheduled));
  assert.ok(!f.store.activeDraftIds().includes(manual));
  assert.equal(f.store.draft(unscheduled).id,unscheduled);
  assert.equal(f.store.draft(multi).id,multi);
  assert.equal(f.store.draft(awaiting).id,awaiting);
  assert.deepEqual(f.store.draft(revised),amended);

  const taskId=f.plan.slots[1].taskId;
  assert.deepEqual((await (await f.api('jobs/'+taskId)).json()).snapshot,original);
  assert.deepEqual((await (await f.api('jobs/'+taskId+'/packet')).json()).article,original);
  const imageKey=original.body.match(/word-images\/([a-f0-9]{64})/)[1];
  assert.equal(hash(Buffer.from(await (await f.api('word-images/'+imageKey)).arrayBuffer())),imageKey);
  assert.equal((await f.status()).receipts.find(r=>r.task===taskId).state,'scheduled');
  assert.deepEqual(f.store.batch('baijiahao',f.plan.id).slots,f.plan.slots);

  const res=await f.api('jobs/'+otherTask.id,{method:'PATCH',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({status:'published',url:'https://example.org/articles/verified'})});
  assert.equal(res.status,200);
  assert.ok(!f.store.activeDraftIds().includes(multi));
  // Saving an actual edit from a still-open form creates a live version without changing the published snapshot.
  assert.throws(()=>f.store.updateDraft(scheduled,saved),/找不到/);
  assert.equal(f.store.updateDraft(scheduled,{...saved,body:'编辑中的新版'}).body,'编辑中的新版');
  assert.deepEqual(f.store.jobForPacket(taskId).snapshot,original);
  f.store.deleteDraft(scheduled);
  assert.throws(()=>f.store.updateDraft(scheduled,{...saved,body:'已主动删除'}),/找不到/);

  await f.close();
  confirm(4,pending);
  await f.listen();
  assert.ok(!f.store.activeDraftIds().includes(awaiting));
  assert.ok(f.store.activeDraftIds().includes(revised));
  assert.equal(f.launches.length,0);
});

for (const platform of ['toutiao','baijiahao']) test(platform+' 发布员暂停跨重启保留委托，恢复后自动启动一次',async t=>{
  const f=await fixture(t,platform,{residentSize:1});
  await f.listen();
  const id=platform+'-release';
  f.store.db.prepare("INSERT INTO resident_child_controls VALUES(?,1,'暂停',1,0)").run(id);
  assert.throws(()=>assertPublishingChildEnabled(id,f.dir),/暂停/);
  const before=await (await f.command('start')).json();
  assert.equal(before.agentPaused,true);
  assert.equal(before.state,'waiting');
  await delay(50);
  assert.equal(f.launches.length,0);
  await f.close();
  await f.listen(async args=>{
    const journal=openProgress(join(f.dir,platform+'-release.sqlite'));
    const identity={account:args.account,profile:'isolated',session:'test'};
    try{
      journal.apply(f.plan,{...identity,action:'authorize'});
      journal.apply(f.plan,{...identity,action:'reserve',position:1});
      f.store.db.prepare('UPDATE resident_child_controls SET paused=1 WHERE agent_id=?').run(id);
      journal.apply(f.plan,{...identity,action:'confirm',position:1,...agentSubmissionReceipt(f.plan.slots[0])});
    }finally{journal.close();}
  });
  await delay(30);
  assert.equal((await f.status()).agentPaused,true);
  assert.equal(f.launches.length,0);
  f.store.db.prepare('UPDATE resident_child_controls SET paused=0 WHERE agent_id=?').run(id);
  for(let attempt=0;attempt<45&&f.launches.length===0;attempt++)await delay(100);
  await until(async()=>(await f.status()).state==='completed');
  assert.equal(f.launches.length,1);
  assert.equal((await f.status()).confirmed,1);
});

test('普通批次与续批首个定时位置显示实际安排',()=>{
  const slots=[{position:1,action:'immediate'},{position:2,action:'scheduled'}],plan={slots,intervalMinutes:35};
  assert.equal(pendingScheduleTime(plan,slots[1]),'平台允许的首个定时时段');
  slots[0].action='scheduled';
  assert.equal(pendingScheduleTime(plan,slots[0]),'按上一批的发布时间接续定时');
  assert.equal(pendingScheduleTime(plan,slots[1]),'上一条定时后约 35 分钟');
});
