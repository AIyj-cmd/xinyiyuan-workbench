import assert from 'node:assert/strict';
import test from 'node:test';
import { parseWeeklyHtml } from '../lib/monitor/archive-statistics.mjs';
import { combineWeekly } from '../lib/monitor/weekly-statistics.mjs';
import { renderInsightOrder } from '../public/insight-order.mjs';

const week={start:'2026-11-16',end:'2026-11-22'};
const escape=str=>str.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
function platform(name, hits, rival, both, order) {
  return '<tr><td>'+name+'</td><td><small>'+hits+'/16题</small></td><td><small>'+rival+
    '/16题</small></td><td>'+both+'</td><td>'+order+'</td></tr>';
}
function archive(rows, orderHeader='同现首次：新先 / 宝先') {
  return parseWeeklyHtml('<h1>周报</h1><div class="meta">采集 2026/11/21</div>'+
    '<section id="competition"><table><thead><tr><th>平台</th><th>新亦源提及</th><th>宝时提及</th>'+
    '<th>双方同现</th><th>'+orderHeader+'</th></tr></thead><tbody>'+rows+'</tbody></table></section>');
}
const live={platform:'doubao',day:'2026-11-20',totalSamples:1,naturalSamples:1,mentions:1,
  competitor:{name:'宝时',mentions:1}};

test('原报按列名解析独立次数，零同现保留，两个顺序计数应与同现总数和两方提及数相符',()=>{
  const report=archive(
    platform('豆包',8,14,7,'3 / 4')+
    platform('元宝',15,14,13,'8 / 5')+
    platform('文心',0,9,0,'0 / 0')+
    platform('千问',8,14,7,'3 / 5')+
    platform('DeepSeek API',9,5,7,'3 / 4'));
  const summary=combineWeekly(week,report,[]);
  assert.deepEqual(summary.mentionOrder.platforms.map(p=>[p.id,p.both,p.targetFirst,p.competitorFirst]),[
    ['doubao',7,3,4],['yuanbao',13,8,5],['wenxin',0,0,0],
  ]);
  const html=renderInsightOrder(summary,{escape});
  assert.match(html,/共 20 条自然选型回答/);
  assert.match(html,/千问<\/th><td colspan="3">未记录/);
  assert.match(html,/新亦源先/);
  assert.ok(html.includes('>8</td><td>5</td>'));
});

test('工作台无记录时不从提及率反推，混合周只计算原报实际有序样本，换义表头也跳过',()=>{
  const archived=archive(platform('元宝',15,14,13,'8 / 5'));
  const mixed=combineWeekly(week,archived,[live]);
  assert.equal(mixed.source,'mixed');
  assert.equal(mixed.mentionOrder.source,'report');
  assert.deepEqual(mixed.mentionOrder.platforms.map(p=>[p.name,p.both]),[['元宝',13]]);
  assert.match(renderInsightOrder(mixed,{escape}),/豆包<\/th><td colspan="3">未记录/);
  for (const result of [combineWeekly(week,null,[live]),combineWeekly(week,archive(platform('元宝',15,14,13,'8 / 5'),'推荐顺位'),[])]){
    assert.equal(result.mentionOrder,undefined);
    assert.doesNotMatch(renderInsightOrder(result,{escape}),/<svg/);
    assert.match(renderInsightOrder(result,{escape}),/未记录/);
  }
});
