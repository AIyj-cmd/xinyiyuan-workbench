import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { openStore } from '../lib/store.mjs';
import { publicationStatus } from '../lib/publication-status.mjs';
import { boardChartData } from '../public/board-charts.mjs';
import { jobsByDraft, publicationCounts } from '../public/publication.mjs';
import { editorReceipt, receiptFromTab } from '../lib/editor-receipt.mjs';
import { executeBatch } from '../lib/publishing-batch-agent.mjs';

test('稿件跨渠道及多个版本时，稿件库、队列筛选和工作台采用同一份回执', t=>{
  const store=openStore(':memory:');
  t.after(()=>store.close());
  const drafts=Array.from({length:10},(_,i)=>store.createDraft({title:'示例稿件 '+i,body:'段落'}));
  const {batch}=store.createBatch('toutiao',{draftIds:drafts.map(d=>d.id),firstAt:null});
  const first=batch.slots[0].taskId,second=batch.slots[1].taskId;
  store.createJobs({draftId:drafts[0].id,platformIds:['baijiahao']});
  store.updateDraft(drafts[0].id,{title:'修订稿件',body:'新版本'});
  store.createJobs({draftId:drafts[0].id,platformIds:['toutiao']});
  const receipts=[{task:first,state:'submitted',platformAt:'2026-10-01T10:00'},
    {task:second,state:'scheduled',platformAt:'2026-10-01T10:40'}];
  const jobs=store.workspace(receipts).jobs;
  assert.deepEqual(jobs,store.publicationJobs(receipts));
  const groups=jobsByDraft(jobs);
  assert.deepEqual(groups.get(drafts[0].id).map(j=>j.publication.state).sort(),['pending','pending','published']);
  const counts=publicationCounts(jobs);
  assert.equal(counts.planned,8);
  assert.equal(counts.published,2);
  assert.equal('scheduled' in counts,false);
  for (const state of ['planned','published','pending']) {
    const queue=store.jobs({status:state,receipts});
    assert.deepEqual(queue.jobs.map(j=>j.id),jobs.filter(j=>j.publication.state===state).map(j=>j.id));
  }
  assert.equal(store.job(first).status,'pending');
});

test('手动发布按篇数和实际日期与 Agent 回执汇总，昨日、七天、三十天、累计各自归属',t=>{
  const now = new Date('2026-11-22T16:05:00Z');
  t.mock.timers.enable({apis:['Date'],now});
  const store = openStore(':memory:');
  t.after(()=>store.close());
  const channel = 'toutiao';
  const manual = (day,quantity,status='published') => store.createManualJob({platformId:channel,day,quantity,status}).job;
  manual('2026-11-23',5);
  manual('2026-11-17',3);
  manual('2026-11-10',9);
  manual('2026-10-10',4);
  manual('2026-11-23',7,'pending');
  const draft = store.createDraft({title:'平台定时稿',body:'正文'});
  const [agent] = store.createJobs({draftId:draft.id,platformIds:[channel]}).jobs;
  const receipts = [{task:agent.id, state:'scheduled', confirmedAt:now.toISOString(),platformAt:'2026-11-26T18:00'}];
  const jobs = store.workspace(receipts).jobs;
  const counts = publicationCounts(jobs);
  assert.equal(counts.published,22);
  assert.equal(counts.pending,7);
  assert.equal(jobsByDraft(jobs).size,1);
  const {days,channels,monthTotal} = boardChartData(jobs,[{id:channel}],now);
  assert.equal(days.length,7);
  assert.equal(days[0].key,'2026-11-17');
  assert.equal(days.at(-1).key,'2026-11-23');
  assert.equal(days.at(-1).total,6);
  assert.equal(days.at(-2).total,0);
  assert.equal(days.reduce((sum,d)=>sum+d.total,0),9);
  assert.equal(monthTotal,18);
  const trend = channels.get(channel);
  assert.deepEqual(trend.daily,[3,0,0,0,0,0,6]);
  assert.equal(trend.today,6);
  assert.equal(trend.week,9);
  assert.equal(trend.cumulative[0],4);
  assert.equal(trend.cumulative.at(-1),22);
  assert.equal(store.jobs({receipts,view:'history'}).matched,5);
  assert.deepEqual(store.jobs({receipts,view:'work'}).today.byPlatform,{toutiao:6});
});

