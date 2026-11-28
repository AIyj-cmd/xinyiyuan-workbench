import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createWorkbenchServer } from '../server.mjs';
import { openProgress } from '../lib/publishing-progress.mjs';
import { beijingDay, publicationCounts } from '../public/publication.mjs';

async function workbench(t) {
  const server = createWorkbenchServer({ databasePath: ':memory:' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const request = (path, method = 'GET', data, etag) => fetch(base + path, {
    method, headers: {
      ...(data && { 'Content-Type': 'application/json' }),
      ...(etag && { 'If-Match': etag }),
    }, body: JSON.stringify(data),
  });
  const read = async (...args) => {
    const result = await request(...args);
    assert.ok(result.ok, args[0] + ' HTTP ' + result.status);
    return result.json();
  };
  return { request, read };
}

test('补录和队列共用一条手动记录，重试、改期、改数、删除同步到统计', async t => {
  const {request, read} = await workbench(t);
  const today = beijingDay(Date.now());
  const yesterday = beijingDay(Date.now() - 86_400_000);
  const input = {requestId:randomUUID(), platformId:'zhihu', quantity:5, day:yesterday, status:'published'};
  const [first, retry] = await Promise.all([request('jobs/manual','POST',input), request('jobs/manual','POST',input)]);
  assert.deepEqual([first.status,retry.status].sort(), [200,201]);
  const job = await first.json();
  const path = 'jobs/' + job.id;
  assert.equal(job.id, input.requestId);
  assert.equal(job.publication.recordedDay, yesterday);
  assert.equal((await request('jobs/manual','POST',{...input,quantity:2})).status,409);
  const history = await read('jobs?view=history&day=' + yesterday);
  assert.deepEqual([history.matched,history.matchedArticles],[1,5]);
  assert.equal((await read('jobs?view=work')).unfinished,0);
  const detail = await request(path);
  const firstTag = detail.headers.get('ETag');
  assert.equal((await detail.json()).kind,'manual');
  assert.equal((await request(path+'/packet')).status,404);
  await read(path,'PATCH',{platformId:'sohu', quantity:4, day:today, title:'物流案例'}, firstTag);
  assert.equal((await request(path,'DELETE',undefined,firstTag)).status,412);
  assert.equal((await read('jobs/manual','POST',input)).quantity,4);
  const todayList = await read('jobs?view=work');
  assert.deepEqual(todayList.today.byPlatform,{sohu:4});
  assert.equal((await read('jobs?view=history&day='+yesterday)).matched,0);
  for (const q of ['物流案例','手动发布','搜狐号']) {
    assert.equal((await read('jobs?view=history&q='+encodeURIComponent(q))).jobs[0].id,job.id);
  }
  const snapshot = await read('workspace');
  assert.equal(snapshot.drafts.length,0);
  assert.deepEqual(snapshot.execution.batches,[]);
  assert.equal(publicationCounts(snapshot.jobs).published,4);
  await request('platforms/sohu','DELETE');
  assert.equal((await read('jobs?view=history&platform=sohu')).jobs[0].quantity,4);
  const current = (await request(path)).headers.get('etag');
  assert.equal((await request(path,'DELETE',undefined,current)).status,204);
  assert.equal((await read('publications')).jobs.length,0);
  assert.deepEqual((await read('jobs?view=work')).today.byPlatform,{});
});

test('手动待办可以跨日完成，检验输入的同时允许无绑定、无稿件的渠道登记', async t => {
  const {request, read} = await workbench(t);
  const tomorrow = beijingDay(Date.now()+86_400_000);
  const input = {platformId:'bilibili', quantity:3, status:'pending', day:tomorrow};
  for (const patch of [{quantity:0}, {quantity:-2}, {quantity:1.5}, {quantity:'3'}, {day:'2025-02-29'},
    {day:'tomorrow'}, {status:'other'}, {status:'published'}, {platformId:''}]) {
    assert.equal((await request('jobs/manual','POST',{...input,...patch})).status,400);
  }
  assert.equal((await read('jobs')).total,0);
  const custom = await read('platforms','POST',{name:'部门刊物',url:'https://news.example.test/admin'});
  const queued = await read('jobs/manual','POST',{...input,platformId:custom.id});
  const path = 'jobs/' + queued.id;
  const open = await read('jobs?view=work');
  assert.equal(open.unfinished,1);
  assert.equal(open.matchedArticles,3);
  assert.deepEqual(open.today.byPlatform,{});
  assert.equal(publicationCounts((await read('workspace')).jobs).published,0);
  const revision = '"' + queued.revision + '"';
  const done = await read(path,'PATCH',{status:'published'},revision);
  assert.equal(done.day,beijingDay(Date.now()));
  assert.equal((await request(path,'PATCH',{status:'published'},revision)).status,412);
  assert.equal((await read('jobs?view=history')).matched,1);
  assert.deepEqual((await read('jobs?view=work')).today.byPlatform,{[custom.id]:3});
  await read(path,'PATCH',{status:'pending',day:tomorrow});
  assert.equal((await read('jobs?view=history')).matched,0);
  assert.equal((await read('jobs?view=work')).unfinished,1);
  await request('platforms/'+custom.id,'DELETE');
  assert.equal((await request('jobs/manual','POST',{...input,platformId:custom.id})).status,409);
});

test('队列以渠道和稿件版本建任务，删源稿后仍能查询快照和维护发布记录', async t => {
  const { request, read } = await workbench(t);
  const article = { title: '仓配对账', body: '复核 Café 的 8%_ 差异。', summary: '按箱清点', keywords: 'GEO' };
  const draft = await read('drafts', 'POST', article);
  const input = { draftId: draft.id, platformIds: ['baijiahao', 'toutiao'] };
  const { jobs: [baijiahao, toutiao], createdCount } = await read('jobs', 'POST', input);
  assert.equal(createdCount, 2);
  assert.equal((await read('jobs', 'POST', input)).createdCount, 0);
  const path = 'jobs/' + baijiahao.id;
  const response = await request(path);
  const etag = response.headers.get('ETag');
  const detail = await response.json();
  assert.equal(etag, '"' + detail.revision + '"');
  assert.deepEqual(detail.snapshot, article);
  assert.deepEqual(detail.batchIds, []);
  await read('drafts/' + draft.id, 'PUT', { ...article, body: '修订后的正文' });
  assert.equal((await request('drafts/' + draft.id, 'DELETE')).status, 204);
  assert.deepEqual((await read(path)).snapshot, article);
  const list = params => read('jobs?' + new URLSearchParams(params));
  for (const q of ['按箱', 'geo', 'CAFÉ', '8%_', '仓配']) {
    const result = await list({ q });
    assert.equal(result.jobs.length, 2);
    assert.equal('snapshot' in result.jobs[0], false);
  }
  assert.equal((await list({ q: '修订后' })).jobs.length, 0);
  assert.deepEqual((await list({ q: '今日头条' })).jobs.map(j => j.id), [toutiao.id]);
  assert.equal((await request(path, 'PATCH', { status: 'published' }, etag)).status, 400);
  assert.equal((await request(path, 'PATCH', { url: 'abc' }, etag)).status, 400);
  const published = { status: 'published', url: 'https://example.org/a/123', note: '已核对回执' };
  const edit = await read(path, 'PATCH', published, etag);
  assert.equal(edit.note, published.note);
  assert.equal((await request(path, 'PATCH', { note: '旧窗口' }, etag)).status, 412);
  assert.equal((await request(path, 'DELETE', undefined, etag)).status, 412);
  const query = await list({ q: '回执', platform: 'baijiahao', status: 'published' });
  assert.deepEqual(query.jobs.map(j => j.id), [baijiahao.id]);
  assert.deepEqual(query.counts, { all: 1, pending: 0, prepared: 0, published: 1, failed: 0 });
  assert.equal(query.total, 2);
  assert.equal(query.unfinished, 1);
  for (const q of [baijiahao.id, 'A/123', '已发布']) assert.equal((await list({ q })).jobs[0].id, baijiahao.id);
  assert.equal((await list({ q: '回执', platform: 'toutiao' })).jobs.length, 0);
  assert.equal((await list({ q: '回执', status: 'pending' })).counts.published, 1);
  assert.equal((await request('jobs?status=missing')).status, 400);
  assert.equal((await request('jobs?platform=missing')).status, 400);
  assert.equal((await read(path + '/packet')).article.body, article.body);
  const current = (await request(path)).headers.get('ETag');
  assert.equal((await request(path, 'DELETE', undefined, current)).status, 204);
  assert.equal((await request(path)).status, 404);
  assert.equal((await request(path + '/packet')).status, 404);
  assert.equal((await request(path, 'PATCH', { note: '迟到的更新' })).status, 404);
  assert.equal((await request(path, 'DELETE')).status, 404);
  assert.deepEqual((await read('workspace')).jobs.map(j => j.id), [toutiao.id]);
  assert.equal((await read('jobs')).counts.published, 0);
  assert.deepEqual((await read('jobs/' + toutiao.id)).snapshot, article);
});

for (const [platform, size] of [['baijiahao', 15], ['toutiao', 10]]) {
  test(platform + ' 任务删除前校验排期变动，删除后原批次留档且不可执行', async t => {
    const { request, read } = await workbench(t);
    const drafts = [];
    for (let i = 1; i <= size; i++) drafts.push(await read('drafts', 'POST', { title: '排期稿 ' + i, body: '留档正文 ' + i }));
    const otherPlatform = platform === 'toutiao' ? 'baijiahao' : 'toutiao';
    const input = { draftId: drafts[0].id, platformIds: [platform, otherPlatform] };
    const { jobs: [original, sibling] } = await read('jobs', 'POST', input);
    const path = 'jobs/' + original.id;
    const initialTag = (await request(path)).headers.get('ETag');
    const batchPath = platform + '/batches';
    const order = { draftIds: drafts.map(d => d.id), firstAt: '2027-01-03T09:00' };
    const { batch: first } = await read(batchPath, 'POST', order);
    const { batch: second } = await read(batchPath, 'POST', { ...order, firstAt: '2027-01-04T09:00' });
    assert.equal((await request(path, 'DELETE', undefined, initialTag)).status, 412);
    const detail = await read(path);
    assert.deepEqual(detail.batchIds, [first.id, second.id].sort());
    assert.equal((await request(path, 'DELETE', undefined, '"' + detail.revision + '"')).status, 204);
    const ledger = openProgress(':memory:');
    t.after(() => ledger.close());
    for (const batch of [first, second]) {
      const retained = await read(batchPath + '/' + batch.id);
      assert.deepEqual(retained.removedTaskIds, [original.id]);
      assert.deepEqual(retained.slots, batch.slots);
      assert.throws(() => ledger.apply(retained, { action: 'authorize' }), /任务已从队列删除/);
      const downloaded = await read(batchPath + '/' + batch.id + '?download=1&firstAt=2027-01-05T08:30');
      assert.deepEqual(downloaded.removedTaskIds, [original.id]);
    }
    assert.equal((await read('drafts/' + drafts[0].id)).body, drafts[0].body);
    assert.equal((await read('jobs/' + sibling.id)).status, 'pending');
    assert.equal((await read('jobs')).total, size);
    const { batch: rebuilt, created } = await read(batchPath, 'POST', order);
    assert.equal(created, true);
    assert.notEqual(rebuilt.id, first.id);
    assert.notEqual(rebuilt.slots[0].taskId, original.id);
    assert.deepEqual(rebuilt.slots.slice(1), first.slots.slice(1));
    assert.deepEqual((await read(batchPath + '/' + first.id)).removedTaskIds, [original.id]);
    assert.equal((await read('jobs', 'POST', input)).createdCount, 0);
  });
}
