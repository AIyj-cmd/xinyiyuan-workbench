import { monitorPlatforms } from '../monitor-store.mjs';

export const rate = (hits,total) => total ? Math.round(hits/total*10000)/100 : null;
const sum = (rows,field) => rows.reduce((n,row)=>n+row[field],0);
const measuredSum = (rows,field) => rows.length && rows.every(row=>Number.isFinite(row[field])) ? sum(rows,field) : null;
const workbenchMethod = '网页 · 工作台采集';
const comparableMethods = new Set(['网页 · 当前账号',workbenchMethod,'API · 原生联网','API · 外部检索辅助']);

function combineQuestions(archived, days){
  const questions=new Map();
  function add(question,kind,cells){
    if(!question || !kind)return;
    const key=JSON.stringify([kind,question]);
    if(!questions.has(key))questions.set(key,{question,kind,byPlatform:new Map()});
    const {byPlatform}=questions.get(key);
    for(const {id,samples,mentions,lineage} of cells){
      if(!byPlatform.has(id))byPlatform.set(id,{id,samples:0,mentions:0,...(lineage&&{lineage})});
      const row=byPlatform.get(id);
      if(row.lineage && (row.lineage.id!==lineage?.id||row.lineage.scope!==lineage.scope||JSON.stringify(row.lineage.ancestors)!==JSON.stringify(lineage.ancestors)))delete row.lineage;
      row.samples+=samples;
      row.mentions=Number.isFinite(row.mentions)&&Number.isFinite(mentions)?row.mentions+mentions:null;
    }
  }
  for(const q of archived)add(q.question,q.kind,q.platforms);
  for(const day of days){
    const entries=new Map((day.questionVersion?.entries||[]).map(e=>[e.question,{...e,scope:day.questionVersion.scope}]));
    for(const q of day.questions||[])add(q.question,q.kind,[{id:day.platform,samples:q.samples,mentions:q.mentions,lineage:entries.get(q.question)}]);
  }
  return [...questions.values()].map(({question,kind,byPlatform})=>{
    const platforms=[...byPlatform.values()];
    return {question,kind,samples:measuredSum(platforms,'samples'),mentions:measuredSum(platforms,'mentions'),platforms};
  });
}

function buildInsights(report){
  if(!report.available)return [];
  const target=report.target||'监测对象';
  const ranked=report.platforms.filter(p=>p.rate!==null).sort((a,b)=>b.rate-a.rate);
  const insights=[];
  if(report.mentionRate!==null)insights.push(report.naturalSamples+' 个自然选型回答中，有 '+report.mentions+' 个提及'+target+'，提及率为 '+report.mentionRate+'%。');
  if(ranked.length>1){
    const leaders=ranked.filter(p=>p.rate===ranked[0].rate);
    insights.push(leaders.map(p=>p.name).join('、')+(leaders.length>1?'并列':'')+'自然提及率最高，为 '+leaders[0].rate+'%。');
  }
  const comparison=report.competitor;
  if(comparison&&comparison.total===report.naturalSamples){
    insights.push('同批自然选型回答里，'+comparison.name+'获 '+comparison.hits+' 次提及，'+target+'获 '+report.mentions+' 次。一个回答可同时提及两家。');
  }
  const scenarios=report.scenarios.filter(row=>row.rate!==null).sort((a,b)=>a.rate-b.rate);
  if(scenarios.length>1&&scenarios[0].rate<scenarios.at(-1).rate){
    const low=scenarios[0];
    insights.push('「'+low.name+'」场景有 '+low.mentions+'/'+low.samples+' 个回答提及'+target+'，在有分类的场景中提及率最低。');
  }
  const missed=report.questions.filter(q=>q.kind==='natural'&&q.samples>0&&q.mentions===0);
  if(missed.length)insights.push('有 '+missed.length+' 道自然选型问题在已记录的回答中没有提及'+target+'。');
  return insights;
}

