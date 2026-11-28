import {realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {monitorPlatforms} from '../monitor-store.mjs';
import {weekBounds} from '../monitor-reports.mjs';
import {answerBody,measureDataset,normalize,rivalIndex,textBeforeReferences,visibleReferences} from './sample-metrics.mjs';
import {digest,readRoundFile,runOfflineAnalysis} from './round-report-offline.mjs';

const uuid=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const count=20;
const dateInBeijing=stamp=>new Date(stamp+8*3600000).toISOString().slice(0,10);
const nonempty=s=>typeof s==='string'&&s.trim().length>0;
const aliasKey=names=>JSON.stringify([...new Set(names.map(normalize))].sort());
const questionsMatch=(list,expected)=>Array.isArray(list)&&list.length===expected.length&&
  new Set(list).size===expected.length && expected.every(q=>list.includes(q));

async function readSavedAnalysis(root,id) {
  try {
    return JSON.parse(await readRoundFile(root,id,'report/summary.json'));
  } catch(error) {
    if(error.code==='ENOENT' || error instanceof SyntaxError)return null;
    throw error;
  }
}

function matchCohort(runs,scheduleId,occurrence) {
  if(runs.length!==monitorPlatforms.size || !uuid.test(scheduleId) || runs.some(r=>!uuid.test(r.id) ||
    !monitorPlatforms.has(r.platform) || r.scheduleId!==scheduleId || r.occurrence!==occurrence ||
    r.source!=='schedule' || r.status!=='done' || r.total!==count))return false;
  if(new Set(runs.map(r=>r.platform)).size!==runs.length || new Set(runs.map(r=>r.id)).size!==runs.length)return false;
  const first=runs[0].rule;
  if(!first?.target?.includes('新亦源') || !Array.isArray(first.questions) || first.questions.length!==count ||
    !first.questions.every(nonempty) || !Array.isArray(first.aliases) || !first.aliases.every(nonempty))return false;
  const key=aliasKey([first.target,...first.aliases]);
  return runs.every(({rule})=>rule?.repeat===1 && rule.target===first.target && rule.entityType===first.entityType &&
    Array.isArray(rule.aliases) && rule.aliases.every(nonempty) && aliasKey([rule.target,...rule.aliases])===key &&
    questionsMatch(rule.questions,first.questions));
}

function verifyInput(dataset,run) {
  const {rule}=run, input=dataset?.input;
  if(dataset?.run?.id!==run.id || (input?.target_entity && input.target_entity!==rule.target) ||
    (input?.entity_type && input.entity_type!==rule.entityType) ||
    (input?.target_aliases && (!Array.isArray(input.target_aliases) || !input.target_aliases.every(nonempty) ||
    aliasKey([rule.target,...input.target_aliases])!==aliasKey([rule.target,...rule.aliases]))) ||
    (input?.question_count!==undefined&&input.question_count!==count) ||
    (input?.global_repeat!==undefined&&input.global_repeat!==1) ||
    (input?.questions && (!Array.isArray(input.questions) || !questionsMatch(input.questions.map(q=>q?.question),rule.questions)))) {
    throw new Error('原答文件与本轮任务、目标或题单不符。');
  }
  // This also verifies distinct sample IDs, planned/completed totals, each prompt and its repeat count.
  return measureDataset(dataset,run,run.occurrence);
}

function sampleTime(sample,run) {
  const result=sample.result;
  const time=result.collected_at || sample.finished_at;
  const stamp=typeof time==='string' && /(?:Z|[+-]\d\d:\d\d)$/i.test(time)?Date.parse(time):NaN;
  if(!Number.isFinite(stamp)||stamp<run.occurrence || (Number.isFinite(run.finishedAt)&&stamp>run.finishedAt) ||
    sample.ok!==true || (sample.status && sample.status!=='done') ||
    (sample.question_index!==undefined && run.rule.questions[sample.question_index-1]!==sample.question) ||
    (sample.repeat_index!==undefined&&sample.repeat_index!==1) || (sample.repeat_total!==undefined&&sample.repeat_total!==1) ||
    (sample.target&&sample.target!==run.rule.target) || (result.engine&&result.engine!==run.platform) ||
    (result.question&&result.question!==sample.question) || (result.extraction?.target&&result.extraction.target!==run.rule.target)) {
    throw new Error('原答的真实采样时间、平台、题目或轮次不符合本轮任务。');
  }
  return stamp;
}

function safeURL(input) {
  if(typeof input!=='string')return null;
  try {
    const url=new URL(input);
    return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password?url:null;
  } catch{return null;}
}
function sourceKey(value) {
  const url=safeURL(value);
  if(!url)return null;
  url.hash='';
  return url.href;
}

// A login page, the empty composer and a shared preview cannot locate the original conversation.
const sessionRoutes={
  doubao:[['www.doubao.com','doubao.com'],/^\/chat\/\d{5,}\/?$/],
  yuanbao:[['yuanbao.tencent.com'],/^\/chat\/[\w-]+\/[\w-]{6,}\/?$/],
  wenxin:[['wenxin.baidu.com','chat.baidu.com'],/^\/search\/\d{5,}\/?$/],
  deepseek:[['chat.deepseek.com'],/^\/a\/chat\/s\/[a-f\d-]{8,}\/?$/i],
  qianwen:[['www.qianwen.com','qianwen.com'],/^\/(?:chat|conversation|c)\/[\w-]{8,}\/?$/],
};
function conversation(platform,result) {
  const [hosts,path]=sessionRoutes[platform];
  for(const candidate of [result.conversation_url,result.page?.url]){
    const url=safeURL(candidate);
    if(!url || url.protocol!=='https:' || url.port || !hosts.includes(url.hostname))continue;
    if(path.test(url.pathname))return url.href;
    if(platform==='qianwen' && /^\/(?:chat\/?)?$/.test(url.pathname) &&
      /^[\w-]{8,}$/.test(url.searchParams.get('sessionId')||''))return url.href;
  }
  return null;
}
function evidenceSources(refs,body,savedDay) {
  const urls=visibleReferences(refs);
  // Older tasks can carry an explicit zero in their saved daily readout even with no per-answer captured flag.
  const savedZero=Array.isArray(refs?.items)&&!refs.items.length && refs.captured!==false && refs.requested!==false &&
    savedDay?.totalSamples>0 && savedDay.sources?.knownSamples===savedDay.totalSamples && savedDay.sources.links===0;
  if(!urls)return {known:savedZero===true,items:[]};
  const explicit=new Set();
  for(const m of textBeforeReferences(body).matchAll(/\[[^\]\n]+\]\(<?(https?:\/\/[^\s<>)]+)>?\)/gi))explicit.add(sourceKey(m[1]));
  const items=new Map();
  for(const item of refs.items) {
    const url=sourceKey(item?.url);
    if(!urls.has(url))continue;
    const prior=items.get(url);
    const marked=item.cited_in_body??item.cited_in_answer;
    const cited=explicit.has(url)||marked===true||prior?.cited===true?true:
      marked===false && (!prior || prior.cited===false)?false:null;
    items.set(url,{url,domain:urls.get(url),title:prior?.title || (nonempty(item.title)?item.title:urls.get(url)),cited});
  }
  return {known:true,items:[...items.values()]};
}

