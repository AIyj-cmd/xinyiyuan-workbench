import {icon} from './icons.mjs';

const numberFormat = new Intl.NumberFormat('zh-CN', {maximumFractionDigits:2});
const n = value => Number.isFinite(value) ? numberFormat.format(value) : '—';
const percent = value => Number.isFinite(value) ? n(value) + '%' : '—';
const measured = (hits, total) => Number.isFinite(hits) && Number.isFinite(total) && total > 0;
const dateRange = (start, end) => start + ' 至 ' + end;
const archivePath = (start, download=false) => '/api/monitor/weekly/summary-report?week=' + encodeURIComponent(start) + (download ? '&download=1' : '');
const todayInChina = () => new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const archivedTime = value => {
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) ? new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(date) : '';
};
function delta(points, long=false) {
  if (!Number.isFinite(points)) return long ? '上周对比暂无数据' : '—';
  if (points === 0) return '持平';
  return (points > 0 ? '↑ ' : '↓ ') + n(Math.abs(points)) + (long ? ' 个百分点' : '');
}
const deltaClass = value => Number.isFinite(value) && value !== 0 ? (value > 0 ? 'geo-up' : 'geo-down') : '';
function kpi(label, value, detail, hero=false) {
  return '<div class="geo-kpi' + (hero ? ' geo-kpi-lead' : '') + '"><dt>' + label + '</dt><dd>' + value + '</dd>' +
    '<dd class="geo-kpi-note">' + detail + '</dd></div>';
}
function platformTable(week, escape, detailed) {
  const isRun=week.kind==='run';
  const columns = ['平台','自然提及率','提及 / 自然回答'];
  if (!isRun) columns.push('同题环比（百分点）');
  const rows = (week.platforms || []).map(p => {
    const amount = Number.isFinite(p.rate) ? Math.max(0,Math.min(100,p.rate)) : null;
    const meter = amount === null ? '' : '<meter aria-hidden="true" min="0" max="100" value="' + amount + '"></meter>';
    return '<tr><th scope="row" data-platform="' + escape(p.id) + '"><i aria-hidden="true"></i>' + escape(p.name) +
      (p.method ? '<small>' + escape(p.method) + '</small>' : '') + '</th><td><div class="geo-meter">' + meter + '<b>' + percent(p.rate) +
      '</b></div></td><td>' + n(p.hits) + ' / ' + n(p.total) + '</td>' +
      (isRun ? '' : '<td class="' + deltaClass(p.deltaPoints) + '">' + delta(p.deltaPoints) + '</td>') + '</tr>';
  }).join('');
  const rival=week.competitor?.name;
  const details=detailed ? '<details class="geo-platform-details"><summary>平台样本与来源明细</summary><div class="geo-table-wrap" tabindex="0" role="region" aria-label="平台样本与来源明细"><table><thead><tr>'+
    '<th scope="col">平台</th><th scope="col">全部回答</th><th scope="col">品牌验证</th><th scope="col">来源链接</th>'+
    (rival ? '<th scope="col">'+escape(rival)+'提及 / 自然回答</th>' : '')+'</tr></thead><tbody>'+
    (week.platforms||[]).map(p=>'<tr><th scope="row">'+escape(p.name)+'</th><td>'+n(p.totalSamples)+'</td><td>'+n(p.brandSamples)+'</td><td>'+n(p.sourceLinks)+'</td>'+
     (rival ? '<td>'+n(p.competitorHits)+' / '+n(p.competitorTotal)+'</td>' : '')+'</tr>').join('')+'</tbody></table></div></details>' : '';
  return '<section class="geo-block"><h3>平台表现</h3><div class="geo-table-wrap" tabindex="0" role="region" aria-label="各平台自然提及率">' +
    '<table class="geo-platform-table"><thead><tr>' + columns.map(c=>'<th scope="col">'+c+'</th>').join('') + '</tr></thead><tbody>' + rows + '</tbody></table></div>'+details+'</section>';
}
function questionsPanel(week, escape) {
  const rows = (week.questions || []).filter(q=>q.kind==='natural' && measured(q.mentions,q.samples));
  if (!rows.length) return '<section class="geo-block"><h3>自然选型问题覆盖</h3><p class="geo-muted">缺少可统计的逐题提及明细。</p></section>';
  const missing = rows.filter(q=>q.mentions===0).length;
  const full = rows.filter(q=>q.mentions===q.samples).length;
  const buckets = [['每次均提及',full,'all'],['部分回答提及',rows.length-full-missing,'some'],['均未提及',missing,'none']];
  let offset=0;
  const stack=buckets.map(([,count,style])=>{
    const start=offset;
    offset+=count;
    return count ? '<rect x="'+start+'" y="0" width="'+count+'" height="1" class="geo-'+style+'"/>' : '';
  }).join('');
  const samples = rows.filter(q=>q.mentions<q.samples).sort((a,b)=>a.mentions/a.samples-b.mentions/b.samples || b.samples-a.samples).slice(0,2);
  return '<section class="geo-block"><h3>自然选型问题覆盖</h3><svg class="geo-coverage" aria-hidden="true" viewBox="0 0 '+rows.length+' 1" preserveAspectRatio="none">' + stack + '</svg>' +
    '<ul class="geo-legend">' + buckets.map(([label,count,style])=>'<li><i class="geo-'+style+'" aria-hidden="true"></i>'+label+' <b>'+n(count)+'</b> 题</li>').join('') +
    '</ul>' + (week.questionDetailComplete===false ? '<p class="geo-muted">仅统计有逐题明细的问题。</p>' : '') + (samples.length ? '<p class="geo-caption">提及率较低的问题</p><ul class="geo-question-gaps">' + samples.map(q=>'<li><span>'+escape(q.question)+
      '</span><strong>'+n(q.mentions)+' / '+n(q.samples)+'</strong></li>').join('') + '</ul>' : '') + '</section>';
}
function sourcesPanel(week, escape, detailed) {
  const src = week.sources || {}, all=src.domains || [], domains=all.slice(0,5);
  const official=all.filter(d=>/^(?:[a-z0-9-]+\.)*56xyy\.com$/i.test(d.domain)).reduce((sum,d)=>sum+d.count,0);
  const complete=Number.isFinite(src.links) && src.coverage==='complete' && all.reduce((sum,d)=>sum+d.count,0)===src.links;
  const ownNote=(!week.target || week.target.includes('新亦源')) && (complete||official>0) ? '<p class="geo-official"><strong>官网来源链接</strong><span>56xyy.com 及子域名</span><b>'+
    (!complete?'至少 ':'')+n(official)+' 条</b></p>' : '';
  const remainder=detailed && all.length>5 ? '<details class="geo-more-domains"><summary>更多来源域名 <small>'+n(all.length-5)+' 个</small></summary><ol class="geo-domains geo-domain-scroll">'+
    all.slice(5).map(d=>'<li><span>'+escape(d.domain)+'</span><b>'+n(d.count)+'</b></li>').join('')+'</ol></details>' : '';
  const message = src.coverage==='partial' ? '部分样本的来源链接数未知，以下仅统计已记录的来源。' :
    src.coverage==='unavailable' || !Number.isFinite(src.links) ? '缺少可统计的来源链接记录。' : '';
  const linkCount = Number.isFinite(src.links) ? '<span>已记录 <strong>' + n(src.links) + '</strong> 条来源链接</span>' : '';
  return '<section class="geo-block"><div class="geo-subhead"><h3>主要来源域名</h3>'+ linkCount + '</div>' +
    (domains.length ? '<ol class="geo-domains">' + domains.map(d=>'<li><span>' + escape(d.domain) + '</span><b>' + n(d.count) + '</b></li>').join('') + '</ol>' :
     Number.isFinite(src.links) && !message ? '<p class="geo-muted">' + (src.links===0 ? '记录中没有来源链接。' : '来源域名未记录。') + '</p>' : '') +
    remainder + ownNote + (message ? '<p class="geo-muted">'+message+'</p>' : '') + '</section>';
}
function scenesPanel(week, escape) {
  if (!week.scenarios?.length) return '';
  return '<section class="geo-scenes"><h3>不同场景的提及率</h3><ul>'+week.scenarios.map(s=>
    '<li><span>'+escape(s.name)+'</span><strong>'+percent(s.rate)+'</strong><small>'+n(s.mentions)+' / '+n(s.samples)+' 个回答</small></li>').join('')+
    '</ul></section>';
}
function insightsPanel(week, escape) {
  const insights = week.insights || [], actions=week.actions || [];
  if (!insights.length && !actions.length) return '';
  return '<section class="geo-insights"><h3>'+ (week.kind==='run'?'采集总结':'周报总结') +'</h3>' +
    (insights.length ? '<ul class="geo-findings">'+insights.map(s=>'<li>'+escape(s)+'</li>').join('')+'</ul>' : '') +
    (actions.length ? '<details class="geo-actions"><summary>后续工作建议 <small>'+n(actions.length)+' 项</small></summary><ul>' +
      actions.map(a=>'<li><strong>' + escape(a.title) + '</strong>' + (a.text ? '<p>'+escape(a.text)+'</p>' : '') + '</li>').join('') + '</ul></details>' : '') + '</section>';
}
function questionChangeLabel(change,escape) {
  if(!change)return '';
  if(change.type==='rewrite')return '<details><summary>改写题</summary><small>前周原题：'+change.from.map(escape).join('、')+'</small></details>';
  const labels={repeat:'原题复测',added:'新增题',firstSeen:'本周新见',noBaseline:'缺少前周基线',incomplete:'前周明细不足'};
  return labels[change.type]?'<small>'+labels[change.type]+'</small>':'';
}
function questionsTable(week, escape) {
  const qs=week.questions || [], platforms=week.platforms || [];
  if (!qs.length) return '';
  const ratio = (mentions,samples) => Number.isFinite(mentions) && Number.isFinite(samples) ? n(mentions)+' / '+n(samples) : '—';
  return '<details class="geo-matrix"><summary>逐题统计 <small>' + n(qs.length) + ' 道</small></summary>' +
    '<p class="geo-muted">每格为提及次数 / 回答数。— 表示缺少可比数据。' + (week.kind==='week'?'题目按同平台前周实采对照。新增和改写取自题单版本；仅能确认前周未采到的问题标为「本周新见」。':'') + '</p>' +
    '<div class="geo-table-wrap geo-matrix-wrap" tabindex="0" role="region" aria-label="逐题各平台提及次数与回答数"><table><thead><tr><th scope="col">监测问题</th>' +
    '<th scope="col">合计</th>' + platforms.map(p=>'<th scope="col">'+escape(p.name)+'</th>').join('') + '</tr></thead><tbody>' +
    qs.map(q=>'<tr><th scope="row"><small>'+ (q.kind==='brand'?'品牌验证':'自然选型') +'</small>'+escape(q.question)+'</th><td>'+ratio(q.mentions,q.samples)+'</td>'+
      platforms.map(p=>{const cell=q.platforms?.find(c=>c.id===p.id);return '<td>'+ratio(cell?.mentions,cell?.samples)+questionChangeLabel(cell?.questionChange,escape)+'</td>';}).join('')+'</tr>').join('') +
    '</tbody></table></div></details>';
}
export function renderWeeklyBody(week, escape, {detailed=true}={}) {
  const isRun=week.kind==='run';
  if (!week.available) return '<div class="geo-weekly"><p class="geo-empty">'+(isRun?'该任务暂无可统计的采集结果。':'该周暂无已完成的采集或历史周报。')+'</p></div>';
  const change = week.change?.deltaPoints, competitor=week.competitor;
  const compare = isRun ? escape(week.target || week.platformName || '监测对象') : Number.isFinite(change) ? '<span class="'+deltaClass(change)+'">同题环比 '+delta(change,true)+'</span>' : '暂无前周可比数据';
  const coverage=isRun && week.platformName ? escape(week.platformName) : (week.platforms || []).length + ' 个平台';
  const cover = coverage + ' · ' + n(week.questionCount) + ' 道问题';
  const compMetric=competitor ? kpi(escape(competitor.name)+'提及率', percent(competitor.rate), n(competitor.hits)+' / '+n(competitor.total)+' 个自然回答') : '';
  const headlines=kpi('自然选型品牌提及率',percent(week.mentionRate),compare,true)+
    kpi('采集样本',n(week.totalSamples),cover)+
    kpi('自然选型回答',n(week.naturalSamples),n(week.mentions)+' 次品牌提及')+
    kpi('品牌验证回答',n(week.brandSamples),'问题中点名品牌')+compMetric;
  return '<div class="geo-weekly"><dl class="geo-kpis">' + headlines + '</dl><div class="geo-panels">' +
    platformTable(week,escape,detailed)+questionsPanel(week,escape)+'</div>'+scenesPanel(week,escape)+'<div class="geo-evidence">'+sourcesPanel(week,escape,detailed)+insightsPanel(week,escape)+'</div>' +
    (detailed ? questionsTable(week,escape) : '') +
    (week.note ? '<p class="geo-note">'+escape(week.note)+'</p>' : '') + '</div>';
}
function reportLinks(week, escape) {
  const archive = week.archive;
  let links='';
  if (archive) {
    const path = archivePath(week.start);
    links += '<a target="_blank" rel="noopener" href="' + path + '">打开周报 ' + icon('external') + '</a><a href="' + archivePath(week.start,true) + '" download>下载 HTML ' + icon('download') + '</a>';
  }
  if (week.reportUrl?.startsWith('/api/monitor/weekly/report?')) links += '<a target="_blank" rel="noopener" href="' + escape(week.reportUrl) + '">原始周报 ' + icon('external') + '</a>';
  return links;
}

