import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../lib/store.mjs';
import { createWorkbenchServer } from '../server.mjs';

test('稿件可按四个字段查询，修改和删除只影响选定的稿件，历史任务仍可读取原稿', async t => {
  const server = createWorkbenchServer({ databasePath: ':memory:' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const request = (path, method = 'GET', data) => fetch(base + path, {
    method, headers: data && { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const search = async q => (await request('drafts?' + new URLSearchParams({ q }))).json();
  const original = { title: '同名稿', summary: '鞋服入库', keywords: 'GEO', body: '按箱抽查 Café，记录 8%_ 尾差。' };
  const create = await request('drafts', 'POST', original);
  assert.equal(create.status, 201);
  const draft = await create.json();
  const other = await (await request('drafts', 'POST', { title: original.title })).json();
  const path = 'drafts/' + draft.id;
  assert.deepEqual(await (await request(path)).json(), draft);
  assert.equal((await search(' 同名稿 ')).drafts.length, 2);
  for (const q of ['鞋服', 'geo', 'CAFÉ', '8%_']) {
    const result = await search(q);
    assert.equal(result.total, 2);
    assert.deepEqual(result.drafts.map(item => item.id), [draft.id]);
  }
  assert.deepEqual((await search('不存在的词')).drafts, []);
  const job = (await (await request('jobs', 'POST', { draftId: draft.id, platformIds: ['baijiahao'] })).json()).jobs[0];
  const edited = await request(path, 'PUT', { ...original, title: '修订稿', body: '新的复核步骤' });
  assert.equal(edited.status, 200);
  assert.equal((await (await request(path)).json()).body, '新的复核步骤');
  assert.equal((await search('抽查')).drafts.length, 0);
  assert.equal((await search('复核')).drafts[0].id, draft.id);
  assert.equal((await request(path, 'DELETE')).status, 204);
  assert.equal((await request(path)).status, 404);
  assert.equal((await request(path, 'PUT', original)).status, 404);
  assert.equal((await request(path, 'DELETE')).status, 404);
  assert.deepEqual(await search('复核'), { drafts: [], total: 1 });
  assert.deepEqual((await (await request('drafts')).json()).drafts.map(item => item.id), [other.id]);
  const packet = await (await request('jobs/' + job.id + '/packet')).json();
  assert.equal(packet.article.title, original.title);
  assert.equal(packet.article.body, original.body);
});

test('手动删除进入可搜索的回收站，按原编号恢复，旧删除记录不能覆盖新操作', async t => {
  const server = createWorkbenchServer({databasePath:':memory:'});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const api = 'http://127.0.0.1:'+server.address().port+'/api/';
  const request = (path,method='GET',data) => fetch(api+path,{method,headers:data&&{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const draft = await (await request('drafts','POST',{title:'原稿100%',body:'保留原文',keywords:'核对'})).json();
  const {jobs:[job]} = await (await request('jobs','POST',{draftId:draft.id,platformIds:['toutiao']})).json();
  const path = 'drafts/trash/'+draft.id;
  const restore = deletedAt => request(path+'/restore','POST',{deletedAt});
  assert.equal((await request('drafts/'+draft.id,'DELETE')).status,204);
  const found = await (await request('drafts/trash?q=100%25')).json();
  assert.deepEqual(found.drafts.map(item=>item.id),[draft.id]);
  assert.equal((await (await request('drafts/trash?q=zz')).json()).total,0);
  const deleted = await (await request(path)).json();
  assert.equal(deleted.body,draft.body);
  assert.equal((await restore('stale')).status,409);
  assert.deepEqual(await (await restore(deleted.deletedAt)).json(),draft);
  assert.deepEqual(await (await restore(deleted.deletedAt)).json(),draft);
  assert.equal((await (await request('drafts/trash')).json()).total,0);
  assert.equal((await request(path)).status,404);
  assert.equal((await (await request('jobs/'+job.id+'/packet')).json()).article.body,draft.body);
  assert.equal((await request('drafts/'+draft.id,'DELETE')).status,204);
  assert.equal((await restore(deleted.deletedAt)).status,409);
});


test('待办完成后仍可恢复手动删除的稿件，自动移出的原稿不进入回收站',t=>{
  const store=openStore(':memory:'); t.after(()=>store.close());
  const drafts=['手动','自动'].map(title=>store.createDraft({title,body:'核对原文'}));
  const jobs=drafts.map(d=>store.createJobs({draftId:d.id,platformIds:['toutiao']}).jobs[0]);
  store.deleteDraft(drafts[0].id);
  const receipts=jobs.map(job=>({task:job.id,state:'scheduled',platformAt:'2031-02-02T08:00'}));
  store.retirePublishedDrafts(receipts);
  assert.deepEqual(store.trashedDrafts('',1).drafts.map(d=>d.id),[drafts[0].id]);
  const old=store.trashedDraft(drafts[0].id);
  store.restoreDraft(old.id,old.deletedAt,receipts);
  store.retirePublishedDrafts(receipts);
  assert.deepEqual(store.activeDraftIds(),[old.id]);
  assert.equal(store.workspace(receipts).jobs.length,2);
});
