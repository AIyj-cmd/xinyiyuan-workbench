import {constants} from 'node:fs';
import {open,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {boundedFile} from '../monitor-executor.mjs';
import {monitorPlatforms} from '../monitor-store.mjs';
import {RequestError} from '../request-error.mjs';
import {measureDataset} from './sample-metrics.mjs';

const dayMs=86400000;
const uuid=/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const counted=v=>Number.isSafeInteger(v) && v>=0;
const string=v=>typeof v==='string'?v:'';
const dayOf=n=>new Date(n+8*3600000).toISOString().slice(0,10);

function weekBounds(week) {
  const first=Date.parse(week+'T00:00:00+08:00');
  if(!/^\d{4}-\d\d-\d\d$/.test(week)||!Number.isFinite(first)||dayOf(first)!==week||new Date(first+8*3600000).getUTCDay()!==1)
    throw new RequestError(400,'请选择有效的监测周次。');
  return [first,first+7*dayMs];
}

export function listInsightLiveWeeks(db) {
  const rows=db.prepare(`SELECT DISTINCT d.week FROM monitor_sample_days d JOIN monitor_runs r ON r.id=d.run_id
    WHERE r.status='done' ORDER BY d.week DESC`).all();
  return rows.map(row=>row.week);
}

function summaryDays(db,week) {
  const groups=new Map();
  const rows=db.prepare(`SELECT r.id,r.platform,d.target,r.source,r.executor,r.finished,r.metrics IS NOT NULL AS hasStats,d.detail
    FROM monitor_sample_days d JOIN monitor_runs r ON r.id=d.run_id AND r.platform=d.platform
    WHERE d.week=? AND r.status='done' ORDER BY d.day_start DESC,r.finished DESC,r.id`).all(week);
  for(const row of rows) {
    if(!uuid.test(row.id)||!monitorPlatforms.has(row.platform))continue;
    const data=JSON.parse(row.detail);
    if(!groups.has(row.id))groups.set(row.id,{
      id:row.id,platform:row.platform,name:monitorPlatforms.get(row.platform),target:row.target,
      source:row.source,executor:row.executor,finishedAt:row.finished,days:[],
      ...(row.hasStats && {statisticsUrl:'/api/monitor/runs/'+row.id+'/statistics'}),
    });
    groups.get(row.id).days.push({
      day:data.day,total:data.totalSamples,natural:data.naturalSamples,mentions:data.mentions,brand:data.brandSamples,
      brandMentions:data.brandMentions??null,competitor:data.competitor??null,
      sources:data.sources?{known:data.sources.knownSamples,cited:data.sources.citedSamples,links:data.sources.links}:null,
      questions:Array.isArray(data.questions)?data.questions.map(q=>({question:q.question,kind:q.kind,samples:q.samples,mentions:q.mentions,
        competitorMentions:q.competitorMentions??null})):[],
    });
  }
  return [...groups.values()];
}

function safeURL(candidate) {
  if(typeof candidate!=='string')return null;
  try {
    const url=new URL(candidate);
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password)return null;
    return url;
  } catch{return null;}
}

function sampleSources(references,day) {
  // Some older collectors saved an explicit zero in the day record before the raw format had a captured flag.
  const savedZero=day.total>0 && day.sources?.known===day.total && day.sources?.links===0;
  if(!Array.isArray(references?.items)||references.requested===false||references.captured===false)
    return {known:false,items:[],note:string(references?.note)};
  const urls=new Map();
  for(const item of references.items) {
    const url=safeURL(item?.url);
    if(!url)continue;
    url.hash='';
    if(!urls.has(url.href))urls.set(url.href,{url:url.href,title:string(item.title)||url.hostname});
  }
  const known=urls.size>0 || (!references.items.length && (references.captured===true || savedZero));
  return {known,items:[...urls.values()],note:string(references.note)};
}

