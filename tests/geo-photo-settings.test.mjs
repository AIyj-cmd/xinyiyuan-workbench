import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbenchServer } from '../server.mjs';

test('独立日程能只读查询原首图目录，旧设置及当前文件原样保留', async t => {
  const root = await mkdtemp(join(tmpdir(), 'geo-photo-'));
  const stateDir = join(root, 'creation'), chosen = join(root, '实拍'), defaults = join(root, '原素材库');
  for (const dir of [stateDir, chosen, defaults]) await mkdir(dir);
  const coverConfig = join(root, 'source.json');
  await writeFile(coverConfig, JSON.stringify({ source_roots: [defaults] }));
  const saved = join(stateDir, 'geo-photo-source.json');
  const app = createWorkbenchServer({
    databasePath: join(root, 'workbench.sqlite'), coverConfig,
    monitorOptions: { enabled: false, reportRoot: join(root, 'reports') },
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  const url = 'http://127.0.0.1:' + app.address().port + '/api/geo/photo-settings';
  assert.deepEqual(await (await fetch(url)).json(), { directory: '', defaultDirectories: [defaults] });
  const original = JSON.stringify({ directory: chosen });
  await writeFile(saved, original);
  assert.deepEqual(await (await fetch(url)).json(), { directory: chosen, defaultDirectories: [defaults] });
  assert.equal((await fetch(url, { method: 'PUT', body: JSON.stringify({ directory: '' }) })).status, 404);
  assert.equal(await readFile(saved, 'utf8'), original);
});
