import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createWorkbenchServer } from '../server.mjs';
import { createMailService } from '../lib/official-mail.mjs';

test('IMAP 只读收取、正文摘要、过滤、增量、旧邮件与邮箱版本切换',async()=>{
  await promisify(execFile)('python3',['-B',fileURLToPath(new URL('./mail_worker.py',import.meta.url))]);
});

const letter={uid:38,subject:'仓储询价',sender:'客户 <buyer@example.test>',received:1111,body:'请提供仓储报价。',
  clipped:false,category:'inquiry',summary:'询价',action:'请确认货量。'};

test('损坏的邮箱配置只影响邮件，修好后按原收信设置恢复', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'workbench-mail-recovery-'));
  const mailDir = join(dir, 'mail'), file = join(mailDir, 'account.json');
  await mkdir(mailDir);
  const broken = '{"secret":"private-fixture",';
  await writeFile(file, broken);
  let fetches = 0;
  const app = createWorkbenchServer({
    databasePath: join(dir, 'workbench.sqlite'),
    monitorOptions: { enabled: false, reportRoot: join(dir, 'reports') },
    mailOptions: { execute: async () => {
      fetches++;
      return { validity: '88', oldest: 38, newest: 38, letters: [letter], hasOlder: false };
    } },
  });
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.address().port + '/api/';
  const mail = () => fetch(base + 'mail');
  assert.equal((await fetch(base + 'workspace')).status, 200);
  const failure = await mail(), detail = (await failure.json()).error;
  assert.equal(failure.status, 503);
  assert.match(detail, /account\.json/);
  assert.doesNotMatch(detail, /private-fixture/);
  assert.equal((await fetch(base + 'mail/account', { method: 'DELETE' })).status, 503);
  assert.equal(await readFile(file, 'utf8'), broken);

  const account = { address: 'mail@example.test', secret: 'fixture', rule: '', automatic: false };
  await writeFile(file, JSON.stringify(account));
  assert.equal((await (await mail()).json()).connected, true);
  t.mock.timers.tick(60000);
  assert.equal(fetches, 0);

  await writeFile(file, JSON.stringify({ ...account, automatic: true }));
  assert.equal((await (await mail()).json()).automatic, true);
  await writeFile(file, JSON.stringify({ ...account, rule: 7, automatic: true }));
  t.mock.timers.tick(60000);
  assert.equal((await mail()).status, 503);
  await writeFile(file, JSON.stringify({ ...account, automatic: true }));
  t.mock.timers.tick(60000);
  await delay(1);
  assert.equal(fetches, 0);
  assert.equal((await mail()).status, 200);
  t.mock.timers.tick(60000);
  await delay(1);
  assert.equal(fetches, 1);
});

test('自动收取跨重启沿用上次位置，关闭自动收取后只响应手动操作',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mail-auto-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  let time=Date.now(), syncCount=0;
  const options={dir,modelSettings:join(dir,'model.json'),now:()=>time,execute:async job=>{
    if(job.op==='verify')return {verified:true};
    if(syncCount)assert.equal(job.newest,38);
    syncCount++;
    return {validity:'88',oldest:38,newest:38,letters:[letter],hasOlder:false,hasNewer:false};
  }};
  const input={address:'auto@example.test',secret:'fixture',automatic:true};
  let service=createMailService(options);
  const idle=async()=>{while(service.list().busy)await delay(1);};
  await service.connect(input);await idle();await service.close();assert.equal(syncCount,1);
  time+=14*60000;service=createMailService(options);service.start();await idle();await service.close();assert.equal(syncCount,1);
  time+=60000;service=createMailService(options);service.start();await idle();assert.equal(syncCount,2);
  await service.connect({...input,secret:'',automatic:false});await idle();await service.close();assert.equal(syncCount,3);
  time+=60*60000;service=createMailService(options);service.start();await idle();assert.equal(syncCount,3);
  service.collect();await idle();assert.equal(syncCount,4);await service.close();
});