function savedAnalysis(summary,run,source) {
  // One analysis covers all task samples, including explicit brand prompts.
  if(!summary || summary.input_file!==run.platform+'-crawl.json' || summary.target?.entity!==run.rule.target ||
    summary.samples?.valid!==count || !Array.isArray(summary.questions) ||
    !questionsMatch(summary.questions.map(q=>q?.question),run.rule.questions))return null;
  const raw=summary.target.metrics||{};
  const metrics=Object.fromEntries(['mentioned_samples','mention_total','top1_samples','top3_samples','top5_samples',
    'average_rank','sentiment_total','negative_rate','avg_mentions_per_sample'].filter(k=>Number.isFinite(raw[k])).map(k=>[k,raw[k]]));
  metrics.sentiments=Object.fromEntries(Object.entries(raw.sentiment_counts||{}).filter(([k,n])=>
    ['positive','negative','neutral'].includes(k)&&Number.isSafeInteger(n)&&n>=0));
  return {valid:count,metrics,source};
}

function comparable(summary,week,occurrence,scheduleId) {
  if(summary?.start!==week || summary.round?.occurrence!==occurrence || summary.round.scheduleId!==scheduleId ||
    !summary.change?.matchedPairs || !Array.isArray(summary.platforms))return null;
  return {...summary.change,platforms:summary.platforms.filter(p=>Number.isFinite(p.deltaPoints))
    .map(({id,name,deltaPoints})=>({id,name,deltaPoints}))};
}

function brandFinding(body,mentioned,facts) {
  // Matching identical wording locates evidence; it cannot establish the claim's meaning or conditions.
  const text=normalize(textBeforeReferences(body));
  const matches=facts.filter(f=>normalize(f.text).length>=4 && text.includes(normalize(f.text))).map(f=>f.title);
  const prefix=mentioned?'原答提及新亦源。':'原答未提及新亦源。';
  return prefix+(matches.length?'正文出现以下依据的完整原句：'+matches.join('、')+'。':'')+'具体陈述及适用条件待核对。';
}

function catalog(reference,analyses) {
  const names=new Map();
  const include=(name,aliases=[])=>{
    if(!nonempty(name))return;
    const value=names.get(name)??new Set();
    for(const alias of [name,...aliases])if(nonempty(alias))value.add(normalize(alias));
    names.set(name,value);
  };
  for(const name of reference.vendors||[])include(name);
  for(const {summary,skill} of analyses){
    if(!skill||!Array.isArray(summary.target.comparison_rows))continue;
    for(const entity of summary.target.comparison_rows)if(entity.role==='competitor')include(entity.name,Array.isArray(entity.aliases)?entity.aliases:[]);
  }
  return names;
}

