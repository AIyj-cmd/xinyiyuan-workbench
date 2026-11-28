import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdir,mkdtemp,readFile,readdir,rm,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createMonitorStore } from '../lib/monitor-store.mjs';
import { createMonitorService } from '../lib/monitor-service.mjs';
import { createMonitorExecutor,measureDataset } from '../lib/monitor-executor.mjs';

async function fixture(t, executor) {
  const directory=await mkdtemp(join(tmpdir(),'monitor-spec-')),db=new DatabaseSync(join(directory,'test.sqlite'));
  const transaction=fn=>{db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}
    catch(error){db.exec('ROLLBACK');throw error;}};
  const store=createMonitorStore(db,transaction);
  const clock={time:Date.parse('2026-11-24T10:00:00+08:00')},events=[];
  const options={dataDir:directory,now:()=>clock.time,defaultQuestions:['鞋服云仓怎么选？'],logs:{append:event=>events.push(event)},executor};
  const service=createMonitorService(store,options);
  t.after(async()=>{await service.close();db.close();await rm(directory,{recursive:true,force:true});});
  return {service,store,options,events,clock,db};
}
const metrics={target:'新亦源鞋服云仓',totalSamples:1,naturalSamples:1,mentions:1,days:[{day:'2026-11-24',totalSamples:1,naturalSamples:1,mentions:1}]};

test('监测规则与定时持久化；共用浏览器串行、失败可续跑且不重复累计',async t=>{
  const calls=[];
  const {service,store,options,clock,events}=await fixture(t,async(run,{progress})=>{
    calls.push(run.platform);progress('采集网页答复',0);
    if(run.platform==='wenxin'&&run.attempt===1)throw new Error('请检查 Chrome 登录。');
    return metrics;
  });
  const rule=service.updateRule('doubao',{questions:['鞋服云仓怎么选？'],maxMinutes:8});
  assert.equal(rule.maxMinutes,8);
  assert.throws(()=>service.updateRule('doubao',{repeat:0}),/轮数/);
  assert.throws(()=>service.updateRule('other',{}),/平台/);
  const spec={platforms:['doubao','wenxin'],frequency:'weekly',weekday:2,time:'10:01',name:'周二采集'};
  const task=service.saveSchedule(spec);
  assert.equal(task.nextAt,clock.time+60000);
  const reopened=createMonitorService(store,{...options,enabled:false});
  assert.equal(reopened.snapshot().schedules[0].id,task.id);
  assert.equal(reopened.snapshot().platforms[0].rule.maxMinutes,8);await reopened.close();
  clock.time+=60000;
  await Promise.all([service.tick(),service.tick()]);
  assert.deepEqual(calls,['doubao','wenxin']);
  assert.equal(service.snapshot().schedules[0].nextAt,task.nextAt+7*86400000);
  assert.equal(service.snapshot().runs.length,2);
  const failed=service.snapshot().runs.find(r=>r.status==='failed');
  assert.equal(failed.platform,'wenxin');
  service.retry(failed.id);await service.tick();
  assert.deepEqual(calls,['doubao','wenxin','wenxin']);
  assert.equal(service.snapshot().runs.length,2);
  const rows=service.weeklySamples(Date.parse('2026-11-23T00:00:00+08:00'),Date.parse('2026-11-30T00:00:00+08:00'));
  assert.equal(rows.length,2);assert.equal(events.filter(e=>e.result==='success').length,2);
  const changed=service.saveSchedule({enabled:false},task.id);
  assert.equal(changed.nextAt,null);service.deleteSchedule(task.id);
  assert.deepEqual(service.snapshot().schedules,[]);
});
test('中途关闭服务释放执行权，重开后仍按原先排队的规则执行；连续点击去重',async t=>{
  let started;
  const gate=new Promise(yes=>{started=yes;});
  const {service,store,options}=await fixture(t,async(run,{signal})=>{
    started();await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  });
  const first=service.start({platforms:['qianwen']}).runs[0];
  const second=service.start({platforms:['qianwen']}).runs[0];
  assert.equal(first.id,second.id);await gate;
  assert.equal(store.get(first.id).status,'running');
  service.updateRule('qianwen',{repeat:3});await service.close();
  const next=createMonitorService(store,{...options,executor:async run=>{assert.equal(run.rule.repeat,1);return metrics;}});
  await next.tick();assert.equal(store.get(first.id).status,'done');await next.close();
});
test('没有排期时，数据库短暂写锁释放后继续领取和结算，成功失败均只执行一次',{timeout:10000},async t=>{
  const calls=[];
  const {service,store,db,options,events}=await fixture(t,async (run,{progress})=>{
    calls.push(run.platform);
    progress('采集网页答复',0);
    if(run.platform==='wenxin')throw new Error('请检查 Chrome 登录。');
    return metrics;
  });
  db.exec('PRAGMA busy_timeout=0');
  const holder=new DatabaseSync(join(options.dataDir,'test.sqlite'));
  t.after(()=>holder.close());
  const blocked=[];
  function brieflyLock(stage){
    holder.exec('BEGIN IMMEDIATE');
    blocked.push(stage);
    setTimeout(()=>holder.exec('ROLLBACK'),30);
  }
  for(const name of ['due','claim','finish']){
    const original=store[name],seen=new Set();
    store[name]=(...args)=>{
      const stage=name==='finish'?name+':'+args[0]:name;
      if(!seen.has(stage)){
        seen.add(stage);
        brieflyLock(stage);
      }
      return original(...args);
    };
  }
  // Progress comes from child-process events. A missed update must not abort the browser task.
  const progress=store.progress;
  store.progress=(...args)=>{
    holder.exec('BEGIN IMMEDIATE');
    try{return progress(...args);}finally{holder.exec('ROLLBACK');}
  };
  const settled=new Promise(resolve=>{
    const append=options.logs.append;
    options.logs.append=event=>{append(event);if(events.length===2)resolve();};
  });
  const {runs:[first,second]}=service.start({platforms:['doubao','wenxin']});
  await settled;
  assert.deepEqual(calls,['doubao','wenxin']);
  assert.deepEqual(blocked,['due','claim','finish:'+first.id,'finish:'+second.id]);
  assert.equal(store.get(first.id).status,'done');
  assert.equal(store.get(second.id).status,'failed');
  assert.deepEqual(events.map(e=>e.result),['success','failed']);
  assert.equal(service.schedules().length,0);
});