test('邮件入口真实验证账号，重复整理保留跟进状态，拟稿仅保存到该邮箱',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'workbench-mail-')),modelSettings=join(dir,'model.json');
  let rejectLogin=false, failFetch=false, validity='123', calls=[], draftCalls=0;
  const execute=async job=>{
    calls.push(job.op);
    if(job.op==='verify')return {verified:!rejectLogin};
    if(job.op==='draft'){draftCalls++;return {draft:'您好，请提供货量。'};}
    await delay(12);
    if(failFetch)throw new Error('模拟中断');
    return {validity,newest:38,oldest:38,hasOlder:false,hasNewer:false,letters:[letter]};
  };
  const server=createWorkbenchServer({databasePath:join(dir,'business.sqlite'),mailOptions:{dir:join(dir,'mail'),modelSettings,execute}});
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  t.after(async()=>{await new Promise(ok=>server.close(ok));await rm(dir,{force:true,recursive:true});});
  const endpoint='http://127.0.0.1:'+server.address().port+'/api/mail';
  async function req(path='',method='GET',data){
    const out=await fetch(endpoint+path,{method,headers:data?{'Content-Type':'application/json'}:{},body:data?JSON.stringify(data):undefined});
    return [out.status,await out.json()];
  }
  async function settled(){
    for(let i=0;i<100;i++){const [,view]=await req();if(!view.busy)return view;await delay(12);}
    throw Error('同步超时');
  }
  const account={address:'web@example.test',secret:'test-app-secret',rule:'',automatic:false};
  assert.deepEqual(await req(),[200,{connected:false,modelReady:false}]);
  rejectLogin=true;
  assert.equal((await req('/account','PUT',account))[0],400);
  assert.equal((await req())[1].connected,false);
  rejectLogin=false;
  const [status,bound]=await req('/account','PUT',account);
  assert.equal(status,200);
  assert.equal(JSON.stringify(bound).includes(account.secret),false);
  let view=await settled(), id=view.letters[0].id;
  assert.deepEqual(view.counts,{allCount:1,pending:1});
  assert.equal((await stat(join(dir,'mail','account.json'))).mode&0o777,0o600);
  assert.equal((await req('/letters/'+id+'/draft','POST',{}))[0],409);
  await writeFile(modelSettings,JSON.stringify({apiKey:'fixture'}));
  const drafts=await Promise.all([req('/letters/'+id+'/draft','POST',{}),req('/letters/'+id+'/draft','POST',{})]);
  assert.equal(draftCalls,1);assert.ok(drafts.every(x=>x[1].draft.includes('货量')));
  await req('/letters/'+id,'PATCH',{state:'done'});
  await req('/letters/'+id,'PATCH',{draft:'跟进草稿'});
  const before=calls.filter(x=>x==='sync').length;
  await Promise.all([req('/sync','POST',{}),req('/sync','POST',{})]);
  view=await settled();
  assert.equal(calls.filter(x=>x==='sync').length,before+1);
  assert.deepEqual(view.counts,{allCount:1,pending:0});
  assert.equal((await req('?state=done&category=inquiry&q='+encodeURIComponent('仓储')))[1].total,1);
  assert.equal((await req('?state=pending'))[1].total,0);
  assert.equal((await req('/letters/'+id))[1].draft,'跟进草稿');
  failFetch=true;
  await req('/sync','POST',{});view=await settled();
  assert.equal(view.error,'模拟中断');assert.equal(view.counts.allCount,1);
  failFetch=false;
  await req('/account','DELETE');
  assert.equal((await req('/letters/'+id))[0],409);
  await req('/account','PUT',{...account,address:'another@example.test'});
  await settled();
  assert.equal((await req('/letters/'+id))[0],404);
  const logs=await (await fetch(endpoint.replace(/mail$/,'logs?module=mail&source=agent'))).json();
  assert.ok(logs.rows.some(r=>r.action==='完成官网邮件整理'&&r.detail.includes('新增 1 封')));
  assert.ok(logs.rows.some(r=>r.action==='邮件回复草稿已就绪'&&r.result==='success'));
  assert.ok(logs.rows.every(r=>r.result==='success'||r.result==='failed'));
  assert.ok(!logs.rows.some(r=>r.detail.includes('新增 0 封')));
  const settingsLog=await (await fetch(endpoint.replace(/mail$/,'logs?module=mail&source=service&result=failed'))).json();
  assert.ok(settingsLog.rows.some(r=>r.action==='保存邮箱连接设置'));
  assert.ok([account.secret,account.address,letter.subject,letter.sender,letter.body].every(value=>!JSON.stringify(logs).includes(value)));
  await req('/account','PUT',account);await settled();
  assert.equal((await req('/letters/'+id))[1].draft,'跟进草稿');
  validity='456';await req('/sync','POST',{});view=await settled();
  assert.notEqual(view.letters[0].id,id);assert.equal(view.letters[0].state,'pending');
  assert.equal((await req('/letters/'+id))[0],404);
});
