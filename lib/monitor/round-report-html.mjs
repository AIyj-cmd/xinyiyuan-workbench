import {monitorPlatforms} from '../monitor-store.mjs';
import {rate} from './weekly-statistics.mjs';

const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const code=id=>'Q'+String(id).padStart(2,'0');
const reportName=p=>p.name+'-GEO报告.html';
const rawName=p=>p.name+'-20题采集原文.html';
const mainName=b=>'新亦源-GEO完整周报-'+b.week+'.html';
const labelKind=kind=>kind==='brand'?'品牌验证':'自然选型';
const bjTime=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium',hourCycle:'h23'});
const time=value=>Number.isFinite(Date.parse(value))?bjTime.format(new Date(value)):'未记录';
const external=value=>{
  if(typeof value!=='string'||!/^https?:\/\//i.test(value))return null;
  try{const u=new URL(value);return u.hostname&&!u.username&&!u.password?u.href:null;}catch{return null;}
};
const link=(href,label)=>'<a href="'+escape(href)+'">'+escape(label)+'</a>';
const qlink=(p,id)=>link(rawName(p)+'#q'+id,code(id));
const qlinks=(p,ids)=>ids.length?ids.map(id=>qlink(p,id)).join('、'):'—';
const note=text=>'<p class="note">'+escape(text)+'</p>';
const section=(id,title,html)=>'<section id="'+id+'"><h2>'+escape(title)+'</h2>'+html+'</section>';
const ratio=(count,total)=>total?rate(count,total)+'%<small>'+count+'/'+total+'题</small>':'—';
const natural=p=>p.records.filter(r=>r.kind==='natural');
const total=(rows,key)=>rows.filter(r=>r[key]).length;

function table(title,headers,rows){
  return '<div class="table-wrap" role="region" aria-label="'+escape(title)+'" tabindex="0"><table><caption>'+escape(title)+
    '</caption><thead><tr>'+headers.map(h=>'<th scope="col">'+escape(h)+'</th>').join('')+'</tr></thead><tbody>'+
    rows.map(([first,...rest])=>'<tr><th scope="row">'+first+'</th>'+rest.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}
const style=`*{box-sizing:border-box}html{color-scheme:light;scroll-padding-block:1rem}body{margin:0;background:#f1f4f3;color:#203734;font:16px/1.65 system-ui,sans-serif}main{max-inline-size:1180px;margin:auto;background:white;padding:clamp(1rem,3vw,3rem)}header{border-block-end:2px solid #226b61;padding-block-end:1rem}h1,h2,h3{line-height:1.35;color:#173d37}h1{font-size:clamp(1.6rem,3vw,2.4rem);margin:.3em 0}h2{margin-block:0 .75rem;font-size:1.45rem}h3{font-size:1.05rem}section{margin-block:2.2rem}.note,.meta,small{color:#4e655f}.note,.meta{margin-block:.5em}small{display:block}a{color:#115d6a;text-underline-offset:.15em}nav,.meta{display:flex;gap:.4rem 1rem;flex-wrap:wrap}.cards{display:flex;gap:1rem 2.4rem;flex-wrap:wrap;border-block-end:1px solid #c9d7d1;padding-block-end:1rem}.cards b{display:block;font-size:1.65rem;font-variant-numeric:tabular-nums}.table-wrap{max-inline-size:100%;overflow:auto;margin-block:.8rem 1.4rem;max-block-size:75vh}table{border-collapse:separate;border-spacing:0;min-inline-size:100%;font-size:.92rem}caption{text-align:start;font-weight:650;padding-block:.4rem}th,td{text-align:start;padding:.45rem .75rem;vertical-align:top;border-block-end:1px solid #dce5e1;min-inline-size:5em;overflow-wrap:anywhere}thead{position:sticky;inset-block-start:0;z-index:2;color:#244c46}thead th{background:#eaf2ed}tbody th{background:#f7faf8;min-inline-size:8em}.bars{list-style:none;padding:0;max-inline-size:42rem}.bars li{display:grid;grid-template-columns:minmax(6rem,auto) minmax(2rem,1fr) 5rem;align-items:center;gap:1rem;margin:.4rem 0}.bars meter{width:100%;accent-color:#227368}.bars b{text-align:end;font-variant-numeric:tabular-nums}pre.answer{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;border-inline-start:3px solid #a6c7b9;padding:.7rem 1rem;background:#f5f8f6}details>summary{cursor:pointer;color:#225f57}.jump{margin-block:1rem}.jump a{display:inline-block;margin-inline-end:.8rem}:focus-visible{outline:2px solid #096c8d;outline-offset:2px}@media print{main{padding:0}.table-wrap{overflow:visible;max-block-size:none}thead{position:static}.jump,nav{display:none}section{break-before:auto}}`;
function document(b,title,body,nav=''){
  return '<!doctype html>\n<html lang="zh-CN" data-workbench-round="'+escape(b.occurrence)+'" data-workbench-week="'+escape(b.week)+
    '" data-workbench-schedule="'+escape(b.scheduleId)+'"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<title>'+escape(title)+'</title><style>'+style+'</style></head><body><main><header><h1>'+escape(title)+'</h1>'+
    '<p class="meta"><span>归属周 '+escape(b.week)+' 至 '+escape(b.end)+'</span><span>实际采样 '+escape(b.sampledFrom)+' 至 '+escape(b.sampledThrough)+'</span></p>'+
    (nav?'<nav aria-label="报告导航">'+nav+'</nav>':'')+'</header>'+body+'</main></body></html>';
}
function observedResult(r){
  if(r.kind==='brand')return r.mentioned?'品牌题提及新亦源':'品牌题未提及新亦源';
  if(r.mentioned && r.rivalMentioned)return '双方同现'+({targetFirst:'，新亦源先出现',rivalFirst:'，宝时先出现'}[r.order]||'，先后未确定');
  return r.mentioned?'仅新亦源':r.rivalMentioned?'仅宝时':'均未提及';
}
function summaryCards(ps){
  const rows=ps.flatMap(p=>p.records),n=rows.filter(r=>r.kind==='natural'),hits=total(n,'mentioned');
  return '<div class="cards">'+[['采集样本',rows.length],['自然选型回答',n.length],['自然提及新亦源',hits+'/'+n.length],['品牌验证回答',rows.length-n.length]]
    .map(([label,value])=>'<div>'+label+'<b>'+value+'</b></div>').join('')+'</div>';
}
function competition(ps){
  const counters=ps.map(p=>{
    const n=natural(p),both=n.filter(r=>r.mentioned&&r.rivalMentioned),targetFirst=both.filter(r=>r.order==='targetFirst').length,rivalFirst=both.filter(r=>r.order==='rivalFirst').length;
    return [escape(p.name)+'<small>'+escape(p.method)+'</small>',ratio(total(n,'mentioned'),n.length),ratio(total(n,'rivalMentioned'),n.length),both.length,
      both.length===targetFirst+rivalFirst?targetFirst+' / '+rivalFirst:'未完整判定',n.filter(r=>!r.mentioned&&!r.rivalMentioned).length];
  });
  return note('提及率以本轮该平台自然选型回答数为分母。同现顺序按两家都出现的回答分别计数。')+
    '<ul class="bars" aria-label="各平台新亦源自然提及率">'+ps.map(p=>{
      const n=natural(p),h=total(n,'mentioned');return '<li><span>'+escape(p.name)+'</span><meter min="0" max="'+Math.max(1,n.length)+'" value="'+h+'" aria-label="'+escape(p.name)+'提及回答数"></meter><b>'+h+' / '+n.length+'</b></li>';
    }).join('')+'</ul>'+
    table('自然选型回答中的品牌提及',['平台','新亦源提及','宝时提及','双方同现','同现首次：新先 / 宝先','均未提及'],counters)+
    table('按题号核对品牌覆盖',['平台','仅宝时题目','仅新亦源题目','均未提及题目'],ps.map(p=>{
      const n=natural(p),ids=(target,rival)=>n.filter(r=>r.mentioned===target&&r.rivalMentioned===rival).map(r=>r.id);
      return [escape(p.name),qlinks(p,ids(false,true)),qlinks(p,ids(true,false)),qlinks(p,ids(false,false))];
    }));
}
function matrix(b){
  return table('五个平台的逐题结果',['问题',...b.platforms.map(p=>p.name)],b.questions.map(q=>[
    '<strong>'+code(q.id)+'</strong> '+escape(q.question)+'<small>'+labelKind(q.kind)+'</small>',
    ...b.platforms.map(p=>link(rawName(p)+'#q'+q.id,observedResult(p.records[q.id-1])))
  ]));
}
function scenarioTable(questions,ps){
  const groups=[];
  for(const q of questions){
    if(q.kind!=='natural'||!q.scenario)continue;
    const g=groups.at(-1);
    if(g?.name===q.scenario && q.id===g.ids.at(-1)+1)g.ids.push(q.id);
    else groups.push({name:q.scenario,ids:[q.id]});
  }
  const unassigned=questions.filter(q=>q.kind==='natural'&&!q.scenario).map(q=>code(q.id));
  const missing=unassigned.length?note(unassigned.join('、')+' 暂无留存的场景分类。'):'';
  if(!groups.length)return missing||note('本轮没有按业务场景分类的自然选型题。');
  return table('各场景内两家品牌的提及回答数',['场景','题号',...ps.map(p=>p.name+' 新 / 宝')],groups.map(g=>[
    escape(g.name),code(g.ids[0])+'–'+code(g.ids.at(-1)),
    ...ps.map(p=>{const rs=g.ids.map(id=>p.records[id-1]);return total(rs,'mentioned')+' / '+total(rs,'rivalMentioned')+'<small>共 '+rs.length+' 题</small>';})
  ]))+missing;
}
function brands(ps,facts){
  const rows=ps.flatMap(p=>p.records.filter(r=>r.kind==='brand').map(r=>[escape(p.name),escape(r.question),
    escape(r.verification||'事实准确度待核对'),qlink(p,r.id)]));
  const reference=facts.length?table('核验所用的事实资料',['项目','公开信息','依据'],facts.map(f=>{
    const url=external(f.source);
    return [escape(f.title),escape(f.text),url?link(url,'核验出处'):escape(f.source||'未附链接')];
  })):note('本轮未留存可展示的事实依据。');
  return (rows.length?table('品牌事实逐题核对',['平台','验证项','核对结果','原文'],rows):note('本轮没有品牌验证题。'))+reference;
}
function vendors(b,platforms){
  const rows=b.vendors.map(name=>{
    const ids=platforms.map(p=>natural(p).filter(r=>r.vendors.includes(name)).map(r=>r.id));
    return {name,ids,count:ids.reduce((n,items)=>n+items.length,0)};
  }).sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name,'zh-CN'));
  return rows.length?note('按本轮对照名单内各厂商的自然提及题数排序。0 表示没有匹配到该厂商。展开题号可核对原答。')+
    table('对照厂商及其曝光题号',['厂商',...platforms.map(p=>p.name)],rows.map(row=>[escape(row.name),...platforms.map((p,i)=>{
      const ids=row.ids[i];
      return ids.length+'/'+natural(p).length+(ids.length?'<details><summary>题号</summary>'+qlinks(p,ids)+'</details>':'');
    })])):note('本轮没有可按题号核验的厂商曝光记录。');
}