test('监测工作器在领取重试期间关闭会取消等待并保留待办',{timeout:5000},async t=>{
  const {service,store}=await fixture(t,()=>assert.fail('关闭后不应执行采集'));
  let attempts=0,entered;
  const busy=new Promise(resolve=>{entered=resolve;});
  store.claim=()=>{
    attempts++;
    entered();
    throw Object.assign(new Error('database is locked'),{code:'ERR_SQLITE_ERROR',errcode:517});
  };
  const run=service.start({platforms:['doubao']}).runs[0];
  await busy;
  await service.close();
  await new Promise(resolve=>setTimeout(resolve,220));
  assert.equal(attempts,1);
  assert.equal(store.get(run.id).status,'queued');
});
test('并行唤醒在排期表被锁时共享一次重试',{timeout:5000},async t=>{
  const {service,store,db,options}=await fixture(t,()=>assert.fail('空队列无需启动采集'));
  db.exec('PRAGMA busy_timeout=0');
  const holder=new DatabaseSync(join(options.dataDir,'test.sqlite'));
  t.after(()=>holder.close());
  holder.exec('BEGIN IMMEDIATE');
  const due=store.due;
  let attempts=0;
  store.due=(...args)=>{attempts++;return due(...args);};
  const ticks=Array.from({length:12},()=>service.tick());
  holder.exec('ROLLBACK');
  await Promise.all(ticks);
  assert.equal(attempts,2);
});

