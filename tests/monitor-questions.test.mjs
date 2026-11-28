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
  db.exec('CREATE TABLE monitor_rules(platform TEXT PRIMARY KEY,rule TEXT NOT NULL)');
  const legacy=db.prepare('INSERT INTO monitor_rules(platform,rule) VALUES(?,?)');
  legacy.run('doubao',JSON.stringify({questions:original,repeat:3}));
  legacy.run('wenxin',JSON.stringify({questions:specific,repeat:4}));
  const service=createMonitorService(store,{defaultQuestions:original});
  assert.deepEqual(service.questionBank(),{shared:original,overrides:{wenxin:specific}});
  service.updateQuestions({scope:'shared',questions:['新的通用题']});
  const legacyRules=db.prepare('SELECT rule FROM monitor_rules ORDER BY platform').all().map(row=>JSON.parse(row.rule));
  assert.deepEqual(legacyRules,[{questions:original,repeat:3},{questions:specific,repeat:4}]);
  let sourceReads=0;
  const reopened=createMonitorService(store,{defaultQuestions:()=>{
    sourceReads++;
    throw new Error('周报已移走');
  }});
  assert.deepEqual(reopened.questionBank(),{shared:['新的通用题'],overrides:{wenxin:specific}});
  assert.equal(sourceReads,0);
});

test('首次导入周报题单保留前 100 道有效题，跳过重复、空白及过长项',async t=>{
  const {store}=memoryStore(t);
  const numbered=Array.from({length:110},(_,i)=>'有效题'+(i+1));
  const service=createMonitorService(store,{defaultQuestions:()=>[
    null,'   ', '无效题'.repeat(400),'  一个问题\n如何执行？ ', '一个问题 如何执行？',...numbered,
  ]});
  const expected=['一个问题 如何执行？',...numbered.slice(0,99)];
  assert.deepEqual(service.questionBank().shared,expected);
  service.updateQuestions({scope:'shared',questions:expected.slice(0,2)});
  assert.equal(service.snapshot().questionBank.shared.length,2);
});

test('来源异常时用内置题初始化',async t=>{
  const {store}=memoryStore(t);
  const service=createMonitorService(store,{defaultQuestions:()=>{throw new Error('周报不可读');}});
  const {shared}=service.questionBank();
  assert.ok(shared.length>0);
  assert.ok(shared.every(item=>typeof item==='string'&&item.length>0));
});

test('同一题单的并发修改不会互相覆盖，其他平台可独立编辑',async t=>{
  const {store}=memoryStore(t);
  const service=createMonitorService(store,{defaultQuestions:['原问题']});
  const save=(scope,previous,questions)=>service.updateQuestions({scope,previous,questions});
  save('shared',['原问题'],['通用甲']);
  assert.throws(()=>save('shared',['原问题'],['通用乙']),error=>error.status===409);
  save('shared',['原问题'],['通用甲']); // Retrying a successful save is idempotent.
  save('qianwen',null,['千问专用']);
  assert.deepEqual(save('wenxin',null,['文心专用']),{shared:['通用甲'],overrides:{qianwen:['千问专用'],wenxin:['文心专用']}});
  assert.throws(()=>save('qianwen',['旧版专用'],null),error=>error.status===409);
  assert.equal(save('qianwen',['千问专用'],null).overrides.qianwen,undefined);
});

test('题库 HTTP 接口规范化问题，错误请求保留原题库，修改结果反映在监测总览',async t=>{
  const server=createWorkbenchServer({databasePath:':memory:',monitorOptions:{defaultQuestions:['原题']}});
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
  assert.equal(overview.platforms.length,5);
  assert.deepEqual(await (await put('doubao',null)).json(),{shared:['新问题','另一个问题'],overrides:{}});
});

test('题单版本记录真实生效范围和显式改写，保存重试和重启不会重复留档',async t=>{
  const {store}=memoryStore(t);
  let now=Date.parse('2026-11-23T10:00:00+08:00');
  const initial=['原题甲','保留题','原题乙'];
  const opts={defaultQuestions:initial,now:()=>now};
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
  assert.equal(history('wenxin').length,3);
  const invalid={scope:'shared',questions:['别的题'],rewrites:[{from:'不存在的题',to:'别的题'}]};
  assert.throws(()=>service.updateQuestions(invalid),{status:400});
  assert.deepEqual(service.questionBank().shared,changed.questions);
  assert.deepEqual(history('shared',latest.id).map(v=>v.id),[baseline.id]);
  const reopened=createMonitorService(store,opts);
  assert.deepEqual(reopened.questionHistory('shared').versions,[latest,baseline]);
});

test('历史采集按留存的题单版本识别改写、原题和新增题',async t=>{
  const {db,store}=memoryStore(t);
  const initial=['保留题','短题','无关原题'], next=['改写后的题','保留题','新问题'];
  let now=Date.parse('2026-11-19T10:00:00+08:00');
  const service=createMonitorService(store,{defaultQuestions:initial,now:()=>now});
  function seed(day,week,questions) {
    const version=service.questionHistory('wenxin').versions[0].id;
    const instant=Date.parse(day+'T00:00:00+08:00');
    const detail={day,totalSamples:questions.length,naturalSamples:questions.length,mentions:0,
      comparisonScope:'a'.repeat(64),questions:questions.map(question=>({question,kind:'natural',samples:1,mentions:0}))};
    db.prepare("INSERT INTO monitor_runs(id,platform,status,source,created,rule,total) VALUES(?,'wenxin','done','manual',?,'{}',?)")
      .run(day,instant,questions.length);
    db.prepare('INSERT INTO monitor_run_question_versions(run_id,version) VALUES(?,?)').run(day,version);
    db.prepare("INSERT INTO monitor_sample_days VALUES(?,'wenxin','新亦源',?,?,?)").run(day,instant,week,JSON.stringify(detail));
  }
  seed('2026-11-19','2026-11-16',initial);
  now=Date.parse('2026-11-23T10:00:00+08:00');
  service.updateQuestions({scope:'shared',questions:next,rewrites:[{from:'短题',to:'改写后的题'}]});
  seed('2026-11-23','2026-11-23',next);
  service.updateQuestions({scope:'shared',questions:['后来版本']});
  const {createWeeklyReports}=await import('../lib/monitor-reports.mjs');
  const reports=createWeeklyReports({root:'/dev/null/empty',now:()=>now,samples:service.weeklySamples});
  const weekly=reports.summary('2026-11-23');
  assert.deepEqual(weekly.questions.map(q=>[q.question,q.platforms[0].questionChange]),[
    ['改写后的题',{type:'rewrite',from:['短题']}],['保留题',{type:'repeat'}],['新问题',{type:'added'}],
  ]);
  assert.equal(weekly.change.matchedPairs,1);
  const earlier=reports.summary('2026-11-16');
  assert.ok(earlier.questions.every(q=>q.platforms[0].questionChange.type==='noBaseline'));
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
