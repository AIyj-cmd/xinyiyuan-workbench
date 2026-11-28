import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createWeeklyReports, lastWeek, recentQuestionsSync } from '../lib/monitor-reports.mjs';

function archive(sampledAt, hits) {
  const row=(name,num)=>'<tr><td>'+name+'<small>网页</small></td><td><strong>0%</strong><small>'+num+'/16题</small></td></tr>';
  return '<main><h1>GEO 周报</h1><div class="meta">采集：'+sampledAt+'</div><div class="cards"><div>采集样本<b>40</b></div></div>'+
    '<section id="competition"><table><tr><th>平台</th><th>新亦源提及</th></tr>'+row('豆包',hits)+row('元宝',0)+'</table></section>'+
    '<section id="matrix"><table><tr><td><strong>Q01</strong>如何选仓？<small>自然选型</small></td></tr></table></section></main>';
}

test('跨月与跨年的周报使用北京时间上一完整自然周',()=>{
  for(const [now,start,end] of [
    ['2026-11-22T23:59:59+08:00','2026-11-09','2026-11-15'],
    ['2026-11-23T00:00:00+08:00','2026-11-16','2026-11-22'],
    ['2027-01-04T00:00:00+08:00','2026-12-28','2027-01-03'],
  ]){const w=lastWeek(Date.parse(now));assert.equal(w.start,start);assert.equal(w.end,end);}
});