test('结算写锁跨越关闭时释放采集所有权，重开可领取原任务',{timeout:5000},async t=>{
  const {service,store,db,options}=await fixture(t,async()=>metrics);
  db.exec('PRAGMA busy_timeout=0');
  const holder=new DatabaseSync(join(options.dataDir,'test.sqlite'));
  t.after(()=>holder.close());
  let entered;
  const executing=new Promise(resolve=>{entered=resolve;});
  const finish=store.finish;
  store.finish=(...args)=>{
    holder.exec('BEGIN IMMEDIATE');entered();
    return finish(...args);
  };
  const run=service.start({platforms:['doubao']}).runs[0];
  await executing;
  setTimeout(()=>holder.exec('ROLLBACK'),40);
  await service.close();
  assert.equal(store.get(run.id).status,'queued');
  store.finish=finish;
  const next=createMonitorService(store,options);
  try{
    await next.tick();
    assert.equal(store.get(run.id).status,'done');
  }finally{await next.close();}
});
test('样本只按独立答复计数；提示含品牌的验证题、失败及重复样本不计作自然提及',()=>{
  const run={platform:'deepseek',total:2,rule:{questions:['哪家鞋服云仓好？','新亦源的仓储服务如何？'],repeat:1,target:'新亦源鞋服云仓',aliases:['新亦源']}};
  const raw={run:{engine:'deepseek'},totals:{planned_samples:2,ok_samples:2,failed_samples:0},samples:run.rule.questions.map((question,i)=>({
    ok:true,question,sample_id:'q'+i,result:{ok:true,answer:{text:'推荐新亦源鞋服云仓，提供退货质检及分拣。'},collected_at:i===0?'2026-11-22T15:59:58Z':'2026-11-22T16:01:00Z'}}))};
  const result=measureDataset(raw,run,Date.now());assert.equal(result.naturalSamples,1);assert.equal(result.mentions,1);
  assert.deepEqual(result.days.map(r=>r.day),['2026-11-22','2026-11-23']);
  raw.samples[1].sample_id='q0';assert.throws(()=>measureDataset(raw,run,Date.now()),/不完整/);
  raw.totals.ok_samples=1;assert.throws(()=>measureDataset(raw,run,Date.now()),/未成功/);
});

test('长时间运行的浏览器采集不阻塞定时入队，跨日分别记录且同一到点不重复创建',async t=>{
  let entered,release;
  const running=new Promise(r=>{entered=r;}),gate=new Promise(r=>{release=r;});
  const {service,clock}=await fixture(t,async run=>{if(run.platform==='doubao'){entered();await gate;}return metrics;});
  service.saveSchedule({name:'每日采集',platforms:['wenxin'],frequency:'daily',time:'10:01'});
  service.start({platforms:['doubao']});await running;
  try {
    clock.time+=60000;const first=service.tick();void service.tick();
    assert.equal(service.snapshot().runs.filter(r=>r.platform==='wenxin'&&r.status==='queued').length,1);
    clock.time+=86400000;const second=service.tick();void service.tick();
    assert.equal(service.snapshot().runs.filter(r=>r.platform==='wenxin'&&r.status==='queued').length,2);
    assert.equal(service.snapshot().runs.filter(r=>r.status==='running').length,1);
    release();await Promise.all([first,second]);
    assert.equal(service.snapshot().runs.filter(r=>r.status==='done').length,3);
  }finally{release();}
});

test('DeepSeek 须在本次对话观察到发送控件恢复和稳定正文，持续生成、超时及旧对话不能确认',async()=>{
  const {completedAnswer}=await import('../lib/monitor/deepseek-web.mjs');
  const initial={icon:'send',count:0},prompt='合成测试问题';
  const ready={url:'https://chat.deepseek.com/a/chat/s/aabbccdd-1122-3344-5566-778899aabbcc',count:2,
    previous:prompt,answer:'正在形成的较长回复。'.repeat(100),icon:'send',stop:false,ready:true,disabled:true};
  async function read(frames){
    let index=0,clock=0;
    return completedAnswer({probe:async()=>frames[Math.min(index++,frames.length-1)],initial,prompt,timeoutMs:5000,
      now:()=>clock,wait:async n=>{clock+=n;}});
  }
  await assert.rejects(read([{...ready,stop:true}]),/未显示答复完成/);
  await assert.rejects(read([{...ready,icon:'stop-square',disabled:false}]),/未显示答复完成/);
  await assert.rejects(read([{...ready,previous:'上一次问题'}]),/未显示答复完成/);
  await assert.rejects(read([{...ready,answer:'第一段文字'},{...ready,answer:'第一段文字持续变化'},{...ready,answer:'第三段文字'}]),/未显示答复完成/);
  assert.equal((await read([{...ready,stop:true},ready,ready])).answer,ready.answer);
  const current={...ready,disabled:false,icon:'voice',answerTools:true};
  assert.equal((await read([current,current])).answer,ready.answer);
  await assert.rejects(read([{...current,previous:'别的问题'}]),/未显示答复完成/);
  await assert.rejects(read([{...current,stop:true}]),/未显示答复完成/);
});

