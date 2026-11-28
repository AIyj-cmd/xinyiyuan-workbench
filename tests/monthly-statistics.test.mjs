import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWeeklyReports, weekBounds } from '../lib/monitor-reports.mjs';
import { readMonthlyStatistics } from '../lib/monitor/monthly-statistics.mjs';
import { combineWeekly } from '../lib/monitor/weekly-statistics.mjs';

const bounds=start=>weekBounds(start);
const day=(date,platform,mentions,naturalSamples,totalSamples)=>({day:date,platform,mentions,naturalSamples,totalSamples});
function sources(weeks,{original=null,days=[]}={}){
  return {
    archive:{weeks:()=>weeks,summary:start=>weeks.find(w=>w.start===start)},
    reports:{original:()=>original,archiveBatches:()=>original?[original]:[]},samples:()=>days,
  };
}

test('月度按原始次数汇总各平台和不同样本量的周，保留零提及和缺失分母',async ()=>{
  const first=combineWeekly(bounds('2026-11-02'),null,[day('2026-11-07','wenxin',2,4,5)]);
  const second=combineWeekly(bounds('2026-11-09'),null,[day('2026-11-14','wenxin',0,1,1),day('2026-11-14','doubao',0,3,4)]);
  const empty=combineWeekly(bounds('2026-11-16'),null,[]);
  const result=await readMonthlyStatistics('2026-11',sources([empty,second,first]));
  assert.equal(result.totalSamples,10);
  assert.equal(result.brandSamples,2);
  assert.equal(result.mentions,2);
  assert.equal(result.naturalSamples,8);
  assert.equal(result.mentionRate,25);
  assert.equal(result.sampledAt,'2026-11-14');
  assert.equal(Object.hasOwn(result,'evidence'),false);
  const live=await readMonthlyStatistics('2026-11',{...sources([empty,second,first]),includeEvidence:true});
  assert.deepEqual(live.evidence.map(e=>e.report.totalSamples),[5,5]);
  assert.deepEqual(live.evidence.map(e=>e.href),['#insights?week=2026-11-02','#insights?week=2026-11-09']);
  assert.ok(live.evidence.every(e=>!e.details));
  assert.deepEqual(result.weeks.map(w=>w.start),['2026-11-02','2026-11-09']);
  assert.equal(result.platforms.find(p=>p.id==='wenxin').rate,40);
  assert.equal(result.platforms.find(p=>p.id==='doubao').rate,0);

  const missing=await readMonthlyStatistics('2026-11',sources([first,{...second,totalSamples:null,brandSamples:null}]));
  assert.equal(missing.totalSamples,null);
  assert.equal(missing.brandSamples,null);
  assert.equal(missing.mentionRate,25);
  const none=await readMonthlyStatistics('2026-11',sources([empty]));
  assert.equal(none.available,false);
  assert.equal(none.totalSamples,null);
  assert.equal(none.mentions,null);
  assert.equal(none.mentionRate,null);
  assert.deepEqual(none.platforms,[]);
  for(const invalid of ['26-11','2026-00','2026-13','2026-1',null])await assert.rejects(readMonthlyStatistics(invalid,sources([])),{status:400});
});

