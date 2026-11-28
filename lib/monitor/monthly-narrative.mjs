import {rate} from './weekly-statistics.mjs';

const measured = value => Number.isSafeInteger(value) && value >= 0;
const observed = (hits, total) => measured(hits) && measured(total) && total > 0 && hits <= total;
const share = (hits, total) => hits+'/'+total+'（'+rate(hits,total)+'%）';
const punctuate = value => /[。！？]$/.test(value) ? value : value+'。';
const names = rows => rows.map(row=>row.name).join('、');

function links(evidence) {
  const result=new Map();
  for(const {href,report} of evidence) {
    if(href)result.set(href,{label:report.start+' 当周监测看板',href});
  }
  return [...result.values()];
}

function section(id,title,paragraphs,items=[],sources=[]) {
  return {id,title,paragraphs:paragraphs.filter(Boolean),items,sources};
}

function rankRows(rows) {
  return rows.filter(row=>observed(row.hits,row.total))
    .sort((a,b)=>b.hits/b.total-a.hits/a.total || b.total-a.total);
}

function groupedCounts(evidence,selectRows) {
  const groups=new Map();
  for(const entry of evidence)for(const {name,hits,total} of selectRows(entry.report)){
    if(!name || !observed(hits,total))continue;
    const item=groups.get(name) ?? {name,hits:0,total:0};
    item.hits+=hits;
    item.total+=total;
    groups.set(name,item);
  }
  return rankRows([...groups.values()]);
}

const cellText=cell=>(cell||[]).map(part=>typeof part==='string'?part:part.label||'').join('').trim();
function tableRecords(table) {
  return (table?.rows||[]).map(row=>Object.fromEntries(table.headers.map((name,i)=>[name,cellText(row[i])])));
}

function priorityFinding(evidence,platforms) {
  for(const entry of [...evidence].reverse()){
    const rows=tableRecords(entry.details?.brandChecks);
    for(const action of entry.report.actions||[]){
      if(!action.title||!action.text)continue;
      const candidates=rows.filter(r=>r['验证项']===action.title&&/错|误|漏|待核|待验证|不一致|需核/.test(r['核对结果']));
      if(!candidates.length)continue;
      const row=[...platforms].reverse().map(p=>candidates.find(r=>r['平台']===p.name)).find(Boolean)||candidates[0];
      const question=row['原文']?.match(/\bQ\d{1,3}\b/i)?.[0];
      const when=entry.report.sampledAt ? entry.report.sampledAt+' 的核验中' : entry.label+'中';
      return when+'，'+row['平台']+'对「'+action.title+'」'+(question?'（'+question+'）':'')+'的答复被原报记为「'+row['核对结果']+'」。'+
        '优先按原报建议'+punctuate(action.text)+'复测时在'+row['平台']+'重问'+(question?question+' 的原句':'这道问题')+'，对照企业公开资料逐项检查。';
    }
  }
}

function conclusions(stats,platforms,evidence) {
  const month=Number(stats.month.slice(5))+' 月';
  const cutoff=stats.sampledAt?'截至 '+stats.sampledAt+'，':'';
  const paragraphs=[cutoff+month+'已有 '+stats.weeks.length+' 个监测周、'+stats.platforms.length+' 个平台进入统计。'+
    (measured(stats.totalSamples)?'共留存 '+stats.totalSamples+' 条有效回答。':'')];
  if(observed(stats.mentions,stats.naturalSamples)){
    paragraphs.push('在问题未点名品牌的 '+stats.naturalSamples+' 条回答中，'+stats.mentions+' 条主动提到新亦源，'+
      '自然提及率为 '+stats.mentionRate+'%。还有 '+(stats.naturalSamples-stats.mentions)+' 条自然回答没有出现品牌名。'+
      (measured(stats.brandSamples)&&stats.brandSamples>0?'另有 '+stats.brandSamples+' 条回答来自点名品牌的问题，单列用于核对平台如何描述企业。':''));
  } else paragraphs.push('本次资料未提供可计算自然提及率的有效分母。');
  if(platforms.length>1){
    const top=platforms[0],bottom=platforms.at(-1);
    const leaders=platforms.filter(p=>p.hits*top.total===top.hits*p.total);
    const lowest=platforms.filter(p=>p.hits*bottom.total===bottom.hits*p.total);
    if(leaders.length<platforms.length)paragraphs.push('从各平台自身的自然选型回答看，'+names(leaders)+'的提及比例最高（'+rate(top.hits,top.total)+'%），'+
      names(lowest)+'最低（'+rate(bottom.hits,bottom.total)+'%）。');
  }
  paragraphs.push(priorityFinding(evidence,platforms));
  return section('summary',stats.current?'本月阶段判断':'月度判断',paragraphs);
}