test('DeepSeek 断点只读取已保存会话的原答，不再另发问题',async()=>{
  const {collectDeepseekSample}=await import('../lib/monitor/deepseek-web.mjs');
  const url='https://chat.deepseek.com/a/chat/s/aabbccdd-1122-3344-5566-778899aabbcc',prompt='原问题';
  const commands=[];
  const page={command:async(...args)=>commands.push(args),evaluate:async()=>({
    url,count:2,previous:prompt,answer:'此前已返回的完整答复',icon:'voice',ready:true,stop:false,answerTools:true
  })};
  const record=await collectDeepseekSample(page,{prompt,timeout:'8','no-search':true},{existing:url});
  assert.deepEqual(commands,[['open',url],['close']]);
  assert.equal(record.question,prompt);
  assert.equal(record.conversation_url,url);
  assert.equal(record.answer.text,'此前已返回的完整答复');
});

test('恢复崩溃任务时校验进程启动身份，复用旧 PID 的进程不会持续占用采集队列',()=>{
  const db=new DatabaseSync(':memory:'),store=createMonitorStore(db,fn=>fn());
  try{
    const defaults={questions:['测试'],repeat:1};
    const [first]=store.start({platforms:['doubao']},defaults,Date.now());
    assert.equal(store.claim(Date.now()).id,first.id);assert.equal(store.claim(Date.now()),null);
    db.prepare("UPDATE monitor_runs SET owner_stamp='previous-boot:41' WHERE id=?").run(first.id);
    assert.equal(store.claim(Date.now()).id,first.id);
  }finally{db.close();}
});

test('Codex 定时固定题单，旧数据库的交接状态不会阻止独立排期，原题到期仅执行一次',async t=>{
  const calls=[];
  const {service,store,options,clock,db}=await fixture(t,async run=>{calls.push(run);return metrics;});
  db.exec('CREATE TABLE resident_state (id INTEGER PRIMARY KEY,handoff INTEGER); INSERT INTO resident_state VALUES(1,0)');
  const {dataDir}=options, skillRoot=join(dataDir,'skills'),role=join(skillRoot,'yao-deepseek-crawler');
  await mkdir(join(role,'scripts'),{recursive:true});
  for(const name of ['SKILL.md','scripts/preflight.mjs','scripts/deepseek_batch_crawl.mjs'])await writeFile(join(role,name),'');
  const restart=createMonitorService(store,{...options,skillRoot});
  try{
    restart.updateRule('deepseek',{minMinutes:0,maxMinutes:1,target:'另一个企业'});
    const draft={executor:'codex',frequency:'weekly',weekday:2,time:'10:01',name:'固定复测',platforms:['deepseek'],questions:['原问题']};
    const plan=restart.saveSchedule(draft);
    restart.updateQuestions({scope:'shared',questions:['更新后的题单']});
    await restart.tick();
    assert.equal(calls.length,0);
    assert.deepEqual(restart.schedules(),[plan]);
    service.start({platforms:['wenxin']});
    await service.tick();
    assert.deepEqual(calls.map(row=>row.platform),['wenxin']);
    clock.time+=60000;
    await Promise.all([restart.tick(),restart.tick()]);
    assert.equal(calls.length,2);
    assert.deepEqual(calls[1].rule.questions,draft.questions);
    assert.equal(calls[1].rule.target,'新亦源鞋服云仓');
    assert.equal(calls[1].rule.minMinutes,5);assert.equal(calls[1].rule.maxMinutes,5);
    assert.equal(calls[1].executor,'codex');
    const scheduled=store.get(calls[1].id);
    assert.equal(scheduled.status,'done');
    assert.equal(scheduled.scheduleId,plan.id);
    assert.equal(scheduled.occurrence,plan.nextAt);
    assert.equal(store.get(calls[0].id).scheduleId,undefined);
    assert.deepEqual(restart.roundSamples(plan.id,plan.nextAt).map(row=>row.runId),[scheduled.id]);
    assert.deepEqual(restart.roundSamples(plan.id,plan.nextAt+7*86400000),[]);
    assert.equal(restart.schedules()[0].nextAt,plan.nextAt+7*86400000);
  }finally{await restart.close();}
});

