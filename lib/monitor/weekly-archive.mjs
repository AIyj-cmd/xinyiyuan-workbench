import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { RequestError } from '../request-error.mjs';
import { lastWeek, weekBounds } from '../monitor-reports.mjs';

const prefix = '新亦源-GEO周报-';
const directory = '工作台周报';
const stylesFile = new URL('../../public/monitor-weekly.css', import.meta.url);
const format = 'geo-weekly-v2';
const marker = /^<!doctype html>\n<!-- xyy-weekly ([0-9a-f]{64}) ([\dT:.Z-]{24}) -->/;
const snapshotTag = /<script type="application\/json" id="weekly-statistics">([^<]*)<\/script>/;
const originTag = /<script type="application\/json" id="weekly-origin">([^<]*)<\/script>/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const contentUrl = start => '/api/monitor/weekly/summary-report?week=' + start;
let rendering;

async function renderer() {
  rendering ??= Promise.all([import('../../public/monitor-weekly.mjs'), readFile(stylesFile, 'utf8')])
    .catch(error => { rendering = undefined; throw error; });
  return rendering;
}

function checkedMonday(value) {
  if (typeof value !== 'string' || !datePattern.test(value)) throw new RequestError(400, '请选择有效的周一日期。');
  const date = new Date(value+'T00:00:00Z');
  if (!Number.isFinite(+date) || date.getUTCDay() !== 1 || date.toISOString().slice(0,10) !== value)
    throw new RequestError(400, '请选择有效的周一日期。');
  return value;
}
function monthOfSunday(start) {
  return new Date(Date.parse(start+'T00:00:00Z') + 6*86400000).getUTCMonth()+1;
}
function signature({mentionOrder,reportReviewed, ...weeklyFields}) {
  // Mention order is read by the insights page; it does not change a saved report's content.
  return createHash('sha256').update(format).update(JSON.stringify(weeklyFields)).digest('hex');
}

const jsonForHtml = data => JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
async function renderDocument(week, hash, generatedAt, original=null) {
  const [{ renderWeeklyBody }, css] = await renderer();
  const displayTime = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium', timeStyle:'short'}).format(new Date(generatedAt));
  const single=week.kind==='run';
  const title=single?escape(week.platformName)+' GEO 采集统计报告':'新亦源 GEO 统计周报';
  const period=[single && escape(week.target),week.start===week.end ? escape(week.start) : escape(week.start)+' 至 '+escape(week.end)].filter(Boolean).join(' · ');
  const metadata=single?'':'<!-- xyy-weekly '+hash+' '+generatedAt+' -->\n';
  return '<!doctype html>\n'+metadata+'<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+' · '+escape(week.start)+'</title><style>'+
    '*{box-sizing:border-box}body{margin:0;background:#f3f5f8;color:#1e293b;font:16px/1.55 system-ui,sans-serif}main{max-width:1160px;margin:24px auto;padding:clamp(16px,4vw,40px);background:white;border-radius:20px}h1{font-size:clamp(23px,4vw,34px);margin:0}header p,footer{color:#526071}footer{border-top:1px solid #dde3ea;margin-top:22px;padding-top:14px;font-size:.85rem}summary{cursor:pointer}@media print{body{background:#fff}main{margin:0;padding:0}details::details-content{display:block;content-visibility:visible}tr{break-inside:avoid}}'+css+
    '</style></head><body><main><header><h1>'+title+'</h1><p>'+period+'</p></header>'+
    renderWeeklyBody(week, escape, {detailed:true})+'<footer>新亦源 GEO 工作台 · 生成于北京时间 '+escape(displayTime)+'</footer></main>'+
    '<script type="application/json" id="weekly-statistics">'+jsonForHtml(week)+'</script>'+
    (original?'<script type="application/json" id="weekly-origin">'+jsonForHtml(original)+'</script>':'')+'</body></html>';
}

export function renderRunDocument(statistics,now=Date.now()){
  return renderDocument(statistics,null,new Date(now).toISOString());
}

