import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStore } from '../lib/store.mjs';
import { createWorkbenchServer } from '../server.mjs';

const month = '2026-11', day = month + '-23';
const source = {
  month, source:'十一月发布记录.xlsx', hash:'sample', target:594, weekEnds:[8,15,22,29],
  reports:[month+'-08',month+'-15'],
  cells:[
    {channel:'toutiao',day,value:10}, {channel:'wechat',day,value:3},
    {channel:'website',day,value:0}, {channel:'website',day:month+'-22',value:'/'},
    {channel:'douyin',day,value:2}, {channel:'xiaohongshu',day,value:3}, {channel:'geo',day,value:10},
  ],
};
const channels = s => [...s.platforms(),...s.platforms(true)];

test('历史与队列按同日同渠道一次对齐，新增、改期、撤回和重复导入可逐篇核对', t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-24T02:00:00Z')});
  const s = openStore(':memory:'); t.after(()=>s.close());
  const draft = s.createDraft({title:'样稿',body:'正文'});
  const [article] = s.createJobs({draftId:draft.id,platformIds:['toutiao']}).jobs;
  const receipts = [{task:article.id,state:'scheduled',receiptSource:'agent_submit',confirmedAt:day+'T01:10:00Z',platformAt:month+'-25T14:20'}];
  const before = s.publicationJobs(receipts);
  assert.equal(s.workload.importSheet(source,before),true);
  const read = () => s.workload.read(month, channels(s), s.publicationJobs(receipts));
  let report=read();
  const channel=(id,r=report)=>r.articles.find(c=>c.id===id);
  assert.deepEqual(report.source,{name:source.source,overlap:1});
  assert.equal(channel('toutiao').values[22],10);
  assert.equal(channel('toutiao').values[24],null);
  assert.deepEqual(channel('toutiao').queueCounts.slice(22,25),[1,0,0]);
  assert.equal(channel('wechat').queueCounts[22],0);
  assert.deepEqual(channel('website').values.slice(21,24),['/',0,null]);
  assert.equal(report.total,13);
  assert.deepEqual(report.other.map(o=>[o.id,o.total]),[['douyin',2],['xiaohongshu',3]]);
  assert.equal(s.db.prepare("SELECT quantity FROM workload_cells WHERE day=? AND channel='geo'").get(day).quantity,10);
  assert.deepEqual(report.weeks.map(w=>[w.start,w.end,w.done]),[[1,8,true],[9,15,true],[16,22,false],[23,29,false],[30,30,false]]);
  assert.equal(report.length,30);
  assert.deepEqual(s.publicationJobs(receipts),before);
  const {job} = s.createManualJob({platformId:'toutiao',quantity:4,status:'published',day});
  s.createManualJob({platformId:'toutiao',quantity:8,status:'pending',day});
  assert.equal(s.workload.importSheet(source,s.publicationJobs(receipts)),false);
  assert.equal(read().total,17);
  assert.equal(channel('toutiao',read()).queueCounts[22],5);
  s.updateJob(job.id,{day:'2026-10-31'});
  assert.equal(read().total,13);
  assert.equal(s.workload.read('2026-10',channels(s),s.publicationJobs(receipts)).total,4);
  receipts[0].observation = {state:'withdrawn',observedAt:day+'T08:00:00Z'};
  assert.equal(read().total,12);
  assert.equal(channel('toutiao',read()).queueCounts[22],0);
  s.setPlatformEnabled('toutiao',false);
  assert.equal(channel('toutiao',read()).total,9);
});

test('目标、周月报和其他工作按月落盘，空白、斜线与零可区分，更改冲突时保持整笔一致',t=>{
  const dir=mkdtempSync(join(tmpdir(),'workload-store-')), file=join(dir,'test.sqlite');
  let s=openStore(file);
  t.after(()=>{s.close(); rmSync(dir,{recursive:true,force:true});});
  const load=(m=month)=>s.workload.read(m,channels(s),[]);
  s.workload.importSheet(source,[]);
  s.workload.setTarget(month,{previous:594,value:700});
  assert.throws(()=>s.workload.setTarget(month,{previous:594,value:800}),{status:409});
  s.workload.setReport(month,'month',true);
  s.workload.setReport(month,month+'-08',false);
  s.workload.setOther(month,day,[{id:'douyin',previous:2,value:0},{id:'xiaohongshu',previous:3,value:null}]);
  assert.throws(()=>s.workload.setOther(month,day,[{id:'douyin',previous:0,value:8},{id:'xiaohongshu',previous:3,value:7}]),{status:409});
  assert.equal(s.workload.importSheet(source,[]),false);
  s.close(); s=openStore(file);
  const r=load();
  assert.equal(r.target,700);
  assert.equal(r.monthlyReport,true);
  assert.deepEqual(r.weeks.slice(0,2).map(w=>w.done),[false,true]);
  assert.deepEqual(r.other.map(o=>o.values[22]),[0,null]);
  assert.deepEqual([load('2028-02').length,load('2027-02').length],[29,28]);
  assert.equal(load('2026-12').target,null);
  assert.equal(load('2026-12').weeks[0].start,1);
  assert.equal(load('2026-12').weeks.at(-1).end,31);
  assert.throws(()=>s.workload.setReport(month,month+'-02',true),{status:400});
  assert.throws(()=>s.workload.setOther('2027-02','2027-02-29',[{id:'douyin',value:0,previous:null}]),{status:400});
  assert.throws(()=>s.workload.setOther(month,'2026-10-31',[]),{status:400});
  assert.throws(()=>s.workload.setOther(month,day,[{id:'website',previous:0,value:1}]),{status:400});
  assert.throws(()=>s.workload.setTarget('2026-13',{value:3}),{status:400});
});

