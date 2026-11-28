import {execFile} from 'node:child_process';
import {constants} from 'node:fs';
import {lstat,mkdir,mkdtemp,open,realpath,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {monitorPlatforms} from '../monitor-store.mjs';

const move=promisify(execFile);
const day=86_400_000;
const firstRound=Date.parse('2026-11-28T09:00:00+08:00');
export const weeklyReportSchedule='03701794-3013-4a17-bdbd-7be048fc16d2';
const checkPeriod=15*60_000;
const dateCN=stamp=>new Date(stamp+8*3_600_000).toISOString().slice(0,10);

function namesFor(week) {
  const names=['新亦源-GEO完整周报-'+week+'.html'];
  for(const title of monitorPlatforms.values())names.push(title+'-GEO报告.html',title+'-20题采集原文.html');
  return names;
}
function belongsToRound(prefix,{week,occurrence,scheduleId}) {
  const html=prefix.match(/^<!doctype html>\s*<html\s+[^>]+>/i)?.[0];
  return html && html.includes(' data-workbench-round="'+occurrence+'"') &&
    html.includes(' data-workbench-week="'+week+'"') && html.includes(' data-workbench-schedule="'+scheduleId+'"');
}
async function existingBundle(folder,round,names) {
  let info;
  try{info=await lstat(folder);}catch(error){if(error.code==='ENOENT')return false;throw error;}
  if(!info.isDirectory())throw new Error('完整周报目标路径已被其他文件占用');
  for(const name of names){
    let handle;
    try{
      const path=join(folder,name);
      if(!(await lstat(path)).isFile())throw new Error();
      handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
      const header=Buffer.alloc(1024);
      const {bytesRead}=await handle.read(header,0,header.length,0);
      if(!belongsToRound(header.toString('utf8',0,bytesRead),round))throw new Error();
      const size=(await handle.stat()).size;
      const tail=Buffer.alloc(Math.min(size,64));
      const end=await handle.read(tail,0,tail.length,size-tail.length);
      if(!/<\/html>\s*$/i.test(tail.toString('utf8',0,end.bytesRead)))throw new Error();
    }catch{
      throw new Error('目标目录已有文件，未通过本轮 11 份报告的归属核对');
    }finally{await handle?.close();}
  }
  return true;
}

async function monthDirectory(root,month) {
  await mkdir(root,{recursive:true});
  const folder=join(await realpath(root),month+'月');
  try{await mkdir(folder);}catch(error){if(error.code!=='EEXIST')throw error;}
  if(!(await lstat(folder)).isDirectory())throw new Error('周报月份目录不可用');
  return folder;
}
async function publish(folder,parent,round,names,documents) {
  if(!(documents instanceof Map) || documents.size!==names.length || names.some(name=>{
    const html=documents.get(name);
    return typeof html!=='string'||!belongsToRound(html.slice(0,1024),round)||!/<\/html>\s*$/i.test(html.slice(-64));
  }))throw new Error('生成器返回的 11 份报告未通过名称和轮次核对');

  // Only this process can add files to its private staging directory. The archive reader skips dot directories.
  const stage=await mkdtemp(join(parent,'.工作台完整周报-'+round.week+'-'));
  try{
    for(const name of names)await writeFile(join(stage,name),documents.get(name),{flag:'wx',mode:0o600});
    // Both paths are siblings. GNU mv -nT performs a no-replace directory rename on Linux,
    // even when another process creates an empty directory between the existence check and this call.
    try{await move('/usr/bin/mv',['-nT','--',stage,folder]);}
    catch(error){if(await existingBundle(folder,round,names))return false;throw error;}
    try{await lstat(stage);}catch(error){if(error.code==='ENOENT')return true;throw error;}
    if(await existingBundle(folder,round,names))return false;
    throw new Error('无法完成周报目录的原子归档');
  }finally{
    await rm(stage,{recursive:true,force:true});
  }
}

export function createRoundReportJob({db,root,runRoot,skillRoot,now=Date.now,logs,scheduleId=weeklyReportSchedule,reference,onPublished,
  build,render}) {
  const candidates=db.prepare(`SELECT occurrence FROM monitor_runs WHERE source='schedule' AND schedule=?
    AND occurrence BETWEEN ? AND ? GROUP BY occurrence HAVING count(*)=5 AND count(DISTINCT platform)=5
    AND sum(CASE WHEN status='done' AND done=20 AND total=20 THEN 1 ELSE 0 END)=5 ORDER BY occurrence`);
  const members=db.prepare(`SELECT id,platform,status,source,executor,schedule AS scheduleId,occurrence,
    created AS createdAt,started AS startedAt,finished AS finishedAt,done,total,rule,metrics FROM monitor_runs
    WHERE source='schedule' AND schedule=? AND occurrence=? ORDER BY platform`);
  const failures=new Map();
  let active,timer,closed=false,requested=false;
  function failed(key,error) {
    const stamp=now();
    const old=failures.get(key);
    const attempts=(old?.date===dateCN(stamp)?old.attempts:0)+1;
    const nextDay=Date.parse(dateCN(stamp)+'T00:00:00+08:00')+day;
    const retryAt=attempts>=4?nextDay:Math.min(nextDay,stamp+checkPeriod*2**(attempts-1));
    failures.set(key,{date:dateCN(stamp),attempts,retryAt});
    logs?.append({source:'service',module:'monitor',action:'生成五平台完整周报',result:'failed',at:stamp,
      detail:key+' · '+String(error?.message||'周报生成未完成').replace(/[\r\n]/g,' ').slice(0,180)+' · 将自动重试'});
  }
  function eligible(key) {return (failures.get(key)?.retryAt||0)<=now();}
  async function one(occurrence) {
    const week=dateCN(occurrence-5*day);
    const round={week,occurrence,scheduleId};
    const month=Number(dateCN(occurrence+day).slice(5,7));
    const parent=await monthDirectory(root,month);
    const folder=join(parent,'工作台完整周报-'+week),names=namesFor(week);
    const publication={...round,folder,mainPath:join(folder,names[0])};
    if(await existingBundle(folder,round,names)){
      await onPublished?.(publication);
      return;
    }
    const rows=members.all(scheduleId,occurrence);
    if(rows.length!==monitorPlatforms.size || rows.some(r=>!monitorPlatforms.has(r.platform)||r.status!=='done'||r.done!==20||r.total!==20))return;
    const runs=rows.map(row=>({...row,rule:JSON.parse(row.rule),metrics:row.metrics?JSON.parse(row.metrics):null}));
    const prior=await reference?.(week,occurrence,scheduleId);
    const buildBundle=build ?? (await import('./round-report-data.mjs')).buildRoundBundle;
    const bundle=await buildBundle({...round,runs,runRoot,skillRoot,reference:prior,roundSummary:prior?.roundSummary});
    if(!bundle)throw new Error('五平台原答、题单或采样证据尚未满足同轮完整条件');
    const renderBundle=render ?? (await import('./round-report-html.mjs')).renderRoundReports;
    if(await publish(folder,parent,round,names,await renderBundle(bundle))){
      logs?.append({key:'monitor:full-week:'+scheduleId+':'+occurrence,source:'service',module:'monitor',
        action:'生成五平台完整周报',result:'success',at:now(),detail:week+' · 100 条原答 · 1 份综合周报、5 份平台分析和 5 份原文附件'});
    }
    await onPublished?.(publication);
  }
  async function scan() {
    if(!eligible('排期检查'))return;
    try{
      const rows=candidates.all(scheduleId,firstRound,now());
      failures.delete('排期检查');
      for(const {occurrence} of rows){
        if(closed)return;
        if(!Number.isSafeInteger(occurrence)||(occurrence-firstRound)%(7*day)!==0)continue;
        const key=dateCN(occurrence-5*day);
        if(!eligible(key))continue;
        try{await one(occurrence);failures.delete(key);}catch(error){failed(key,error);}
      }
    }catch(error){failed('排期检查',error);}
  }
  function tick() {
    if(closed)return Promise.resolve();
    requested=true;
    if(!active)active=Promise.resolve().then(async()=>{
      try{while(requested&&!closed){requested=false;await scan();}}finally{active=undefined;}
    });
    return active;
  }
  return {tick,start(){
    if(timer||closed)return;
    void tick();timer=setInterval(()=>void tick(),checkPeriod);timer.unref();
  },async close(){closed=true;clearInterval(timer);await active;}};
}