function sampleMarks(sample,run,rule,stamp) {
  if(!Array.isArray(rule.aliases)||!rule.target)return {};
  const clone={run:{engine:run.platform},samples:[sample],totals:{planned_samples:1,ok_samples:1,failed_samples:0}};
  try {
    const [result]=measureDataset(clone,{total:1,platform:run.platform,rule:{...rule,questions:[sample.question],repeat:1}},stamp).days;
    return {mentioned:result.questions[0].mentions===1,competitorMentioned:result.questions[0].competitorMentions};
  }catch{return {};}
}

async function runFile(runRoot,run,filename) {
  const realRoot=await realpath(runRoot);
  const expected=join(realRoot,run.id,filename);
  const file=await boundedFile(realRoot,expected);
  if(file!==expected)throw new Error('原始文件不在本任务目录。');
  return file;
}

async function runJSON(runRoot,run,filename) {
  const file=await runFile(runRoot,run,filename);
  const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{return JSON.parse(await handle.readFile({encoding:'utf8'}));}
  finally{await handle.close();}
}

function answersInWeek(dataset,run,rule,from,until) {
  if(dataset?.run?.engine!==run.platform||dataset.run.dry_run===true||
      (dataset.run.id && dataset.run.id!==run.id)||!Array.isArray(dataset.samples))throw new Error('原始文件与所选任务不符。');
  const days=new Map(run.days.map(d=>[d.day,d]));
  const seen=new Set(),used=new Map(),records=[];
  for(const sample of dataset.samples) {
    const result=sample?.result;
    if(!sample?.ok||result?.ok===false||!sample.sample_id||seen.has(sample.sample_id)||typeof result?.answer?.text!=='string'||!result.answer.text.trim())continue;
    if(sample.target && sample.target!==run.target)continue;
    if(!rule.questions?.includes(sample.question))continue;
    const time=Date.parse(result.collected_at||sample.finished_at);
    if(!Number.isFinite(time)||time<from||time>=until)continue;
    const day=days.get(dayOf(time));
    if(!day)continue;
    const question=day.questions.find(q=>q.question===sample.question);
    if(day.questions.length && !question)continue;
    const key=JSON.stringify([day.day,question?.question||'']);
    if((used.get(key)||0)>=(question?.samples??day.total))continue;
    seen.add(sample.sample_id);used.set(key,(used.get(key)||0)+1);
    const conversation=safeURL(result.conversation_url || result.page?.url);
    const extraction=result.extraction||{};
    const options=result.options||{};
    records.push({
      id:String(sample.sample_id),question:sample.question,kind:question?.kind||null,
      questionIndex:counted(sample.question_index)?sample.question_index:null,round:counted(sample.repeat_index)?sample.repeat_index:null,
      rounds:counted(sample.repeat_total)?sample.repeat_total:null,collectedAt:new Date(time).toISOString(),answer:result.answer.text,
      reused:sample.reused===true,durationMs:counted(sample.duration_ms)?sample.duration_ms:null,
      ...sampleMarks(sample,run,rule,time),sources:sampleSources(result.references,day),
      conversationURL:conversation?.href||null,searchRequested:typeof options.search==='boolean'?options.search:null,
      thinkRequested:typeof options.think==='boolean'?options.think:null,
      charCount:counted(extraction.char_count)?extraction.char_count:null,lines:counted(extraction.line_count)?extraction.line_count:null,
      extraction:extraction && typeof extraction==='object'?{
        target:string(extraction.target),targetMentions:counted(extraction.target_mention_count)?extraction.target_mention_count:null,
        references:counted(extraction.reference_count)?extraction.reference_count:null,quality:typeof extraction.quality?.ok==='boolean'?extraction.quality.ok:null,
        headings:Array.isArray(extraction.headings)?extraction.headings.filter(h=>typeof h==='string'):[],
        referencesRequested:typeof options.reference_extraction==='boolean'?options.reference_extraction:null,
      }:null,
    });
  }
  return records;
}