function changes(stats,evidence) {
  const weeks=stats.weeks.filter(w=>observed(w.mentions,w.naturalSamples));
  const lines=weeks.map(w=>w.start+' 至 '+w.end+' 的自然提及为 '+share(w.mentions,w.naturalSamples)+
    (w.batchCount>1?'，包含 '+w.batchCount+' 份独立采集批次':'')+'。');
  const paragraphs=[];
  if(!weeks.length)paragraphs.push('已纳入的周次缺少自然选型回答的有效分母；各周仍保留其采样范围与有效回答数。');
  if(weeks.length>=2){
    const first=weeks[0], last=weeks.at(-1);
    paragraphs.push('本月首个有自然选型记录的监测周提及率为 '+first.mentionRate+'%，最近一周为 '+last.mentionRate+'%。各周数值描述当期样本，题目、平台或采集方式变化会影响这种对照。');
  }
  const comparable=evidence.filter(({report:r})=>r.change?.matchedPairs>0&&weeks.some(w=>w.start===r.change.previousStart)).at(-1);
  if(comparable){
    const {change:c}=comparable.report;
    if(observed(c.previous?.mentions,c.previous?.naturalSamples)&&observed(c.current?.mentions,c.current?.naturalSamples)){
      paragraphs.push(comparable.label+'与 '+c.previousStart+' 当周有 '+c.platformCount+' 个平台、'+c.matchedPairs+
        ' 组可配对的同题样本。配对范围内，新亦源从 '+share(c.previous.mentions,c.previous.naturalSamples)+' 变为 '+share(c.current.mentions,c.current.naturalSamples)+'。');
    }
  }
  for(const week of weeks.filter(w=>w.batchCount>1)){
    const batches=evidence.filter(e=>e.report.start===week.start&&observed(e.report.mentions,e.report.naturalSamples));
    for(const {label,report:r} of batches)lines.push(label+'记录 '+share(r.mentions,r.naturalSamples)+'。');
  }
  return section('weeks','各周表现与同题变化',paragraphs,lines,links(evidence));
}

function channels(platforms,evidence) {
  const items=platforms.map(p=>{
    const observations=evidence.flatMap(entry=>{
      const row=entry.report.platforms?.find(r=>r.id===p.id);
      return row&&observed(row.hits,row.total)?[{...entry,row}]:[];
    });
    let text=p.name+'总计 '+share(p.hits,p.total)+'。';
    if(observations.length>1){
      const first=observations[0], last=observations.at(-1);
      text+='首批为 '+first.row.hits+'/'+first.row.total+'，最近一批为 '+last.row.hits+'/'+last.row.total+'。';
    }
    const methods=[...new Set(observations.map(o=>o.row.method).filter(Boolean))];
    if(methods.length>1)text+='期间记录了'+methods.join('、')+'等采集方式，跨方式的差异需在同一配置下复测。';
    return text;
  });
  return section('platforms','各平台的品牌可见性',[
    '按每个平台本月累计的自然回答数计算提及比例，一条回答多次出现品牌名仍只计一次。'],items);
}