function retestActions(report) {
  const actions=[],target=report.target||'监测对象',period=report.kind==='run'?'本次':'本周';
  const natural=report.questions.filter(q=>q.kind==='natural'&&q.samples>0&&q.mentions!==null&&q.mentions<q.samples)
    .sort((a,b)=>a.mentions/a.samples-b.mentions/b.samples||b.samples-a.samples);
  const q=natural[0];
  if(q){
    const gaps=q.platforms.filter(p=>p.mentions!==null&&p.mentions<p.samples).map(p=>monitorPlatforms.get(p.id)).join('、');
    actions.push({priority:'复测',title:'复测自然提及较少的问题',text:'「'+q.question+'」'+period+' '+q.mentions+'/'+q.samples+' 个回答提及'+target+'，下次在'+gaps+'用同一问题复测。'});
  }else if(report.naturalSamples===report.mentions&&report.naturalSamples>0){
    const first=report.questions.find(row=>row.kind==='natural'&&row.samples>0&&row.mentions===row.samples);
    if(first)actions.push({priority:'复测',title:'跟踪自然提及的稳定性',text:'「'+first.question+'」'+period+' '+first.samples+' 个回答均提及'+target+'，下次沿用原问题观察提及是否持续。'});
  }
  const observed=new Set(report.platforms.map(p=>p.id));
  const missing=[...monitorPlatforms].filter(([id])=>!observed.has(id)).map(([,name])=>name);
  if(report.kind!=='run'&&missing.length)actions.push({priority:'补采',title:'补齐平台对照',text:'本周'+missing.join('、')+'暂无有效样本，可用本周通用题单补采，以便与已有平台比较。'});
  const unknown=report.platforms.filter(p=>p.sourceLinks===null).map(p=>p.name);
  if(unknown.length)actions.push({priority:'来源',title:'复测来源留存',text:unknown.join('、')+period+'缺少来源记录数，下次采集时检查来源面板及其链接是否保留。'});
  return actions;
}

function scenarioStats(questions,reference){
  const labels=new Map(reference.filter(q=>q.scenario).map(q=>[q.question,q.scenario]));
  const groups=new Map();
  for(const q of questions){
    const label=labels.get(q.question);
    if(q.kind!=='natural'||!label)continue;
    if(!groups.has(label))groups.set(label,[]);
    groups.get(label).push(q);
  }
  return [...groups].map(([name,rows])=>{
    const mentions=measuredSum(rows,'mentions'),samples=measuredSum(rows,'samples');
    return {name,questionCount:rows.length,mentions,samples,rate:mentions===null?null:rate(mentions,samples)};
  });
}

const questionKey=text=>text.normalize('NFKC').toLowerCase().replace(/[\p{White_Space}\p{Punctuation}]+/gu,'');

function completeQuestionSet(items,total){
  if(!Number.isSafeInteger(total)||total<1||!Array.isArray(items)||!items.length)return null;
  let count=0;
  const keys=new Set();
  for(const item of items){
    if(typeof item.question!=='string'||!Number.isSafeInteger(item.samples)||item.samples<1)return null;
    const key=questionKey(item.question);
    if(!key)return null;
    keys.add(key);
    count+=item.samples;
  }
  return count===total?keys:null;
}

export function selectWeeklySamples(week,archive,completed){
  const archival=archive?.platforms||[],seen=new Map(archival.map(p=>[p.id,p]));
  const archivedQuestions=new Map(archival.map(p=>{
    const items=(archive.questionRows||[]).flatMap(q=>q.platforms.filter(cell=>cell.id===p.id)
      .map(cell=>({question:q.question,samples:cell.samples})));
    return [p.id,completeQuestionSet(items,p.totalSamples)];
  }));
  // Archived reports have no run IDs. Distinct, complete question sets establish that
  // a same-platform, same-day task is additional evidence, even when its date overlaps.
  const eligible=completed.filter(row=>monitorPlatforms.has(row.platform)&&row.day>=week.start&&row.day<=week.end);
  const days=eligible.filter(row=>{
    const p=seen.get(row.platform);
    if(!p)return true;
    if(p.sampledRange&&(row.day<p.sampledRange[0]||row.day>p.sampledRange[1]))return true;
    const historical=archivedQuestions.get(row.platform),live=completeQuestionSet(row.questions,row.totalSamples);
    return !!(historical&&live&&[...live].every(key=>!historical.has(key)));
  });
  return {days,overlapSamples:sum(eligible,'totalSamples')-sum(days,'totalSamples')};
}

