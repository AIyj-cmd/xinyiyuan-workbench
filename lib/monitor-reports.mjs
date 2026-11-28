import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { parseWeeklyHtml } from './monitor/archive-statistics.mjs';
import { extractArchiveInsightDetails } from './monitor/archive-insight-details.mjs';
import { combineWeekly } from './monitor/weekly-statistics.mjs';
export { parseWeeklyHtml, boundaries as weekBounds };
import { RequestError } from './request-error.mjs';

export const defaultReportRoot = join(homedir(), '文档', 'GEO_报告');
const dayMs = 86400000, beijingOffset = 8 * 3600000;
const day = instant => new Date(instant).toISOString().slice(0,10);
function boundaries(monday){
  const start = Date.parse(monday + 'T00:00:00+08:00');
  if(!Number.isFinite(start) || day(start+beijingOffset)!==monday || new Date(start+beijingOffset).getUTCDay()!==1)
    throw new RequestError(400,'周报日期应为有效的周一。');
  return {start:monday,end:day(start+beijingOffset+6*dayMs),from:start,until:start+7*dayMs};
}
export function lastWeek(now=Date.now()){
  const midnight=Date.parse(day(Number(now)+beijingOffset)+'T00:00:00Z');
  const weekday=(new Date(midnight).getUTCDay()+6)%7;
  return boundaries(day(midnight-(7+weekday)*dayMs));
}

function entries(dir){
  try{return readdirSync(dir,{withFileTypes:true});}
  catch(e){if(['ENOENT','ENOTDIR','EACCES'].includes(e.code))return [];throw e;}
}
// Look up dates in the report itself. Folder week numbers differ across months and years.
function candidates(root){
  const paths=[];
  function walk(dir,depth){
    for(const entry of entries(dir)){
      if(entry.isSymbolicLink()||entry.name.startsWith('.'))continue;
      const path=join(dir,entry.name);
      if(entry.isDirectory()&&depth<3&&!['工作台采集','工作台周报'].includes(entry.name))walk(path,depth+1);
      if(entry.isFile()&&/周报.*\.html$/i.test(entry.name))paths.push(path);
    }
  }
  walk(root,0);
  return paths;
}
const parsed=new Map();
const evidenceFiles=new WeakMap();
function cached(file){
  let st;
  try{st=statSync(file);}catch(e){if(['EACCES','ENOENT'].includes(e.code))return null;throw e;}
  const hit=parsed.get(file);
  if(hit?.mtime===st.mtimeMs&&hit?.size===st.size)return hit.report;
  let report=null;
  if(st.size<=16*1024*1024){
    try{report=parseWeeklyHtml(readFileSync(file,'utf8'));}
    catch(e){if(!['EACCES','ENOENT'].includes(e.code))throw e;}
  }
  parsed.set(file,{mtime:st.mtimeMs,size:st.size,report});
  if(report)evidenceFiles.set(report,{file});
  return report;
}

// Bind qualitative evidence to the exact archive revision used for the counts.
// Keep it outside the serialized originals stored in weekly snapshots.
function evidenceTables(document){
  const entry=evidenceFiles.get(document);
  if(!entry || cached(entry.file)!==document)return null;
  if(!entry.tables){
    const {brandChecks,benchmarks,review,actions,vendors,sources}=extractArchiveInsightDetails(readFileSync(entry.file,'utf8'));
    entry.tables={brandChecks,benchmarks,review,actions,vendors:{ranks:vendors.ranks},sources:{stats:sources.stats}};
  }
  return entry.tables;
}
function reports(root){
  return candidates(root).map(file=>({file,report:cached(file)})).filter(x=>x.report)
    .filter(({file,report})=>!report.roundWeek || (basename(dirname(file))==='工作台完整周报-'+report.roundWeek &&
      basename(file)==='新亦源-GEO完整周报-'+report.roundWeek+'.html' && /^\d{4}-\d\d-\d\d$/.test(report.roundWeek)))
    .sort((a,b)=>b.report.sampledAt.localeCompare(a.report.sampledAt)||b.file.localeCompare(a.file));
}
export function recentQuestionsSync(root=defaultReportRoot, now=Date.now()){
  const today=day(Number(now)+beijingOffset);
  return reports(root).find(x=>x.report.sampledAt<=today&&x.report.questions.length)?.report.questions||[];
}
function weekOf(date){
  const stamp=Date.parse(date+'T00:00:00Z');
  const sinceMonday=(new Date(stamp).getUTCDay()+6)%7;
  return day(stamp-sinceMonday*dayMs);
}

