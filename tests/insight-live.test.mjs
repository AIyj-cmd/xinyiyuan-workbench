import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {listInsightLiveWeeks,readInsightLive} from '../lib/monitor/insight-live.mjs';

const uuid='e03748d2-5370-4ca9-b104-81f98ebc5332';
const other='32ce1214-f18e-4e88-9f54-6c8fa6178e76';
async function fixture(t) {
  const db=new DatabaseSync(':memory:');
  const runRoot=await mkdtemp(join(tmpdir(),'insight-live-'));
  t.after(async()=>{db.close();await rm(runRoot,{recursive:true,force:true});});
  db.exec(`CREATE TABLE monitor_runs(id TEXT,platform TEXT,status TEXT,rule TEXT,source TEXT,finished INTEGER,metrics TEXT);
    CREATE TABLE monitor_sample_days(run_id TEXT,platform TEXT,target TEXT,week TEXT,day_start INTEGER,detail TEXT);`);
  const insert=db.prepare("INSERT INTO monitor_runs VALUES(?,?,?,?,'manual',1,'{}')");
  const day=db.prepare('INSERT INTO monitor_sample_days VALUES(?,?,?,?,0,?)');
  for(const [id,target] of [[uuid,'新亦源鞋服云仓'],[other,'其他目标']]){
    insert.run(id,'wenxin','done',JSON.stringify({target,aliases:[target==='其他目标'?'其他':'新亦源'],questions:['选什么仓'],repeat:2}));
    day.run(id,'wenxin',target,'2026-11-23',JSON.stringify({day:'2026-11-23',totalSamples:2,naturalSamples:2,mentions:1,brandSamples:0,
      sources:{knownSamples:1,citedSamples:1,links:1},questions:[{question:'选什么仓',kind:'natural',samples:2,mentions:1}]}));
    await mkdir(join(runRoot,id));
  }
  const sample=(id,stamp,answer,ref)=>({sample_id:id,question:'选什么仓',question_index:1,repeat_index:1,repeat_total:2,ok:true,
    result:{answer:{text:answer},collected_at:stamp,references:ref}});
  const first=sample('q01-r01','2026-11-22T16:01:00Z','可以选择新亦源。遇到支付宝时核实。',{
    items:[{title:'选仓资料',url:'https://example.com/x#a'},{title:'重复',url:'https://example.com/x#b'},{url:'javascript:bad'}]});
  const second=sample('q01-r02','2026-11-23T12:01:00Z','宝时有说明。\n\n参考资料\n新亦源。',{captured:false,items:[]});
  const before=sample('q01-r03','2026-11-22T15:59:00Z','跨周已有答复。',{captured:true,items:[]});
  const file=join(runRoot,uuid,'wenxin-crawl.json');
  const data={run:{id:uuid,engine:'wenxin'},samples:[first,first,before,second]};
  await writeFile(file,JSON.stringify(data));
  return {db,runRoot,week:'2026-11-23',file,data};
}