test('大屏以全部渠道的当日队列统计篇数，发布列表包含每条成功记录并按时间倒序', () => {
  const day = '2026-11-24';
  const completed = Array.from({ length: 6 }, (_, i) => ({
    id: 'done-' + i, draftId: null, platformId: i % 2 ? 'baijiahao' : 'toutiao',
    publication: { state: 'published', at: day + 'T10:0' + i + ':00+08:00' },
  }));
  const jobs = [...completed,
    { id: 'manual', platformId: 'baijiahao', kind: 'manual', quantity: 4, day,
      publication: { state: 'published', recordedDay: day, updatedAt: day + 'T11:00:00+08:00' } },
    { id: 'wait', platformId: 'wechat', kind: 'manual', quantity: 3, day, status: 'pending' },
    { id: 'later', platformId: 'wechat', publication: { state: 'planned', plannedDay: '2026-11-25' } },
    { id: 'withdrawn', platformId: 'sohu', publication: { state: 'withdrawn', updatedAt: day + 'T12:00:00+08:00' } },
    { id: 'yesterday', platformId: 'sohu', publication: { state: 'published', at: '2026-11-23T23:59:00+08:00' } },
  ];
  const data = boardChartData(jobs, ['toutiao','baijiahao','wechat','sohu'].map(id => ({ id })), new Date(day + 'T12:00:00+08:00'));
  assert.equal(data.arrangedChannels, 3);
  assert.equal(data.pendingArticles, 3);
  assert.equal(data.todayCounts.published, 10);
  assert.deepEqual(data.publishedJobs.map(job => job.id), ['manual','done-5','done-4','done-3','done-2','done-1','done-0']);
});

test('首页按队列日期换日，补登、定时回执、历史待办和未来排期分别归属各日',t=>{
  const yesterday = '2026-11-23', today = '2026-11-24', tomorrow = '2026-11-25';
  const beforeMidnight = new Date(yesterday+'T23:59:00+08:00');
  const afterMidnight = new Date(today+'T00:05:00+08:00');
  t.mock.timers.enable({apis:['Date'], now:beforeMidnight});
  const store = openStore(':memory:');
  t.after(()=>store.close());
  const manual = (day,quantity,status,platformId='toutiao') => store.createManualJob({platformId,day,quantity,status}).job;
  manual(yesterday,15,'published','baijiahao');
  const overdue = manual(yesterday,3,'pending');
  const todayTask = manual(today,2,'pending');
  const drafts = Array.from({length:10},(_,i)=>store.createDraft({title:'跨日排期 '+i,body:'正文'}));
  const {batch} = store.createBatch('toutiao',{draftIds:drafts.map(d=>d.id),firstAt:tomorrow+'T09:00'});
  const [one,two,undated] = batch.slots;
  const receipts = [
    {task:one.taskId,state:'scheduled',confirmedAt:beforeMidnight.toISOString(),platformAt:tomorrow+'T10:00'},
    {task:two.taskId,state:'submitted',platformAt:today+'T00:01'},
    {task:undated.taskId,state:'scheduled',platformAt:tomorrow+'T10:20'},
  ];
  const board = now => boardChartData(store.publicationJobs(receipts),store.platforms(),now);
  assert.equal(board(beforeMidnight).days.at(-1).total,16);
  t.mock.timers.setTime(afterMidnight.getTime());
  manual(yesterday,4,'published','baijiahao');
  const actual = manual(today,5,'published');
  const data = board(afterMidnight);
  assert.equal(data.day,today);
  assert.equal(data.latestPublished.key,today);
  assert.deepEqual(new Set(data.todayJobs.map(j=>j.id)),new Set([two.taskId,actual.id,todayTask.id]));
  assert.deepEqual(data.channels.get('baijiahao').daily.slice(-2),[19,0]);
  assert.deepEqual(data.channels.get('toutiao').daily.slice(-2),[1,6]);
  assert.equal(data.days.at(-2).total,20);
  const counts = publicationCounts(data.todayJobs);
  const queue = filters=>store.jobs({receipts,...filters});
  assert.equal(counts.published,6);
  assert.equal(counts.published,queue({view:'history',status:'published',day:today}).matchedArticles);
  assert.deepEqual(queue({view:'work'}).today,{day:today,byPlatform:{toutiao:6}});
  assert.equal(counts.pending,2);
  assert.equal(counts.pending,queue({view:'work',day:today}).matchedArticles);
  assert.deepEqual(queue({view:'work',day:yesterday}).jobs.map(j=>j.id),[overdue.id]);
  const next = board(new Date(tomorrow+'T00:01:00+08:00'));
  assert.equal(next.channels.get('toutiao').today,0);
  assert.equal(next.publishedJobs.length,0);
  assert.equal(next.latestPublished,next.days.at(-2));
  assert.equal(next.latestPublished.total,6);
  assert.equal(next.latestPublished.counts.get('toutiao'),6);
  const followingWeek = board(new Date('2026-12-01T00:00:00+08:00'));
  assert.equal(followingWeek.days[0].key,tomorrow);
  assert.equal(followingWeek.latestPublished,undefined);
  assert.equal(followingWeek.days.every(d=>d.total===0),true);
  assert.equal(followingWeek.monthTotal,26);
  assert.equal(board(new Date('2027-01-01T00:00:00+08:00')).latestPublished,undefined);
  assert.equal(publicationCounts(next.todayJobs).planned,7);
  assert.deepEqual(new Set(queue({view:'work',day:tomorrow}).jobs.map(j=>j.id)),new Set(next.todayJobs.map(j=>j.id)));
});

