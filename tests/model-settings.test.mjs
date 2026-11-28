import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { settingsAt } from '../lib/model-settings.mjs';
import { createWorkbenchServer } from '../server.mjs';

test('设置不会回传密钥，改地址不能转用原密钥',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'creation-settings-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'key.json'),settings=settingsAt(path),config={...settings.visible(),apiKey:'local-fixture-value'};
  assert.equal(settings.save(config).hasKey,true);
  assert.ok(!JSON.stringify(settings.visible()).includes(config.apiKey));
  assert.equal((await stat(path)).mode&0o777,0o600);
  assert.equal(settings.save({...config,apiKey:'',textModel:'another'}).hasKey,true);
  assert.equal(settings.save({...config,apiKey:'',baseUrl:'https://another.example/v1'}).hasKey,false);
  assert.throws(()=>settings.save({...config,baseUrl:'http://another.example/v1'}),{status:400});
});

test('模型默认值可用，旧配置沿用自选模型并自动跟随系统代理', async t => {
  const dir=await mkdtemp(join(tmpdir(),'creation-proxy-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'settings.json'), settings=settingsAt(path), fresh=settings.visible();
  assert.deepEqual([fresh.textModel,fresh.proxyUrl],['gpt-6.2-sol','']);
  const legacy={baseUrl:fresh.baseUrl,apiKey:'example',textModel:'custom-text',imageModel:'custom-image'};
  await writeFile(path,JSON.stringify(legacy));
  assert.deepEqual(settings.visible(), {...fresh,hasKey:true,textModel:'custom-text'});
  const manual='http://127.0.0.1:8765';
  assert.equal(settings.save({...legacy,proxyUrl:manual+'/'}).proxyUrl,manual);
  assert.equal(settings.save(legacy).proxyUrl,manual);
  for(const invalid of ['https://user:pass@proxy.test','https://proxy.test/path','file:///etc/passwd']) {
    assert.throws(()=>settings.save({...legacy,proxyUrl:invalid}),{status:400});
  }
  assert.equal(settings.save({...legacy,proxyUrl:''}).proxyUrl,'');
});

test('网关测试走本机 API 时直连，只探测模型列表，不传密钥或创建任务',async t=>{
  const calls=[];
  const gateway=createServer((req,res)=>{calls.push([req.method,req.url,req.headers.authorization]);res.writeHead(401);res.end();});
  const server=createWorkbenchServer({databasePath:':memory:'});
  for(const service of [gateway,server]) {
    await new Promise(resolve=>service.listen(0,'127.0.0.1',resolve));
    t.after(()=>new Promise(resolve=>service.close(resolve)));
  }
  const root='http://127.0.0.1:'+server.address().port+'/api/model-settings';
  const body={baseUrl:'http://127.0.0.1:'+gateway.address().port+'/v1',proxyUrl:'http://127.0.0.1:1',apiKey:'example'};
  const post=data=>fetch(root+'/test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const result=await post(body);
  assert.equal(result.status,200);
  assert.deepEqual(await result.json(),{route:'本机直连',status:401});
  assert.equal((await post({...body,proxyUrl:'file:///foo'})).status,400);
  assert.equal((await post({...body,baseUrl:'http://external.invalid'})).status,400);
  assert.deepEqual(calls,[['GET','/v1/models',undefined]]);
  assert.equal((await (await fetch(root)).json()).hasKey,false);
});

test('共用网关探测经桌面 HTTPS 代理，回环连接直接访问', async()=>{
  const script=fileURLToPath(new URL('./model_gateway.py',import.meta.url));
  await promisify(execFile)('python3',['-B',script],{timeout:15000});
});

test('发稿、监测与邮箱共用的旧网关配置可读写，保留专属字段且公开响应不含密钥', async t => {
  const root = await mkdtemp(join(tmpdir(), 'workbench-model-settings-'));
  const stateDir = join(root, 'creation'), file = join(stateDir, 'settings.json');
  await mkdir(stateDir);
  const legacy = {
    baseUrl: 'http://127.0.0.1:9999/v1', textModel: 'local-shared', apiKey: 'old-shared-fixture',
    imageModel: 'old-image', douyinApiKey: 'retired-private-fixture', customFlag: 42,
  };
  await writeFile(file, JSON.stringify(legacy));
  const skillRoot = join(root, 'skills');
  const mockSkill = join(skillRoot, 'yao-doubao-crawler');
  await mkdir(mockSkill, {recursive:true});
  await writeFile(join(mockSkill, 'SKILL.md'), '隔离测试');
  const calls = [];
  const server = createWorkbenchServer({databasePath: join(root, 'workbench.sqlite'), monitorOptions: {
    skillRoot, reportRoot: join(root, 'reports'), autoArchive:false,
    callTool: async ({settingsPath}) => {
      calls.push(JSON.parse(await readFile(settingsPath, 'utf8')).textModel);
      throw Error('隔离测试已结束');
    },
    runCommand: async () => assert.fail('测试不得调用浏览器'),
  }});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const api = base + 'model-settings';
  const initial = await (await fetch(api)).json();
  assert.deepEqual(initial, {baseUrl:legacy.baseUrl, proxyUrl:'', hasKey:true, textModel:'local-shared', textReasoningEffort:''});
  assert.deepEqual(await (await fetch(base + 'mail')).json(), {connected:false, modelReady:true});
  const saved = await fetch(api, {method:'PUT', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({textModel:'next-shared', textReasoningEffort:'high'})});
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), {...initial, textModel:'next-shared', textReasoningEffort:'high'});
  const disk = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(disk.apiKey, legacy.apiKey);
  for (const field of ['imageModel','douyinApiKey','customFlag']) assert.equal(disk[field], legacy[field]);
  const queued = await fetch(base + 'monitor/runs', {method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({platforms:['doubao']})});
  assert.equal(queued.status, 202);
  const [run] = (await queued.json()).runs;
  for (let retry=0; retry<60; retry++) {
    const view = await (await fetch(base + 'monitor')).json();
    if (view.runs.find(row => row.id===run.id)?.status === 'failed') break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.deepEqual(calls,['next-shared']);
  const cleared = await fetch(api, {method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({clearKey:true})});
  assert.equal((await cleared.json()).hasKey, false);
  assert.equal((await (await fetch(base + 'mail')).json()).modelReady, false);
});