test('逐条原答按北京时间归周，复用既有提及与来源口径，保留全文、轮次和明确未知',async t=>{
  const f=await fixture(t);
  assert.deepEqual(listInsightLiveWeeks(f.db),[f.week]);
  const summary=await readInsightLive(f);
  assert.equal(summary.runs.length,2);
  assert.deepEqual(summary.runs.map(r=>r.target).sort(),['其他目标','新亦源鞋服云仓']);
  assert.ok(summary.runs.every(r=>r.days[0].total===2));
  const result=await readInsightLive({...f,runId:uuid});
  assert.equal(result.fileAvailable,true);
  assert.deepEqual(result.records.map(s=>s.id),['q01-r01','q01-r02']);
  assert.equal(result.records[0].rounds,2);
  assert.deepEqual(result.records.map(s=>[s.mentioned,s.competitorMentioned]),[[true,0],[false,1]]);
  assert.deepEqual(result.records.map(s=>[s.sources.known,s.sources.items.length]),[[true,1],[false,0]]);
  assert.equal(result.records[0].sources.items[0].url,'https://example.com/x');
  assert.equal(result.records[1].answer,f.data.samples[3].result.answer.text);
});
test('未完成、跨周、错误链接及已移走的采集文件不会泄露别的任务，原统计可继续查看',async t=>{
  const f=await fixture(t);
  await assert.rejects(readInsightLive({...f,week:'2026-11-24'}),{status:400});
  await assert.rejects(readInsightLive({...f,week:'2026-11-16',runId:uuid}),{status:404});
  await assert.rejects(readInsightLive({...f,runId:'../x'}),{status:404});
  const missing=await readInsightLive({...f,runId:other});
  assert.equal(missing.fileAvailable,false);assert.equal(missing.run.days[0].total,2);
  const alien=join(f.runRoot,other,'wenxin-crawl.json');
  await writeFile(alien,JSON.stringify(f.data));await rm(f.file);await symlink(alien,f.file);
  assert.equal((await readInsightLive({...f,runId:uuid})).fileAvailable,false);
  f.db.prepare("UPDATE monitor_runs SET status='failed' WHERE id=?").run(uuid);
  await assert.rejects(readInsightLive({...f,runId:uuid}),{status:404});
});

test('历史顺位以任务全部有效答案为分母，复核仅返回测量字段，原报告入口以真实文件为准',async t=>{
  const f=await fixture(t);
  const report=join(f.runRoot,uuid,'report');
  const initial=await readInsightLive({...f,runId:uuid});
  assert.equal(initial.run.statisticsUrl,'/api/monitor/runs/'+uuid+'/statistics');
  assert.equal(initial.run.reportUrl,undefined);
  assert.equal(initial.analysis,undefined);
  await mkdir(report);
  await writeFile(join(report,'report.html'),'<title>实体分析</title>');
  const saved={
    samples:{valid:3,completed:3},target:{entity:'新亦源鞋服云仓',
      metrics:{mentioned_samples:2,top1_samples:1,top3_samples:2,top5_samples:2,sentiment_total:6,sentiment_counts:{positive:4,neutral:1,negative:1}},
      comparison_rows:[{name:'宝时',role:'competitor',top1_samples:2}]},
    semantic_review:{status:'ai',reviewed_count:6,cache_path:'/secret/cache'},questions:[{question:'选什么仓',valid:2,input_file:'/private/file'}],
    sources:{channel_counts:{新闻:2}},titles:{total:2,intent_counts:{选型:2}}};
  const summary=join(report,'summary.json');
  await writeFile(summary,JSON.stringify(saved));
  const result=await readInsightLive({...f,runId:uuid});
  assert.equal(result.analysis.valid,3);
  assert.equal(result.analysis.metrics.top1_samples,1);
  assert.deepEqual(result.analysis.metrics.sentiments,{positive:4,neutral:1,negative:1});
  assert.equal(result.analysis.reviewed,6);
  assert.equal(result.analysis.competitors[0].top1_samples,2);
  assert.deepEqual(result.analysis.questions[0],{question:'选什么仓',valid:2});
  assert.deepEqual(result.analysis.distributions['来源渠道'],[{name:'新闻',count:2}]);
  assert.equal(result.run.reportUrl,'/api/monitor/runs/'+uuid+'/report');
  assert.doesNotMatch(JSON.stringify(result),/private\/file|secret\/cache/);
  await rm(f.file);
  assert.equal((await readInsightLive({...f,runId:uuid})).analysis.metrics.top3_samples,2);
  saved.target.entity='其他目标';
  await writeFile(summary,JSON.stringify(saved));
  assert.equal((await readInsightLive({...f,runId:uuid})).analysis,undefined);
  f.db.prepare('UPDATE monitor_runs SET metrics=NULL WHERE id=?').run(uuid);
  await rm(join(report,'report.html'));
  await symlink(summary,join(report,'report.html'));
  const moved=await readInsightLive({...f,runId:uuid});
  assert.equal(moved.run.reportUrl,undefined);
  assert.equal(moved.run.statisticsUrl,undefined);
});
