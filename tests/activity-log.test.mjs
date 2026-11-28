import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorkbenchServer } from '../server.mjs';
import { openStore } from '../lib/store.mjs';

const time=Date.parse('2026-11-24T16:00:00Z');
const result=(overrides={})=>({at:time,source:'service',module:'drafts',action:'保存稿件',result:'success',...overrides});

test('只保存有业务结果的操作：成功与失败保留，浏览及内部步骤不入库',()=>{
  const s=openStore(':memory:',()=>time);
  try{
    for(const e of [
      {source:'ui',action:'滚动 · 表格行',result:'recorded'},
      {action:'查看稿件'}, {action:'查看记录'}, {action:'创建发布任务',detail:'新增 0 条'},
      {module:'queue',action:'选择排期'},
      {source:'service',module:'mail',action:'完成官网邮件整理',detail:'手动收取 · 新增 0 封'},
    ])s.logs.append(result(e));
    assert.equal(s.logs.list().total,0);
    s.logs.append(result());
    s.logs.append(result({module:'queue',action:'保存发布排期',result:'failed'}));
    assert.equal(s.logs.list().total,2);
  }finally{s.close();}
});

test('任务结果按北京时间跨日筛选，翻页时保留原顺序',()=>{
  const s=openStore(':memory:',()=>time);
  try{
    const read=q=>s.logs.list(new URLSearchParams(q));
    for(let i=0;i<45;i++)s.logs.append(result({at:time-i}));
    const first=read({});
    assert.equal(first.rows.length,40);
    assert.equal(read({from:'2026-11-24',to:'2026-11-24'}).total,44);
    assert.equal(read({from:'2026-11-25',to:'2026-11-25'}).total,1);
    const second=read({page:2,anchor:first.anchor});
    s.logs.append(result({at:time+100}));
    assert.deepEqual(read({page:2,anchor:first.anchor}),second);
    assert.equal(read({source:'service',module:'drafts',result:'success',q:'保存稿件'}).total,46);
    assert.equal(read({source:'ui'}).total,0);
    assert.throws(()=>read({from:'2026-02-30'}),{status:400});
    assert.throws(()=>read({module:'bogus'}),{status:400});
  }finally{s.close();}
});

test('重新打开数据库后历史记录仍可读取', async t => {
  const dir=await mkdtemp(join(tmpdir(),'activity-history-')),path=join(dir,'workbench.sqlite');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=openStore(path);
  store.logs.append(result());
  store.db.prepare(`INSERT INTO activity_events
    (event_key,at,source,module,action,result,detail,trace,ref,historical)
    VALUES('prior-release',?,'agent','queue','历史提交回执','success','已接收','','',1)`).run(time);
  const original=store.logs.list().rows;
  assert.equal(original.length,2);
  store.close();
  const reopened=openStore(path);
  try {assert.deepEqual(reopened.logs.list().rows,original);}
  finally {reopened.close();}
});

test('旧定时稿沿用获得结果的时间，单独的撤回记录不产生新的提交',()=>{
  const store=openStore(':memory:',()=>time);
  try{
    const receipt={task:randomUUID(),batch:randomUUID(),platform:'toutiao',position:2,state:'scheduled',platformAt:'2026-11-30T19:20',
      observation:{state:'scheduled',observedAt:'2026-11-24T04:00Z'}};
    store.logs.recordReceipts([receipt]);store.logs.recordReceipts([receipt]);
    const record=store.logs.list().rows[0];
    assert.equal(store.logs.list().total,1);
    assert.equal(record.at,Date.parse(receipt.observation.observedAt));
    assert.equal(record.historical,1);
    assert.equal(record.action,'本机记录到发布结果');
    store.logs.recordReceipts([{...receipt,task:randomUUID(),observation:{state:'withdrawn',observedAt:'2026-11-24T04:30Z'}}]);
    assert.equal(store.logs.list().total,2);
    assert.equal(store.logs.list().rows[0].result,'warning');
  }finally{store.close();}
});

test('点击补传、带跟踪头的查询和轮询均为零日志，实际保存成功和失败各写一次',async t=>{
  const server=createWorkbenchServer({databasePath:':memory:'});
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  t.after(()=>new Promise(ok=>server.close(ok)));
  const base='http://127.0.0.1:'+server.address().port+'/api/',trace=randomUUID();
  const headers={'Content-Type':'application/json','x-workbench-action':trace};
  const post=(path,data)=>fetch(base+path,{method:'POST',headers,body:JSON.stringify(data)});
  for(let i=0;i<2;i++)assert.equal((await post('logs/interactions',{events:[{kind:'scroll',value:'legacy private'}]})).status,200);
  for(const path of ['workspace','publications','mail','drafts','jobs','monitor/questions','logs','logs'])await fetch(base+path,{headers});
  assert.equal((await (await fetch(base+'logs')).json()).total,0);
  const secret='fixture-sensitive-49383';
  const res=await post('drafts',{title:'隔离稿件',body:secret});assert.equal(res.status,201);
  const {id}=await res.json();
  assert.equal((await post('drafts',{title:'',body:secret})).status,400);
  await fetch(base+'drafts/'+id,{headers});
  const filtered=await (await fetch(base+'logs?trace='+trace)).json();
  assert.equal(filtered.total,2);
  assert.ok(filtered.rows.some(r=>r.action==='新建稿件'&&r.result==='success'&&r.ref===id));
  assert.ok(filtered.rows.some(r=>r.result==='failed'));
  assert.ok(!JSON.stringify(filtered).includes(secret));
  const bank=await fetch(base+'monitor/questions',{method:'PUT',headers,body:JSON.stringify({scope:'shared',questions:[secret]})});
  assert.equal(bank.status,200);
  const monitor=await (await fetch(base+'logs?module=monitor')).json();
  assert.equal(monitor.total,1);
  assert.equal(monitor.rows[0].action,'保存监测题库');
  assert.equal(monitor.rows[0].detail,'通用题单');
  assert.ok(!JSON.stringify(monitor).includes(secret));
});