export function createWeeklyArchive({root, reports, sampleWeeks=()=>[], now=Date.now, logs}) {
  const pending = new Map(), lastErrors = new Map();
  let timer, automatic, closed=false;
  function fileFor(start) {
    checkedMonday(start);
    return join(root,monthOfSunday(start)+'月',directory,prefix+start+'.html');
  }
  async function safeFolder(path, create=false) {
    if (create) await mkdir(root,{recursive:true});
    const base=await realpath(root), folder=dirname(path);
    for (const sub of [dirname(folder),folder]) {
      if(create)try{await mkdir(sub);}catch(e){if(e.code!=='EEXIST')throw e;}
      const physical=await realpath(sub);
      const part=relative(base,physical);
      if(!part || part.split(sep)[0]==='..' || !(await lstat(sub)).isDirectory())throw new RequestError(409,'周报归档目录不可用。');
    }
  }
  async function metadata(start) {
    const path=fileFor(start);
    let handle;
    try {
      await safeFolder(path);
      if(!(await lstat(path)).isFile())throw new RequestError(409,'周报归档路径已被其他文件占用。');
      handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
      const bytes=Buffer.alloc(192);
      const read=await handle.read(bytes,0,bytes.length,0);
      const match=marker.exec(bytes.toString('utf8',0,read.bytesRead));
      if(!match)throw new RequestError(409,'归档位置有同名文件，请先移开该文件。');
      return {hash:match[1],generatedAt:match[2],reportUrl:contentUrl(start)};
    }catch(e){if(e.code==='ENOENT')return null;throw e;}finally{await handle?.close();}
  }
  async function archivedData(start) {
    const path=fileFor(start),html=await readFile(path,'utf8');
    const match=snapshotTag.exec(html);
    if(!match)throw new RequestError(409,'归档周报缺少统计数据。');
    try {
      const week=JSON.parse(match[1]);
      if(week?.start!==start || week.end!==weekBounds(start).end)
        throw new RequestError(409,'归档周报的日期不匹配，请核对原文件。');
      if(!Array.isArray(week.platforms) || !Array.isArray(week.questions))
        throw new RequestError(409,'归档周报缺少平台或问题统计，请核对原文件。');
      const origin=originTag.exec(html);
      return {week,original:origin?JSON.parse(origin[1]):null};
    }catch(error){
      if(error instanceof SyntaxError)throw new RequestError(409,'归档周报的统计数据无法解析，请核对原文件。');
      throw error;
    }
  }
  async function resolveWeek(start) {
    let week=reports.summary(start);
    const saved=await metadata(week.start);
    if(!saved || saved.hash===signature(week))return {week,saved};
    const prior=await archivedData(week.start);
    if(!week.reportUrl && prior.original){
      week=reports.summary(week.start,{fallbackOriginal:prior.original});
    }
    const lostOriginal=['mixed','report'].includes(prior.week.source) && !week.reportUrl && !prior.original;
    const lostRuns=prior.week.source==='mixed' && week.source==='report';
    if(!week.available || lostOriginal || lostRuns){
      const snapshot={...prior.week,reportUrl:week.reportUrl||null,note:'部分统计来源暂不可用，当前展示上次保存的完整周报。'};
      if (!snapshot.change?.matchedPairs) {
        snapshot.change = null;
        snapshot.platforms = snapshot.platforms.map(platform => ({ ...platform, deltaPoints: null }));
      }
      return {week:snapshot,saved,frozen:true};
    }
    return {week,saved,original:prior.original};
  }
  async function summary(start) {
    const {week,saved,frozen}=await resolveWeek(start);
    const archive=saved ? {generatedAt:saved.generatedAt,reportUrl:saved.reportUrl,stale:!frozen && saved.hash!==signature(week)} : null;
    return {...week,archive};
  }
  async function archivedStarts(){
    const all=[];
    let months;
    try{months=await readdir(root,{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return all;throw e;}
    for(const month of months.filter(entry=>entry.isDirectory()&&/^(?:[1-9]|1[012])月$/.test(entry.name))){
      const dir=join(root,month.name,directory);
      try{
        if(!(await lstat(dir)).isDirectory())continue;
        for(const entry of await readdir(dir,{withFileTypes:true})){
          const match=/^新亦源-GEO周报-(\d{4}-\d\d-\d\d)\.html$/.exec(entry.name);
          if(entry.isFile()&&match&&monthOfSunday(match[1])+'月'===month.name)all.push(match[1]);
        }
      }catch(e){if(e.code!=='ENOENT')throw e;}
    }
    return all;
  }
  async function weeks(){
    const items=new Map(reports.weeks().map(item=>[item.start,item]));
    for(const start of await archivedStarts()){
      if(!items.get(start)?.available){
        try{if(await metadata(start)){const {week}=await archivedData(start);items.set(start,{start,end:week.end,available:true});}}
        catch(e){if(!(e instanceof RequestError))throw e;}
      }
    }
    return [...items.values()].sort((a,b)=>b.start.localeCompare(a.start));
  }
  async function save(start) {
    const {week,saved:existing,frozen,original}=await resolveWeek(start);
    if(!week.available && !existing)throw new RequestError(409,'本周还没有可用于生成周报的采集数据。');
    const hash=signature(week);
    const info=generatedAt=>({week:start,start,end:week.end,generatedAt,reportUrl:contentUrl(start),stale:false});
    if(existing && (frozen || hash===existing.hash))return {...info(existing.generatedAt),updated:false};
    const generatedAt=new Date(now()).toISOString(),path=fileFor(start),tmp=path+'.'+randomUUID()+'.tmp';
    const html=await renderDocument(week,hash,generatedAt,reports.original(start)||original);
    await safeFolder(path,true);
    try {
      await writeFile(tmp,html,{flag:'wx',mode:0o600});
      await rename(tmp,path);
    }finally{await unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
    logs?.append({source:'service',module:'monitor',action:'生成 GEO 统计周报',result:'success',detail:start+' 至 '+week.end});
    return {...info(generatedAt),updated:true};
  }
  function generate(start){
    checkedMonday(start);
    if(!pending.has(start))pending.set(start,save(start).finally(()=>pending.delete(start)));
    return pending.get(start);
  }
  function recordFailure(key) {
    const today = new Date(now()+8*3600000).toISOString().slice(0,10);
    if(lastErrors.get(key)===today)return;
    lastErrors.set(key,today);
    logs?.append({source:'service',module:'monitor',action:'生成 GEO 统计周报',result:'failed',detail:key+' · 请检查周报来源和归档目录。'});
  }
  async function catchUp(){
    const last=lastWeek(now()).start;
    const starts=new Set([last,...sampleWeeks(),...await archivedStarts()]);
    for(const start of starts){
      if(closed || start>last)continue;
      try{if(reports.summary(start).available)await generate(start);lastErrors.delete(start);}
      catch{recordFailure(start);}
    }
  }
  function tick(){
    if(!closed && !automatic)automatic=catchUp().catch(()=>recordFailure('自动汇总')).finally(()=>{automatic=null;});
    return automatic;
  }
  return {summary,weeks,generate,tick,
    async file(start){
      if(!await metadata(checkedMonday(start)))throw new RequestError(404,'该周尚未生成统计周报。');
      return fileFor(start);
    },
    start(){if(timer||closed)return;void tick();timer=setInterval(()=>void tick(),15*60*1000);timer.unref();},
    async close(){closed=true;clearInterval(timer);await automatic;await Promise.allSettled([...pending.values()]);}
  };
}
