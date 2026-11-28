import test from 'node:test';
import assert from 'node:assert/strict';
import {renderInsightOverview} from '../public/insight-overview.mjs';

const escape = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
function week(start, mentions, previous) {
  return {start,available:true,totalSamples:100,naturalSamples:80,brandSamples:20,mentions,mentionRate:mentions/80*100,
    platforms:[{id:'doubao',name:'豆包',method:'网页',hits:0,total:16,rate:0,competitorHits:null,competitorTotal:null}],
    questionCount:20,competitor:{name:'宝时'},change:previous && {previousStart:previous.start,deltaPoints:(mentions-previous.mentions)/80*100,
      platformCount:5,matchedPairs:80,current:{naturalSamples:80},previous:{naturalSamples:80}}};
}
test('连续周有观测就连线，完整配对用实线，其余用虚线，同题环比口径独立',()=>{
  const first=week('2026-11-02',45);
  const second=week('2026-11-09',41,first);
  const third=week('2026-11-16',48,second);
  third.change={...third.change,deltaPoints:12.5,platformCount:4,matchedPairs:64,current:{naturalSamples:64},previous:{naturalSamples:64}};
  const ongoing={...week('2026-11-23',2),naturalSamples:3,mentionRate:66.67};
  const unavailable={start:'2026-11-30',available:false};
  const html=renderInsightOverview(third,[first,second,third,ongoing,unavailable],{escape});
  assert.equal((html.match(/class="iv-line"/g)||[]).length,1);
  assert.match(html,/M10\.000 43\.750 L30\.000 48\.750"/);
  assert.equal((html.match(/class="iv-line iv-line-partial"/g)||[]).length,2);
  assert.match(html,/class="iv-line iv-line-partial" d="M30\.000 48\.750 L50\.000 40\.000"/);
  assert.match(html,/class="iv-line iv-line-partial" d="M50\.000 40\.000 L70\.000 33\.330"/);
  assert.match(html,/4 个可比平台 · 64 组同题/);
  assert.match(html,/data-insight-week="2026-11-30" aria-pressed="false" disabled/);
  assert.match(html,/data-insight-week="2026-11-16" aria-pressed="true"/);
  assert.match(html,/>48 \/ 80</);
  assert.doesNotMatch(html,/NaN|undefined|style="/);
});
test('零提及是有效观测，缺少自然回答或相隔两周时不跨空档连线',()=>{
  const weeks=[week('2026-11-02',0),week('2026-11-09',5),
    {...week('2026-11-16',0),naturalSamples:0,mentionRate:null},
    week('2026-11-23',10),week('2026-12-07',15)];
  const html=renderInsightOverview(weeks[0],weeks,{escape});
  assert.equal((html.match(/class="iv-line[^"]*"/g)||[]).length,1);
  assert.match(html,/M10\.000 100\.000 L30\.000 93\.750"/);
});
test('有观测的零和未统计分开，缺席平台有说明，各自分母独立',()=>{
  const report=week('2026-11-02',0);
  report.platforms[0].competitorHits=1;
  report.platforms[0].competitorTotal=2;
  const html=renderInsightOverview(report,[report],{escape});
  assert.match(html,/<b>0%<\/b><small>0 \/ 16/);
  assert.match(html,/<b>50%<\/b><small>1 \/ 2/);
  assert.match(html,/<th scope="row">元宝<small>本周无样本/);
  assert.match(html,/<td><span class="iv-missing">—/);
  assert.match(html,/查看每周提及次数与分母/);
});
