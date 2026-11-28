import {test} from 'node:test';
import assert from 'node:assert/strict';
import {initialInsightWeek,insightWindow} from '../public/insights.mjs';

const weeks=[
  {start:'2026-11-23',end:'2026-11-29',available:true},
  {start:'2026-11-16',end:'2026-11-22',available:true},
  {start:'2026-11-02',end:'2026-11-08',available:true},
  {start:'2026-08-03',end:'2026-08-09',available:true},
];

test('默认选有记录的最近已结束周，也可查看本周和历史深链接',()=>{
  assert.equal(initialInsightWeek(weeks,null,'2026-11-26'),'2026-11-16');
  assert.equal(initialInsightWeek(weeks,'2026-11-23','2026-11-26'),'2026-11-23');
  assert.equal(initialInsightWeek(weeks,'2026-08-03','2026-11-26'),'2026-08-03');
  assert.equal(initialInsightWeek(weeks.slice(0,1),null,'2026-11-26'),'2026-11-23');
  assert.equal(initialInsightWeek([],null,'2026-11-26'),undefined);
});

test('趋势范围包含选中周，限制请求数量，保留历史缺周为未知',()=>{
  const recent=insightWindow(weeks,'2026-11-16');
  assert.equal(recent.length,8);
  assert.deepEqual(recent.find(w=>w.start==='2026-11-09'),{start:'2026-11-09',end:'2026-11-15',available:false});
  assert.equal(recent.at(-1).start,'2026-11-23');
  assert.equal(insightWindow(weeks,'2026-08-03')[0],weeks.at(-1));
});