test('月统计 API 与工作台手动任务共享实际发布日和篇数，新增渠道可见，其他工作的编辑只更新工作量',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-24T02:00:00Z')});
  const server=createWorkbenchServer({databasePath:':memory:'});
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  t.after(()=>new Promise(ok=>server.close(ok)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const req=(path,method='GET',data)=>fetch(base+path,{method,
    headers:data?{'Content-Type':'application/json'}:{},body:data?JSON.stringify(data):undefined});
  const success=async(...args)=>{const reply=await req(...args);assert.ok(reply.ok,'HTTP '+reply.status);return reply.json();};
  const view='workload/'+month;
  assert.equal((await success(view)).total,0);
  const custom=await success('platforms','POST',{name:'新增月刊',url:'https://example.test/monthly'});
  await success('jobs/manual','POST',{platformId:custom.id,day,quantity:4,status:'published'});
  const w=await success(view+'/target','PUT',{previous:null,value:9});
  assert.equal(w.total,4);
  assert.equal(w.articles.find(p=>p.id===custom.id).values[22],4);
  const x=await success(view+'/other/'+day,'PUT',{changes:[{id:'douyin',value:7,previous:null}]});
  assert.equal(x.total,4);
  assert.equal(x.other[0].total,7);
  assert.equal((await success(view+'/reports/month','PUT',{done:true})).monthlyReport,true);
  assert.equal((await success('workspace')).jobs.length,1);
  assert.equal((await req(view+'/other/'+day,'PUT',{changes:[{id:'douyin',value:-1,previous:7}]})).status,400);
  assert.equal((await req('workload/2026-00')).status,400);
  assert.equal((await req(view+'/reports/month','GET')).status,405);
});

test('每日记录可以累加、更正、跨月合并及删除，已抵扣回执按任务识别',t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-24T02:00Z')});
  const dir=mkdtempSync(join(tmpdir(),'workload-edit-')), file=join(dir,'work.sqlite');
  let s=openStore(file);
  t.after(()=>{s.close();rmSync(dir,{recursive:true,force:true});});
  const pubs=()=>s.publicationJobs([]);
  const initial=s.createManualJob({platformId:'toutiao',day,quantity:6,status:'published'}).job;
  s.workload.importSheet(source,pubs());
  const change=(method,fields)=>s.workload.changeRecord(fields.day.slice(0,7),method,fields,channels(s),pubs());
  const val=(d,id)=>{
    const stats=s.workload.read(d.slice(0,7),channels(s),pubs());
    return [...stats.articles,...stats.other].find(r=>r.id===id).values[Number(d.slice(8))-1];
  };
  const edit={day,channel:'toutiao',toDay:day,toChannel:'toutiao'};
  change('POST',{...edit,previous:10,quantity:2});
  assert.equal(val(day,'toutiao'),12);
  assert.throws(()=>change('POST',{...edit,previous:10,quantity:2}),{status:409});
  change('PATCH',{...edit,previous:12,quantity:3});
  assert.equal(val(day,'toutiao'),3);
  s.createManualJob({platformId:'toutiao',day,quantity:2,status:'published'});
  assert.equal(val(day,'toutiao'),5);
  change('DELETE',{...edit,previous:5});
  assert.equal(val(day,'toutiao'),null);
  s.updateJob(initial.id,{day:'2026-10-31'});
  s.createManualJob({platformId:'toutiao',day,quantity:1,status:'published'});
  assert.equal(val(day,'toutiao'),1);
  assert.equal(val('2026-10-31','toutiao'),6);
  assert.equal(s.workload.importSheet(source,pubs()),false);
  change('POST',{day:'2026-12-01',channel:'xiaohongshu',previous:null,quantity:2});
  change('PATCH',{day,channel:'douyin',previous:2,toDay:'2026-12-01',toChannel:'xiaohongshu',quantity:4});
  assert.equal(val(day,'douyin'),null);
  assert.equal(val('2026-12-01','xiaohongshu'),6);
  assert.throws(()=>change('PATCH',{day,channel:'wechat',previous:3,toDay:'2026-02-30',toChannel:'website',quantity:2}),{status:400});
  assert.equal(val(day,'wechat'),3);
  change('PATCH',{day,channel:'website',previous:0,toDay:day,toChannel:'website',quantity:'/'});
  assert.equal(val(day,'website'),'/');
  change('DELETE',{day,channel:'website',previous:'/'});
  assert.equal(val(day,'website'),null);
  change('POST',{day,channel:'website',previous:null,quantity:0});
  s.close(); s=openStore(file);
  assert.equal(val(day,'website'),0);
  assert.equal(val('2026-12-01','xiaohongshu'),6);
  assert.equal(val(day,'toutiao'),1);
});