export function mountMonitorOverview(host, {api,escape}, {compact=true}={}) {
  host.classList.add('monitor-week');
  const title=compact ? '上周 GEO 表现' : 'GEO 统计周报';
  host.innerHTML = '<div class="geo-panel-heading"><div><h2>'+title+'</h2><p class="geo-period"></p></div>'+
    (compact ? '<div class="actions"><a class="text-link" href="#monitor?view=reports">进入周报中心 '+icon('chevron')+'</a></div>' :
      '<div class="geo-report-controls"><label>报告周 <select name="week" aria-label="选择报告周" disabled></select></label><button class="btn primary" type="button" data-generate disabled>生成周报</button></div>') +
    '</div><div data-week-data></div>' + (compact ? '' : '<div class="geo-archive-line"><span data-archive-status></span><div data-week-links class="monitor-links"></div></div>') +
    '<p role="status" aria-live="polite" class="geo-feedback"></p><button type="button" data-week-retry class="text-button" hidden>重新读取</button>';
  const period=host.querySelector('.geo-period'), result=host.querySelector('[data-week-data]'), feedback=host.querySelector('.geo-feedback');
  const retry=host.querySelector('[data-week-retry]'), select=host.querySelector('select'), generate=host.querySelector('[data-generate]');
  const archiveLine=host.querySelector('.geo-archive-line');
  const abort=new AbortController();
  let selected='', current, receivedAt=0, signature='', listSignature='', serial=0, closed=false, saving=false, busy=false;
  function show(week) {
    current=week;
    period.textContent=dateRange(week.start,week.end) + (week.end>=todayInChina() && week.start<=todayInChina() ? ' · 本周进行中' : '');
    const key=JSON.stringify(week);
    if (key!==signature) {
      const openDetails = week.start===result.dataset.week ? [...result.querySelectorAll('details[open]')].map(item=>item.className) : [];
      result.innerHTML=renderWeeklyBody(week,escape,{detailed:!compact});
      result.dataset.week=week.start;
      for (const item of result.querySelectorAll('details')) item.open=openDetails.includes(item.className);
      signature=key;
    }
    if (!compact) {
      archiveLine.hidden=false;
      generate.textContent=week.archive ? '更新周报' : '生成周报';
      generate.disabled=saving||!week.available;
      const info=host.querySelector('[data-archive-status]');
      const archiveState=week.archive ? (week.archive.stale ? '统计有更新 · 上次归档 ' : '已归档 · ') + archivedTime(week.archive.generatedAt) :
        week.available ? '尚未归档' : '';
      info.textContent=[archiveState,'工作台运行时自动归档上一完整周'].filter(Boolean).join('。');
      host.querySelector('[data-week-links]').innerHTML=reportLinks(week,escape);
    }
  }
  function showWeeks(entries, active) {
    if (!select) return;
    const list=new Map(entries.map(w=>[w.start,w]));
    list.set(active.start,active);
    const weeks=[...list.values()].sort((a,b)=>b.start.localeCompare(a.start));
    const options=weeks.map(w=>'<option value="'+escape(w.start)+'">'+ escape(dateRange(w.start,w.end)) + (w.available===false?' · 暂无数据':'') + '</option>').join('');
    if (options!==listSignature) { select.innerHTML=options; listSignature=options; }
    select.value=active.start;
    select.disabled=saving;
  }
  async function refresh(force=false) {
    if (closed||(!force&&(busy||saving||Date.now()-receivedAt<60000))) return;
    const version=++serial;
    busy=true;
    result.setAttribute('aria-busy','true');
    retry.hidden=true;
    if (!current||selected&&current.start!==selected) {
      feedback.textContent='正在读取周报数据…';
      if (generate) {generate.disabled=true;archiveLine.hidden=true;}
    }
    try {
      const opts={signal:abort.signal};
      const [week,catalog]=await Promise.all([api('monitor/weekly'+(selected?'?week='+encodeURIComponent(selected):''),opts),compact?null:api('monitor/weekly/weeks',opts)]);
      if (closed || version!==serial) return;
      // Keep an automatic selection relative to today until the user chooses a week.
      showWeeks(catalog?.weeks||[],week);
      show(week); receivedAt=Date.now(); feedback.textContent='';
    } catch(err) {
      if (closed||version!==serial) return;
      feedback.textContent=err.message;
      retry.hidden=false;
      if (select && current) select.value=current.start;
      selected=current?.start||'';
      if (generate) {generate.disabled=!current?.available;archiveLine.hidden=!current;}
    } finally {
      if (version===serial) {busy=false;result.removeAttribute('aria-busy');}
    }
  }
  retry.onclick=()=>void refresh(true);
  if (select) select.onchange=()=>{
    selected=select.value;
    void refresh(true);
  };
  if (generate) generate.onclick=async()=>{
    if (!current?.available || saving || busy) return;
    const week=current.start;
    saving=true;
    generate.disabled=select.disabled=true;
    feedback.textContent='正在生成周报…';
    try {
      const archive=await api('monitor/weekly/generate',{method:'POST',data:{week}});
      if (closed) return;
      show({...current,archive});
      await refresh(true);
      if (!closed && retry.hidden) feedback.textContent='周报已归档，可打开或下载。';
    } catch(err) {
      if (!closed) feedback.textContent=err.message;
    } finally {
      saving=false;
      if (!closed) {select.disabled=false;generate.disabled=!current?.available;}
    }
  };
  const wake=()=>{if (!document.hidden) void refresh();};
  document.addEventListener('visibilitychange',wake,{signal:abort.signal});
  const interval=compact?null:setInterval(wake,60000);
  void refresh(true);
  return {refresh,dispose(){closed=true;clearInterval(interval);abort.abort();}};
}
