import { RequestError } from '../request-error.mjs';
import { weekBounds } from '../monitor-reports.mjs';
import { combineWeekly, rate, selectWeeklySamples } from './weekly-statistics.mjs';

const periodNote='历史周报按原报标注的采集日期归月，工作台实采按回答的北京时间归月。自然提及率按提及次数与自然选型回答总数计算。';
const count=value=>Number.isSafeInteger(value)&&value>=0;
const sumField=(rows,key)=>rows.length&&rows.every(row=>count(row[key]))
  ? rows.reduce((total,row)=>total+row[key],0) : null;

function totals(rows,hitsKey,totalKey){
  const mentions=sumField(rows,hitsKey),naturalSamples=sumField(rows,totalKey);
  return {totalSamples:sumField(rows,'totalSamples'),brandSamples:sumField(rows,'brandSamples'),mentions,naturalSamples,
    mentionRate:mentions===null||naturalSamples===null?null:rate(mentions,naturalSamples)};
}

function sameEvidence(saved,current){
  return saved.source===current.source&&saved.sampledAt===current.sampledAt&&saved.totalSamples===current.totalSamples&&
    saved.naturalSamples===current.naturalSamples&&saved.mentions===current.mentions&&saved.platforms.length===current.platforms.length&&
    saved.platforms.every(p=>current.platforms.some(q=>q.id===p.id&&q.totalSamples===p.totalSamples&&q.total===p.total&&q.hits===p.hits));
}

async function partOfWeek(month,week,reports,samples){
  const originals=await reports.archiveBatches(week.start);
  const crossesMonth=week.start.slice(0,7)!==week.end.slice(0,7);
  if(originals.length<=1){
    if(!crossesMonth)return {parts:[{report:week}]};
    if(week.source==='report')return {parts:week.sampledAt?.startsWith(month)?[{report:week}]:[]};
  }
  const bounds=weekBounds(week.start);
  const raw=await samples(bounds.from,bounds.until);
  const original=await reports.original(week.start);
  if(week.source!=='report'&&!sameEvidence(week,combineWeekly(bounds,original,raw))){
    // A frozen snapshot may contain live answers absent from today's database.
    // Without them we can neither deduplicate another batch nor split the week.
    return crossesMonth?{parts:[],unallocated:true}:{parts:[{report:week}],snapshotOnly:true};
  }
  if(originals.length>1){
    // A live answer must be additional evidence against every archived batch.
    let days=raw;
    for(const original of originals)days=selectWeeklySamples(bounds,original,days).days;
    const parts=originals.filter(original=>original.sampledAt.startsWith(month))
      .map(original=>({report:combineWeekly(bounds,original,[],original.questionRows),original}));
    const live=days.filter(row=>row.day.startsWith(month));
    if(live.length)parts.push({report:combineWeekly(bounds,null,live)});
    return {parts};
  }
  // A cross-month week can have a historical report and extra live answers.
  // Deduplicate against the original report before dropping the other month's answers.
  const {days}=selectWeeklySamples(bounds,original,raw);
  const inMonth=days.filter(row=>row.day.startsWith(month));
  const includedOriginal=original?.sampledAt.startsWith(month)?original:null;
  if(!inMonth.length&&!includedOriginal)return {parts:[]};
  return {parts:[{report:combineWeekly(bounds,includedOriginal,inMonth,includedOriginal?.questionRows),original:includedOriginal}]};
}

async function narrativeEvidence(part,week,snapshotOnly,reports,samples){
  const {report}=part;
  let document=part.original;
  if(report===week && !snapshotOnly && week.reportUrl){
    const candidate=await (reports.sourceDocument || reports.original)(week.start);
    if(candidate){
      const bounds=weekBounds(week.start);
      const live=week.source==='mixed'?await samples(bounds.from,bounds.until):[];
      const rebuilt=combineWeekly(bounds,candidate,live);
      // A scheduled round may be only a subset of this week's live answers.
      // Attach its original review only when that file describes the full sample.
      if(sameEvidence({...week,source:candidate.roundWeek?'report':week.source},rebuilt))document=candidate;
    }
  }
  const window=document?.roundWeek?null:document?.sampleWindow;
  let sampled=report.sampledAt;
  if(window){
    const [start,end]=window;
    const sameDay=start.slice(0,10)===end.slice(0,10);
    sampled=start.replace('T',' ')+' 至 '+(sameDay?end.slice(11):end.replace('T',' '));
  }
  const title=document?.title || (report.source==='runs'?'工作台实采':'监测周快照');
  let label=title+(sampled?'（'+sampled+'）':'');
  if(document && report.source==='mixed')label+='及截至 '+report.sampledAt+' 的工作台实采';
  const details=document?reports.evidenceTables?.(document):null;
  return {label,href:'#insights?week='+week.start,report,...(details&&{details})};
}

export async function readMonthlyStatistics(month,{archive,reports,samples,includeEvidence=false}){
  if(typeof month!=='string'||!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month))throw new RequestError(400,'请选择有效的报告月份。');
  const candidates=(await archive.weeks()).filter(w=>w.available&&w.start.slice(0,7)<=month&&w.end.slice(0,7)>=month);
  const weeks=[],byPlatform=new Map(),unallocatedWeeks=[],snapshotOnlyWeeks=[],evidence=[];
  for(const {start} of candidates.sort((a,b)=>a.start.localeCompare(b.start))){
    const week=await archive.summary(start);
    if(!week.available)continue;
    const {parts:entries,unallocated,snapshotOnly}=await partOfWeek(month,week,reports,samples);
    if(unallocated)unallocatedWeeks.push(start);
    if(snapshotOnly)snapshotOnlyWeeks.push(start);
    if(!entries.length)continue;
    if(includeEvidence)for(const entry of entries)evidence.push(await narrativeEvidence(entry,week,snapshotOnly,reports,samples));
    const parts=entries.map(entry=>entry.report);
    const batchCount=parts.filter(p=>p.source==='report'||p.source==='mixed').length;
    const withLive=parts.some(p=>p.source==='runs'||p.source==='mixed');
    const source=batchCount?(withLive?'mixed':'report'):'runs';
    weeks.push({start,end:week.end,available:true,batchCount,source,sampledAt:parts.map(p=>p.sampledAt).filter(Boolean).sort().at(-1)??null,
      ...totals(parts,'mentions','naturalSamples')});
    for(const platform of parts.flatMap(report=>report.platforms)){
      if(!byPlatform.has(platform.id))byPlatform.set(platform.id,[]);
      byPlatform.get(platform.id).push(platform);
    }
  }
  const platforms=[...byPlatform].map(([id,rows])=>{
    const {totalSamples,brandSamples,mentions:hits,naturalSamples:total,mentionRate:rate}=totals(rows,'hits','total');
    return {id,name:rows[0].name,hits,total,rate,totalSamples,brandSamples};
  });
  return {month,available:weeks.length>0,weeks,platforms,...(includeEvidence&&{evidence}),batchCount:weeks.reduce((total,w)=>total+w.batchCount,0),...totals(weeks,'mentions','naturalSamples'),
    sampledAt:weeks.map(w=>w.sampledAt).filter(Boolean).sort().at(-1)??null,unallocatedWeeks,snapshotOnlyWeeks,
    periodNote:periodNote+(snapshotOnlyWeeks.length?' '+snapshotOnlyWeeks.join('、')+' 当周沿用完整周快照。实采明细不足以核对重合，其他历史批次未另计。':'')+
      (unallocatedWeeks.length?' '+unallocatedWeeks.join('、')+' 当周快照的采样明细不全，无法按月拆分，整周未计入本月。':'')};
}