test('平台接受定时即记已发布，跨日按确认日统计，原目标时刻和历史回执保留',()=>{
  const base={status:'pending',platformId:'toutiao',createdAt:'2025-01-01T00:00:00Z'};
  const job=receipt=>({...base,publication:publicationStatus(base,receipt)});
  const scheduled={state:'scheduled',platformAt:'2026-12-02T12:00',confirmedAt:'2026-11-22T16:01:00Z'};
  const legacy={state:'scheduled',platformAt:'2026-11-30T12:20',reservedAt:'2026-11-22T16:02:00Z',
    observation:{state:'scheduled',observedAt:'2026-11-22T16:12:00Z'}};
  const rows=[job(scheduled),job(legacy),
    job({state:'submitted',platformAt:'2026-11-22T23:59',observation:{state:'published',observedAt:'2026-11-22T16:05:00Z'}}),
    job({state:'manual',platformAt:'2026-11-23T00:03'}),job({state:'awaiting_receipt'}),
    job({state:'scheduled',platformAt:'2026-12-01T09:00'}),
    {...base,publication:publicationStatus({...base,status:'published',url:'https://example.org/a',publishedAt:null})},
  ];
  const {days}=boardChartData(rows,[{id:'toutiao'}],new Date('2026-11-22T16:20:00Z'));
  assert.deepEqual(days.slice(-2).map(day=>[day.key,day.total]),[['2026-11-22',1],['2026-11-23',3]]);
  assert.equal(publicationCounts(rows).published,6);
  assert.equal(rows[0].publication.state,'published');
  assert.equal(rows[0].publication.at,scheduled.confirmedAt);
  assert.equal(rows[1].publication.at,null);
  assert.equal(rows[1].publication.recordedDay,'2026-11-23');
  assert.equal(rows[5].publication.recordedDay,undefined);
  assert.equal(rows[3].publication.manual,true);
  assert.equal(publicationStatus({...base,status:'published',url:''}).state,'awaiting_receipt');
  assert.equal(publicationStatus(base,{state:'manual',platformAt:'2026-11-23T09:00',
    observation:{state:'withdrawn',observedAt:'2026-11-23T09:40:00Z',platformAt:null}}).state,'withdrawn');
});

test('同一发布页的成功提示只记当前篇，排除旧提示、草稿和上传提示',async ()=>{
  const values=new Map(), env={texts:['发布成功']};
  const origin='https://mp.toutiao.com';
  const sandbox={location:{origin},window:{},performance:{timeOrigin:100},document:{body:{},
    querySelectorAll:()=>env.texts.map(innerText=>({innerText,checkVisibility:()=>true,closest:()=>null}))},
    sessionStorage:{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)},
    MutationObserver:class {constructor(cb){env.changed=cb;} observe(){} disconnect(){}}};
  const receipt=runInNewContext('('+editorReceipt.toString()+')',sandbox);
  const reservedAt='2026-11-23T07:00:00Z';
  const invoke=(op,id='id',scheduledAt=null)=>receipt(op,origin,id,'本篇',reservedAt,scheduledAt);
  invoke('arm');
  assert.equal(invoke('read'),null);
  env.texts=['图片上传成功','草稿保存成功','发布完成后可查看作品','发布未完成','是否确认发布'];env.changed();
  assert.equal(invoke('read'),null);
  env.texts=['提交成功，正在审核'];env.changed();
  assert.equal(invoke('read').receiptState,'submitted');
  assert.equal(invoke('read','另一个任务'),null);
  const at='2026-11-23T17:24+08:00';
  invoke('arm','next',at);
  env.texts=['定时发布完成'];env.changed();
  assert.equal(invoke('read','next',at).receiptState,'scheduled');
  assert.equal(invoke('read','next',at).platformAt,'2026-11-23T17:24');
  let reads=0;
  const page={getActivePage:()=> '提交的标签页',evaluate:async fn=>{
    assert.equal(fn,editorReceipt);reads++;return invoke('read','next',at);
  }};
  const result=await receiptFromTab(page,origin,{slot:{taskId:'next',title:'本篇',scheduledAt:at},reservedAt},()=>assert.fail());
  assert.equal(result.receiptState,'scheduled');
  assert.equal(reads,1);
  env.texts=['发布完成'];invoke('arm','third');
  assert.equal(invoke('read','third'),null);
  env.texts=[];env.changed();
  env.texts=['发布完成'];env.changed();
  assert.equal(invoke('read','third').receiptState,'published');
  invoke('arm','fourth',at);
  env.texts=['文章发布完成！'];env.changed();
  assert.equal(invoke('read','fourth',at).receiptState,'scheduled');
  assert.equal(invoke('read','third').receiptState,'published');
  invoke('arm','fifth',at);
  sandbox.window.__xyyFinalSubmit('另一篇');
  assert.equal(invoke('read','fifth',at),null);
  sandbox.window.__xyyFinalSubmit('本篇');
  assert.equal(invoke('read','fifth',at).receiptSource,'agent_submit');
  const missing={getActivePage:()=>true,evaluate:async()=>null,goto:()=>assert.fail('不可打开页面')};
  assert.equal(await receiptFromTab(missing,origin,{slot:{taskId:'old'},reservedAt},()=>assert.fail('不可翻作品')),null);
});

