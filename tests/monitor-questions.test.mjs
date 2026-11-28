import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createMonitorService } from '../lib/monitor-service.mjs';
import { createMonitorStore } from '../lib/monitor-store.mjs';
import { createWorkbenchServer } from '../server.mjs';

function memoryStore(t) {
  const db=new DatabaseSync(':memory:');
  const transaction=action=>{
    db.exec('BEGIN IMMEDIATE');
    try {
      const result=action();
      db.exec('COMMIT');
      return result;
    } catch(error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  t.after(()=>db.close());
  return {db,store:createMonitorStore(db,transaction)};
}

test('独立题库迁移旧规则：保留专用题和参数，通用题只初始化一次',async t=>{
  const {db,store}=memoryStore(t);
  const original=['公用甲','公用乙'],specific=['文心甲'];
  const legacy=db.prepare('INSERT INTO monitor_rules(platform,rule) VALUES(?,?)');
  legacy.run('doubao',JSON.stringify({questions:original,repeat:3}));
  legacy.run('wenxin',JSON.stringify({questions:specific,repeat:4}));
  const service=createMonitorService(store,{enabled:false,defaultQuestions:original});
  assert.deepEqual(service.questionBank(),{shared:original,overrides:{wenxin:specific}});
  service.updateQuestions({scope:'shared',questions:['新的通用题']});
  const platform=id=>service.snapshot().platforms.find(p=>p.id===id).rule;
  assert.deepEqual(platform('doubao').questions,['新的通用题']);
  assert.equal(platform('doubao').repeat,3);
  assert.deepEqual(platform('wenxin').questions,specific);
  assert.equal(platform('wenxin').repeat,4);
  assert.ok(db.prepare('SELECT rule FROM monitor_rules').all().every(row=>!Object.hasOwn(JSON.parse(row.rule),'questions')));
  await service.close();
  let sourceReads=0;
  const reopened=createMonitorService(store,{enabled:false,defaultQuestions:()=>{
    sourceReads++;
    throw new Error('周报已移走');
  }});
  assert.deepEqual(reopened.questionBank(),{shared:['新的通用题'],overrides:{wenxin:specific}});
  assert.equal(sourceReads,0);
  await reopened.close();
});

test('首次导入周报题单保留前 100 道有效题，跳过重复、空白及过长项',async t=>{
  const {store}=memoryStore(t);
  const numbered=Array.from({length:110},(_,i)=>'有效题'+(i+1));
  const service=createMonitorService(store,{enabled:false,defaultQuestions:()=>[
    null,'   ', '无效题'.repeat(400),'  一个问题\n如何执行？ ', '一个问题 如何执行？',...numbered,
  ]});
  const expected=['一个问题 如何执行？',...numbered.slice(0,99)];
  assert.deepEqual(service.questionBank().shared,expected);
  service.updateQuestions({scope:'shared',questions:expected.slice(0,2)});
  assert.equal(service.snapshot().platforms[0].rule.questions.length,2);
  await service.close();
});

test('首次遇到异常来源和缺失 Skill 仍可用内置题初始化',async t=>{
  const {store}=memoryStore(t);
  const service=createMonitorService(store,{enabled:false,skillRoot:'/dev/null',defaultQuestions:()=>{throw new Error('周报不可读');}});
  const {shared}=service.questionBank();
  assert.ok(shared.length>0);
  assert.ok(shared.every(item=>typeof item==='string'&&item.length>0));
  await service.close();
});

test('独立题库兼容旧规则写入，单改参数时持续跟随通用题',async t=>{
  const {store}=memoryStore(t);
  const service=createMonitorService(store,{enabled:false,defaultQuestions:['原题']});
  const edit=(scope,questions)=>service.updateQuestions({scope,questions});
  service.updateRule('doubao',{repeat:2});
  service.updateRule('qianwen',{repeat:3,questions:['原题']});
  assert.deepEqual(edit('shared',['新题']).overrides,{});
  service.updateRule('doubao',{questions:['豆包题']});
  assert.deepEqual(edit('wenxin',['文心题']).overrides,{doubao:['豆包题'],wenxin:['文心题']});
  service.updateRule('doubao',{questions:['新题']});
  assert.deepEqual(edit('wenxin',null),{shared:['新题'],overrides:{}});
  assert.deepEqual(edit('shared',['末题',' 末题 ']),{shared:['末题'],overrides:{}});
  assert.ok(service.snapshot().platforms.every(p=>p.rule.questions[0]==='末题'));
  await service.close();
});

test('保存题库后手动及到期的任务取最新题，已排队或失败重试使用入队时快照',async t=>{
  const {store}=memoryStore(t);
  let now=Date.parse('2026-11-24T10:00:00+08:00');
  const defaults={questions:['旧题'],repeat:1};
  const service=createMonitorService(store,{enabled:false,now:()=>now,defaultQuestions:defaults.questions});
  const manual=service.start({platforms:['yuanbao']}).runs[0];
  service.saveSchedule({name:'每日',platforms:['wenxin','qianwen'],frequency:'daily',time:'10:01'});
  service.updateQuestions({scope:'shared',questions:['新题一','新题二']});
  service.updateQuestions({scope:'qianwen',questions:['千问专用']});
  service.updateRule('wenxin',{repeat:3});
  now+=60000;
  store.due(defaults,now);
  const take=()=>store.claim(now);
  const old=take();
  assert.equal(old.id,manual.id);
  assert.deepEqual(old.rule.questions,['旧题']);
  store.finish(old.id,now,{error:'测试失败'});
  const wenxin=take();
  assert.deepEqual(wenxin.rule.questions,['新题一','新题二']);
  assert.equal(wenxin.total,6);
  store.finish(wenxin.id,now,{metrics:{totalSamples:6}});
  const qianwen=take();
  assert.deepEqual(qianwen.rule.questions,['千问专用']);
  store.finish(qianwen.id,now,{metrics:{totalSamples:1}});
  service.retry(old.id);
  const retry=take();
  assert.deepEqual(retry.rule.questions,['旧题']);
  assert.equal(retry.total,1);
  store.finish(retry.id,now,{metrics:{totalSamples:1}});
  const fresh=service.start({platforms:['yuanbao']}).runs[0];
  assert.equal(fresh.total,2);
  assert.deepEqual(take().rule.questions,['新题一','新题二']);
  await service.close();
});

test('同一题单的并发修改不会互相覆盖，其他平台可独立编辑',async t=>{
  const {store}=memoryStore(t);
  const service=createMonitorService(store,{enabled:false,defaultQuestions:['原问题']});
  const save=(scope,previous,questions)=>service.updateQuestions({scope,previous,questions});
  save('shared',['原问题'],['通用甲']);
  assert.throws(()=>save('shared',['原问题'],['通用乙']),error=>error.status===409);
  save('shared',['原问题'],['通用甲']); // Retrying a successful save is idempotent.
  save('qianwen',null,['千问专用']);
  assert.deepEqual(save('wenxin',null,['文心专用']),{shared:['通用甲'],overrides:{qianwen:['千问专用'],wenxin:['文心专用']}});
  assert.throws(()=>save('qianwen',['旧版专用'],null),error=>error.status===409);
  assert.equal(save('qianwen',['千问专用'],null).overrides.qianwen,undefined);
  await service.close();
});

test('题库 HTTP 接口规范化问题，错误请求保留原题库，修改结果反映在监测总览',async t=>{
  const server=createWorkbenchServer({databasePath:':memory:',monitorOptions:{enabled:false,defaultQuestions:['原题']}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/monitor';
  const get=async path=>(await fetch(base+path)).json();
  const put=(scope,questions)=>fetch(base+'/questions',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({scope,questions})});
  assert.deepEqual(await get('/questions'),{shared:['原题'],overrides:{}});
  assert.deepEqual(await (await put('shared',[' 新问题 ','新问题','另一个问题'])).json(),{shared:['新问题','另一个问题'],overrides:{}});
  assert.equal((await put('doubao',['专用'])).status,200);
  for(const [scope,questions] of [['shared',null],['zoubao',['题']],['deepseek',[]],['doubao',[' ']],['shared',['跨行\n问题']]]) {
    assert.equal((await put(scope,questions)).status,400);
  }
  const overview=await get('');
  assert.deepEqual(overview.questionBank,{shared:['新问题','另一个问题'],overrides:{doubao:['专用']}});
  assert.ok(overview.platforms.every(p=>p.rule.questions.length===(p.id==='doubao'?1:2)));
  assert.deepEqual(await (await put('doubao',null)).json(),{shared:['新问题','另一个问题'],overrides:{}});
});

test('题单版本记录真实生效范围和显式改写，保存重试、单改参数和重启不会重复留档',async t=>{
  const {store}=memoryStore(t);
  let now=Date.parse('2026-11-23T10:00:00+08:00');
  const initial=['原题甲','保留题','原题乙'];
  const opts={enabled:false,defaultQuestions:initial,now:()=>now};
  const service=createMonitorService(store,opts);
  const history=(scope,before)=>service.questionHistory(scope,before).versions;
  const specific=['文心专用'];
  service.updateQuestions({scope:'wenxin',questions:specific});
  now+=1000;
  const changed={scope:'shared',previous:initial,questions:['保留题','改写题甲','新题丙'],rewrites:[{from:'原题甲',to:'改写题甲'}]};
  service.updateQuestions(changed);
  service.updateQuestions(changed);
  const [latest,baseline]=history('shared');
  assert.equal(history('shared').length,2);
  assert.deepEqual([baseline.questions,baseline.event,latest.questions,latest.at],[initial,'baseline',changed.questions,now]);
  assert.deepEqual(latest.changes,{added:['新题丙'],removed:['原题乙'],rewrites:changed.rewrites,orderChanged:false});
  assert.deepEqual(history('doubao')[0].changes,latest.changes);
  assert.deepEqual(history('wenxin')[0].questions,specific);
  service.updateQuestions({scope:'wenxin',questions:null});
  assert.deepEqual(history('wenxin').map(v=>v.mode),['follow','override','follow']);
  assert.equal(history('wenxin')[0].event,'follow');
  service.updateRule('wenxin',{repeat:3});
  assert.equal(history('wenxin').length,3);
  const invalid={scope:'shared',questions:['别的题'],rewrites:[{from:'不存在的题',to:'别的题'}]};
  assert.throws(()=>service.updateQuestions(invalid),{status:400});
  assert.deepEqual(service.questionBank().shared,changed.questions);
  assert.deepEqual(history('shared',latest.id).map(v=>v.id),[baseline.id]);
  await service.close();
  const reopened=createMonitorService(store,opts);
  assert.deepEqual(reopened.questionHistory('shared').versions,[latest,baseline]);
  await reopened.close();
});

test('采集实绩使用入队时题单；周报仅按同平台的实采和登记的改写归类',async t=>{
  const {store}=memoryStore(t);
  let now=Date.parse('2026-11-19T10:00:00+08:00');
  const initial=['保留题','短题','无关原题'];
  const service=createMonitorService(store,{enabled:false,defaultQuestions:initial,now:()=>now});
  const finish=(day,questions)=>{
    const run=store.claim(now);
    assert.deepEqual(run.rule.questions,questions);
    const detail={day,totalSamples:questions.length,naturalSamples:questions.length,mentions:0,
      comparisonScope:'a'.repeat(64),questions:questions.map(question=>({question,kind:'natural',samples:1,mentions:0}))};
    store.finish(run.id,now,{metrics:{target:'新亦源',totalSamples:questions.length,days:[detail]}});
  };
  service.start({platforms:['wenxin']});
  const next=['改写后的题','保留题','新问题'];
  now=Date.parse('2026-11-23T10:00:00+08:00');
  service.updateQuestions({scope:'shared',questions:next,rewrites:[{from:'短题',to:'改写后的题'}]});
  finish('2026-11-19',initial);
  service.start({platforms:['wenxin']});
  service.updateQuestions({scope:'shared',questions:['后来版本']});
  finish('2026-11-23',next);
  const {createWeeklyReports}=await import('../lib/monitor-reports.mjs');
  const reports=createWeeklyReports({root:'/dev/null/empty',now:()=>now,samples:(from,until)=>store.sampleDays(from,until)});
  const weekly=reports.summary('2026-11-23');
  assert.deepEqual(weekly.questions.map(q=>[q.question,q.platforms[0].questionChange]),[
    ['改写后的题',{type:'rewrite',from:['短题']}],['保留题',{type:'repeat'}],['新问题',{type:'added'}],
  ]);
  assert.equal(weekly.change.matchedPairs,1);
  const {renderWeeklyBody}=await import('../public/monitor-weekly.mjs');
  const html=renderWeeklyBody(weekly,String);
  for(const label of ['改写题','前周原题：短题','原题复测','新增题'])assert.ok(html.includes(label));
  const earlier=reports.summary('2026-11-16');
  assert.ok(earlier.questions.every(q=>q.platforms[0].questionChange.type==='noBaseline'));
  await service.close();
});

test('历史汇总缺少逐题明细时不推断新增或改写',async()=>{
  const {createWeeklyReports}=await import('../lib/monitor-reports.mjs');
  const row=(day,questions)=>({day,platform:'doubao',totalSamples:2,naturalSamples:2,mentions:0,
    questions:questions.map(question=>({question,kind:'natural',mentions:0,samples:1}))});
  const before=row('2026-11-19',['场景非常相似的旧题']);
  const after=row('2026-11-23',['场景非常相似的新题','新增范围未知']);
  const reports=createWeeklyReports({root:'/dev/null/empty',now:()=>Date.parse('2026-11-25'),samples:()=>[before,after]});
  assert.ok(reports.summary('2026-11-23').questions.every(q=>q.platforms[0].questionChange.type==='incomplete'));
  before.totalSamples=before.naturalSamples=1;
  assert.ok(reports.summary('2026-11-23').questions.every(q=>q.platforms[0].questionChange.type==='firstSeen'));
});

test('周六采集后同日调整排期，下周首次采到的已登记新增题以两次冻结版本认定', async t=>{
  const {store}=memoryStore(t);
  let now=Date.parse('2026-11-20T18:00:00+08:00');
  const service=createMonitorService(store,{enabled:false,now:()=>now,defaultQuestions:['通用题']});
  const defaults=service.snapshot().platforms.find(p=>p.id==='wenxin').rule;
  const schedule=store.saveSchedule({name:'周六复测',platforms:['wenxin'],frequency:'weekly',weekday:6,time:'09:00',
    executor:'codex',repeat:1,questions:['原句','上周题']},null,now);
  const collect=day=>{
    now=Date.parse(day+'T09:00:00+08:00');
    store.due(defaults,now);
    const run=store.claim(now);
    const qs=run.rule.questions;
    store.finish(run.id,now,{metrics:{target:'新亦源',totalSamples:qs.length,days:[{
      day,totalSamples:qs.length,naturalSamples:qs.length,mentions:0,comparisonScope:'a'.repeat(64),
      questions:qs.map(question=>({question,kind:'natural',samples:1,mentions:0})),
    }]}});
  };
  collect('2026-11-21');
  store.saveSchedule({questions:['原句','周六新加题','下周改写题'],rewrites:[{from:'上周题',to:'下周改写题'}]},schedule.id,now);
  collect('2026-11-28');
  const {createWeeklyReports}=await import('../lib/monitor-reports.mjs');
  const reports=createWeeklyReports({root:'/dev/null/empty',now:()=>now,samples:(from,until)=>store.sampleDays(from,until)});
  const observed=reports.summary('2026-11-23').questions.map(q=>q.platforms[0].questionChange);
  assert.deepEqual(observed,[{type:'repeat'},{type:'added'},{type:'rewrite',from:['上周题']}]);
  await service.close();
});
