import assert from 'node:assert/strict';
import test from 'node:test';
import {parseDocument, DomUtils} from 'htmlparser2';
import {renderInsightMonthly} from '../public/insight-monthly.mjs';

const escape = text => String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const data = {month:'2026-11',current:true,sampledAt:'2026-11-22',weeks:[
  {start:'2026-11-16',end:'2026-11-22',available:true,mentionRate:60,mentions:48,naturalSamples:80},
],platforms:[],periodNote:'统计口径'};

test('未归档月份即使已有周数据也不显示月份、数据图表或月报入口',()=>{
  const html=renderInsightMonthly(data,{escape});
  assert.match(html,/暂无已归档月报/);
  assert.doesNotMatch(html,/11 月|月度数据图表|<iframe|打开原始月报/);
});

test('正式月报全文在月度数据图表之后，无可汇总数据时直接展示原报',()=>{
  const archiveUrl='/api/monitor/monthly/report?month=2026-11';
  const html=renderInsightMonthly({...data,archiveUrl},{escape});
  const doc=parseDocument(html);
  const iframe=DomUtils.getElementsByTagName('iframe',doc.children)[0];
  assert.equal(iframe.attribs.src,archiveUrl+'&embed=1');
  assert.equal(iframe.attribs.sandbox,'allow-scripts allow-popups');
  assert.match(iframe.attribs.title,/11 月监测月报归档全文/);
  assert.ok(DomUtils.getElementsByTagName('a',doc.children).some(e=>e.attribs.href===archiveUrl));
  assert.match(html,/月度数据图表[\s\S]+各平台自然提及率[\s\S]+<iframe/);
  const onlyOriginal=renderInsightMonthly({...data,archiveUrl,weeks:[]},{escape});
  assert.match(onlyOriginal,/<iframe/);
  assert.doesNotMatch(onlyOriginal,/月度数据图表/);
});
