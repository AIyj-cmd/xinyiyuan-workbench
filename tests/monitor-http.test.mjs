import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { get } from 'node:http';
import { mkdtemp,mkdir,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbenchServer } from '../server.mjs';
import { openStore } from '../lib/store.mjs';
import { monthlyPublishingSection } from '../lib/monitor/monthly-publishing.mjs';

test('月报发布小结只纳入截至当日的登记，区分零篇、休息和未登记',()=>{
  const workload={month:'2026-11',articles:[
    {name:'公众号',values:['/',0,1,9]},
    {name:'官网',values:[null,null,2,7]},
  ]};
  const result=monthlyPublishingSection(workload,'2026-11-03');
  assert.match(result.paragraphs[0],/2026-11-03.*2 个渠道.*3 篇/);
  assert.match(result.paragraphs[1],/官网 2 篇，公众号 1 篇/);
  assert.match(monthlyPublishingSection(workload,'2026-11-02').paragraphs[0],/1 个渠道.*0 篇/);
  assert.match(monthlyPublishingSection(workload,'2026-11-01').paragraphs[0],/尚无已登记/);
});

test('监测 HTTP 入口提供五个 Agent、规则、单次排期及沙箱内的周报附件',async t=>{
  const root=await mkdtemp(join(tmpdir(),'xyy-monitor-http-'));
  const reports=join(root,'reports'), month=join(reports,'11月');
  const skillRoot=join(root,'skills'),role=join(skillRoot,'yao-deepseek-crawler');
  await mkdir(join(role,'scripts'),{recursive:true});
  for(const name of ['SKILL.md','scripts/preflight.mjs','scripts/deepseek_batch_crawl.mjs'])await writeFile(join(role,name),'');
  await mkdir(month,{recursive:true});
  await writeFile(join(month,'第三周报.html'),'<h1>十一月周报</h1><div class="meta">采集：2026/11/19</div><section id="competition"><table><tr><th>平台</th><th>新亦源提及</th></tr><tr><td>豆包</td><td><small>1/4题</small></td></tr></table></section>');
  await writeFile(join(month,'豆包-20题采集原文.html'),'<p>原文</p>');
  await writeFile(join(month,'2026-10 新亦源 GEO 月报.html'),'<title>2026年10月新亦源 GEO 月报</title><h1>2026年10月新亦源 GEO 月报</h1>');
  const server=createWorkbenchServer({databasePath:join(root,'workbench.sqlite'),now:()=>Date.parse('2026-11-24T12:00:00+08:00'),
    monitorOptions:{reportRoot:reports,skillRoot,enabled:false,defaultQuestions:['仓配怎么选？']}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise(done=>server.close(done));await rm(root,{recursive:true,force:true});});
  const api='http://127.0.0.1:'+server.address().port+'/api/';
  const send=(path,method,data)=>fetch(api+path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const monthly=api+'monitor/monthly';
  assert.deepEqual((await fetch(monthly+'/months').then(r=>r.json())).months,['2026-10']);
  assert.equal((await fetch(monthly+'?month=2026-11')).status,404);
  const october=await fetch(monthly+'?month=2026-10').then(r=>r.json());
  assert.equal(october.weeks.length,0);
  const original=await fetch(new URL(october.archiveUrl,api));
  assert.equal(original.status,200);
  assert.match(original.headers.get('content-security-policy'),/sandbox/);
  assert.match(await original.text(),/2026年10月新亦源 GEO 月报/);
  assert.match(original.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  const embedded=await fetch(new URL(october.archiveUrl+'&embed=1',api));
  assert.match(embedded.headers.get('content-security-policy'),/frame-ancestors 'self'/);
  assert.doesNotMatch(embedded.headers.get('content-security-policy'),/allow-same-origin/);
  assert.match(await embedded.text(),/2026年10月新亦源 GEO 月报/);
  assert.equal(october.narrative,undefined);
  assert.equal((await fetch(monthly+'?month=2026-09')).status,404);
  assert.equal((await fetch(monthly+'/report?month=2026-11')).status,404);
  assert.equal((await fetch(monthly+'?month=2026-12')).status,400);
  assert.equal((await fetch(monthly+'?month=2026-13')).status,400);
  assert.equal((await(await fetch(api+'monitor')).json()).platforms.length,5);
  const rule=await send('monitor/rules/doubao','PUT',{repeat:2});assert.equal((await rule.json()).repeat,2);
  const task=await send('monitor/schedules','POST',{name:'周报',frequency:'once',date:'2026-11-25',time:'09:00',platforms:['doubao']});
  assert.equal(task.status,201);const {id}=await task.json();
  assert.equal((await send('monitor/schedules/'+id,'PATCH',{enabled:false})).status,200);
  assert.ok((await send('monitor/schedules/'+id,'DELETE')).ok);
  const enqueue=await send('monitor/runs','POST',{platforms:['doubao']});
  assert.equal(enqueue.status,202);const [legacy]= (await enqueue.json()).runs;
  assert.equal(legacy.total,2);assert.ok(!('executor' in legacy));
  const codex={executor:'codex',platforms:['deepseek'],key:'weekly:2026-11-23',questions:['同一个问题怎么选？']};
  assert.equal((await send('monitor/runs','POST',{...codex,platforms:['doubao']})).status,409);
  const direct=await send('monitor/runs','POST',codex);
  assert.equal(direct.status,202);
  const [queued]=(await direct.json()).runs;
  assert.equal(queued.executor,'codex');assert.equal(queued.total,1);
  const repeated=await send('monitor/runs','POST',codex);
  assert.equal((await repeated.json()).runs[0].id,queued.id);
  assert.equal((await send('monitor/runs','POST',{...codex,questions:['换了一个问题']})).status,400);
  const fixed=await send('monitor/schedules','POST',{...codex,frequency:'weekly',weekday:7,time:'17:35',name:'固定同题复测'});
  assert.equal(fixed.status,201);
  const schedule=await fixed.json();
  assert.deepEqual(schedule.questions,codex.questions);assert.equal(schedule.executor,'codex');
  assert.equal(schedule.nextAt,Date.parse('2026-11-29T17:35:00+08:00'));
  const history=await(await fetch(api+'monitor/weekly')).json();assert.equal(history.mentionRate,25);
  const location=(await fetch(new URL(history.reportUrl,api),{redirect:'manual'})).headers.get('location');
  const page=new URL(location,api),attachment=new URL('豆包-20题采集原文.html',page);
  let r=await fetch(page);assert.match(r.headers.get('content-security-policy'),/sandbox/);assert.match(await r.text(),/十一月周报/);
  const anonymous={'sec-fetch-site':'cross-site','sec-fetch-mode':'navigate'};
  const navigate=url=>new Promise((done,reject)=>get(url,{headers:anonymous},res=>{res.resume();done(res.statusCode);}).on('error',reject));
  assert.equal(await navigate(attachment),200);
  assert.equal((await fetch(attachment,{headers:{...anonymous,'sec-fetch-mode':'cors'}})).status,403);
  assert.equal(await navigate(api+'monitor'),403);
});

test('完成的采集从记录打开统一报告，未完成任务保留状态，周统计按本次采样归日',async t=>{
  const root=await mkdtemp(join(tmpdir(),'xyy-run-statistics-'));
  const databasePath=join(root,'workbench.sqlite');
  const stamp=Date.parse('2026-11-24T10:00:00+08:00');
  const store=openStore(databasePath);
  let id,pending;
  try{
    const rule={questions:['服务商怎么选？'],target:'新亦源',repeat:1};
    [id,pending]=store.monitor.start({platforms:['doubao','wenxin']},rule,stamp).map(row=>row.id);
    assert.equal(store.monitor.claim(stamp).id,id);
    store.monitor.finish(id,stamp,{metrics:{target:'新亦源',totalSamples:1,naturalSamples:1,mentions:1,
      days:[{day:'2026-11-24',totalSamples:1,naturalSamples:1,mentions:1,questions:[{kind:'natural',question:rule.questions[0],samples:1,mentions:1}]}]}});
  }finally{store.close();}
  const server=createWorkbenchServer({databasePath,now:()=>stamp,monitorOptions:{reportRoot:join(root,'reports'),enabled:false}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise(done=>server.close(done));await rm(root,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const snapshot=await(await fetch(base+'/api/monitor')).json();
  const path=snapshot.runs.find(row=>row.id===id).statisticsPath;
  const result=await fetch(base+path);
  assert.equal(result.status,200);
  const html=await result.text();
  assert.match(html,/豆包 GEO 采集统计报告/);
  assert.match(html,/服务商怎么选/);
  assert.doesNotMatch(html,/暂无前周可比数据/);
  assert.equal((await fetch(base+'/api/monitor/runs/'+pending+'/statistics')).status,409);
  assert.equal((await fetch(base+'/api/monitor/runs/absent/statistics')).status,404);
  const week=await(await fetch(base+'/api/monitor/weekly?week=2026-11-23')).json();
  assert.equal(week.totalSamples,1);assert.equal(week.mentionRate,100);
});