export function combineWeekly(week,archive,completed,scenarioReference=[]){
  const archival=archive?.platforms||[];
  const {days,overlapSamples}=selectWeeklySamples(week,archive,completed);
  const entries=[...archival.map(p=>({...p,method:p.method,platform:p.id,questionSnapshot:{day:p.sampledRange?.[1]??week.end},observedSources:p.sourceLinks!==null,
    knownSourceSamples:null,completeSources:p.sourceLinks!==null,
    competitorTotal:Number.isFinite(p.competitorHits)?p.total:null})),
    ...days.map(d=>({platform:d.platform,method:d.method==='API · 原生联网'?d.method:workbenchMethod,comparisonScope:d.comparisonScope,
      questionSnapshot:{day:d.day,...(d.questionVersion&&{id:d.questionVersion.id,scope:d.questionVersion.scope})},hits:d.mentions,total:d.naturalSamples,totalSamples:d.totalSamples,
      competitorHits:d.competitor?.name==='宝时'?d.competitor.mentions:null,competitorTotal:d.competitor?.name==='宝时'?d.naturalSamples:null,
      observedSources:d.sources?.knownSamples>0,completeSources:d.sources?.knownSamples===d.totalSamples,knownSourceSamples:d.sources?.knownSamples,
      sourceLinks:d.sources?.links,domains:d.sources?.domains||[]}))];
  const byPlatform = [...monitorPlatforms].flatMap(([id,name])=>{
    const rows=entries.filter(row=>row.platform===id);
    if(!rows.length)return [];
    const total=sum(rows,'total'),hits=sum(rows,'hits'),totalSamples=measuredSum(rows,'totalSamples');
    const rivals=rows.filter(r=>Number.isFinite(r.competitorHits)), sources=rows.filter(r=>r.observedSources);
    const methods=[...new Set(rows.map(r=>r.method))];
    const method=methods.length===1&&comparableMethods.has(methods[0])?methods[0]:null;
    const scopes=[...new Set(rows.map(row=>row.comparisonScope))];
    const [scope]=scopes;
    const comparisonScope=method===workbenchMethod&&scopes.length===1&&typeof scope==='string'&&/^[a-f0-9]{64}$/.test(scope)?scope:null;
    const comparisonMethod=method===workbenchMethod&&!comparisonScope?null:method;
    return [{id,name,questionSnapshots:rows.map(r=>r.questionSnapshot),method:methods.filter(Boolean).join('、'),comparisonMethod,comparisonScope,total,hits,rate:rate(hits,total),
      totalSamples,brandSamples:totalSamples===null?null:totalSamples-total,competitorHits:measuredSum(rivals,'competitorHits'),
      competitorTotal:measuredSum(rivals,'competitorTotal'),sourceLinks:measuredSum(sources,'sourceLinks'),deltaPoints:null}];
  });
  const source=archive?(days.length?'mixed':'report'):(days.length?'runs':null);
  const totalSamples=archive ? (Number.isFinite(archive.totalSamples)?archive.totalSamples+sum(days,'totalSamples'):measuredSum(byPlatform,'totalSamples')) :
    (days.length ? sum(days,'totalSamples'):null);
  const mentions=sum(byPlatform,'hits'),naturalSamples=sum(byPlatform,'total');
  const rivals=byPlatform.filter(p=>p.competitorHits!==null),rivalHits=sum(rivals,'competitorHits'),rivalTotal=sum(rivals,'competitorTotal');
  const sources=entries.filter(p=>p.observedSources);
  const domains=new Map();
  for(const e of sources)for(const {domain,count} of e.domains)domains.set(domain,(domains.get(domain)||0)+count);
  const questions=combineQuestions(archive?.questionRows||[],days);
  const orderPlatforms=archival.filter(p=>p.mentionOrder).map(p=>({id:p.id,name:p.name,...p.mentionOrder}));
  // Older runs only have totals. A partial list can be shown but must not be labelled the total number of distinct questions.
  const questionDetailComplete=(!archive||archive.questionRows?.length>0)&&days.every(d=>Array.isArray(d.questions));
  const report={kind:'week',target:'新亦源',start:week.start,end:week.end,available:!!source,title:archive?.title||'GEO 监测周报',source,
    reportUrl:archive?'/api/monitor/weekly/report?week='+week.start:null,
    sampledAt:[archive?.sampledAt,...days.map(d=>d.day)].filter(Boolean).sort().at(-1)||null,totalSamples,naturalSamples,mentions,
    mentionRate:rate(mentions,naturalSamples),brandSamples:totalSamples!==null&&totalSamples>=naturalSamples?totalSamples-naturalSamples:null,
    platforms:byPlatform,questions,questionCount:source&&questionDetailComplete?new Set(questions.map(q=>q.question)).size:null,
    questionDetailComplete:!!source&&questionDetailComplete,
    ...(orderPlatforms.length && {mentionOrder:{source:'report',platforms:orderPlatforms}}),
    competitor:rivalTotal?{name:'宝时',hits:rivalHits,total:rivalTotal,rate:rate(rivalHits,rivalTotal)}:null,
    sources:{links:measuredSum(sources,'sourceLinks'),knownSamples:measuredSum(entries,'knownSourceSamples'),
      coverage:sources.length?(entries.every(p=>p.completeSources)?'complete':'partial'):'unavailable',
      domains:[...domains].map(([domain,count])=>({domain,count})).sort((a,b)=>b.count-a.count||a.domain.localeCompare(b.domain))},
    scenarios:scenarioStats(questions,scenarioReference),change:null,actions:archive?.actions||[]};
  report.note=source==='mixed'||(archive&&overlapSamples>0)
    ? '在原报告基础上计入 '+sum(days,'totalSamples')+' 个工作台样本。同平台同日的任务在两份完整题单无交集时并入。'+
      (overlapSamples?'另有 '+overlapSamples+' 个工作台样本所在题单部分重合或明细不全，保留在单次采集报告中。':'')+
      (archival.some(p=>!p.sampledRange)?'原报未给出平台采集日期时，覆盖范围按整周计算。':'')
    : source==='runs'?'按回答的北京时间采集日期汇总，自然选型提及率仅统计未点名品牌的问题。'
    : source==='report'?'自然选型提及率按原周报的自然选型回答统计。来源记录按平台留存结果计数。':'本周尚无周报或已完成的采集。';
  report.insights=buildInsights(report);
  if(!report.actions.length&&source)report.actions=retestActions(report);
  return report;
}