function validNaturalCell(cell){
  return Number.isSafeInteger(cell?.samples)&&cell.samples>0&&Number.isSafeInteger(cell.mentions)&&
    cell.mentions>=0&&cell.mentions<=cell.samples;
}

function markQuestionChanges(current,previous){
  const byPlatform=new Map(previous.platforms.map(platform=>{
    const observed=previous.questions.flatMap(q=>{
      const cell=q.platforms.find(c=>c.id===platform.id&&c.samples>0);
      return cell?[{question:q.question,lineage:cell.lineage,samples:cell.samples}]:[];
    });
    const complete=observed.length>0&&observed.reduce((sum,c)=>sum+c.samples,0)===platform.totalSamples;
    return [platform.id,{observed,complete,snapshots:platform.questionSnapshots}];
  }));
  for(const q of current.questions)for(const cell of q.platforms){
    if(!(cell.samples>0))continue;
    const prior=byPlatform.get(cell.id);
    if(!prior){cell.questionChange={type:'noBaseline'};continue;}
    if(prior.observed.some(p=>p.question===q.question)){
      cell.questionChange={type:'repeat'};
      continue;
    }
    const old=prior.observed.filter(p=>cell.lineage?.ancestors?.includes(p.question)&&(!p.lineage||p.lineage.id===cell.lineage.id));
    if(old.length){
      cell.questionChange={type:'rewrite',from:old.map(p=>p.question)};
    }else if(!prior.complete){
      cell.questionChange={type:'incomplete'};
    }else{
      const entry=cell.lineage;
      const addedSinceSamples=entry?.addedVersion && prior.snapshots?.length && prior.snapshots.every(snapshot=>{
        if(snapshot.id)return snapshot.scope===entry.scope && snapshot.id<entry.addedVersion;
        // For archives with only a sample date, same-day ordering is unknown.
        const endOfSampleDay=Date.parse(snapshot.day+'T00:00:00+08:00')+dayMs;
        return entry.addedAt>=endOfSampleDay;
      });
      cell.questionChange={type:addedSinceSamples?'added':'firstSeen'};
    }
  }
}

function addWeekComparison(current,previous){
  markQuestionChanges(current,previous);
  const earlier=new Map(previous.questions.filter(q=>q.kind==='natural').map(q=>[q.question,q.platforms]));
  const recent=current.questions.filter(q=>q.kind==='natural');
  const delta=(hits,previousHits,samples)=>Math.round((hits-previousHits)/samples*10000)/100;
  let platformCount=0,matchedPairs=0,samples=0,mentions=0,previousMentions=0;
  for(const platform of current.platforms){
    const prior=previous.platforms.find(p=>p.id===platform.id);
    if(!platform.comparisonMethod||platform.comparisonMethod!==prior?.comparisonMethod||
      platform.comparisonScope!==prior.comparisonScope)continue;
    let count=0,matched=0,hits=0,previousHits=0;
    for(const q of recent){
      const cell=q.platforms.find(p=>p.id===platform.id);
      const former=earlier.get(q.question)?.find(p=>p.id===platform.id);
      if(!validNaturalCell(cell)||!validNaturalCell(former)||cell.samples!==former.samples)continue;
      matched++;
      count+=cell.samples;
      hits+=cell.mentions;
      previousHits+=former.mentions;
    }
    if(!matched)continue;
    platform.deltaPoints=delta(hits,previousHits,count);
    platformCount++;
    matchedPairs+=matched;
    samples+=count;
    mentions+=hits;
    previousMentions+=previousHits;
  }
  if(!matchedPairs){
    current.note+=' 暂无前周可比数据。环比需要同平台、同采集方式、同一道自然选型题及相同样本数，工作台样本还需要一致的监测配置。';
    return;
  }
  current.change={previousStart:previous.start,deltaPoints:delta(mentions,previousMentions,samples),
    platformCount,matchedPairs,previous:{mentions:previousMentions,naturalSamples:samples},current:{mentions,naturalSamples:samples}};
  current.note+=' 环比使用 '+platformCount+' 个平台的 '+matchedPairs+' 组同方式同题自然选型样本，前周 '+previousMentions+'/'+samples+'，本周 '+mentions+'/'+samples+'。';
}

