import test from 'node:test';
import assert from 'node:assert/strict';
import {extractArchiveInsightDetails} from '../lib/monitor/archive-insight-details.mjs';
import {renderEvidenceStats} from '../public/insight-evidence-stats.mjs';

const table=(headers,rows)=>'<table><tr>'+headers.map(h=>'<th>'+h+'</th>').join('')+'</tr>'+rows.map(row=>'<tr>'+row.map(c=>'<td>'+c+'</td>').join('')+'</tr>').join('')+'</table>';
const section=(id,html)=>'<section id="'+id+'">'+html+'</section>';
const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
test('归档保留验证原句、题号、周别引用口径与每平台URL、缺失与零值',()=>{
  const h=section('brand',table(['平台','验证项','核对结果','原文'],[['豆包','仓点','仍需核实','<a href="原答.html#q18">Q18</a>']]))+
    section('sources',table(['平台','来源记录','异常引用标记'],[['千问','12','3']])+'<h3>千问</h3><div>'+table(['主要域名','记录次数','覆盖题数'],[['test','12','3/20']])+
    '</div><details>'+table(['来源','记录次数','关联题目','正文引用题数'],[['<a href="https://example.org/path">标题</a><small>example.org</small>','2','Q01、Q02','0']])+'</details>')+
    section('others',table(['厂商','豆包','千问'],[['ACME','0/16<details><summary>题号</summary>—</details>','1/16<details><summary>题号</summary><a href="原答.html#q1">Q01</a></details>']]));
  const x=extractArchiveInsightDetails(h);
  assert.deepEqual(x.brandChecks.rows[0][3],[{label:'Q18',href:'原答.html#q18'}]);
  assert.equal(x.sources.stats.headers.at(-1),'异常引用标记');
  assert.deepEqual(x.sources.catalogs[0].items[0],{title:'标题',url:'https://example.org/path',domain:'example.org',count:2,questions:'Q01、Q02',cited:'0'});
  assert.deepEqual(x.vendors.ranks,[{name:'ACME',hits:1,total:32}]);
  assert.deepEqual(extractArchiveInsightDetails('').competition.breakdown,[]);
  assert.equal(renderEvidenceStats(extractArchiveInsightDetails(''),{escape:esc}),'');
});
test('来源只恢复同平台且与显示题号相符的原答链接，另存正文引用总数',()=>{
  const cells=['<a href="DeepSeek-本周采集原文.html#q1">Q01</a>',
    '<a href="豆包-本周采集原文.html#q9">Q09</a>',
    '<a href="DeepSeek-本周采集原文.html#q13">Q11</a>'].join('、');
  const source=section('sources','<h3>DeepSeek API</h3><details>'+table(
    ['来源','记录次数','关联题目','正文引用题数'],[['资料','4',cells,'2']])+'</details>');
  const row=extractArchiveInsightDetails(source).sources.catalogs[0].items[0];
  assert.deepEqual(row.questionRefs,[{label:'Q01',href:'DeepSeek-本周采集原文.html#q1'},'、','Q09','、','Q11']);
  assert.equal(row.cited,'2');
});
test('四类回答分布验证两个分母与交集，异常行保留在原报明细',()=>{
  const x=extractArchiveInsightDetails(section('competition',table(['平台','新亦源提及','宝时提及','双方同现'],[
    ['豆包','50%<small>8/16题</small>','87.5%<small>14/16题</small>','7'],
    ['元宝','<small>15/16题</small>','<small>12/15题</small>','10'],
    ['千问','<small>15/16题</small>','<small>12/16题</small>','0'],
    ['文心','<small>0/16题</small>','<small>0/16题</small>','—'],
  ])));
  assert.deepEqual(x.competition.breakdown,[{name:'豆包',total:16,targetOnly:1,rivalOnly:7,both:7,neither:1}]);
  assert.equal(x.competition.summary.rows.length,4);
  const html=renderEvidenceStats(x,{escape:esc});
  assert.match(html,/仅新亦源 1/);
  assert.match(html,/均未提及 1/);
});
