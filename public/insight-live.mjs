const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const number=v=>Number.isFinite(v)?v:'—';
const kindName=kind=>({natural:'自然选型',brand:'品牌验证'}[kind]||'题型未记录');
const formatted=v=>v && Number.isFinite(new Date(v).getTime())?clock.format(new Date(v)):'时间未记录';
const total=run=>run.days.reduce((n,d)=>n+d.total,0);
const hasQuestion=(run,text)=>!text || run.days.some(d=>d.questions.some(q=>q.question===text));
function safeLink(value) {
  try {const u=new URL(value);return /^https?:$/.test(u.protocol)&&!u.username&&!u.password?u.href:null;} catch{return null;}
}

export function mountInsightLive(host,week,{api,escape}) {
  host.innerHTML='<section class="il-panel"><h2 tabindex="-1">工作台逐条原答</h2>'+
    '<p class="il-caption">按采集目标和任务查看实际回答、采样时间与可见来源。任务样本可能与原始周报重合。</p>'+
    '<p data-il-state role="status">正在读取采集记录…</p><div data-il-tools hidden class="il-tools">'+
    '<label>采集目标<select data-il-target></select></label><label>平台<select data-il-platform></select></label>'+
    '<label>采集任务<select data-il-run></select></label></div><div data-il-body></div></section>';
  const query=k=>host.querySelector('[data-il-'+k+']');
  const state=query('state'), tools=query('tools'), body=query('body');
  const target=query('target'),platform=query('platform'),pick=query('run');
  let runs=[],activeId='',questionFocus='',loading,revision=0;
  const details=new Map();
  function options(el,items) {
    el.replaceChildren(...items.map(([value,label])=>new Option(label,value)));
  }
  function link(href,label) {
    const dest=safeLink(href);
    return dest?'<a target="_blank" rel="noopener noreferrer" href="'+escape(dest)+'">'+escape(label)+'</a>':escape(label);
  }
  function dayRows(run) {
    return '<div class="il-days">'+run.days.map(d=>'<div><strong>'+escape(d.day)+'</strong><span>回答 '+number(d.total)+
      ' 条 · 自然题提及 '+number(d.mentions)+' / '+number(d.natural)+' · 验证题提及 '+number(d.brandMentions)+' / '+number(d.brand)+'</span>'+
      (d.competitor?'<span>'+escape(d.competitor.name)+'自然题提及 '+number(d.competitor.mentions)+' / '+number(d.natural)+'</span>':'')+
      '<span>来源可观察 '+number(d.sources?.known)+' 条回答 · 有可见链接 '+number(d.sources?.cited)+' 条回答 · 来源记录 '+number(d.sources?.links)+' 条</span>'+
      '</div>').join('')+'</div>';
  }
  function answerHTML(record,run) {
    const seen=record.sources;
    const labels=[kindName(record.kind),'采样 '+formatted(record.collectedAt)];
    if(typeof record.mentioned==='boolean')labels.push(record.mentioned?'正文提及目标':'正文未提及目标');
    if(Number.isFinite(record.competitorMentioned))labels.push(record.competitorMentioned?'正文提及宝时':'正文未提及宝时');
    if(record.reused)labels.push('复用已留存样本');
    if(record.searchRequested!=null)labels.push('联网设置'+(record.searchRequested?'开启':'关闭'));
    if(record.thinkRequested!=null)labels.push('思考设置'+(record.thinkRequested?'开启':'关闭'));
    if(Number.isFinite(record.durationMs))labels.push('该轮用时 '+(record.durationMs/1000).toFixed(1)+' 秒');
    if(Number.isFinite(record.charCount))labels.push('采集器记录 '+record.charCount+' 字符');
    if(Number.isFinite(record.lines))labels.push(record.lines+' 行');
    if(record.extraction?.target && Number.isFinite(record.extraction.targetMentions))
      labels.push('采集器匹配「'+record.extraction.target+'」'+record.extraction.targetMentions+' 次');
    if(Number.isFinite(record.extraction?.references))labels.push('采集器记录引用 '+record.extraction.references+' 条');
    if(record.extraction?.quality!=null)labels.push('原答抽取检查'+(record.extraction.quality?'通过':'待核'));
    if(record.extraction?.referencesRequested!=null)labels.push('来源提取设置'+(record.extraction.referencesRequested?'开启':'关闭'));
    const headings=record.extraction?.headings || [];
    return '<div class="il-answer-meta">'+labels.map(l=>'<span>'+escape(l)+'</span>').join('')+'</div>'+
      (headings.length?'<details><summary>原答小标题</summary><ul>'+headings.map(h=>'<li>'+escape(h)+'</li>').join('')+'</ul></details>':'')+
      '<pre class="il-text">'+escape(record.answer)+'</pre><h4>本条回答的可见来源</h4>'+
      (seen.known?(seen.items.length?'<ul>'+seen.items.map(item=>'<li>'+link(item.url,item.title)+'</li>').join('')+'</ul>':
        '<p>已观察，记录 0 条链接。</p>'):'<p>未留存可确认的来源面板记录。</p>')+
      (seen.note?'<details><summary>采集器来源备注</summary><p>'+escape(seen.note)+'</p></details>':'')+
      (record.conversationURL?'<p>'+link(record.conversationURL,'打开此次原会话 ↗')+'</p>':'');
  }
  function archiveSection(archive) {
    if(!archive)return '';
    const table=(headers,rows)=>'<div class="il-table"><table><thead><tr>'+headers.map(h=>'<th scope="col">'+escape(h)+'</th>').join('')+
      '</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map((v,i)=>i?'<td>'+escape(v)+'</td>':'<th scope="row">'+escape(v)+'</th>').join('')+'</tr>').join('')+'</tbody></table></div>';
    const pairs=(data,labels)=>Object.entries(labels).filter(([k])=>Number.isFinite(data[k])).map(([k,l])=>[l,number(data[k])]);
    const tags=rows=>rows.map(([label,val])=>'<span>'+escape(label)+' <b>'+escape(val)+'</b></span>').join('');
    const frac=(n,total)=>!Number.isFinite(n)||!Number.isFinite(total)||!total?'—':n+' / '+total+'（'+Number((n/total*100).toFixed(2))+'%）';
    const m=archive.metrics, n=archive.valid;
    const rows=[['提及目标',frac(m.mentioned_samples,n)],['Top 1',frac(m.top1_samples,n)],['Top 3',frac(m.top3_samples,n)],
      ['Top 5',frac(m.top5_samples,n)],['平均出现顺位',number(m.average_rank)]];
    const sentiments=['positive','neutral','negative'].map((key,i)=>[[ '正向','中性','负向'][i],frac(m.sentiments[key]??(m.sentiment_total>0?0:null),m.sentiment_total)]);
    const comparisons=archive.competitors.map(c=>[c.name,frac(c.mentioned_samples,n),frac(c.top1_samples,n),frac(c.top3_samples,n),frac(c.top5_samples,n),number(c.average_rank)]);
    const sourceDist=Object.entries(archive.distributions).flatMap(([group,items])=>items.map(i=>[group,i.name,i.count]));
    return '<details class="il-archive" open><summary>历史采样指标</summary><p>本任务全部有效回答 '+number(n)+' 条，含各题型及采样日。Top 指已识别实体在回答中首次出现的次序。情感按目标别称附近文句的词汇分类。</p>'+
      '<div class="il-report-stats">'+tags(rows)+'</div><div class="il-report-stats">'+tags(sentiments)+'</div>'+
      '<details><summary>提及强度、采集与来源统计</summary><div class="il-report-stats">'+tags(pairs(m,{mention_total:'目标提及总次数',avg_mentions_per_sample:'每份回答平均提及',avg_mentions_per_mentioned_sample:'提及回答内平均次数',reference_mentions:'含目标词的来源记录',reference_domain_count:'对应来源域名',reference_url_count:'对应来源 URL'}))+
      tags(pairs(archive.samples,{planned:'计划采样',completed:'完成',valid:'有效',failed:'失败',pending:'待处理',question_count:'问题数',answer_chars:'回答字符合计',reference_count:'已提取来源记录',unique_urls:'去重 URL',unique_domains:'独立域名',mobile_search_material_count:'移动检索材料',mobile_cited_search_material_count:'已引材料',mobile_uncited_search_material_count:'未引材料',fresh_chat_ok_samples:'已验证新会话'}))+
      tags(pairs(archive.entities,{target_count:'目标实体',competitor_count:'竞品实体',same_type_candidate_count:'同类候选',candidate_count:'候选实体',noise_count:'筛除项'}))+
      (archive.semanticStatus?'<span>实体复核 '+escape(archive.semanticStatus)+(archive.reviewed==null?'':' · '+number(archive.reviewed)+' 项')+'</span>':'')+
      '</div><p>来源数字仅反映原分析器实际提取的材料。来源面板可读情况见各条原答。</p></details>'+
      (comparisons.length?'<details><summary>同类实体对比（'+comparisons.length+'）</summary>'+table(['实体','提及 / 有效样本','Top 1','Top 3','Top 5','平均顺位'],comparisons)+'</details>':'')+
      (archive.questions.length?'<details><summary>逐题采样质量（'+archive.questions.length+'）</summary>'+table(['问题','计划','完成','有效','失败','待处理','抽取来源','回答字符'],archive.questions.map(q=>[q.question,...['planned','completed','valid','failed','pending','reference_count','answer_chars'].map(k=>number(q[k]))]))+'</details>':'')+
      (archive.titleCount!=null?'<details><summary>来源渠道与标题分析</summary><p>分析标题 '+number(archive.titleCount)+' 条。</p>'+(sourceDist.length?table(['分类','项目','次数'],sourceDist):'<p>本次未留存可展示的分类分布。</p>')+'</details>':'')+'</details>';
  }
  async function showRecords(run,container) {
    const ticket=++revision;
    container.textContent='正在读取该任务的原答…';
    try{
      let detail=details.get(run.id);
      if(!detail){
        detail=await api('monitor/weekly/live?'+new URLSearchParams({week:week.start,run:run.id}));
        details.set(run.id,detail);
      }
      if(ticket!==revision||!container.isConnected)return;
      const records=detail.records.filter(record=>!questionFocus||record.question===questionFocus);
      container.innerHTML=archiveSection(detail.analysis);
      if(!detail.fileAvailable){
        const note=document.createElement('p');note.textContent=detail.note;container.append(note);return;
      }
      const label=document.createElement('p');
      label.className='il-caption';
      label.textContent='本周可读取 '+detail.records.length+' / '+total(run)+' 条原答'+(questionFocus?'，此题 '+records.length+' 条':'')+'。';
      container.append(label);
      if(!records.length)return;
      let first;
      for(const record of records) {
        const row=document.createElement('details'),summary=document.createElement('summary');
        const round=record.round===null?'轮次未记录':'第 '+record.round+' 轮'+(record.rounds>1?' / '+record.rounds:'');
        summary.textContent=(record.questionIndex==null?'':'Q'+String(record.questionIndex).padStart(2,'0')+' · ')+round+'　'+record.question;
        const content=document.createElement('div');
        row.className='il-record';
        row.append(summary,content);
        row.ontoggle=()=>{if(row.open && !content.childNodes.length)content.innerHTML=answerHTML(record,run);};
        container.append(row);
        first??=row;
      }
      if(questionFocus)first.open=true;
    }catch(error){
      if(ticket!==revision||!container.isConnected)return;
      container.textContent=error.message || '原答读取失败。';
      const retry=document.createElement('button');retry.type='button';retry.className='text-button';retry.textContent='重新读取原答';
      retry.onclick=()=>showRecords(run,container);container.append(retry);
    }
  }
  function display(run,reveal=false) {
    ++revision;
    if(!run){body.textContent='本周当前筛选条件下没有可查的任务。';return;}
    activeId=run.id;pick.value=run.id;
    body.innerHTML='<div class="il-run-head"><h3>'+escape(run.name+' · '+run.target)+'</h3><span>任务完成于 '+escape(formatted(run.finishedAt))+
      '</span></div>'+dayRows(run)+'<div class="il-report-links">'+
      (run.statisticsUrl?'<a href="/api/monitor/runs/'+encodeURIComponent(run.id)+'/statistics" target="_blank" rel="noopener">打开工作台统计 ↗</a>':'')+
      (run.reportUrl?'<a href="/api/monitor/runs/'+encodeURIComponent(run.id)+'/report" target="_blank" rel="noopener">打开采集原始报告 ↗</a>':'')+
      '</div><div data-il-records></div>';
    const container=query('records');
    if(reveal||details.has(run.id)){void showRecords(run,container);return;}
    const button=document.createElement('button');button.type='button';button.className='btn secondary';button.textContent='查看本次指标、原答和来源';
    button.onclick=()=>showRecords(run,container);container.append(button);
  }
  function paint(reveal=false) {
    const available=runs.filter(r=>!target.value||r.target===target.value);
    const previous=platform.value;
    options(platform,[['','全部平台'],...new Map(available.map(r=>[r.platform,r.name])).entries()]);
    if([...platform.options].some(o=>o.value===previous))platform.value=previous;
    const matching=available.filter(run=>(!platform.value||run.platform===platform.value)&&hasQuestion(run,questionFocus));
    options(pick,matching.map(r=>[r.id,r.name+' · '+formatted(r.finishedAt)+' · '+total(r)+' 条']));
    state.replaceChildren();
    if(questionFocus){
      state.textContent='当前问题「'+questionFocus+'」匹配 '+matching.length+' 次任务。 ';
      const reset=document.createElement('button');reset.type='button';reset.className='text-button';reset.textContent='查看全部问题';
      reset.onclick=()=>{questionFocus='';paint();};state.append(reset);
    }else state.textContent='本周 '+runs.length+' 次已完成任务，当前筛选 '+matching.length+' 次。';
    display(matching.find(run=>run.id===activeId)||matching[0],reveal);
  }
  async function init() {
    try{
      const result=await api('monitor/weekly/live?'+new URLSearchParams({week:week.start}));
      if(!host.isConnected)return;
      runs=result.runs;
      if(!runs.length){state.textContent='本周没有带采样日期的已完成工作台任务。';return;}
      options(target,[['','全部目标'],...[...new Set(runs.map(r=>r.target))].map(t=>[t,t])]);
      tools.hidden=false;paint();
    }catch(error){
      if(!host.isConnected)return;
      state.textContent=error.message || '无法读取采集任务。';
      const retry=document.createElement('button');retry.type='button';retry.className='text-button';retry.textContent='重新读取';
      retry.onclick=()=>{state.textContent='正在重试…';loading=init();};state.append(retry);
    }
  }
  target.onchange=platform.onchange=()=>{questionFocus='';paint();};
  pick.onchange=()=>display(runs.find(run=>run.id===pick.value),true);
  loading=init();
  return {async openQuestion(platformId,exactText) {
    await loading;
    if(!host.isConnected)return;
    host.querySelector('h2').focus();
    if(!runs.length)return;
    const match=runs.find(r=>r.platform===platformId && r.target.includes('新亦源') && hasQuestion(r,exactText));
    if(!match){
      ++revision;
      state.textContent='该平台在本周未留存这道题的新亦源工作台原答记录。';
      body.replaceChildren();pick.selectedIndex=-1;
      return;
    }
    target.value=match.target;
    options(platform,[[platformId,match.name]]);
    activeId=match.id;questionFocus=exactText;paint(true);
  }};
}