function scenarios(evidence) {
  const grouped=groupedCounts(evidence,r=>(r.scenarios||[]).map(s=>({name:s.name,hits:s.mentions,total:s.samples})));
  const questions=groupedCounts(evidence,r=>(r.questions||[]).filter(q=>q.kind==='natural').map(q=>({name:q.question,hits:q.mentions,total:q.samples})));
  if(!grouped.length&&!questions.length)return null;
  const text=[],items=[];
  if(grouped.length){
    const first=grouped[0],last=grouped.at(-1);
    text.push('按原报的场景分类汇总，共有 '+grouped.reduce((n,s)=>n+s.total,0)+' 条带分类的自然选型回答。'+
      (first.hits*last.total!==last.hits*first.total?'其中「'+first.name+'」有 '+share(first.hits,first.total)+' 提到新亦源，「'+last.name+'」有 '+share(last.hits,last.total)+'。':''));
    for(const row of grouped)items.push('「'+row.name+'」有 '+row.total+' 条回答，其中 '+row.hits+' 条提到新亦源。');
  }
  if(questions.length){
    const weakest=questions.at(-1), strongest=questions[0];
    text.push('按完整原句合并有逐题明细的样本。「'+weakest.name+'」累计 '+share(weakest.hits,weakest.total)+' 提及品牌。'+
      (strongest!==weakest&&strongest.hits*weakest.total!==weakest.hits*strongest.total?'相比之下，「'+strongest.name+'」为 '+share(strongest.hits,strongest.total)+'。':'')+
      '保留原问和平台，再观察下一轮回答能否说清相应的服务条件。');
  }
  return section('scenarios','商家选型场景与代表问题',text,items,links(evidence.filter(e=>e.report.scenarios?.length||e.report.questions?.length)));
}

function competitive(evidence) {
  const grouped=groupedCounts(evidence,r=>r.competitor?[r.competitor]:[]);
  const items=[];
  for(const rival of grouped){
    items.push('在记录了「'+rival.name+'」的 '+rival.total+' 条自然回答中，'+rival.hits+' 条提及该品牌（'+rate(rival.hits,rival.total)+'%）。同一条回答可以同时提及两家。');
  }
  const entry=evidence.filter(e=>e.report.mentionOrder?.platforms?.length).at(-1);
  if(entry){
    const rows=entry.report.mentionOrder.platforms.filter(p=>measured(p.both)&&measured(p.targetFirst)&&measured(p.competitorFirst)&&p.targetFirst+p.competitorFirst===p.both);
    const sum=key=>rows.reduce((n,r)=>n+r[key],0);
    if(rows.length&&sum('both')>0)items.push(entry.label+'中，有 '+sum('both')+' 条回答同时出现两个品牌。新亦源在 '+sum('targetFirst')+' 条里先出现，对照品牌在 '+sum('competitorFirst')+' 条里先出现。这里衡量提及顺序，推荐倾向需回到原答核实。');
  }
  const vendors=evidence.filter(e=>e.details?.vendors?.ranks?.length).at(-1);
  if(vendors){
    const other=rankRows(vendors.details.vendors.ranks.filter(row=>!['新亦源',vendors.report.competitor?.name].includes(row.name)));
    if(other.length)items.push(vendors.label+'还逐题记录了其他候选服务商。原报厂商表中，'+
      other.slice(0,3).map(r=>r.name+'获 '+r.hits+'/'+r.total+' 次提及').join('，')+'。');
  }
  if(!items.length)return null;
  return section('competition','竞争品牌与提及顺序',[],items,links(evidence.filter(e=>e.report.competitor||e.report.mentionOrder||e===vendors)));
}

