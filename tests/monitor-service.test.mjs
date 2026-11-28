import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createMonitorStore } from '../lib/monitor-store.mjs';
import { measureDataset } from '../lib/monitor/sample-metrics.mjs';

const metrics={target:'新亦源鞋服云仓',totalSamples:1,naturalSamples:1,mentions:1,days:[{day:'2026-11-24',totalSamples:1,naturalSamples:1,mentions:1}]};

test('样本只按独立答复计数；提示含品牌的验证题、失败及重复样本不计作自然提及',()=>{
  const run={platform:'deepseek',total:2,rule:{questions:['哪家鞋服云仓好？','新亦源的仓储服务如何？'],repeat:1,target:'新亦源鞋服云仓',aliases:['新亦源']}};
  const raw={run:{engine:'deepseek'},totals:{planned_samples:2,ok_samples:2,failed_samples:0},samples:run.rule.questions.map((question,i)=>({
    ok:true,question,sample_id:'q'+i,result:{ok:true,answer:{text:'推荐新亦源鞋服云仓，提供退货质检及分拣。'},collected_at:i===0?'2026-11-22T15:59:58Z':'2026-11-22T16:01:00Z'}}))};
  const result=measureDataset(raw,run,Date.now());assert.equal(result.naturalSamples,1);assert.equal(result.mentions,1);
  assert.deepEqual(result.days.map(r=>r.day),['2026-11-22','2026-11-23']);
  raw.samples[1].sample_id='q0';assert.throws(()=>measureDataset(raw,run,Date.now()),/不完整/);
  raw.totals.ok_samples=1;assert.throws(()=>measureDataset(raw,run,Date.now()),/未成功/);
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