test('定时采集轮次保留跨周样本的实际日期，仍归属于原定周次',async t=>{
  const root=await mkdtemp(join(tmpdir(),'xyy-geo-round-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const monday='2026-11-23', schedule='03701794-3013-4a17-bdbd-7be048fc16d2';
  const occurrence=Date.parse('2026-11-28T09:00:00+08:00');
  const row=(platform,day)=>({platform,day,totalSamples:1,naturalSamples:1,mentions:1,
    questions:[{question:'选仓怎么核对？',kind:'natural',samples:1,mentions:1}]});
  const reports=createWeeklyReports({root,now:()=>Date.parse('2026-11-30T08:00:00+08:00'),
    samples:()=>[row('wenxin','2026-11-26')],roundSamples:(id,at)=>{
      assert.equal(id,schedule);assert.equal(at,occurrence);
      return [row('doubao','2026-11-28'),row('qianwen','2026-11-30')];
    }});
  const round=reports.round(monday,schedule,occurrence);
  assert.equal(round.start,monday);assert.equal(round.end,'2026-11-29');
  assert.equal(round.sampledAt,'2026-11-30');
  assert.deepEqual(round.round,{scheduleId:schedule,occurrence,sampledFrom:'2026-11-28',sampledThrough:'2026-11-30'});
  assert.equal(round.totalSamples,2);assert.deepEqual(round.platforms.map(p=>p.id),['doubao','qianwen']);
  assert.equal(reports.summary(monday).totalSamples,1);
  assert.throws(()=>reports.round(monday,schedule,occurrence+7*86400000),{status:400});
});

test('以采集日匹配报告、按题数汇总、缺周显示空态，原文附件限定同一周目录',async t=>{
  const root=await mkdtemp(join(tmpdir(),'xyy-geo-week-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'11月','第三周');await mkdir(dir,{recursive:true});
  await writeFile(join(dir,'本期GEO周报.html'), archive('2026/11/22 19:00',8));
  await writeFile(join(dir,'旧GEO周报.html'), archive('2025/11/22 18:00',12));
  await writeFile(join(dir,'豆包-20题采集原文.html'),'资料');
  await symlink(join(root,'11月'),join(dir,'文心-20题采集原文.html'));
  const reports=createWeeklyReports({root,now:()=>Date.parse('2026-11-24T12:00:00+08:00')});
  assert.deepEqual(recentQuestionsSync(root),['如何选仓？']);
  const summary=reports.summary();
  assert.equal(summary.totalSamples,40);assert.equal(summary.naturalSamples,32);assert.equal(summary.mentions,8);
  assert.equal(summary.mentionRate,25);assert.equal(summary.platforms[1].rate,0);
  assert.equal(reports.file('2026-11-16').name,'本期GEO周报.html');
  assert.equal(reports.file('2026-11-16','豆包-20题采集原文.html').name,'豆包-20题采集原文.html');
  for(const name of ['../秘密.html','文心-20题采集原文.html','旧GEO周报.html'])assert.throws(()=>reports.file('2026-11-16',name),{status:404});
  assert.throws(()=>reports.file('2026-11-18'),{status:400});
  const empty=createWeeklyReports({root,now:()=>Date.parse('2026-12-05')}).summary();
  assert.equal(empty.available,false);assert.equal(empty.mentionRate,null);
  const actual=createWeeklyReports({root,now:()=>Date.parse('2026-12-05'),samples:()=>[
    {platform:'wenxin',day:'2026-11-24',totalSamples:2,naturalSamples:1,mentions:1},
    {platform:'wenxin',day:'2026-11-25',totalSamples:3,naturalSamples:2,mentions:1},
  ]}).summary();
  assert.equal(actual.source,'runs');assert.equal(actual.totalSamples,5);assert.equal(actual.mentionRate,66.67);
});

test('历史矩阵与较晚的采集按平台和日期并入周报，同日覆盖一次，品牌判断和旧数据不会补零',async t=>{
  const root=await mkdtemp(join(tmpdir(),'xyy-geo-rich-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const makeArchive=date=>'<div class="meta">'+date+'</div><div class="cards"><div>采集样本<b>2</b></div></div>'+
    '<section id="appendix"><table><tr><th>平台</th><th>样本</th><th>采集时间</th></tr><tr><td>豆包</td><td>2 / 2</td><td>'+date+'</td></tr></table></section>'+
    '<section id="competition"><table><tr><th>平台</th><th>新亦源提及</th><th>宝时提及</th></tr><tr><td>豆包</td><td><small>1/1题</small></td><td><small>0/1题</small></td></tr></table></section>'+
    '<section id="groups"><table><tr><th>场景</th><th>题号</th></tr><tr><td>服装仓储</td><td>Q1–Q1</td></tr></table></section>'+
    '<section id="matrix"><table><tr><th>问题</th><th>豆包</th></tr><tr><td><strong>Q01</strong>选仓？<small>自然选型</small></td><td>仅新亦源</td></tr><tr><td><strong>Q02</strong>新亦源品牌？<small>品牌验证</small></td><td>待核实</td></tr></table></section>'+
    '<section id="sources"><table><tr><th>平台</th><th>来源记录</th></tr><tr><td>豆包</td><td>0</td></tr></table></section>';
  await writeFile(join(root,'第三周周报.html'),makeArchive('2026/11/19'));
  const live={platform:'doubao',day:'2026-11-21',totalSamples:2,naturalSamples:2,mentions:0,
    questions:[{question:'选仓？',kind:'natural',samples:2,mentions:0}],competitor:{name:'宝时',mentions:1},
    sources:{knownSamples:2,citedSamples:1,links:1,domains:[{domain:'56xyy.com',count:1}]}};
  const rows=[live,{...live,day:'2026-11-19'},{platform:'wenxin',day:'2026-11-21',totalSamples:1,naturalSamples:1,mentions:1}];
  const reports=createWeeklyReports({root,now:()=>Date.parse('2026-11-24'),samples:()=>rows,sampleWeeks:()=>['2026-11-16']});
  const w=reports.summary();
  assert.equal(w.source,'mixed');assert.equal(w.totalSamples,5);assert.equal(w.naturalSamples,4);assert.equal(w.brandSamples,1);
  assert.equal(w.mentionRate,50);assert.deepEqual(w.competitor,{name:'宝时',hits:1,total:3,rate:33.33});
  assert.equal(w.questions[0].mentions,1);assert.equal(w.questions[0].samples,3);assert.equal(w.questions[1].mentions,null);
  assert.equal(w.questionCount,null);assert.equal(w.questionDetailComplete,false);
  assert.equal(w.sources.links,1);assert.equal(w.sources.coverage,'partial');assert.equal(w.sources.knownSamples,null);
  assert.deepEqual(w.sources.domains,[{domain:'56xyy.com',count:1}]);
  assert.equal(w.platforms.find(p=>p.id==='wenxin').sourceLinks,null);
  assert.equal(w.platforms.find(p=>p.id==='doubao').comparisonMethod,null);
  assert.equal(w.platforms.find(p=>p.id==='wenxin').comparisonMethod,null);
  assert.deepEqual(w.scenarios,[{name:'服装仓储',questionCount:1,mentions:1,samples:3,rate:33.33}]);
  assert.equal(w.change,null);
  assert.deepEqual(reports.weeks(),[{start:'2026-11-23',end:'2026-11-29',available:false},{start:'2026-11-16',end:'2026-11-22',available:true}]);
  assert.equal(reports.summary('2026-11-23').available,false);
  assert.throws(()=>reports.summary('2026-11-30'),{status:400});
  assert.throws(()=>reports.summary('2026-11-20'),{status:400});
  const onlyRuns=createWeeklyReports({root:join(root,'empty'),now:()=>Date.parse('2026-11-24'),samples:()=>[live]});
  const auto=onlyRuns.summary();
  assert.ok(auto.actions.some(a=>a.text.includes('选仓？')&&a.text.includes('豆包')));
  assert.equal(auto.questionCount,1);assert.equal(auto.sources.coverage,'complete');assert.equal(auto.competitor.rate,50);

  // Distinct questions on the exact same platform/day are separately countable. Near-identical
  // punctuation, partially overlapping batches and incomplete breakdowns retain the original coverage.
  const sameDay={...live,day:'2026-11-19'};
  rows.push({...sameDay,questions:[{question:'换仓交接？',kind:'natural',samples:2,mentions:0}]},
    {...sameDay,questions:[{question:' 选 仓 ? ',kind:'natural',samples:1,mentions:0},{question:'按票报价？',kind:'natural',samples:1,mentions:0}]},
    {...sameDay,questions:[{question:'只有一条明细？',kind:'natural',samples:1,mentions:0}]});
  const updated=reports.summary('2026-11-16');
  assert.equal(updated.totalSamples,7);assert.equal(updated.naturalSamples,6);assert.equal(updated.mentions,2);
  assert.match(updated.note,/6 个工作台样本所在题单/);
  assert.ok(updated.questions.some(q=>q.question==='换仓交接？'));assert.ok(!updated.questions.some(q=>q.question==='按票报价？'));
  const original=structuredClone(reports.original('2026-11-16'));
  await rm(join(root,'第三周周报.html'));
  assert.equal(reports.original('2026-11-16'),null);
  assert.deepEqual(reports.summary('2026-11-16',{fallbackOriginal:original}),{...updated,reportUrl:null});
  assert.equal(reports.summary('2026-11-23',{fallbackOriginal:original}).available,false);
});

test('工作台周报目录不重复导入，环比只比较相邻周的原题和相同次数的有效自然回答',async t=>{
  const root=await mkdtemp(join(tmpdir(),'xyy-week-change-'));t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'工作台周报'));
  await writeFile(join(root,'工作台周报','已生成周报.html'),archive('2026/11/22',2));
  const natural=(question,samples,mentions)=>({question,samples,mentions,kind:'natural'});
  const comparisonScope='a'.repeat(64);
  const rows=[
    {platform:'doubao',day:'2026-11-21',comparisonScope,totalSamples:6,naturalSamples:6,mentions:3,questions:[
      natural('如何选仓？',2,2),natural('换仓怎么做？',1,1),natural('订单如何交接？',2,0),natural('怎样盘点？',1,null)]},
    {platform:'doubao',day:'2026-11-12',comparisonScope,totalSamples:5,naturalSamples:5,mentions:1,questions:[
      natural('如何选仓？',2,1),natural('换仓怎么做?',1,0),natural('订单如何交接？',1,0),natural('怎样盘点？',1,0)]},
    {platform:'wenxin',day:'2026-11-11',totalSamples:1,naturalSamples:1,mentions:0}];
  const reports=createWeeklyReports({root,now:()=>Date.parse('2026-11-24'),samples:()=>rows});
  const current=reports.summary('2026-11-16');
  assert.equal(current.source,'runs');assert.equal(current.mentionRate,50);
  assert.deepEqual(current.change,{previousStart:'2026-11-09',deltaPoints:50,platformCount:1,matchedPairs:1,
    previous:{mentions:1,naturalSamples:2},current:{mentions:2,naturalSamples:2}});
  assert.equal(current.platforms[0].deltaPoints,50);
  assert.match(current.note,/1 个平台的 1 组同方式同题.*前周 1\/2，本周 2\/2/);
  assert.equal(current.competitor,null);assert.equal(current.sources.links,null);assert.equal(current.sources.coverage,'unavailable');
});

test('相同网页采集标签下也须前后周同一配置，跳过混用配置和旧样本缺少配置的站点',async t=>{
  const root=await mkdtemp(join(tmpdir(),'xyy-week-comparison-scope-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const scope='a'.repeat(64),different='b'.repeat(64);
  const row=(platform,day,comparisonScope,mentions,question='选仓看什么？')=>({platform,day,comparisonScope,
    totalSamples:1,naturalSamples:1,mentions,questions:[{question,kind:'natural',samples:1,mentions}]});
  const previous='2026-11-14',current='2026-11-21';
  const reports=createWeeklyReports({root,now:()=>Date.parse('2026-11-24'),samples:()=>[
    row('doubao',previous,scope,0),row('doubao',current,scope,1),
    row('yuanbao',previous,scope,0),row('yuanbao',current,different,1),
    row('wenxin',previous,scope,0),row('wenxin',current,scope,1),row('wenxin',current,different,1,'验货怎么做？'),
    row('qianwen',previous,undefined,0),row('qianwen',current,scope,1),
    row('deepseek',previous,scope,0),row('deepseek',current,scope,1),row('deepseek',current,undefined,1,'什么是验货？'),
  ]});
  const result=reports.summary('2026-11-16');
  assert.equal(result.naturalSamples,7);assert.equal(result.mentions,7);
  assert.deepEqual(result.change,{previousStart:'2026-11-09',deltaPoints:100,platformCount:1,matchedPairs:1,
    previous:{mentions:0,naturalSamples:1},current:{mentions:1,naturalSamples:1}});
  assert.ok(result.platforms.every(platform=>platform.method==='网页 · 工作台采集'));
  assert.deepEqual(result.platforms.map(p=>[p.id,p.comparisonScope,p.deltaPoints]),[
    ['doubao',scope,100],['yuanbao',different,null],['wenxin',null,null],['deepseek',null,null],['qianwen',scope,null],
  ]);
});

test('五平台历史周报保留快照，只对四个采集方式一致的平台计算自然提及变化',async t=>{
  const root=await mkdtemp(join(tmpdir(),'xyy-week-cohort-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const names=['豆包','元宝','文心','DeepSeek API','千问'];
  function historical(date,hits,deepseekMethod){
    const methods=['网页 · 当前账号','网页 · 当前账号','网页 · 当前账号',deepseekMethod,'API · 原生联网'];
    const totals=names.map((name,i)=>'<tr><td>'+name+'<small>'+methods[i]+'</small></td><td><small>'+hits[i]+'/16题</small></td></tr>').join('');
    const headers='<tr><th>问题</th>'+names.map(name=>'<th>'+name+'</th>').join('')+'</tr>';
    const questions=Array.from({length:16},(_,i)=>'<tr><td><strong>Q'+(i+1)+'</strong>问题 '+(i+1)+'？<small>自然选型</small></td>'+
      hits.map(count=>'<td>'+(i<count?'仅新亦源':'均未提及')+'</td>').join('')+'</tr>').join('');
    return '<div class="meta">'+date+'</div><div class="cards"><div>采集样本<b>100</b></div></div>'+
      '<section id="competition"><table><tr><th>平台</th><th>新亦源提及</th></tr>'+totals+'</table></section>'+
      '<section id="matrix"><table>'+headers+questions+'</table></section>';
  }
  await Promise.all([
    writeFile(join(root,'第二周周报.html'),historical('2026/11/14',[6,12,10,10,3],'API · 外部检索辅助')),
    writeFile(join(root,'第三周周报.html'),historical('2026/11/22',[8,15,8,9,8],'API · 原生联网')),
  ]);
  const reports=createWeeklyReports({root,now:()=>Date.parse('2026-11-25'),samples:()=>[
    {platform:'deepseek',day:'2026-11-24',comparisonScope:'c'.repeat(64),totalSamples:1,naturalSamples:1,mentions:1,
      questions:[{question:'问题 1？',kind:'natural',samples:1,mentions:1}]},
    {platform:'qianwen',day:'2026-11-24',comparisonScope:'c'.repeat(64),totalSamples:1,naturalSamples:1,mentions:1,
      questions:[{question:'问题 1？',kind:'natural',samples:1,mentions:1}]},
  ]});
  const historicalWeek=reports.summary('2026-11-16');
  assert.equal(historicalWeek.totalSamples,100);assert.equal(historicalWeek.mentionRate,60);
  assert.deepEqual(historicalWeek.change,{previousStart:'2026-11-09',deltaPoints:12.5,platformCount:4,matchedPairs:64,
    previous:{mentions:31,naturalSamples:64},current:{mentions:39,naturalSamples:64}});
  assert.equal(historicalWeek.platforms.find(p=>p.id==='deepseek').deltaPoints,null);
  assert.equal(historicalWeek.platforms.find(p=>p.id==='qianwen').deltaPoints,31.25);

  const liveWeek=reports.summary('2026-11-23');
  assert.equal(liveWeek.mentionRate,100);
  assert.equal(liveWeek.change,null);
  assert.ok(liveWeek.platforms.every(p=>p.deltaPoints===null));
  assert.match(liveWeek.note,/暂无前周可比数据/);
});

test('单次采集报告使用真实实体和样本日，只有旧汇总时缺失明细保持未知',async()=>{
  const {combineRunStatistics}=await import('../lib/monitor/weekly-statistics.mjs');
  const run={platform:'doubao',finishedAt:Date.parse('2026-11-25T00:01:00+08:00')};
  const older=combineRunStatistics(run,{target:'样本企业',totalSamples:6,naturalSamples:4,mentions:1});
  assert.deepEqual([older.kind,older.start,older.end,older.platformName,older.mentionRate],['run','2026-11-25','2026-11-25','豆包',25]);
  assert.equal(older.platforms[0].hits,1);assert.equal(older.brandSamples,2);
  assert.equal(older.questionCount,null);assert.equal(older.sources.knownSamples,null);
  assert.ok(older.insights[0].includes('样本企业'));
  assert.ok(![...older.insights,...older.actions.map(a=>a.text)].join('').match(/新亦源|本周|下周|元宝/));
  const current=combineRunStatistics(run,{target:'样本企业',totalSamples:2,naturalSamples:2,mentions:1,days:[
    {day:'2026-11-23',totalSamples:1,naturalSamples:1,mentions:1,questions:[{question:'供应商选哪家？',kind:'natural',samples:1,mentions:1}]},
    {day:'2026-11-24',totalSamples:1,naturalSamples:1,mentions:0,questions:[{question:'供应商选哪家？',kind:'natural',samples:1,mentions:0}]}
  ]});
  assert.equal(current.start,'2026-11-23');assert.equal(current.end,'2026-11-24');
  assert.equal(current.questionCount,1);assert.equal(current.questions[0].mentions,1);assert.equal(current.questions[0].samples,2);
  assert.ok(current.actions[0].text.includes('本次 1/2 个回答提及样本企业'));
  assert.ok(!JSON.stringify(current.actions).includes('补齐平台'));
});
