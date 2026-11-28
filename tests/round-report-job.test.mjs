import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,mkdir,readdir,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createMonitorStore,monitorPlatforms} from '../lib/monitor-store.mjs';
import {createRoundReportJob,weeklyReportSchedule} from '../lib/monitor/round-report-job.mjs';

const saturday=Date.parse('2026-11-28T09:00:00+08:00');
const day=86_400_000;
const week='2026-11-23';
const questions=Array.from({length:20},(_,i)=>'同轮问题'+(i+1));
function documents({week,occurrence,scheduleId}) {
  const names=['新亦源-GEO完整周报-'+week+'.html'];
  for(const name of monitorPlatforms.values())names.push(name+'-GEO报告.html',name+'-20题采集原文.html');
  const html='<!doctype html>\n<html lang="zh-CN" data-workbench-round="'+occurrence+'" data-workbench-week="'+week+'" data-workbench-schedule="'+scheduleId+'">';
  return new Map(names.map(name=>[name,html+name+'</html>']));
}
async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'xyy-round-job-'));
  const db=new DatabaseSync(':memory:');
  createMonitorStore(db,fn=>fn());
  const events=[],jobs=[],context={stamp:saturday+1000,root,db,events};
  context.job=(extra={})=>{
    const job=createRoundReportJob({root,db,runRoot:join(root,'tasks'),now:()=>context.stamp,
      logs:{append:e=>events.push(e)},build:async input=>input,render:documents,...extra});
    jobs.push(job);
    return job;
  };
  const insert=db.prepare(`INSERT INTO monitor_runs(id,platform,status,source,schedule,occurrence,created,started,finished,done,total,rule,executor)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  context.row=(platform,{occurrence=saturday,source='schedule',schedule=weeklyReportSchedule,status='done',done=20,total=20}={})=>{
    const id=randomUUID();
    insert.run(id,platform,status,source,schedule,occurrence,occurrence,occurrence,occurrence+1000,done,total,
      JSON.stringify({target:'新亦源鞋服云仓',questions,repeat:1}),'codex');
    return id;
  };
  context.cohort=(options={})=>[...monitorPlatforms.keys()].map(p=>context.row(p,options));
  t.after(async()=>{await Promise.all(jobs.map(j=>j.close()));db.close();await rm(root,{recursive:true,force:true});});
  return context;
}

test('周六固定排期只在同一轮 5×20 全部真实完成后启动生成，可在下周补办并按当轮周日归档',async t=>{
  const f=await fixture(t);
  const original=f.cohort();
  f.db.prepare("UPDATE monitor_runs SET status='failed',done=19 WHERE id=?").run(original.at(-1));
  f.cohort({source:'manual',schedule:randomUUID()});
  f.cohort({schedule:randomUUID()});
  f.cohort({occurrence:saturday-7*day});
  f.cohort({occurrence:saturday-3_600_000});
  const previous={questions:[],vendors:[],facts:[],roundSummary:{mentions:13}};
  const observed=[],published=[];
  const job=f.job({
    reference:async(w,occurrence,id)=>{assert.equal(w,week);assert.equal(occurrence,saturday);assert.equal(id,weeklyReportSchedule);return previous;},
    build:async bundle=>{observed.push(bundle);return bundle;},onPublished:data=>published.push(data),
  });
  await job.tick();
  assert.deepEqual(await readdir(f.root),[]);
  f.stamp=saturday+3*day;
  f.db.prepare("UPDATE monitor_runs SET status='done',done=20,finished=? WHERE id=?").run(f.stamp,original.at(-1));
  await Promise.all([job.tick(),job.tick()]);
  assert.equal(observed.length,1);
  assert.deepEqual(observed[0].runs.map(r=>r.id).sort(),original.sort());
  assert.equal(observed[0].runs[0].rule.questions.length,20);
  assert.equal(observed[0].roundSummary.mentions,13);
  assert.equal(published[0].week,week);
  const folder=join(f.root,'11月','工作台完整周报-'+week);
  assert.equal((await readdir(folder)).length,11);
  assert.equal(f.events.filter(e=>e.result==='success').length,1);
  const main=published[0].mainPath;
  const mtime=(await stat(main)).mtimeMs;
  await job.close();
  const restart=f.job({build:()=>assert.fail('归档后的启动补跑重复生成'),onPublished:r=>{assert.equal(r.mainPath,main);}});
  await restart.tick();
  assert.equal((await stat(main)).mtimeMs,mtime);
});

test('五平台原文证据暂缺时不暴露残缺报告，修复后自动补跑；外来目录和附件不覆盖',async t=>{
  const f=await fixture(t);
  f.cohort();
  const month=join(f.root,'11月'),folder=join(month,'工作台完整周报-'+week);
  let ready=false;
  const job=f.job({build:args=>ready?args:null});
  await job.tick();await job.tick();
  assert.deepEqual(await readdir(month),[]);
  assert.equal(f.events.filter(e=>e.result==='failed').length,1);
  ready=true;f.stamp+=4*3_600_000;
  await mkdir(folder);
  await writeFile(join(folder,'作者原件.html'),'保留的人工材料');
  await job.tick();
  assert.deepEqual(await readdir(folder),['作者原件.html']);
  assert.equal(await readFile(join(folder,'作者原件.html'),'utf8'),'保留的人工材料');
  assert.match(f.events.at(-1).detail,/归属核对/);
  const next=saturday+7*day;
  f.cohort({occurrence:next});f.stamp=next+1000;
  await job.tick();
  assert.equal((await readdir(join(f.root,'12月','工作台完整周报-2026-11-30'))).length,11);
  assert.equal(f.events.filter(e=>e.result==='success').length,1);
});

test('两次并发生成均取得完整目录，只提交一次；归属错误或内容不全时无公开成品',async t=>{
  const f=await fixture(t);
  f.cohort();
  const folder=join(f.root,'11月','工作台完整周报-'+week);
  const broken=f.job({render:args=>{
    const files=documents(args);files.delete('千问-GEO报告.html');return files;
  }});
  await broken.tick();
  assert.deepEqual(await readdir(join(f.root,'11月')),[]);
  assert.match(f.events.at(-1).detail,/11 份/);
  let waiting=0,release;
  const gate=new Promise(resolve=>{release=resolve;});
  const options={render:async args=>{
    waiting++;if(waiting===2)release();
    await gate;return documents(args);
  }};
  await Promise.all([f.job(options).tick(),f.job(options).tick()]);
  assert.deepEqual(await readdir(join(f.root,'11月')),['工作台完整周报-'+week]);
  assert.equal((await readdir(folder)).length,11);
  assert.equal(f.events.filter(e=>e.result==='success').length,1);
});

test('生成期间出现同名空目录时保全目录本身，待真实路径恢复后补写',async t=>{
  const f=await fixture(t);
  f.cohort();
  const folder=join(f.root,'11月','工作台完整周报-'+week);
  let inode;
  const job=f.job({render:async args=>{
    if(!inode){await mkdir(folder);inode=(await stat(folder)).ino;}
    return documents(args);
  }});
  await job.tick();
  assert.equal((await stat(folder)).ino,inode);
  assert.deepEqual(await readdir(folder),[]);
  assert.equal(f.events.at(-1).result,'failed');
  await rm(folder,{recursive:true});
  f.stamp+=20*60_000;
  await job.tick();
  assert.equal((await readdir(folder)).length,11);
  assert.equal(f.events.at(-1).result,'success');
});