const numericFields=(value,fields)=>Object.fromEntries(fields.filter(key=>Number.isFinite(value?.[key])).map(key=>[key,value[key]]));
function skillSummary(saved) {
  const counts=saved.samples || {};
  const metrics=saved.target.metrics || {};
  const valid=counted(counts.valid)?counts.valid:null;
  const metricFields=['mentioned_samples','mention_total','top1_samples','top3_samples','top5_samples','average_rank','sentiment_total',
    'negative_rate','avg_mentions_per_sample','avg_mentions_per_mentioned_sample','reference_mentions','reference_domain_count','reference_url_count'];
  const row=v=>({...numericFields(v,metricFields),sentiments:numericFields(v.sentiment_counts,['positive','neutral','negative'])});
  const categories=(value)=>Object.entries(value||{}).filter(([,n])=>counted(n)).map(([name,count])=>({name,count}));
  return {
    target:saved.target.entity, valid, metrics:row(metrics),
    samples:numericFields(counts,['planned','completed','valid','failed','pending','question_count','answer_chars','reference_count','unique_urls','unique_domains',
      'mobile_search_material_count','mobile_cited_search_material_count','mobile_uncited_search_material_count','fresh_chat_ok_samples']),
    semanticStatus:string(saved.semantic_review?.status || saved.semantic_review_status),
    reviewed:counted(saved.semantic_review?.reviewed_count)?saved.semantic_review.reviewed_count:null,
    entities:numericFields(saved.entities,['target_count','competitor_count','same_type_candidate_count','candidate_count','noise_count']),
    competitors:(saved.target.comparison_rows||[]).filter(v=>v.role!=='target').map(v=>({name:string(v.name),...row(v)})),
    questions:(saved.questions||[]).map(q=>({question:string(q.question),...numericFields(q,['planned','completed','valid','failed','pending','reference_count','answer_chars'])})),
    titleCount:counted(saved.titles?.total)?saved.titles.total:null,
    distributions:Object.fromEntries([
      ['来源渠道',saved.sources?.channel_counts],['来源位置',saved.sources?.position_buckets],['标题特征',saved.titles?.feature_counts],
      ['标题长度',saved.titles?.length_buckets],['标题时间',saved.titles?.recency_buckets],['标题意图',saved.titles?.intent_counts],
    ].map(([label,value])=>[label,categories(value)])),
  };
}

export async function readInsightLive({db,runRoot,week,runId}) {
  const [from,until]=weekBounds(week);
  const runs=summaryDays(db,week);
  for(const row of runs) {
    const base='/api/monitor/runs/'+row.id;
    try {
      await runFile(runRoot,row,'report/report.html');
      row.reportUrl=base+'/report';
    } catch { /* An archived HTML report may have been moved. */ }
  }
  if(!runId)return {week,runs};
  const run=runs.find(r=>r.id===runId);
  if(!run)throw new RequestError(404,'本周没有这条已完成的采集记录。');
  const stored=db.prepare("SELECT rule FROM monitor_runs WHERE id=? AND status='done'").get(run.id);
  const detail={week,run,records:[],fileAvailable:false};
  try {
    const saved=await runJSON(runRoot,run,'report/summary.json');
    if(saved.target?.entity===run.target)detail.skill=skillSummary(saved);
  } catch { /* The original response and saved database statistics remain independently available. */ }
  try{
    const dataset=await runJSON(resolve(runRoot),run,run.platform+'-crawl.json');
    const rule=JSON.parse(stored.rule);
    if(rule.target && run.target && rule.target!==run.target)throw new Error('目标不符');
    detail.records=answersInWeek(dataset,run,rule,from,until);
    detail.fileAvailable=true;
  }catch{
    detail.note='原答文件缺失、不可读或与任务不符，已保留本周入库的采集统计。';
  }
  return detail;
}
