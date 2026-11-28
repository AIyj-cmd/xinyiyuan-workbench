import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import test from 'node:test';
import {createWorkbenchServer} from '../server.mjs';

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(done => server.close(done)));
  return 'http://127.0.0.1:' + server.address().port;
}

async function gateway(t) {
  const state = {requests: [], status: 200, body: {data: []}, headers: {}};
  state.url = await listen(t, createServer((req, res) => {
    state.requests.push([req.method, req.url, req.headers.authorization]);
    res.writeHead(state.status, {'content-type': 'application/json', ...state.headers});
    res.end(JSON.stringify(state.body));
  }));
  return state;
}

test('模型目录使用已保存的通用网关及密钥，区分空目录与失败，并保留离线选择', async t => {
  const workbench = await listen(t, createWorkbenchServer({databasePath: ':memory:'}));
  const endpoint = workbench + '/api/model-settings';
  const models = (refresh = true) => fetch(endpoint + '/models?refresh=' + (refresh ? '1' : '0'));
  const save = fields => fetch(endpoint, {method: 'PUT', headers: {'content-type':'application/json'}, body: JSON.stringify(fields)});
  const shared = await gateway(t);
  const redirect = await gateway(t);
  shared.body = {data: [{id: 'shared-only', supported_reasoning_levels: [{effort: 'max'}, {effort: 'low'}]},
    {id: 'shared-only', supported_reasoning_levels: [{effort: 'max'}, {effort: 'low'}]}, null]};
  const config = await save({baseUrl: shared.url + '/v1', textModel: 'offline-text'});
  assert.equal(config.status, 200);
  const cached = await (await models(false)).json();
  assert.equal(cached.source, 'local');
  assert.ok(cached.models.some(model => model.id === 'offline-text'));
  assert.equal((await models()).status, 409);
  assert.deepEqual(shared.requests, []);

  assert.equal((await save({apiKey: 'shared-fixture'})).status, 200);
  const general = await (await models()).json();
  assert.equal(general.source, 'gateway');
  assert.deepEqual(general.models, [{id: 'shared-only', efforts: ['low', 'max']}]);
  assert.deepEqual(shared.requests, [['GET', '/v1/models', 'Bearer shared-fixture']]);

  shared.body = {data: []};
  assert.deepEqual((await (await models()).json()).models, []);
  shared.body = {error: 'private gateway detail'};
  shared.status = 401;
  const denied = await models();
  assert.equal(denied.status, 502);
  const message = await denied.text();
  assert.match(message, /401/);
  assert.doesNotMatch(message, /private gateway detail|shared-fixture/);
  shared.status = 200;
  assert.equal((await models()).status, 502);
  shared.status = 302;
  shared.headers.location = redirect.url + '/v1/models';
  assert.equal((await models()).status, 502);
  assert.equal(redirect.requests.length, 0);
});
