import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { healthTargets } from '../chrome-binding/platform-link.mjs';
import { openStore } from '../lib/store.mjs';
import { createWorkbenchServer } from '../server.mjs';

test('自定义平台可建任务，移除后保留快照、回执、筛选及任务包，恢复复用原渠道', async t => {
  const server = createWorkbenchServer({ databasePath: ':memory:' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const request = (path, method = 'GET', data) => fetch(base + path, {
    method, headers: data && { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const read = async (...args) => {
    const response = await request(...args);
    assert.ok(response.ok, args[0] + ' · ' + response.status);
    return response.json();
  };
  assert.equal((await read('platforms')).length, 9);
  for (const url of ['javascript:void(0)', 'https://account:password@news.example.test/', '']) {
    assert.equal((await request('platforms', 'POST', { name: '渠道', url })).status, 400);
  }
  const input = { name: '行业内容中心', url: 'https://NEWS.example.test/admin' };
  const channel = await read('platforms', 'POST', input);
  assert.equal(channel.custom, true);
  assert.equal(channel.skillAvailable, false);
  assert.equal(channel.url, 'https://news.example.test/admin');
  assert.equal((await request('platforms', 'POST', input)).status, 409);
  assert.equal((await request('platforms', 'POST', { ...input, name: '重复后台' })).status, 409);
  assert.equal((await request('bindings/' + channel.id, 'PUT', { accountName: '手填名字' })).status, 409);
  const draft = await read('drafts', 'POST', { title: '案例文章', body: '库存核对', keywords: '流程' });
  const { jobs: [job] } = await read('jobs', 'POST', { draftId: draft.id, platformIds: [channel.id] });
  await read('jobs/' + job.id, 'PATCH', {status: 'published', url: 'https://news.example.test/articles/1'});
  const path = 'platforms/' + channel.id;
  assert.equal((await request(path, 'DELETE')).status, 204);
  const catalog = await read('platforms?catalog=1');
  assert.equal(catalog.platforms.length, 9);
  assert.deepEqual(catalog.removedPlatforms.map(p => p.id), [channel.id]);
  const next = await read('drafts', 'POST', { title: '后续稿件', body: '其他正文' });
  assert.equal((await request('jobs', 'POST', { draftId: next.id, platformIds: ['zhihu', channel.id] })).status, 409);
  const record = await read('jobs?view=history&platform=' + channel.id + '&q=' + encodeURIComponent(input.name));
  assert.equal(record.matched, 1);
  assert.equal(record.jobs[0].publication.state, 'published');
  assert.equal((await read('jobs/' + job.id)).snapshot.body, '库存核对');
  assert.equal((await read('jobs/' + job.id + '/packet')).platform.name, input.name);
  assert.equal((await read('workspace')).jobs.length, 1);
  assert.equal((await read(path + '/restore', 'POST')).id, channel.id);
  assert.equal((await read('jobs', 'POST', {draftId: next.id, platformIds: [channel.id]})).createdCount, 1);
  await request(path, 'DELETE');
  assert.equal((await read('platforms', 'POST', input)).id, channel.id);
});

test('保存到磁盘的移除状态跨重启有效，重新添加内置平台恢复原绑定和排期', t => {
  const dir = mkdtempSync(join(tmpdir(), 'platform-catalog-'));
  const file = join(dir, 'workbench.sqlite');
  let store = openStore(file);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const custom = store.addPlatform({ name: '编辑中心', url: 'https://news.example.test/' });
  const binding = store.bindVerifiedAccount('toutiao', {
    accountId: 'verified-1', accountName: '已核验账号', checkedAt: new Date().toISOString(),
  });
  const draftIds = Array.from({ length:10 }, (_, i) => store.createDraft({ title: '排期稿 ' + i, body: '正文' }).id);
  const { batch } = store.createBatch('toutiao', { draftIds, firstAt:null });
  store.startQueueRun({ batch:batch.id, platform:'toutiao', account:'key', accountName:'测试账号', due:Date.now()+60000 });
  assert.throws(() => store.setPlatformEnabled('toutiao', false), { status:409 });
  assert.ok(store.cancelWaitingRun(batch.id));
  store.setPlatformEnabled('toutiao', false);
  assert.throws(() => store.createBatch('toutiao', {draftIds, firstAt:null}), {status:409});
  store.close();
  store = openStore(file);
  assert.ok(store.platforms().some(p => p.id === custom.id));
  assert.equal(store.platform('toutiao').archived, true);
  assert.equal(store.verifiedBinding('toutiao'), undefined);
  assert.equal(store.workspace().bindings.length, 0);
  assert.equal(store.batch('toutiao', batch.id).slots.length, 10);
  store.setPlatformEnabled('toutiao', true);
  assert.deepEqual(store.workspace().bindings, [binding]);
  assert.equal(store.workspace().toutiaoBatches[0].id, batch.id);
  assert.equal(store.platforms().length, 10);
  for (const p of store.platforms()) store.setPlatformEnabled(p.id, false);
  assert.equal(store.workspace().platforms.length, 0);
  assert.equal(store.jobs().total, 10);
  assert.equal(store.platforms(true).length, 10);
});

test('Chrome 保留原全量和单渠道接口，筛选体检只访问启用的内置目标', () => {
  assert.equal(healthTargets().length, 9);
  assert.deepEqual(healthTargets('zhihu').map(p => p.id), ['zhihu']);
  assert.deepEqual(healthTargets('baijiahao,zhihu').map(p => p.id), ['baijiahao', 'zhihu']);
  assert.deepEqual(healthTargets(''), []);
  assert.deepEqual(healthTargets('custom-unknown,zhihu'), []);
});

test('多个启用渠道经扩展服务传给授权页时仍只有原选渠道', async t => {
  let external, authorizationPage, permissions;
  const origin = 'http://127.0.0.1:4173';
  const previous = globalThis.chrome;
  t.after(() => { if (previous === undefined) delete globalThis.chrome; else globalThis.chrome = previous; });
  globalThis.chrome = {
    runtime: {
      getURL: path => 'chrome-extension://test/' + path,
      onMessage: { addListener() {} }, onMessageExternal: { addListener(listener) { external = listener; } },
    },
    permissions: { async contains(request) { permissions = request.origins; return false; } },
    tabs: { onActivated: { addListener() {} }, async create({url}) { authorizationPage = new URL(url); } },
  };
  await import('../chrome-binding/session-worker.mjs');
  const response = await new Promise(resolve => {
    assert.equal(external({type:'workbench.open-health.v2', platformId:'sohu,zhihu'},
      { origin, url:origin + '/#platforms', frameId:0, tab:{windowId:1} }, resolve), true);
  });
  assert.equal(response.authorizationRequired, true);
  assert.deepEqual(healthTargets(authorizationPage.searchParams.get('platformId')).map(p => p.id), ['sohu','zhihu']);
  assert.deepEqual(permissions.map(url => new URL(url).hostname), ['mp.sohu.com','www.zhihu.com']);
});