test('工作量记录与 Excel 下载共用统计，工作表保留日期、数量、单位、斜线和零',async t=>{
  const {default:ExcelJS}=await import('exceljs');
  const server=createWorkbenchServer({databasePath:':memory:'});
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  t.after(()=>new Promise(ok=>server.close(ok)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const route=base+'workload/'+month;
  const write=(method,data,path=route+'/records')=>fetch(path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const create=(d,channel,quantity)=>write('POST',{day:d,channel,previous:null,quantity});
  for (const [d,id,n] of [[day,'wechat',2],[day,'xiaohongshu',3],[day,'geo',2],[month+'-02','wechat','/'],[month+'-03','wechat',0]]) {
    assert.equal((await create(d,id,n)).status,200);
  }
  assert.equal((await create(day,'wechat',4)).status,409);
  assert.equal((await write('PATCH',{day,channel:'wechat',previous:2,toDay:day,toChannel:'wechat',quantity:4})).status,200);
  assert.equal((await write('PUT',{value:10},route+'/target')).status,200);
  assert.equal((await write('PUT',{done:true},route+'/reports/month')).status,200);
  async function download(query) {
    const response=await fetch(route+'/export.xlsx'+query);
    assert.equal(response.status,200);
    assert.match(response.headers.get('Content-Disposition'),/filename\*=UTF-8''/);
    assert.match(response.headers.get('Content-Type'),/spreadsheetml.sheet/);
    const book=new ExcelJS.Workbook();
    await book.xlsx.load(await response.arrayBuffer());
    return book;
  }
  const full=await download('');
  assert.deepEqual(full.worksheets.map(x=>x.name),['月度工作量','记录明细']);
  const grid=full.worksheets[0], detail=full.worksheets[1];
  assert.equal(grid.getCell('B2').value,10);
  assert.equal(grid.getCell('E2').result,4);
  assert.equal(grid.getCell('H2').result,.4);
  assert.equal(grid.getCell('C4').value.toISOString().slice(0,10),month+'-01');
  assert.equal(grid.getCell('D6').value,'/');
  assert.equal(grid.getCell('E6').value,0);
  assert.equal(grid.getCell('F6').value,null);
  assert.equal(grid.getRow(grid.rowCount).getCell(2).value,'已完成');
  assert.equal(detail.getCell('B3').result,4);
  assert.equal(detail.getCell('D3').result,3);
  assert.equal(detail.getRow(3).cellCount,4);
  assert.equal(grid.getColumn(1).values.includes('GEO 文章创作（篇）'),false);
  assert.equal(detail.getColumn(2).values.includes('GEO 文章创作'),false);
  assert.equal(grid.getColumn(1).values.includes('GEO 月报'),true);
  const allRecords=await fetch(route+'/records').then(r=>r.json());
  assert.equal(allRecords.records.some(r=>r.channel==='geo'),false);
  const listing=await fetch(route+'/records?channel=wechat&from='+day+'&to='+day).then(r=>r.json());
  assert.equal(listing.total,1);
  assert.deepEqual(listing.records[0],{day,channel:'wechat',name:'公众号',unit:'篇',quantity:4});
  const filtered=await download('?scope=records&channel=wechat&from='+day+'&to='+day);
  assert.equal(filtered.worksheets.length,1);
  assert.equal(filtered.worksheets[0].rowCount,5);
  const selected=filtered.worksheets[0].getRow(5);
  assert.equal(selected.getCell(1).value.toISOString().slice(0,10),day);
  assert.equal(selected.getCell(3).value,4);
  const empty=await download('?scope=records&channel=website');
  assert.equal(empty.worksheets[0].getCell('B3').result,0);
  assert.equal((await fetch(route+'/export.xlsx?scope=records&from=2026-11-31')).status,400);
  assert.equal((await fetch(route+'/export.xlsx?scope=records&channel=unknown')).status,400);
  assert.equal((await write('DELETE',{day,channel:'wechat',previous:4})).status,200);
  assert.equal((await fetch(base+'workspace').then(r=>r.json())).jobs.length,0);
});
