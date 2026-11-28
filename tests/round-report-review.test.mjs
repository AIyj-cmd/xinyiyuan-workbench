import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,rm,writeFile,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {attachRoundReview} from '../lib/monitor/round-report-review.mjs';
import {createWeeklyReports} from '../lib/monitor-reports.mjs';
import {extractArchiveInsightDetails} from '../lib/monitor/archive-insight-details.mjs';

test('跨周的完整报告保留排期日期，原材料和日历口径独立，复盘只更新同轮一次',async t=>{
  const root=await mkdtemp(join(tmpdir(),'weekly-reviewed-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const week='2026-11-23',occurrence=Date.parse('2026-11-28T09:00:00+08:00'),scheduleId='03701794-3013-4a17-bdbd-7be048fc16d2';
  const folder=join(root,'11月','工作台完整周报-'+week),mainPath=join(folder,'新亦源-GEO完整周报-'+week+'.html');
  const research=join(root,'research'),dir=join(research,week),round={week,occurrence,scheduleId,folder,mainPath};
  await mkdir(folder,{recursive:true});await mkdir(dir,{recursive:true});
  const markup='<html data-workbench-week="'+week+'" data-workbench-round="'+occurrence+'"><div class="meta">截至 2026/11/30</div>'+
    '<!--workbench-review-start--><section id="review"></section><!--workbench-review-end--></html>';
  await writeFile(mainPath,markup);
  const rows=Array.from({length:33},(_,i)=>['逐项核对','记录 '+i,'正文有 <script> 的字样']);
  const sig='a'.repeat(64);
  const review={week,occurrence,scheduleId,signature:sig,rows};
  const reports=createWeeklyReports({root,now:()=>Date.parse('2026-12-01T08:00:00+08:00')});
  assert.ok(reports.weeks().find(w=>w.start===week).available);
  assert.equal(reports.file(week).path,mainPath);
  assert.equal(reports.original(week),null);
  assert.equal(reports.summary(week).totalSamples,null);
  assert.equal(reports.summary(week).reportScope,'scheduledRound');
  assert.equal(reports.summary('2026-11-30').reportUrl,null);
  const save=(name,data)=>writeFile(join(dir,name),JSON.stringify(data));
  assert.equal(await attachRoundReview(research,round),false);
  await save('report-review.json',review);
  await save('source.json',{week,coverage:'complete',signature:'b'.repeat(64)});
  assert.equal(await attachRoundReview(research,round),false);
  await save('source.json',{week,coverage:'complete',signature:sig});
  assert.equal(await attachRoundReview(research,{...round,occurrence:occurrence+1}),false);
  assert.equal(await attachRoundReview(research,round),true);
  const html=await readFile(mainPath,'utf8');
  assert.ok(!html.includes('<script>'));
  assert.equal(extractArchiveInsightDetails(html).review.rows.length,33);
  assert.equal(reports.summary(week).reportReviewed,true);
  const {mtimeMs}=await stat(mainPath);
  assert.equal(await attachRoundReview(research,round),false);
  assert.equal((await stat(mainPath)).mtimeMs,mtimeMs);
  const manual=join(root,'11月','人工周报.html');
  await writeFile(manual,'<div class="meta">2026/11/27</div><section id="competition"><table><tr><th>平台</th><th>新亦源提及</th></tr><tr><td>豆包</td><td><small>1/16题</small></td></tr></table></section>');
  assert.equal(reports.file(week).path,manual);
  assert.equal(reports.summary(week).source,'report');
});

test('上轮跨周才收齐的报告仍为本轮提供厂商名单和场景依据',async t=>{
  const root=await mkdtemp(join(tmpdir(),'weekly-reference-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const week='2026-11-23',folder=join(root,'11月','工作台完整周报-'+week);
  await mkdir(folder,{recursive:true});
  await writeFile(join(folder,'新亦源-GEO完整周报-'+week+'.html'),
    '<html data-workbench-week="'+week+'"><div class="meta">最后采样 2026/11/30</div>'+
    '<section id="matrix"><table><tr><th>问题</th><th>豆包</th></tr><tr><td><strong>Q01</strong>如何换仓？<small>自然选型</small></td><td>仅宝时</td></tr></table></section>'+
    '<section id="others"><table><tr><th>厂商</th><th>豆包</th></tr><tr><td>上轮新识别厂商</td><td>1/16</td></tr></table></section></html>');
  const due=Date.parse('2026-12-05T09:00:00+08:00');
  const reports=createWeeklyReports({root,now:()=>due});
  const ref=reports.reference('2026-11-30',due,'03701794-3013-4a17-bdbd-7be048fc16d2');
  assert.deepEqual(ref.vendors,['上轮新识别厂商']);
});