test('跨月原报按标注采集日归入，工作台跨月回答按各自采集日归入，重叠回答只计一次',async ()=>{
  const week=bounds('2026-10-26');
  const original={title:'十月第五周',sampledAt:'2026-10-30',totalSamples:4,
    platforms:[{id:'wenxin',name:'文心',totalSamples:4,total:3,hits:2,sourceLinks:null,domains:[],
      sampledRange:['2026-10-30','2026-10-30']}],questionRows:[]};
  const archived=combineWeekly(week,original,[]);
  const october=await readMonthlyStatistics('2026-10',sources([archived],{original}));
  const november=await readMonthlyStatistics('2026-11',sources([archived],{original}));
  assert.equal(october.totalSamples,4);
  assert.equal(november.available,false);

  const days=[day('2026-10-30','wenxin',1,1,1),day('2026-10-31','doubao',0,1,1),day('2026-11-01','wenxin',1,2,3)];
  const mixed=combineWeekly(week,original,days);
  assert.equal(mixed.totalSamples,8);
  const src=sources([mixed],{original,days});
  const oct=await readMonthlyStatistics('2026-10',src);
  const nov=await readMonthlyStatistics('2026-11',src);
  assert.deepEqual([oct.totalSamples,oct.naturalSamples,oct.mentions,oct.mentionRate],[5,4,2,50]);
  assert.deepEqual([nov.totalSamples,nov.naturalSamples,nov.mentions,nov.mentionRate],[3,2,1,50]);
  assert.equal(oct.weeks[0].source,'mixed');
  assert.equal(nov.weeks[0].source,'runs');
  assert.equal(oct.totalSamples+nov.totalSamples,mixed.totalSamples);
  assert.equal(oct.sampledAt,'2026-10-31');
  assert.equal(nov.sampledAt,'2026-11-01');

  const missing=await readMonthlyStatistics('2026-11',sources([mixed]));
  assert.deepEqual(missing.unallocatedWeeks,['2026-10-26']);
  assert.equal(missing.totalSamples,null);
});

test('纯工作台跨年采集沿用北京时间日期，无自然回答时留空提及率',async ()=>{
  const days=[day('2026-12-31','doubao',0,0,1),day('2027-01-01','doubao',0,1,1)];
  const live=combineWeekly(bounds('2026-12-28'),null,days);
  const src=sources([live],{days});
  const dec=await readMonthlyStatistics('2026-12',src);
  const jan=await readMonthlyStatistics('2027-01',src);
  assert.deepEqual([dec.totalSamples,dec.brandSamples,dec.mentionRate],[1,1,null]);
  assert.deepEqual([jan.totalSamples,jan.brandSamples,jan.mentionRate],[1,0,0]);
});

test('同月工作台周的采样与完整周报吻合时可附原报复盘，额外样本不能共用整轮判断',async ()=>{
  const start='2026-11-23',sampledAt='2026-11-28';
  const original={roundWeek:start,title:'本轮完整周报',sampledAt,totalSamples:5,questionRows:[],
    platforms:[{id:'wenxin',name:'文心',totalSamples:5,total:4,hits:2,sourceLinks:null,domains:[]}]};
  const review={review:{headers:['类别','核对项','复盘结论'],rows:[[['复盘'],['案例'],['同轮结果']]]}};
  for(const total of [5,6]){
    const days=[day(sampledAt,'wenxin',2,4,total)];
    const week=combineWeekly(bounds(start),null,days);
    week.reportUrl='/api/monitor/weekly/report?week='+start;
    const src=sources([week],{days});
    src.reports.sourceDocument=()=>original;
    src.reports.evidenceTables=()=>review;
    const result=await readMonthlyStatistics('2026-11',{...src,includeEvidence:true});
    assert.equal(result.evidence[0].details,total===5?review:undefined);
    assert.equal(result.evidence[0].report.totalSamples,total);
  }
});

test('同周有多份原报但冻结快照的实采明细缺失，同月保留完整快照，跨月显式留缺',async ()=>{
  function savedWeek(start,sampledAt,liveDay){
    const original={title:'周报',sampledAt,totalSamples:4,questionRows:[],
      platforms:[{id:'doubao',name:'豆包',totalSamples:4,total:3,hits:2,sourceLinks:null,domains:[]}]};
    const snapshot=combineWeekly(bounds(start),original,[day(liveDay,'wenxin',3,5,6)]);
    const src=sources([snapshot],{original,days:[]});
    const extra={...original,title:'第二批',totalSamples:2,
      platforms:[{...original.platforms[0],totalSamples:2,total:2,hits:1}]};
    src.reports.archiveBatches=()=>[original,extra];
    return src;
  }
  const sameMonth=await readMonthlyStatistics('2026-11',savedWeek('2026-11-02','2026-11-06','2026-11-07'));
  assert.deepEqual([sameMonth.totalSamples,sameMonth.mentions,sameMonth.naturalSamples,sameMonth.batchCount],[10,5,8,1]);
  assert.deepEqual(sameMonth.snapshotOnlyWeeks,['2026-11-02']);
  assert.match(sameMonth.periodNote,/其他历史批次未另计/);
  assert.equal(sameMonth.platforms.find(p=>p.id==='wenxin').totalSamples,6);
  const cross=savedWeek('2026-10-26','2026-10-30','2026-11-01');
  for(const month of ['2026-10','2026-11']){
    const result=await readMonthlyStatistics(month,cross);
    assert.deepEqual(result.unallocatedWeeks,['2026-10-26']);
    assert.deepEqual(result.snapshotOnlyWeeks,[]);
    assert.equal(result.available,false);
    assert.equal(result.totalSamples,null);
    assert.match(result.periodNote,/整周未计入本月/);
  }
});