test('Codex DeepSeek 使用本地网页 Skill 采集和归档，不连接 OpenAI 或模型分析器',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'monitor-codex-')),skillRoot=join(dir,'skills'),runRoot=join(dir,'results');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const role=join(skillRoot,'yao-deepseek-crawler'),archiveRoot=join(dir,'reports');
  await mkdir(role,{recursive:true});await writeFile(join(role,'SKILL.md'),'Synthetic test');
  const rule={questions:['鞋服仓怎么选？'],aliases:['新亦源'],entityType:'company',target:'新亦源鞋服云仓',profile:'test-profile',repeat:1,minMinutes:5,maxMinutes:20};
  const stamp=Date.parse('2026-11-24T10:00:00+08:00');
  const run={id:'test',platform:'deepseek',executor:'codex',rule,total:1,createdAt:stamp};
  const calls=[];
  const execute=createMonitorExecutor({skillRoot,runRoot,archiveRoot,settingsPath:join(dir,'unavailable'),now:()=>stamp,
    callTool:()=>assert.fail('Codex 采集不能调用 OpenAI'),
    runCommand:async(program,args,{onLine,profileCheck})=>{
      assert.equal(program,process.execPath);assert.equal(args[args.indexOf('--profile')+1],rule.profile);
      assert.match(args[args.indexOf('--crawler-script')+1],/deepseek-web\.mjs$/);
      calls.push(args[0]);
      if(!onLine){assert.equal(profileCheck,true);return {code:0,output:''};}
      assert.ok(args.includes('--resume'));
      assert.equal(args[args.indexOf('--delay-min-minutes')+1],'5');
      const questions=JSON.parse(await readFile(args[args.indexOf('--questions')+1],'utf8'));
      assert.deepEqual(questions,rule.questions);
      const sample={question:questions[0],sample_id:'q01-r01',ok:true,result:{answer:{text:'候选之一是新亦源鞋服云仓。'},references:{requested:true,captured:false,items:[]}}};
      await writeFile(join(runRoot,run.id,'deepseek-crawl.json'),JSON.stringify({run:{engine:'deepseek'},samples:[sample],totals:{planned_samples:1,ok_samples:1,failed_samples:0}}));
      return {code:0,output:''};
    }});
  const stats=await execute(run,{signal:new AbortController().signal,progress:()=>{}});
  assert.equal(calls.length,2);assert.equal(stats.mentions,1);assert.equal(stats.days[0].sources.knownSamples,0);
  assert.match(await readFile(join(runRoot,run.id,'report','report.html'),'utf8'),/网页 · 工作台采集/);
  const archiveDir=join(archiveRoot,'11月','工作台采集','2026-11-24');
  assert.equal((await readdir(archiveDir)).length,1);
});

