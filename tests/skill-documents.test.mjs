import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createWorkbenchServer } from '../server.mjs';

test('已接入的渠道提供磁盘上的 Skill 正文和引用文档', async t => {
  const server = createWorkbenchServer({ databasePath: ':memory:' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/platforms';
  const channels = await (await fetch(base)).json();
  for (const id of ['baijiahao', 'toutiao']) {
    assert.ok(channels.find(p => p.id === id).skillAvailable);
    for (const file of ['SKILL.md', 'references/confirmed-batch.md']) {
      const query = file === 'SKILL.md' ? '' : '?' + new URLSearchParams({ file });
      const response = await fetch(base + '/' + id + '/skill' + query);
      assert.equal(response.status, 200);
      const path = new URL('../skills/xyy-publish-' + id + '/' + file, import.meta.url);
      assert.deepEqual(await response.json(), { file, content: await readFile(path, 'utf8') });
    }
  }
  for (const channel of channels.filter(p => !p.skillAvailable)) {
    assert.equal((await fetch(base + '/' + channel.id + '/skill')).status, 404);
  }
  assert.equal((await fetch(base + '/unknown/skill')).status, 404);
  assert.equal((await fetch(base + '/baijiahao/skill?file=scripts/run-agent.mjs')).status, 404);
});
