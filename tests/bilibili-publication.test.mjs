import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { freezeBilibiliAccount, runBilibiliTask } from '../lib/bilibili-publication.mjs';
import { channelReceipts } from '../lib/resident-channel-admin-journal.mjs';
import { openStore } from '../lib/store.mjs';
import { createWorkbenchServer } from '../server.mjs';

function fixture(t) {
  const store = openStore(':memory:');
  t.after(()=>store.close());
  const draft=store.createDraft({title:'试单',body:'同一笔订单的完整正文'});
  const {jobs:[job]}=store.createJobs({draftId:draft.id,platformIds:['bilibili']});
  store.bindVerifiedAccount('bilibili',{accountId:'12345',accountName:'测试',checkedAt:new Date().toISOString()});
  return {store,job,draft,run:(mode,runEditor,extra)=>runBilibiliTask({store,taskId:job.id,mode,runEditor:async opts=>{
    const result=await runEditor(opts);
    return result && {taskId:job.id,platformId:'bilibili',...result};
  },...extra})};
}
const forbidden=()=>assert.fail('不应触发平台编辑器');

test('预演无平台写入，私有草稿与实际受理回执独立；归档后按原任务复用',async t=>{
  const {store,job,run,draft}=fixture(t);
  await assert.rejects(run('draft',async()=>({status:'verified_draft',id:'1',taskId:'other-task'})),/匹配/);
  await assert.rejects(run('draft',async()=>({status:'verified_draft',id:'1',platformId:'toutiao'})),/匹配/);
  const plan=await run('plan',forbidden,{scheduledAt:'2099-01-11T09:00'});
  assert.equal(plan.submitted,0);
  await assert.rejects(run('schedule',forbidden,{scheduledAt:'2026-02-31T09:00'}),/日期/);
  await run('draft',async ({article,binding})=>{
    assert.equal(article.body,draft.body);assert.equal(binding.accountId,'12345');
    return {status:'verified_draft',id:'private-1'};
  });
  assert.equal(store.job(job.id).status,'prepared');
  assert.deepEqual(channelReceipts(store.db,[]),[]);
  const result=await run('publish',async ({onBeforeSubmit})=>{
    await onBeforeSubmit();
    return {status:'submitted',remoteId:'414',url:'https://www.bilibili.com/opus/414',platformStatus:'审核中'};
  });
  assert.equal(result.status,'submitted');
  assert.equal(store.activeDraftIds().includes(draft.id),false);
  const receipt=channelReceipts(store.db,[])[0];
  assert.equal(receipt.receiptSource,'agent_submit');
  assert.equal(receipt.platformStatus,'审核中');
  assert.equal(receipt.url,'https://www.bilibili.com/opus/414');
  assert.equal(store.publicationLookup([receipt])(job).state,'published');
  assert.equal((await run('publish',forbidden)).reused,true);
  await assert.rejects(run('draft',forbidden),/已.*回执/);
});

test('同账号操作并发互斥，提交后的异常仅能以原方式核对；未点击前失败可以原任务重试',async t=>{
  const {store,run,job}=fixture(t);
  await assert.rejects(run('publish',async()=>{throw Error('封面未上传');}),/封面/);
  const {promise:entered,resolve:enter}=Promise.withResolvers();
  const {promise:resume,resolve:proceed}=Promise.withResolvers();
  const pending=run('publish',async ({onBeforeSubmit})=>{
    await onBeforeSubmit();enter();await resume;throw Error('网络中断');
  });
  await entered;
  await assert.rejects(run('publish',forbidden),/正在工作/);
  assert.throws(()=>store.deleteJob(job.id),/正在处理/);
  proceed();
  await assert.rejects(pending,/中断/);
  await assert.rejects(run('schedule',forbidden,{scheduledAt:'2099-11-28T09:05'}),/原方式/);
  const awaiting=channelReceipts(store.db,[]);
  assert.equal(awaiting[0].state,'awaiting_receipt');
  assert.throws(()=>store.deleteJob(job.id,null,awaiting),/等待投稿/);
  await assert.rejects(run('publish',async ({inspectOnly})=>{assert.equal(inspectOnly,true);return null;}),/尚未取得/);
  const found=await run('publish',async ({inspectOnly})=>{
    assert.equal(inspectOnly,true);
    return {status:'submitted',remoteId:'188',platformStatus:'审核中'};
  });
  assert.equal(found.remoteId,'188');
});

test('定时必须回读同一北京时间后才能登记，跨账号重试不会重复提交',async t=>{
  const {store,run}=fixture(t);const scheduledAt='2099-12-01T09:20';
  await assert.rejects(run('schedule',async ({onBeforeSubmit})=>{
    await onBeforeSubmit();
    return {status:'scheduled',id:'42',platformAt:'2099-12-01T09:21'};
  },{scheduledAt}),/匹配/);
  const verified=await run('schedule',async ({inspectOnly})=>{
    assert.equal(inspectOnly,true);
    return {status:'scheduled',id:'42',platformAt:scheduledAt};
  },{scheduledAt});
  assert.equal(verified.platformAt,scheduledAt);
  assert.equal(channelReceipts(store.db,[])[0].state,'scheduled');
  store.unbindAccount('bilibili');
  store.bindVerifiedAccount('bilibili',{accountId:'20200',accountName:'另一账号',checkedAt:new Date().toISOString()});
  await assert.rejects(run('schedule',forbidden,{scheduledAt}),/原账号/);
});

