import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { once } from 'node:events';
import { openStore } from '../lib/store.mjs';
import { createWorkbenchServer } from '../server.mjs';

function fixture(t) {
  const store=openStore(':memory:');
  t.after(()=>store.close());
  return {store,ledger:store.brandFacts};
}

const standard = {
  category:'仓点', name:'测试仓点范围', statement:'限甲类测试商品', evidence:'隔离测试资料第 2 页',
  conditions:'测试合同', verifiedOn:'2024-02-29', phrases:['甲类样品'],
};

test('品牌事实保存来源、条件、核实日期和历版说法，重试幂等，过期修改受阻', t=>{
  const {ledger,store}=fixture(t);
  assert.deepEqual(ledger.list(),[]);
  const request={id:randomUUID(),...standard};
  const original=ledger.create(request);
  assert.deepEqual(ledger.create(request),original);
  const update={...standard,statement:'限乙类测试商品',verifiedOn:'2024-03-01',version:1};
  const changed=ledger.update(original.id,update);
  assert.equal(changed.version,2);
  assert.deepEqual(ledger.update(original.id,update),changed);
  assert.throws(()=>ledger.update(original.id,{...update,statement:'其他说法'}),e=>e.status===409);
  assert.deepEqual(ledger.list(),[changed]);
  const detail=ledger.detail(original.id,null,store.publicationLookup([]));
  assert.equal(detail.selectedVersion,1);
  assert.deepEqual(detail.versions,[changed,original]);
  assert.throws(()=>ledger.create({...request,verifiedOn:'2026-02-29'}),e=>e.status===400);
  assert.throws(()=>ledger.create({...request,evidence:''}),e=>e.status===400);
  assert.throws(()=>ledger.detail(original.id,45,store.publicationLookup([])),e=>e.status===404);
});

test('旧说法逐字反查当前稿及队列快照，按实际回执区分已发布，保留快照原文', t=>{
  const {store,ledger}=fixture(t);
  const original=ledger.create(standard);
  const input={title:'隔离稿件',summary:'入库参考',body:'收货范围：限甲类测试商品。'};
  const draft=store.createDraft(input);
  const {jobs}=store.createJobs({draftId:draft.id,platformIds:['sohu','baijiahao']});
  const published=jobs.find(j=>j.platformId==='sohu');
  const queued=jobs.find(j=>j.platformId==='baijiahao');
  store.updateDraft(draft.id,{...input,body:'限乙类测试商品。'});
  const other=store.createDraft({...input,title:'标签说明',body:'仅供甲类样品试验。'});
  const removed=store.createDraft({...input,title:'回收测试'});
  store.deleteDraft(removed.id);
  ledger.update(original.id,{...standard,version:1,statement:'限乙类测试商品',phrases:[]});
  const stateOf=store.publicationLookup([{task:published.id,state:'scheduled',confirmedAt:'2026-11-26T02:00:00Z'}]);
  const before=store.jobForPacket(published.id).snapshot;
  const {matches}=ledger.detail(original.id,1,stateOf);
  assert.deepEqual(matches.drafts.map(r=>r.id),[other.id]);
  assert.equal(matches.drafts[0].match.phrase,'甲类样品');
  assert.deepEqual(matches.published.map(r=>r.id),[published.id]);
  assert.deepEqual(matches.queue.map(r=>r.id),[queued.id]);
  assert.equal(matches.published[0].match.phrase,standard.statement);
  assert.deepEqual(ledger.detail(original.id,2,stateOf).matches.drafts.map(r=>r.id),[draft.id]);
  assert.deepEqual(store.jobForPacket(published.id).snapshot,before);
});

test('正文按可见 Markdown 段落匹配，在当前稿和已发布快照中跳过隐藏地址及跨单元格拼接', t=>{
  const {store,ledger}=fixture(t);
  const statement='支持次日出库';
  const fact=ledger.create({...standard,statement,phrases:[]});
  const create=(title,body)=>store.createDraft({title,body,summary:''});
  const tableBody='| 条件 | 说明 |\n| --- | --- |\n| 试用 | 满足条件即[支持**次日**出库](https://example.test/info)。 |';
  const shared=create('表格测试',tableBody);
  const hidden=create('地址和段落边界',[
    '[说明](https://example.test/支持次日出库)',
    '![流程图](https://example.test/支持次日出库.png)',
    '支持\n\n次日出库',
    '| 甲 | 乙 |\n| --- | --- |\n| 支持 | 次日出库 |',
  ].join('\n\n'));
  const publish=draft=>store.createJobs({draftId:draft.id,platformIds:['sohu']}).jobs[0].id;
  const sharedJob=publish(shared);
  const hiddenJob=publish(hidden);
  const stateOf=store.publicationLookup([sharedJob,hiddenJob].map(task=>({task,state:'scheduled',confirmedAt:'2026-11-26T02:00:00Z'})));
  store.updateDraft(shared.id,{title:shared.title,summary:'',body:'当前稿支持**次日**出库。'});
  const {matches}=ledger.detail(fact.id,null,stateOf);
  assert.deepEqual(matches.drafts.map(r=>[r.id,r.match]),[[shared.id,{field:'正文',phrase:statement,before:'当前稿',after:'。'}]]);
  assert.deepEqual(matches.published.map(r=>[r.id,r.match]),[[sharedJob,{field:'正文',phrase:statement,before:'满足条件即',after:'。'}]]);
  assert.equal(store.jobForPacket(sharedJob).snapshot.body,tableBody);
  assert.deepEqual(matches.queue,[]);
});

test('工作台 HTTP 入口支持事实录入、修改、筛选版本和校验失败', async t=>{
  const server=createWorkbenchServer({
    databasePath:':memory:',monitorOptions:{enabled:false,autoArchive:false},mailOptions:{enabled:false},
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/brand-facts';
  async function request(path, method='GET', input) {
    const res=await fetch(base+path,{method,headers:{'content-type':'application/json'},body:JSON.stringify(input)});
    return {status:res.status,body:await res.json()};
  }
  assert.deepEqual(await request(''),{status:200,body:{facts:[]}});
  assert.equal((await request('', 'POST', {})).status,400);
  const saved=await request('', 'POST', standard);
  assert.equal(saved.status,201);
  const path='/'+saved.body.id;
  const revised=await request(path,'PUT',{...standard,version:1,statement:'另一项测试说法'});
  assert.equal(revised.status,200);
  const prior=await request(path);
  assert.equal(prior.body.selectedVersion,1);
  assert.deepEqual(prior.body.versions,[revised.body,saved.body]);
  const current=await request(path+'?version=2');
  assert.equal(current.body.selectedVersion,2);
  assert.equal((await request(path+'?version=3')).status,404);
});