for (const name of ['百家号','头条号']) test(name+' 提交当场收到回执，直接结束且无需再次读取页面',async()=>{
  const done={slot:null,confirmedCount:1,scheduledCount:0};
  const actions=[];
  const result=await executeBatch({}, async({action})=>{
    actions.push(action);
    if(action==='authorize')return {slot:{position:1,action:'immediate',title:'一篇'}};
    if(action==='prepare-editor')return {page:'editor'};
    if(action==='ready')return true;
    if(action==='reserve')return {maySubmit:true,ticket:'one'};
    if(action==='submit')return {progress:done};
    assert.fail(action);
  },name);
  assert.equal(result.confirmed,1);
  assert.deepEqual(actions,['authorize','prepare-editor','ready','reserve','submit']);
});

test('Agent 收到并保存成功回执后直接办下一篇，重开已完成批次只读本地记录',async ()=>{
  const done={slot:null,confirmedCount:1,scheduledCount:0};
  const calls=[];
  const run=initial=>executeBatch({batchId:'test'},async input=>{
    calls.push(input.action);
    switch(input.action) {
      case 'authorize':return initial;
      case 'prepare-editor':return {page:'本篇标签页'};
      case 'ready':return true;
      case 'reserve':return {maySubmit:true,ticket:'test'};
      case 'submit':return {clicked:true};
      case 'read-receipt':
        assert.equal(input.tab,'本篇标签页');assert.equal(input.record,true);
        return {progress:done};
      default:assert.fail('额外的浏览器操作 '+input.action);
    }
  },'头条号');
  assert.equal((await run({slot:{position:1,title:'本篇',action:'immediate'}})).confirmed,1);
  assert.deepEqual(calls,['authorize','prepare-editor','ready','reserve','submit','read-receipt']);
  calls.length=0;
  assert.equal((await run(done)).confirmed,1);
  assert.deepEqual(calls,['authorize']);
});

test('撤销剩余渠道后只移出已经发布的对应稿件，未发布的同名原稿继续留库',t=>{
  const store=openStore(':memory:'); t.after(()=>store.close());
  const complete=store.createDraft({title:'同标题',body:'第一篇'});
  const keep=store.createDraft({title:'同标题',body:'第二篇'});
  const [accepted,cancelled]=store.createJobs({draftId:complete.id,platformIds:['toutiao','zhihu']}).jobs;
  const lone=store.createJobs({draftId:keep.id,platformIds:['zhihu']}).jobs[0];
  const receipts=[{task:accepted.id,state:'scheduled',platformAt:'2031-02-02T08:00'}];
  store.retirePublishedDrafts(receipts);
  assert.equal(store.activeDraftIds().length,2);
  store.deleteJob(cancelled.id,undefined,receipts);
  store.deleteJob(lone.id,undefined,receipts);
  store.retirePublishedDrafts(receipts);
  assert.deepEqual(store.activeDraftIds(),[keep.id]);
  assert.deepEqual(store.workspace(receipts).jobs.map(j=>[j.id,j.publication.state]),[[accepted.id,'published']]);
});