function sourcesFor(p){
  const urls=new Map(),domains=new Map();
  const known=p.records.filter(r=>r.sources.known);
  for(const r of known){
    const seen=new Set();
    for(const item of r.sources.items){
      const url=external(item.url);
      if(!url||seen.has(url))continue;
      seen.add(url);
      const domain=new URL(url).hostname.toLowerCase();
      if(!urls.has(url))urls.set(url,{url,domain,title:item.title||url,ids:[],cited:0,unmarked:0});
      const row=urls.get(url);
      row.ids.push(r.id);
      if(item.cited===true)row.cited++;
      else if(item.cited!==false)row.unmarked++;
      if(!domains.has(domain))domains.set(domain,{domain,count:0,ids:new Set()});
      const host=domains.get(domain);host.count++;host.ids.add(r.id);
    }
  }
  const items=[...urls.values()].sort((a,b)=>b.ids.length-a.ids.length||a.url.localeCompare(b.url));
  return {p,items,domains:[...domains.values()].sort((a,b)=>b.count-a.count||a.domain.localeCompare(b.domain)),
    known:known.length,count:items.reduce((n,row)=>n+row.ids.length,0)};
}
function sourceTables(ps){
  const index=ps.map(sourcesFor);
  const overview=table('各平台已观察到的检索来源',['平台','来源面板可观察回答','来源记录','平台内去重 URL','域名'],index.map(({p,known,count,items,domains})=>
    [escape(p.name),known+' / '+p.records.length,known?count:'未留存',known?items.length:'未留存',known?domains.length:'未留存']));
  const sections=index.map(({p,known,domains,items})=>{
    const heading='<h3>'+escape(p.name)+'</h3>';
    if(!known)return heading+note('本平台没有留存可核对的来源面板。');
    const domainTable=table(p.name+'来源域名',['主要域名','记录次数','覆盖题数'],domains.map(d=>[escape(d.domain),d.count,d.ids.size]));
    const records=table(p.name+'逐条来源',['来源','记录次数','关联题目','正文引用题数'],items.map(s=>{
      const cited=s.unmarked?(s.cited?'至少 '+s.cited+' 题，另有 '+s.unmarked+' 题未标记':'未完整标记') : String(s.cited);
      return [link(s.url,s.title)+'<small>'+escape(s.domain)+'</small>',s.ids.length,qlinks(p,s.ids),cited];
    }));
    return heading+domainTable+records+(known<p.records.length?note('来源统计仅覆盖已观察到面板的 '+known+' 份回答。'):'');
  });
  return note('同一网址在单条回答中计一次。题号表示该网址出现在对应回答的来源记录中。正文引用单独标记。')+overview+sections.join('');
}
function actions(ps) {
  const rows=[];
  for(const p of ps){
    const missed=natural(p).filter(r=>!r.mentioned);
    if(missed.length)rows.push(['复测','复测 '+escape(p.name)+' 自然提及',missed.length+' 道自然选型题未提及新亦源。核对所关联的原答和竞争品牌，下一轮采用同一问句复测。',qlinks(p,missed.map(r=>r.id))]);
    const missing=p.records.filter(r=>!r.sources.known);
    if(missing.length)rows.push(['来源','检查 '+escape(p.name)+' 来源留存','本轮 '+missing.length+' 份回答缺少可确认的来源面板。下一轮检查这些题的面板记录。',qlinks(p,missing.map(r=>r.id))]);
  }
  if(!rows.length && ps.length){
    const p=ps[0], ids=natural(p).slice(0,1).map(r=>r.id);
    if(ids.length)rows.push(['复测','核对自然提及的持续性','沿用原问句和相同平台复测，保留回答及其来源。',qlinks(p,ids)]);
  }
  return table('按本轮采集结果安排复测',['优先级','优化项','执行内容','对应题目'],rows);
}
function downloadFile(filename,label='下载'){
  return '<a href="'+escape(filename)+'?download=1" download="'+escape(filename)+'">'+escape(label)+'</a>';
}
function viewAndDownload(filename){return link(filename,'查看')+' · '+downloadFile(filename);}
function appendix(ps){
  const attachments=table('当轮报告附件',['平台','平台报告','20题原文'],ps.map(p=>[escape(p.name),viewAndDownload(reportName(p)),viewAndDownload(rawName(p))]));
  const conditions=table('同轮采集条件',['平台','样本','采集方式','模型 / 模式','采集时间','回答含原题外前提'],ps.map(p=>{
    const dates=p.records.map(r=>time(r.time)).filter(t=>t!=='未记录').sort();
    return [escape(p.name),p.records.length+'/'+p.records.length,escape(p.method),escape(p.model||'未记录'),
      dates.length?escape(dates[0]+' 至 '+dates.at(-1)):'未记录','未逐题判定'];
  }));
  return attachments+conditions;
}
function taskMetrics(p){
  const skill=p.skill;
  if(!skill)return note('本轮没有可核对的任务顺位与情感统计。');
  const m=skill.metrics,n=skill.valid;
  const fmt=(v,d)=>Number.isFinite(v)&&Number.isFinite(d)?v+' / '+d:'未记录';
  const rows=[['首次出现排入 Top 1',fmt(m.top1_samples,n)],['首次出现排入 Top 3',fmt(m.top3_samples,n)],
    ['首次出现排入 Top 5',fmt(m.top5_samples,n)],['平均出现顺位',escape(m.average_rank??'未记录')],
    ['目标提及次数',escape(m.mention_total??'未记录')]];
  for(const [key,label] of [['positive','正向'],['neutral','中性'],['negative','负向']]){
    const count=m.sentiments?.[key]??(m.sentiment_total>0?0:null);
    rows.push([label+'情感',fmt(count,m.sentiment_total)]);
  }
  const origin=skill.source==='offline'?'本表由本地规则分析器根据本轮原答生成。':'本表取自采集任务留存的分析结果。';
  return note(origin+'Top 1、3、5 按任务内已识别实体首次出现的位置统计，分母为该任务全部有效回答。情感分母为留有目标情感分类的回答数。')+
    table('本次采集任务指标',['指标','本轮读数'],rows);
}
function comparison(c){
  if(!c)return note('本轮尚无可按同题、同平台和采集方式配对的上期读数。');
  const {previous,current}=c;
  const points=n=>Number.isFinite(n)?(n>0?'+':'')+n:'未记录';
  return '<h3>与上一可比周的同题结果</h3>'+
    note('上期归属周始于 '+c.previousStart+'。'+c.platformCount+' 个可比平台、'+c.matchedPairs+' 组同题回答中，新亦源自然提及从 '+
      previous.mentions+'/'+previous.naturalSamples+' 变为 '+current.mentions+'/'+current.naturalSamples+'。')+
    table('同题配对的自然提及率变化',['平台','新亦源自然提及率变化（百分点）'],[['全部可比平台',points(c.deltaPoints)],
      ...c.platforms.map(p=>[escape(p.name),points(p.deltaPoints)])]);
}
const review='<!--workbench-review-start--><section id="review"><h2>周末复盘</h2><p>等待本轮周末复盘。</p></section><!--workbench-review-end-->';
function mainDocument(b){
  const ps=b.platforms;
  const parts=[
    ['summary','本轮概览',summaryCards(ps)],
    ['competition','新亦源与宝时',competition(ps)+comparison(b.comparison)],
    ['matrix','逐题对照',matrix(b)],
    ['groups','选仓场景',scenarioTable(b.questions,ps)],
    ['brand','品牌事实核对',brands(ps,b.facts)],
    ['sources','可见来源与引用',sourceTables(ps)],
    ['others','厂商曝光',vendors(b,ps)],
    ['actions','复测建议',actions(ps)],
    ['appendix','附件与采集条件',appendix(ps)],
  ];
  const nav=parts.map(([id,title])=>link('#'+id,title)).join('')+link('#review','周末复盘')+downloadFile(mainName(b),'下载综合周报');
  return document(b,'新亦源 GEO 完整周报 · '+b.week,parts.map(([id,title,html])=>section(id,title,html)).join('')+review,nav);
}
function platformDocument(b,p){
  const results=table(p.name+'逐题判读',['题目','类型','结果','来源面板','原文'],p.records.map(r=>
    [code(r.id)+' '+escape(r.question),labelKind(r.kind),escape(observedResult(r)),r.sources.known?'已观察':'未留存',qlink(p,r.id)]));
  const nav=link(mainName(b),'综合周报')+link(rawName(p),'逐题原文')+link(mainName(b)+'#review','周末复盘');
  return document(b,p.name+' GEO 平台报告 · '+b.week,
    section('overview','平台表现',summaryCards([p])+note('采集方式为'+p.method+'。模型或模式'+(p.model?'为 '+p.model+'。':'未记录。'))+competition([p])+taskMetrics(p))+
    section('questions','逐题判读',results)+section('groups','选仓场景',scenarioTable(b.questions,[p]))+
    section('brand','品牌事实核对',brands([p],b.facts))+section('sources','来源与题目',sourceTables([p]))+
    section('others','厂商曝光',vendors(b,[p]))+section('actions','复测建议',actions([p])),nav);
}
function rawDocument(b,p){
  const nav=link(mainName(b),'综合周报')+link(reportName(p),'平台报告')+link(mainName(b)+'#review','周末复盘');
  const jump='<div class="jump" aria-label="按题号定位">'+p.records.map(r=>link('#q'+r.id,code(r.id))).join('')+'</div>';
  const answers=p.records.map(r=>{
    const session=external(r.session);
    const metadata='<div class="meta"><span>'+escape(time(r.time))+'（北京时间）</span><span>'+labelKind(r.kind)+'</span>'+
      (session?link(session,'原会话'):'<span>原会话链接未留存</span>')+'</div>';
    const items=r.sources.items.filter(item=>external(item.url));
    const sources=r.sources.known&&items.length?'<details><summary>已观察来源（'+items.length+'）</summary><ul>'+
      items.map(item=>'<li>'+link(external(item.url),item.title||item.url)+(item.cited===true?' · 正文引用':'')+'</li>').join('')+'</ul></details>':
      note(r.sources.known?'来源面板已观察，记录 0 条链接。':'来源面板状态未留存。');
    return section('q'+r.id,code(r.id)+' '+r.question,metadata+'<pre class="answer" data-question="'+r.id+'">'+escape(r.body)+'</pre>'+sources);
  }).join('');
  return document(b,p.name+' · '+p.records.length+' 题采集原文',jump+answers,nav);
}

export function renderRoundReports(bundle){
  const unique=new Set(bundle.platforms.map(p=>p.id));
  if(!/^\d{4}-\d{2}-\d{2}$/.test(bundle.week)||unique.size!==monitorPlatforms.size||bundle.platforms.length!==unique.size||
    bundle.platforms.some(p=>monitorPlatforms.get(p.id)!==p.name))throw new Error('完整周报缺少有效的采集周或平台。');
  const files=new Map([[mainName(bundle),mainDocument(bundle)]]);
  for(const p of bundle.platforms){
    files.set(reportName(p),platformDocument(bundle,p));
    files.set(rawName(p),rawDocument(bundle,p));
  }
  return files;
}
