import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createWorkbenchServer } from '../server.mjs';

test('独立工作台可以由系统分配空闲端口', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'workbench-port-'));
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, PORT: '0', WORKBENCH_DATA_DIR: dir, WORKBENCH_GEO_REPORT_ROOT: join(dir, 'reports') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill();
    await closed;
    await rm(dir, { recursive: true, force: true });
  });
  const lines = createInterface({ input: child.stdout });
  const { value } = await lines[Symbol.asyncIterator]().next();
  const address = value?.match(/http:\/\/127\.0\.0\.1:[1-9]\d*$/)?.[0];
  assert.ok(address, '服务启动时应显示实际监听地址');
  const response = await fetch(address + '/api/workspace');
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).jobs, []);
});

test('工作台保留九个页面入口，旧页面和操作接口返回 404，已有创作日程和成品保留', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'workbench-pages-'));
  const databasePath = join(dir, 'workbench.sqlite');
  const artifactDir = join(dir, 'work', '2026-11-26', 'GEO文章');
  const artifact = join(artifactDir, '既有稿.docx');
  const bytes = Buffer.from('隔离测试的旧文件');
  await mkdir(artifactDir, { recursive: true });
  await writeFile(artifact, bytes);
  const legacy = new DatabaseSync(databasePath);
  try {
    legacy.exec(`CREATE TABLE creation_tasks (id TEXT PRIMARY KEY, enabled INTEGER, due INTEGER, channel TEXT);
      INSERT INTO creation_tasks VALUES('existing-task',1,0,'geo');
      CREATE TABLE creation_runs (id TEXT PRIMARY KEY, channel TEXT, occurrence INTEGER, day TEXT, task TEXT, state TEXT);
      INSERT INTO creation_runs VALUES('existing-run','geo',0,'2026-11-26','existing-task','done');
      CREATE TABLE creation_items (run TEXT, ordinal INTEGER, files TEXT, sources TEXT, title TEXT);`);
    legacy.prepare("INSERT INTO creation_items VALUES('existing-run',1,?,'[]','既有稿')").run(JSON.stringify(['既有稿.docx']));
    legacy.exec("CREATE TABLE resident_page_changes (page TEXT, revision INTEGER, settings TEXT)");
    const save = legacy.prepare("INSERT INTO resident_page_changes VALUES('queue',?,?)");
    save.run(1, JSON.stringify({ intervalMinutes: 30 }));
    save.run(2, JSON.stringify({ intervalMinutes: 45 }));
  } finally {
    legacy.close();
  }
  const app = createWorkbenchServer({
    databasePath, workRoot: join(dir, 'work'),
    monitorOptions: { reportRoot: join(dir, 'reports') },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + app.address().port;
  const html = await (await fetch(base)).text();
  assert.deepEqual([...html.matchAll(/data-route="([^"]+)"/g)].map(match => match[1]), [
    'overview', 'insights', 'drafts', 'queue', 'platforms', 'workload', 'monitor', 'mail', 'logs',
  ]);
  for (const path of [
    '/resident.mjs', '/campus.mjs', '/planning.mjs', '/resident.css', '/campus.css', '/planning.css',
    '/creation.mjs', '/creation-options.mjs', '/api/creation', '/api/creation/',
    '/api/resident', '/api/campus', '/api/planning', '/api/resident/browser-checks/next',
    '/api/resident/display-settings', '/api/resident/reviewed-word/1',
    '/model-settings.mjs', '/bilibili-agent.mjs', '/api/model-settings', '/api/model-settings/models',
    '/api/geo/photo-settings','/api/platforms/baijiahao/skill','/api/queue/execution',
  ]) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
  for (const [route, data] of [['chat', { message: '测试' }], ['control', { action: 'start' }]]) {
    const response = await fetch(base + '/api/resident/' + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
    assert.equal(response.status, 404, route);
  }
  const removed = [
    ['GET', 'channels/geo'], ['GET', 'channels/douyin'], ['GET', 'channels/xiaohongshu'],
    ['GET', 'channels/geo/skill'], ['PUT', 'channels/geo/default'],
    ['PUT', 'settings'], ['POST', 'settings/test'], ['GET', 'settings/models'],
    ['GET', 'settings/photo'], ['PUT', 'settings/photo'], ['GET', 'settings/photo/directories'],
    ['POST', 'tasks'], ['PATCH', 'tasks/existing-task'], ['POST', 'tasks/existing-task/pause'],
    ['POST', 'tasks/existing-task/resume'], ['POST', 'tasks/existing-task/remove'],
    ['POST', 'runs/existing-run/retry'], ['GET', 'files/existing-run/1/0'], ['HEAD', 'files/existing-run/1/0'],
  ];
  for (const [method, path] of removed) {
    const response = await fetch(base + '/api/creation/' + path, { method });
    assert.equal(response.status, 404, method + ' ' + path);
  }
  const id='00000000-0000-4000-8000-000000000001';
  for (const [method,path] of [
    ['GET','jobs/'+id+'/packet'], ['POST','jobs/'+id+'/bilibili-agent'],
    ['GET','baijiahao/batches/'+id+'/grant'], ['POST','toutiao/batches/'+id+'/execution'],
    ['GET','baijiahao/batches/'+id+'/check'], ['POST','model-settings/test'],
    ['POST','mail/letters/1/draft'], ['POST','monitor/runs'], ['POST','monitor/runs/'+id+'/retry'],
    ['PUT','monitor/rules/doubao'], ['GET','monitor/skills/doubao'], ['POST','monitor/schedules'],
  ]) {
    assert.equal((await fetch(base+'/api/'+path,{method})).status,404,path);
  }
  const oldSave=await fetch(base+'/api/toutiao/batches',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({delegateAccount:'旧客户端'})});
  assert.equal(oldSave.status,410);
  const history=await (await fetch(base+'/api/queue/history')).json();
  assert.deepEqual(history,{batches:[],receipts:[]});
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT enabled FROM creation_tasks WHERE id='existing-task'").get().enabled, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM creation_runs').get().n, 1);
    assert.equal(db.prepare("SELECT state FROM creation_runs WHERE id='existing-run'").get().state, 'done');
  } finally {
    db.close();
  }
  assert.deepEqual(await readFile(artifact), bytes);
  for (const route of ['workspace', 'drafts', 'jobs', 'platforms', 'workload/2026-11', 'monitor', 'mail', 'logs']) {
    const response = await fetch(base + '/api/' + route);
    assert.equal(response.status, 200, route);
    assert.match(response.headers.get('Content-Type'), /application\/json/);
    if (route === 'workspace') {
      const workspace = await response.json();
      assert.deepEqual(workspace.pageSettings.queue, { batchesPerPage: 5, intervalMinutes: 45 });
    }
  }
});