function facts(evidence) {
  const entry=evidence.filter(e=>e.details?.brandChecks?.rows?.length).at(-1);
  if(!entry)return null;
  const checks=tableRecords(entry.details.brandChecks).filter(r=>r['核对结果']&&r['平台']&&r['验证项']);
  if(!checks.length)return null;
  const usedPlatforms=new Set(),items=[];
  for(const topic of new Set(checks.map(r=>r['验证项']))){
    const group=checks.filter(r=>r['验证项']===topic);
    const row=group.find(r=>!usedPlatforms.has(r['平台'])&&/错|误|漏|待核|待验证|不一致|需核/.test(r['核对结果']))||
      group.find(r=>!usedPlatforms.has(r['平台']))||group[0];
    usedPlatforms.add(row['平台']);
    items.push(row['平台']+'回答「'+topic+'」时，周报的核对结果为「'+row['核对结果']+'」。');
  }
  const paragraphs=[entry.label+'将点名品牌的原答与公开资料逐项核对。以下按验证主题各取一条，便于定位需要校正的表述。'];
  const references=links([entry]), benchmarks=entry.details.benchmarks;
  for(const row of benchmarks?.rows||[]){
    const get=key=>row[benchmarks.headers.indexOf(key)]||[];
    const field=cellText(get('项目')), finding=cellText(get('公开信息'));
    if(!['官网 / 热线','公开案例'].includes(field)||!finding)continue;
    paragraphs.push('该期核对「'+field+'」所用的公开信息为「'+finding+'」，原报标注的来源是'+(cellText(get('来源类型'))||'当期公开资料')+'。');
    const link=get('链接').find(p=>typeof p?.href==='string'&&/^https?:\/\//i.test(p.href));
    if(link)references.push({label:field+'的原始依据',href:link.href});
  }
  return section('facts','品牌事实与回答准确性',paragraphs,items,references);
}

function sources(evidence) {
  const entries=evidence.filter(e=>measured(e.report.sources?.links));
  if(!entries.length)return null;
  const latest=entries.at(-1),r=latest.report,rows=tableRecords(latest.details?.sources?.stats);
  const paragraphs=[latest.label+'留存 '+r.sources.links+' 条可见来源记录。'+
    (r.sources.coverage==='partial'?'部分平台或样本的检索来源没有完整留存。':'')+
    '来源面板里的链接可能在多个回答中重复出现，正文是否采用要单独核对引用标记。'];
  if(entries.length>1){
    const total=entries.reduce((sum,e)=>sum+e.report.sources.links,0);
    paragraphs.unshift('本月纳入的样本中，有 '+entries.length+' 份记录给出了来源条数，合计 '+total+' 条，按各批次留存的次数累加。');
  }
  const top=(r.sources.domains||[]).filter(d=>d.domain&&measured(d.count)).slice(0,3);
  if(top.length)paragraphs.push('该期已记录的域名中，'+top.map(d=>d.domain+' 出现 '+d.count+' 次').join('，')+'。');
  const items=[];
  for(const row of rows)if(/^\d+$/.test(row['正文引用记录']||''))
    items.push(row['平台']+'的原报区分了 '+row['来源记录']+' 条来源记录和 '+row['正文引用记录']+' 条正文引用记录。');
  return section('sources','检索信源与正文引用',paragraphs,items,links(entries));
}

function actions(evidence) {
  const review=evidence.filter(e=>e.details?.review?.rows?.length).at(-1);
  const reviewRows=tableRecords(review?.details.review);
  const latest=evidence.filter(e=>e.report.actions?.some(a=>a.title&&a.text)).at(-1);
  if(!latest)return section('actions','下一轮复测',[
    '沿用本轮题面、平台和采集配置留存原答。逐项登记是否主动提及、是否明确推荐、关键事实是否准确，以及正文引用了哪条证据。']);
  const items=latest.report.actions.filter(a=>a.title&&a.text).map(a=>
    punctuate('【'+[a.priority,a.title].filter(Boolean).join(' · ')+'】'+a.text));
  const paragraphs=[];
  for(const row of reviewRows.filter(r=>r['复盘结论']&&r['类别']==='报告栏目'&&/行动|建议|策略|复测|验收/.test(r['核对项']))){
    paragraphs.push(review.label+'的复盘对「'+row['核对项']+'」记录了以下结论。'+punctuate(row['复盘结论']));
  }
  return section('actions','下轮行动与复测验收',[
    ...paragraphs,
    latest.label+'列出了以下优先事项。执行时先回查对应回答和公开依据，再用同一问句、平台及配置复测。分别登记品牌提及、表述准确性和正文引用，保留原答以供前后核对。'
  ],items,links(paragraphs.length?[review,latest]:[latest]));
}

export function buildMonthlyNarrative(stats,evidence=[]) {
  if(!stats.available || !stats.weeks?.length)return [];
  const platforms=rankRows(stats.platforms);
  const sections=[conclusions(stats,platforms,evidence),changes(stats,evidence),platforms.length&&channels(platforms,evidence),scenarios(evidence),
    competitive(evidence),facts(evidence),sources(evidence),actions(evidence),
    section('method','采样口径与证据',[
      stats.periodNote, '自然选型记录问题未点名品牌时回答是否主动提及。品牌验证记录平台收到点名问题后的表述，准确性按原回答和公开依据核对。'
    ],[],links(evidence))];
  return sections.filter(Boolean);
}