test('同周独立时段进入月报，重复副本、时间不明的重合周报和同日重复实采均不加总',async t=>{
  const root=await mkdtemp(join(tmpdir(),'workbench-month-batches-'));
  t.after(()=>rm(root,{force:true,recursive:true}));
  const html=(dates,day,hits)=>'<main><h1>GEO 周报</h1><div class="meta">采集：'+dates+'</div><div class="cards"><div>采集样本<b>4</b></div></div>'+
    '<section id="competition"><table><tr><th>平台</th><th>新亦源提及</th></tr><tr><td>豆包</td><td><small>'+hits+'/3题</small></td></tr></table></section>'+
    '<section id="brand"><table><tr><th>验证项</th><th>核对结果</th></tr><tr><td>联系方式</td><td>取自 '+dates+'</td></tr></table></section>'+
    '<section id="appendix"><table><tr><th>平台</th><th>样本</th><th>采集时间</th></tr><tr><td>豆包</td><td>4/4</td><td>'+day+'</td></tr></table></section></main>';
  const a=html('2026/10/30 09:30:00 — 2026/10/30 10:30:00','2026/10/30',2);
  await Promise.all([
    ['甲周报.html',a],['甲周报副本.html',a],
    ['乙周报.html',html('2026/10/30 12:15:00 — 2026/10/30 14:20:00','2026/10/30',1)],
    ['日期相同周报.html',html('2026/10/30','2026/10/30',3)],
    ['十一月周报.html',html('2026/11/1','2026/11/1',0)],
  ].map(([file,content])=>writeFile(join(root,file),content)));
  const days=[day('2026-10-30','doubao',1,1,1),day('2026-10-31','doubao',1,1,1),day('2026-11-01','wenxin',0,1,1)];
  const reports=createWeeklyReports({root,samples:()=>days,now:()=>Date.parse('2026-11-05T09:00:00+08:00')});
  const src={reports,archive:reports,samples:()=>days};
  assert.equal(reports.archiveBatches('2026-10-26').length,3);
  const oct=await readMonthlyStatistics('2026-10',{...src,includeEvidence:true});
  const nov=await readMonthlyStatistics('2026-11',{...src,includeEvidence:true});
  assert.deepEqual([oct.totalSamples,oct.mentions,oct.naturalSamples,oct.batchCount],[9,4,7,2]);
  assert.equal(oct.weeks.length,1);
  assert.equal(oct.weeks[0].batchCount,2);
  assert.equal(oct.weeks[0].source,'mixed');
  assert.deepEqual(oct.evidence.map(e=>e.report.mentions),[2,1,1]);
  assert.match(oct.evidence[0].details.brandChecks.rows[0][1][0],/09:30:00/);
  assert.match(oct.evidence[1].details.brandChecks.rows[0][1][0],/12:15:00/);
  assert.equal(oct.evidence[2].details,undefined);
  assert.deepEqual([nov.totalSamples,nov.mentions,nov.naturalSamples,nov.batchCount],[5,0,4,1]);
  assert.ok(nov.evidence.every(e=>e.report.sampledAt.startsWith('2026-11')));
  assert.match(nov.evidence[0].details.brandChecks.rows[0][1][0],/2026\/11\/1/);
});