// Run reports share the dashboard measures while keeping the actual target and sampling dates.
// An older run may have recorded verified totals before question and source breakdowns existed.
export function combineRunStatistics(run, metrics) {
  const platform=run.platform, platformName=monitorPlatforms.get(platform)||platform;
  const days=(metrics.days||[]).filter(row=>/^\d{4}-\d{2}-\d{2}$/.test(row?.day)).map(row=>({...row,platform}));
  const dates=days.map(row=>row.day).sort();
  const finished=Number.isFinite(run.finishedAt)?new Date(run.finishedAt+8*3600000).toISOString().slice(0,10):null;
  const start=dates[0]??finished, end=dates.at(-1)??finished;
  const report=combineWeekly({start,end},null,days);
  const count=key=>Number.isSafeInteger(metrics[key])&&metrics[key]>=0?metrics[key]:measuredSum(days,key);
  const totalSamples=count('totalSamples'), naturalSamples=count('naturalSamples'), mentions=count('mentions');
  const mentionRate=mentions===null||naturalSamples===null||mentions>naturalSamples?null:rate(mentions,naturalSamples);
  const brandSamples=totalSamples!==null&&naturalSamples!==null&&totalSamples>=naturalSamples?totalSamples-naturalSamples:null;
  const channel=report.platforms[0]||{id:platform,name:platformName,method:workbenchMethod,sourceLinks:null,competitorHits:null,competitorTotal:null,deltaPoints:null};
  Object.assign(channel,{totalSamples,brandSamples,total:naturalSamples,hits:mentions,rate:mentionRate});
  Object.assign(report,{kind:'run',target:metrics.target||run.rule?.target||null,title:platformName+'采集报告',platformName,source:'runs',
    sampledAt:dates.at(-1)??null,totalSamples,naturalSamples,mentions,mentionRate,brandSamples,platforms:[channel],
    available:totalSamples!==null,
    note:dates.length?'按本次任务的有效回答统计，自然选型提及率仅计算未点名监测对象的问题。':
      '按本次任务保存的汇总数统计。日期取任务完成日，逐题和来源明细尚未记录。'});
  if(measuredSum(days,'totalSamples')!==totalSamples){
    report.questionCount=null;
    report.questionDetailComplete=false;
    if(report.sources.coverage==='complete')report.sources.coverage='partial';
  }
  report.insights=buildInsights(report);
  report.actions=report.available?retestActions(report):[];
  return report;
}