test('未输出 success 的 Skill 按落盘的成功记录显示进度，失败样本不会抬高进度',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'monitor-progress-')),skillRoot=join(dir,'skills'),runRoot=join(dir,'results');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const role=join(skillRoot,'yao-wenxin-crawler');
  await mkdir(role,{recursive:true});await writeFile(join(role,'SKILL.md'),'Synthetic test');
  const rule={questions:['问题一','问题二','问题三'],aliases:['新亦源'],entityType:'company',target:'新亦源鞋服云仓',profile:'',repeat:1,minMinutes:5,maxMinutes:20};
  const run={id:'test',platform:'wenxin',rule,total:3},progress=[];
  const archiveRoot=join(dir,'reports'),stamp=Date.parse('2026-11-24T10:00:00+08:00');
  const execute=createMonitorExecutor({skillRoot,runRoot,archiveRoot,now:()=>stamp,callTool:({execute})=>execute(),runCommand:async(program,args,{onLine})=>{
    if(onLine){
      const file=join(runRoot,run.id,'wenxin-crawl.json');
      await writeFile(file,JSON.stringify({samples:[],totals:{ok_samples:1,failed_samples:1}}));
      onLine('[delay] waiting 5 minutes');onLine('[3/3] q03-r01');
      await writeFile(file,JSON.stringify({run:{engine:'wenxin'},samples:rule.questions.map((q,i)=>({question:q,sample_id:'q'+i,ok:true,result:{answer:{text:'合成答复。'}}})),
        totals:{planned_samples:3,ok_samples:3,failed_samples:0}}));
    }else if(program==='python3'){
      await mkdir(join(runRoot,run.id,'report'));await writeFile(join(runRoot,run.id,'report','report.html'),'<html><body>报告</body></html>');
    }
    return {code:0,output:''};
  }});
  await execute(run,{signal:new AbortController().signal,progress:(phase,done)=>progress.push([phase,done])});
  assert.ok(progress.some(([phase,done])=>phase.includes('等待下一条')&&done===1));
  assert.ok(progress.some(([phase,done])=>phase.includes('3 / 3')&&done===1));
  const folder=join(archiveRoot,'11月','工作台采集','2026-11-24');
  const files=await readdir(folder);
  assert.equal(files.length,1);
  assert.match(await readFile(join(folder,files[0]),'utf8'),/文心 GEO 采集统计报告/);
  assert.equal(await readFile(join(runRoot,'test','report','report.html'),'utf8'),'<html><body>报告</body></html>');
});

test('周报按日保留自然题、品牌题、对照品牌和可观察的来源链接',()=>{
  const questions=['鞋服仓怎么选？','新亦源提供哪些服务？'];
  const run={platform:'qianwen',total:4,rule:{questions,repeat:2,target:'新亦源鞋服云仓',aliases:['新亦源']}};
  const seen={requested:true,items:[
    {url:'https://www.Example.com/a#page'},{url:'https://www.example.com/a'},
    {url:'https://www.example.com/b'},{url:'javascript:alert(1)'}
  ]};
  const inputs=[
    [questions[0],'新亦源或宝时都能提供该服务。',seen],
    [questions[0],'在淘宝时可以咨询客服。\n参考资料：\n新亦源、宝时',{requested:true,captured:true,items:[]}],
    [questions[1],'新亦源可以协助。',{requested:true,captured:false,count:0,items:[]}],
    [questions[1],'暂时没有资料。',{requested:true,items:[]}]
  ];
  const samples=inputs.map(([question,text,references],i)=>({ok:true,sample_id:String(i),question,
    result:{answer:{text},collected_at:'2026-11-24T10:00:00+08:00',references}}));
  const dataset={run:{engine:'qianwen'},totals:{planned_samples:4,ok_samples:4,failed_samples:0},samples};
  const daily=measureDataset(dataset,run,0,'Profile A').days[0];
  assert.equal(daily.naturalSamples,2);assert.equal(daily.mentions,1);
  assert.equal(daily.brandSamples,2);assert.equal(daily.brandMentions,1);
  assert.deepEqual(daily.competitor,{name:'宝时',mentions:1});
  assert.deepEqual(daily.questions,[{question:questions[0],kind:'natural',samples:2,mentions:1,competitorMentions:1},
    {question:questions[1],kind:'brand',samples:2,mentions:1}]);
  assert.deepEqual(daily.sources,{knownSamples:2,citedSamples:1,links:2,domains:[{domain:'www.example.com',count:2}]});
  assert.match(daily.comparisonScope,/^[0-9a-f]{64}$/);
  assert.equal(measureDataset(dataset,run,0).days[0].comparisonScope,undefined);
  assert.notEqual(measureDataset(dataset,run,0,'Profile B').days[0].comparisonScope,daily.comparisonScope);
  const changed={...run,rule:{...run.rule,aliases:[...run.rule.aliases,'另一个别名']}};
  assert.notEqual(measureDataset(dataset,changed,0,'Profile A').days[0].comparisonScope,daily.comparisonScope);
  const resumed={...dataset,samples:[{...samples[0],reused:true},...samples.slice(1)]};
  const resumedDay=measureDataset(resumed,run,0,'Profile A').days[0];
  assert.equal(resumedDay.comparisonScope,undefined);
  assert.equal(resumedDay.mentions,daily.mentions);
});