export function createWeeklyReports({root=defaultReportRoot,now=Date.now,samples=()=>[],sampleWeeks=()=>[],roundSamples=()=>[]}={}){
  function find(week,list=reports(root)){
    return list.find(({report:r})=>!r.roundWeek&&r.sampledAt>=week.start&&r.sampledAt<=week.end)
      ??list.find(({report:r})=>r.roundWeek===week.start);
  }
  function currentStart(){return weekOf(day(Number(now())+beijingOffset));}
  function weeks(){
    const archived=reports(root), sampled=sampleWeeks(), current=currentStart(), previous=lastWeek(now()).start;
    const available=new Set([...archived.map(x=>x.report.roundWeek||weekOf(x.report.sampledAt)),...sampled]);
    return [...new Set([current,previous,...available])].filter(date=>date<=current).sort().reverse().map(date=>{
      const {start,end}=boundaries(date);
      return {start,end,available:available.has(date)};
    });
  }
  function sourceDocument(weekStart){
    const week=weekStart===undefined?lastWeek(now()):boundaries(weekStart);
    return find(week)?.report||null;
  }
  function original(weekStart){
    const report=sourceDocument(weekStart);
    return report&&!report.roundWeek?report:null;
  }
  function archiveBatches(weekStart){
    const week=boundaries(weekStart);
    const items=reports(root).map(entry=>entry.report)
      .filter(r=>!r.roundWeek&&r.sampledAt>=week.start&&r.sampledAt<=week.end)
      .sort((a,b)=>a.sampleWindow[1].localeCompare(b.sampleWindow[1])||b.sampleWindow[0].localeCompare(a.sampleWindow[0]));
    // Earliest finish first retains the largest set of strictly disjoint
    // sampling windows. Copies and ambiguous overlaps contribute only once.
    const batches=[];
    for(const report of items){
      if(!batches.length||report.sampleWindow[0]>batches.at(-1).sampleWindow[1])batches.push(report);
    }
    return batches;
  }
  function summary(weekStart,{fallbackOriginal}={}){
    const week=weekStart===undefined?lastWeek(now()):boundaries(weekStart);
    if(week.start>currentStart())throw new RequestError(400,'请选择本周或之前的周次。');
    const list=reports(root);
    const build=(w,fallback)=>{
      const found=find(w,list)?.report;
      // The complete scheduled report describes the very same database runs, possibly across midnight or a week boundary.
      const archive=(found&&!found.roundWeek?found:null) || (fallback&&!fallback.roundWeek&&fallback.sampledAt>=w.start&&fallback.sampledAt<=w.end?fallback:null);
      const reference=found||archive||list.find(({report})=>report.sampledAt<=w.end&&report.questionRows.some(q=>q.scenario))?.report;
      const result=combineWeekly(w,archive,samples(w.from,w.until),reference?.questionRows);
      result.reportUrl=found?'/api/monitor/weekly/report?week='+w.start:null;
      if(found?.roundWeek){
        result.reportScope='scheduledRound';
        result.reportReviewed=found.reviewed;
        const platforms=found.platforms.filter(p=>p.mentionOrder).map(p=>({id:p.id,name:p.name,...p.mentionOrder}));
        if(platforms.length)result.mentionOrder={source:'round',platforms};
      }
      return result;
    };
    const result=build(week,fallbackOriginal);
    if(!result.available)return result;
    const prev=build(boundaries(day(week.from+beijingOffset-7*dayMs)));
    addWeekComparison(result,prev);
    return result;
  }
  function round(weekStart,scheduleId,occurrence){
    const week=boundaries(weekStart);
    if(!/^[a-f0-9-]{36}$/i.test(scheduleId) || !Number.isSafeInteger(occurrence) || occurrence<week.from || occurrence>=week.until)
      throw new RequestError(400,'请选择该周的监测排期和开始时间。');
    const rows=roundSamples(scheduleId,occurrence);
    const actualDays=[...new Set(rows.map(row=>row.day))].sort();
    const sampledFrom=actualDays[0]??null,sampledThrough=actualDays.at(-1)??null;
    const window={...week,start:sampledFrom??week.start,end:sampledThrough??week.end};
    const reference=reports(root).find(({report})=>report.sampledAt<=week.end&&report.questionRows.some(q=>q.scenario))?.report;
    const result=combineWeekly(window,null,rows,reference?.questionRows);
    Object.assign(result,{start:week.start,end:week.end,round:{scheduleId,occurrence,sampledFrom,sampledThrough}});
    if(result.available){
      result.note=`仅统计本轮定时采集的有效回答。实际采集日期为 ${sampledFrom} 至 ${sampledThrough}。`;
      if(sampledThrough>week.end)result.note+=' 部分回答跨自然周，保留实际采集日期。';
      addWeekComparison(result,summary(day(week.from+beijingOffset-7*dayMs)));
    }
    return result;
  }
  function reference(week,occurrence,scheduleId){
    const dueDay=day(occurrence+beijingOffset);
    const earlier=reports(root).filter(({report:r})=>r.questionRows.length &&
      (r.roundWeek ? r.roundWeek<week&&r.sampledAt<=dueDay : r.sampledAt<week));
    const prior=earlier[0];
    const roundSummary=round(week,scheduleId,occurrence);
    if(!prior)return {roundSummary};
    const text=cell=>(cell||[]).map(p=>typeof p==='string'?p:p.label||'').join('').trim();
    // A supplier missing in one week's answers is still eligible to be measured the next week.
    const baseline=earlier.find(item=>!item.report.roundWeek);
    const vendors=new Set(),questions=new Map();
    let facts=[];
    for(const source of new Set([prior,baseline].filter(Boolean))){
      const data=extractArchiveInsightDetails(readFileSync(source.file,'utf8'));
      for(const row of data.vendors.table?.rows||[]){const name=text(row[0]);if(name)vendors.add(name);}
      for(const q of source.report.questionRows)if(q.scenario&&!questions.has(q.question))questions.set(q.question,q);
      if(!facts.length)facts=(data.benchmarks?.rows||[]).map(row=>({
        title:text(row[0]),text:text(row[1]),source:row.flat().find(p=>p?.href&&/^https?:\/\//i.test(p.href))?.href,
      })).filter(f=>f.title&&f.text&&f.source);
    }
    return {questions:[...questions.values()],vendors:[...vendors],facts,roundSummary};
  }
  function file(weekStart,requested){
    const found=find(boundaries(weekStart));
    if(!found)throw new RequestError(404,'该周没有已导入的原始周报。');
    const base=realpathSync(dirname(found.file));
    const name=requested||basename(found.file);
    const allowedSibling=/^(?:豆包|元宝|文心|千问|DeepSeek(?: API)?)-[^/\\]*?(?:采集原文|GEO报告)\.html$/i;
    if(name!==basename(name)||name.includes('\\')||(name!==basename(found.file)&&!allowedSibling.test(name)))
      throw new RequestError(404,'找不到报告附件。');
    let path;
    try{path=realpathSync(join(base,name));}catch{throw new RequestError(404,'找不到报告附件。');}
    if(dirname(path)!==base||relative(realpathSync(root),path).split(sep)[0]==='..')throw new RequestError(404,'找不到报告附件。');
    return {path,name,...(found.report.roundWeek&&{generated:true})};
  }
  return {summary,round,weeks,file,original,archiveBatches,sourceDocument,evidenceTables,reference};
}