export async function buildRoundBundle({week,occurrence,scheduleId,runs,runRoot,reference={},roundSummary,
  skillRoot=join(homedir(),'.codex','skills'),analyze=runOfflineAnalysis}) {
  const bounds=weekBounds(week);
  if(!Number.isSafeInteger(occurrence)||occurrence<bounds.from||occurrence>=bounds.until||
    !Array.isArray(runs)||!matchCohort(runs,scheduleId,occurrence))return null;
  const root=await realpath(runRoot);
  const {target,aliases,questions:prompts}=runs[0].rule;
  const labels=new Map((reference.questions||[]).filter(q=>nonempty(q.scenario)).map(q=>[q.question,q.scenario]));
  const facts=(reference.facts||[]).filter(f=>nonempty(f?.title)&&nonempty(f?.text));
  const analyses=[];
  for(const [id,name] of monitorPlatforms) {
    const run=runs.find(row=>row.platform===id);
    const summary=await readSavedAnalysis(root,run.id);
    analyses.push({id,name,run,summary,skill:savedAnalysis(summary,run,'saved')});
  }
  const aliasNames=[target,...aliases].map(normalize);
  const questions=prompts.map((question,i)=>({id:i+1,question,
    kind:aliasNames.some(alias=>normalize(question).includes(alias))?'brand':'natural',scenario:labels.get(question)??null}));
  const dates=[];
  const platforms=[];
  for(const entry of analyses) {
    const {id,name,run}=entry;
    const bytes=await readRoundFile(root,run.id,id+'-crawl.json');
    entry.expectedHash=digest(bytes);
    const dataset=JSON.parse(bytes);
    const measured=verifyInput(dataset,run);
    const marks=new Map(measured.days.flatMap(day=>day.questions.map(q=>[q.question,q])));
    const savedDays=new Map((run.metrics?.days||[]).map(day=>[day.day,day]));
    const samples=new Map(dataset.samples.map(sample=>[sample.question,sample]));
    const models=new Set();
    const records=questions.map(q=>{
      const sample=samples.get(q.question),result=sample.result;
      const stamp=sampleTime(sample,run);
      const day=dateInBeijing(stamp);
      dates.push(day);
      const model=result.model?.name ?? result.model ?? result.options?.model;
      if(nonempty(model))models.add(model);
      const body=result.answer.text,normalized=answerBody(body),mark=marks.get(q.question);
      const rival=rivalIndex(normalized);
      const mentioned=mark.mentions===1, rivalMentioned=rival>=0;
      const first=Math.min(...aliasNames.map(alias=>normalized.indexOf(alias)).filter(pos=>pos>=0));
      const order=mentioned&&rivalMentioned?(first<rival?'targetFirst':'rivalFirst'):null;
      return {...q,body,time:new Date(stamp).toISOString(),session:conversation(id,result),
        mentioned,rivalMentioned,order,sources:evidenceSources(result.references,body,savedDays.get(day)),reused:sample.reused===true,
        verification:q.kind==='brand'?brandFinding(body,mentioned,facts):null};
    });
    platforms.push({id,name,runId:run.id,method:'网页 · 工作台采集',model:models.size?[...models].join('、'):null,records});
  }
  // Supplement only a fully validated round. Archived responses remain available if the optional
  // local analyzer is missing, times out, or cannot produce a compatible result.
  for(const entry of analyses){
    const usable=entry.skill && ['top1_samples','top3_samples','top5_samples','sentiment_total']
      .every(key=>Number.isFinite(entry.skill.metrics[key]));
    if(!usable){
      try {
        const summary=await analyze({run:entry.run,runRoot:root,skillRoot,expectedHash:entry.expectedHash});
        const skill=savedAnalysis(summary,entry.run,'offline');
        if(skill){entry.summary=summary;entry.skill=skill;}
      } catch { /* Partial saved metrics remain usable if offline enrichment is unavailable. */ }
    }
  }
  const vendors=catalog(reference,analyses);
  for(const [index,p] of platforms.entries()){
    p.skill=analyses[index].skill;
    for(const record of p.records){
      const normalized=answerBody(record.body);
      record.vendors=[...vendors].filter(([vendor,terms])=>{
        if(vendor==='宝时')return record.rivalMentioned;
        if(vendor==='新亦源')return record.mentioned;
        return [...terms].some(term=>normalized.includes(term));
      }).map(([name])=>name);
    }
  }
  dates.sort();
  return {week,end:bounds.end,occurrence,scheduleId,target,sampledFrom:dates[0],sampledThrough:dates.at(-1),
    questions,platforms,vendors:[...vendors.keys()],facts,
    comparison:comparable(roundSummary??reference.roundSummary,week,occurrence,scheduleId)};
}
