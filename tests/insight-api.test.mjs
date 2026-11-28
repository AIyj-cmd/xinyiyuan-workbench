import assert from 'node:assert/strict';
import test from 'node:test';
import {createInsightReader} from '../lib/monitor/insight-api.mjs';
import {RequestError} from '../lib/request-error.mjs';
import {initialInsightWeek} from '../public/insights.mjs';

test('看板周列表合并独立实采任务，其他目标的回答不会加入品牌周报分母',async()=>{
  const db={prepare:()=>({all:()=>[{week:'2026-11-23'},{week:'2026-11-09'}]})};
  const archive={weeks:async()=>[{start:'2026-11-23',end:'2026-11-29',available:false},{start:'2026-11-16',end:'2026-11-22',available:true}]};
  const reports={file(){throw new RequestError(404,'无原报');}};
  const reader=createInsightReader({archive,db,reports,runRoot:'/unused',reportCode:()=>'',now:()=>Date.parse('2026-11-26T10:00:00+08:00')});
  const {weeks}=await reader.read('insight-weeks',new URLSearchParams());
  assert.deepEqual(weeks.map(w=>[w.start,w.available,w.liveAvailable]),[
    ['2026-11-23',false,true],['2026-11-16',true,false],['2026-11-09',false,true],
  ]);
  assert.equal(initialInsightWeek(weeks,'2026-11-09','2026-11-26'),'2026-11-09');
  assert.deepEqual(await reader.read('evidence',new URLSearchParams({week:'2026-11-16'})),{available:false});
  for(const week of ['2026-11-17','2027-02-01','invalid']){
    await assert.rejects(reader.read('answers',new URLSearchParams({week})),{status:400});
  }
});