test('取得平台稿号后连接中断，恢复只认原作品和定时时刻',async t=>{
  const {run}=fixture(t);
  const scheduledAt='2099-11-28T18:40';
  await assert.rejects(run('schedule',async ({onBeforeSubmit,onPlatformReceipt})=>{
    await onBeforeSubmit({draftRemoteId:'456'});
    await onPlatformReceipt({remoteId:'987',platformAt:scheduledAt,platformStatus:'定时中'});
    throw Error('回读连接中断');
  },{scheduledAt}),/中断/);
  await assert.rejects(run('schedule',async ({inspectOnly,submissionRemoteId})=>{
    assert.equal(inspectOnly,true);
    assert.equal(submissionRemoteId,'987');
    return {status:'scheduled',remoteId:'988',platformAt:scheduledAt};
  },{scheduledAt}),/稿件号/);
  const receipt=await run('schedule',async ({submissionRemoteId})=>({
    status:'scheduled',remoteId:submissionRemoteId,platformAt:scheduledAt,
  }),{scheduledAt});
  assert.equal(receipt.remoteId,'987');
});

test('任务页投递使用 URL 对应的任务和单篇子 Agent',async t=>{
  const calls=[];
  const dataDir=await mkdtemp(join(tmpdir(),'bili-endpoints-'));
  const app=createWorkbenchServer({databasePath:join(dataDir,'workbench.sqlite'),bilibiliAgent:async (args,options)=>{
    calls.push(args);
    return runBilibiliTask({...args,dataDir:options.dataDir,runEditor:async ({taskId})=>({
      taskId,platformId:'bilibili',status:'verified_draft',id:'9087',
    })});
  }});
  app.listen(0,'127.0.0.1');await once(app,'listening');
  t.after(async()=>{await new Promise(resolve=>app.close(resolve));await rm(dataDir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+app.address().port+'/api/';
  const post=(p,body,method='POST',headers={})=>fetch(base+p,{method,headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  const d=await (await post('drafts',{title:'试单',body:'一次操作'})).json();
  const {jobs}=await (await post('jobs',{draftId:d.id,platformIds:['bilibili','toutiao']})).json();
  const run=(i,mode,extra={})=>post('jobs/'+jobs[i].id+'/bilibili-agent',{mode,...extra});
  assert.equal((await run(0,'plan')).status,409);
  // Same authenticated extension-origin format used by the binding route in production.
  const binding=await post('bindings/bilibili/verified',{accountName:'测试',accountId:'321',checkedAt:new Date().toISOString()},'PUT',
    {Origin:'chrome-extension://bklkgdbkhaiejfemgkakoogipjlpmhle'});
  assert.equal(binding.status,200);
  assert.equal((await run(0,'plan',{expectedAccount:'321-other'})).status,409);
  assert.equal((await run(0,'plan',{taskId:jobs[1].id,expectedAccount:'321'})).status,200);
  assert.equal((await run(1,'plan')).status,400);
  assert.equal((await run(0,'schedule')).status,400);
  assert.equal((await run(0,'draft')).status,200);
  const detail=await (await fetch(base+'jobs/'+jobs[0].id)).json();
  assert.equal(detail.draftReceipt.id,'9087');assert.ok(detail.draftReceipt.confirmedAt);
  assert.equal(detail.status,'prepared');assert.equal(detail.receipt,undefined);
  assert.deepEqual(calls.map(c=>[c.taskId,c.mode,c.expectedAccount]),[[jobs[0].id,'plan','321'],[jobs[0].id,'draft','321']]);
});


test('绑定在接单、子进程启动、最终提交前任一环节改变时停止',async t=>{
  const {store,run}=fixture(t);
  await assert.rejects(run('draft',forbidden,{expectedAccount:'54321'}),/委托显示的账号不同/);
  await assert.rejects(run('publish',async ({onBeforeSubmit})=>{
    store.unbindAccount('bilibili');
    store.bindVerifiedAccount('bilibili',{accountId:'64321',accountName:'变更账号',checkedAt:new Date().toISOString()});
    await onBeforeSubmit();
    assert.fail('账号在编辑期间切换时不得投稿');
  },{expectedAccount:'12345'}),/账号已变化/);
  assert.deepEqual(channelReceipts(store.db,[]),[]);
  const dataDir=await mkdtemp(join(tmpdir(),'bili-account-'));
  const disk=openStore(join(dataDir,'workbench.sqlite'));
  t.after(async()=>{disk.close();await rm(dataDir,{recursive:true,force:true});});
  disk.bindVerifiedAccount('bilibili',{accountName:'仅昵称',checkedAt:new Date().toISOString()});
  assert.equal(freezeBilibiliAccount({dataDir}),'仅昵称');
  disk.unbindAccount('bilibili');
  disk.bindVerifiedAccount('bilibili',{accountId:'45678',accountName:'仅昵称',checkedAt:new Date().toISOString()});
  assert.throws(()=>freezeBilibiliAccount({dataDir,expectedAccount:'仅昵称'}),/委托显示的账号不同/);
});