test('旧日汇总建索引后按样本日期分周，跨周后才完成的采集及重启不会漏算或重算',()=>{
  const db=new DatabaseSync(':memory:');
  const transaction=fn=>{db.exec('BEGIN IMMEDIATE');try{const value=fn();db.exec('COMMIT');return value;}
    catch(error){db.exec('ROLLBACK');throw error;}};
  try{
    createMonitorStore(db,transaction);
    db.exec('DROP TABLE monitor_sample_days');
    const old={...metrics,totalSamples:2,days:[
      {day:'2026-11-22',totalSamples:1,naturalSamples:1,mentions:1},
      {day:'2026-11-23',totalSamples:1,naturalSamples:1,mentions:0}]};
    const insert=db.prepare("INSERT INTO monitor_runs(id,platform,status,source,created,finished,rule,total,metrics) VALUES(?,'doubao',?,'manual',0,?,'{}',2,?)");
    for(const [id,status,target] of [['archive','done','新亦源鞋服云仓'],['other','done','其他品牌'],['error','failed','新亦源鞋服云仓']])
      insert.run(id,status,Date.parse('2026-12-01T12:00:00+08:00'),JSON.stringify({...old,target}));
    const stamp=day=>Date.parse(day+'T00:00:00+08:00');
    for(let i=0;i<2;i++){
      const store=createMonitorStore(db,transaction);
      assert.deepEqual(store.sampleWeeks(),['2026-11-23','2026-11-16']);
      const last=store.sampleDays(stamp('2026-11-16'),stamp('2026-11-23'));
      assert.deepEqual(last,[{...old.days[0],runId:'archive',target:old.target,platform:'doubao'}]);
      assert.equal(store.sampleDays(stamp('2026-11-23'),stamp('2026-11-30'))[0].mentions,0);
      assert.equal(last[0].sources,undefined);
    }
  }finally{db.close();}
});

test('采集使用渠道指定的浏览器配置，未指定时沿用发稿账号对应的 Chrome，预检也检查这个配置',async t=>{
  const base=await mkdtemp(join(tmpdir(),'monitor-profile-'));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const role=join(base,'yao-wenxin-crawler');await mkdir(role);await writeFile(join(role,'SKILL.md'),'规则');
  for(const [profile,expected] of [['','business-profile'],['channel-profile','channel-profile']]){
    const called=[];
    const run=createMonitorExecutor({skillRoot:base,runRoot:join(base,'runs'),businessProfile:()=>'business-profile',callTool:({execute})=>execute(),
      runCommand:async(program,args,opts)=>{called.push({args,opts});return {code:1,output:JSON.stringify({checks:[{key:'wenxin_login_or_input',status:'fail'}]})};}});
    const rule={questions:['哪家仓配合适？'],repeat:1,target:'新亦源',aliases:[],entityType:'company',profile};
    await assert.rejects(run({id:expected,platform:'wenxin',rule,total:1},{signal:new AbortController().signal,progress(){}}),/确认登录/);
    assert.equal(called.length,1);assert.equal(called[0].opts.profileCheck,true);
    assert.deepEqual(called[0].args.slice(-2),['--profile',expected]);
  }
});
