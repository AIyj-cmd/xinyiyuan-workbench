import {renderInsightOverview} from './insight-overview.mjs';
import {mountInsightDetails} from './insight-details.mjs';
import {mountInsightViews} from './insight-views.mjs';
import {mountInsightMonth} from './insight-month-view.mjs';
import {renderInsightOrder} from './insight-order.mjs';
import {beijingDay} from './publication.mjs';

const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const sources = {report:'原始周报',runs:'工作台采集',mixed:'原始周报与工作台采集'};
const dayMs = 86400000;
const shortDate = iso => iso.slice(5).replace('-','/');
const dateRange = week => shortDate(week.start)+' – '+shortDate(week.end);

export function initialInsightWeek(weeks, requested, today) {
  return weeks.find(w=>w.start===requested)?.start
    ?? weeks.find(w=>(w.available || w.liveAvailable) && w.end<today)?.start
    ?? weeks.find(w=>w.available || w.liveAvailable)?.start
    ?? weeks[0]?.start;
}

// Keep neighbouring calendar weeks on the axis, including weeks with no samples.
export function insightWindow(weeks, selected) {
  const byDate = new Map(weeks.map(w=>[w.start,w]));
  const newest = Date.parse(weeks[0].start+'T00:00:00Z');
  const active = Date.parse(selected+'T00:00:00Z');
  const earliest = Date.parse(weeks.at(-1).start+'T00:00:00Z');
  const end = newest-active<=7*7*dayMs ? newest : active+7*dayMs;
  const list = [];
  for(let date=Math.max(earliest,end-7*7*dayMs);date<=end;date+=7*dayMs){
    const start=new Date(date).toISOString().slice(0,10);
    list.push(byDate.get(start) ?? {start,end:new Date(date+6*dayMs).toISOString().slice(0,10),available:false});
  }
  return list;
}

function reportLink(week) {
  for(const candidate of [week.reportUrl,week.archive?.reportUrl]) {
    if(typeof candidate!=='string'||!candidate.startsWith('/api/monitor/weekly/')) continue;
    const url = new URL(candidate,location.origin);
    if(url.origin===location.origin && ['/api/monitor/weekly/report','/api/monitor/weekly/summary-report'].includes(url.pathname)
       && url.searchParams.get('week')===week.start) return candidate;
  }
  return '';
}

export function mountInsights(host,{api,escape,initialWeek}) {
  host.className='insights-page';
  host.innerHTML=`<header class="insights-head"><div class="insights-heading"><h1>监测看板</h1>
    <p data-insight-context role="status">正在读取监测周次…</p></div>
    <div class="insights-controls"><label>分析周<select data-insight-select disabled></select></label>
    <label hidden>分析月<select data-insight-month disabled></select></label>
    <button class="btn secondary" type="button" data-insight-refresh>刷新</button></div></header>
    <div data-insight-notice role="status"></div><div data-insight-content></div>`;
  const select=host.querySelector('[data-insight-select]');
  const monthSelect=host.querySelector('[data-insight-month]');
  const refreshButton=host.querySelector('[data-insight-refresh]');
  const notice=host.querySelector('[data-insight-notice]');
  const content=host.querySelector('[data-insight-content]');
  const context=host.querySelector('[data-insight-context]');
  const cache=new Map();
  let weeks=[], selected=initialWeek, serial=0, controller;
  let lastRead=0;
  let lastSnapshot,panes;
  const params=new URLSearchParams(location.hash.split('?')[1]);
  let requestedView=params.get('view') || 'charts', selectedMonth=params.get('month');
  function hashFor(week,view){
    const params=new URLSearchParams();
    if(week)params.set('week',week);
    if(view && view!=='charts')params.set('view',view);
    if(view==='monthly' && selectedMonth)params.set('month',selectedMonth);
    return '#insights?'+params;
  }
  function onViewChange(view,record){
    const monthly=view==='monthly';
    select.parentElement.hidden=monthly;
    monthSelect.parentElement.hidden=!monthly;
    context.hidden=notice.hidden=monthly;
    const foot=content.querySelector('.insights-evidence');
    if(foot)foot.hidden=monthly;
    const prior=requestedView;
    requestedView=view;
    if(record || (prior!==view && location.hash.includes('view='))) {
      const hash=hashFor(selected,view);
      if(location.hash!==hash)history[record?'pushState':'replaceState'](null,'',hash);
    }
  }
  function renderMonth(panel,week){
    return mountInsightMonth(panel,{api,escape,select:monthSelect,
      initial:selectedMonth || (week.sampledAt || selected || beijingDay(Date.now())).slice(0,7),
      onMonthChange(month,record){
        selectedMonth=month;
        if(requestedView!=='monthly')return;
        const hash=hashFor(selected,'monthly');
        if(location.hash!==hash)history[record?'pushState':'replaceState'](null,'',hash);
      }});
  }
  function emptyWeek(message,retry=false){
    clearPanels();
    const week={start:selected,available:false};
    const holder=document.createElement('div');
    content.append(holder);
    panes=mountInsightViews(holder,week,{api,escape,initial:requestedView,onViewChange,renderMonth:panel=>renderMonth(panel,week),
      renderCharts(panel){
        panel.innerHTML='<div class="insight-message" role="status"><span>'+escape(message)+'</span>'+
          (retry?'<button type="button" class="text-button">重新读取</button>':'')+'</div>';
        if(retry)panel.querySelector('button').onclick=()=>load(true);
      }});
    state('');
  }
  function clearPanels(){
    panes?.dispose();panes=undefined;lastSnapshot=undefined;
    content.replaceChildren();
  }
  function renderControls(today) {
    select.replaceChildren();
    for(const w of weeks) {
      const label=w.start.slice(0,4)+' · '+dateRange(w)+(w.start<=today && today<=w.end?'（本周进行中）':!w.available && !w.liveAvailable?'（暂无样本）':'');
      select.add(new Option(label,w.start));
    }
    select.value=selected || '';
    select.disabled=!weeks.length;
  }
  function state(message,retry=false) {
    notice.replaceChildren();
    if(!message) return;
    const row=document.createElement('div'); row.className='insight-message';
    const text=document.createElement('span'); text.textContent=message; row.append(text);
    if(retry) {
      const button=document.createElement('button');button.type='button';button.className='text-button';
      button.textContent='重新读取';button.onclick=()=>load(true);row.append(button);
    }
    notice.append(row);
  }
  function summaryNotes(week){
    const insights=(week.insights || []).map(text=>'<li>'+escape(text)+'</li>').join('');
    const actions=(week.actions || []).map(item=>'<li><strong>'+escape(item.priority)+' · '+escape(item.title)+'</strong> '+escape(item.text)+'</li>').join('');
    return '<details class="ix-summary"><summary>本周结论、复测建议与统计口径</summary>'+
      (insights?'<ul>'+insights+'</ul>':'')+(actions?'<h3>复测建议</h3><ul>'+actions+'</ul>':'')+
      (week.note?'<p>'+escape(week.note)+'</p>':'')+'</details>';
  }
  function footer(week) {
    const href=reportLink(week);
    return '<footer class="insights-evidence"><span>'+escape(sources[week.source] || '监测记录')+
      (week.sampledAt?' · 采样截至 '+escape(week.sampledAt):'')+'</span><div>'+
      (href?'<a class="text-link" target="_blank" rel="noopener" href="'+escape(href)+'">'+(week.reportScope==='scheduledRound'?'打开本轮完整周报':week.reportUrl?'打开本周原报':'打开本周归档')+' ↗</a>':'')+
      '<a class="text-link" href="#monitor">查看采集记录 →</a></div></footer>';
  }
  async function load(refresh=false,resetDetail=false) {
    const token=++serial;
    controller?.abort();
    controller=new AbortController();
    const {signal}=controller;
    refreshButton.disabled=true;
    content.setAttribute('aria-busy','true');
    const today=beijingDay(Date.now());
    try {
      if(refresh || !weeks.length){
        const result=await api('monitor/weekly/insight-weeks',{signal});
        if(token!==serial)return;
        weeks=result.weeks.filter(w=>dayPattern.test(w.start)&&dayPattern.test(w.end)).sort((a,b)=>b.start.localeCompare(a.start));
        if(refresh)cache.clear();
      }
      selected=initialInsightWeek(weeks,selected,today);
      renderControls(today);
      if(!selected) {
        context.textContent='暂无可展示的监测周次';
        emptyWeek('采集完成或归入周报后，可在这里按周查看数据。');return;
      }
      const choice=weeks.find(w=>w.start===selected);
      context.textContent=choice.start+' 至 '+choice.end+' · '+(choice.end>=today?'本周进行中':'已结束的自然周');
      if(!choice.available && !choice.liveAvailable) {
        emptyWeek('该周暂无归档周报或已完成采集。可以切换到其他周次。');return;
      }
      state('');
      if(content.dataset.week!==selected) {
        clearPanels();
        state('正在读取本周图表…');
      }
      const range=insightWindow(weeks,selected);
      const results=await Promise.allSettled(range.map(async w=>{
        if(!w.available)return w;
        if(cache.has(w.start))return cache.get(w.start);
        const result=await api('monitor/weekly?'+new URLSearchParams({week:w.start}),{signal});
        if(!signal.aborted)cache.set(w.start,result);
        return result;
      }));
      if(token!==serial || !host.isConnected)return;
      const reports=results.map((r,i)=>r.status==='fulfilled'?r.value:{...range[i],available:false});
      const current=results[range.findIndex(w=>w.start===selected)];
      if(current?.status!=='fulfilled')throw current?.reason || new Error('无法读取所选周次。');
      const week=current.value;
      if(!week.available && !week.reportUrl && !choice.liveAvailable) {
        emptyWeek('该周暂无归档周报或已完成采集。');return;
      }
      const snapshot=JSON.stringify([reports,choice.liveAvailable]);
      if(snapshot!==lastSnapshot || !panes || (resetDetail && panes.active!=='charts')) {
        panes?.dispose();
        content.innerHTML='<div class="ix-views"></div>'+footer(week);
        content.dataset.week=selected;
        panes=mountInsightViews(content.firstElementChild,week,{
          api,escape,initial:requestedView,liveAvailable:choice.liveAvailable,onViewChange,renderMonth:panel=>renderMonth(panel,week),
          renderCharts(panel,openEvidence) {
            panel.innerHTML=renderInsightOverview(week,reports,{escape})+'<div data-insight-details></div>'+
              renderInsightOrder(week,{escape})+summaryNotes(week);
            mountInsightDetails(panel.querySelector('[data-insight-details]'),week,{escape,openEvidence,liveAvailable:choice.liveAvailable});
            const plot=panel.querySelector('.iv-chart-scroll');
            const point=plot?.querySelector('[data-insight-week][aria-pressed="true"]');
            if(point && plot.scrollWidth>plot.clientWidth){
              plot.scrollLeft+=point.getBoundingClientRect().left-plot.getBoundingClientRect().left-(plot.clientWidth-point.offsetWidth)/2;
            }
          },
        });
        lastSnapshot=snapshot;
      }
      state(results.some(r=>r.status==='rejected')?'部分历史周暂未读出，趋势图已保留缺口。':'',results.some(r=>r.status==='rejected'));
      lastRead=Date.now();
    } catch(error) {
      if(token!==serial || signal.aborted)return;
      if(!weeks.length)context.textContent='监测周次暂时无法读取';
      if(!panes)emptyWeek(error.message || '图表暂时无法读取。',true);
      else state(error.message || '图表暂时无法读取。',true);
    } finally {
      if(token===serial){refreshButton.disabled=false;content.removeAttribute('aria-busy');}
    }
  }
  async function switchWeek(value,fromTrend=false) {
    if(value===selected || !weeks.some(w=>w.start===value))return;
    selected=value;
    selectedMonth=null;
    history.pushState(null,'',hashFor(value,requestedView));
    await load();
    if(fromTrend && value===selected && host.isConnected && document.activeElement===document.body) {
      content.querySelector('[data-insight-week][aria-pressed="true"]')?.focus({preventScroll:true});
    }
  }
  select.onchange=()=>switchWeek(select.value);
  function refreshActive(manual=false){
    if(panes?.active==='monthly') {
      lastRead=Date.now();
      return panes.refreshMonth();
    }
    return load(true,manual);
  }
  refreshButton.onclick=()=>refreshActive(true);
  host.addEventListener('click',event=>{
    const day=event.target.closest('[data-insight-week]');
    if(day){event.preventDefault();void switchWeek(day.dataset.insightWeek,true);}
  });
  function refreshVisible(){
    if(!document.hidden && !refreshButton.disabled && Date.now()-lastRead>=300000)void refreshActive();
  }
  document.addEventListener('visibilitychange',refreshVisible);
  window.addEventListener('focus',refreshVisible);
  const timer=window.setInterval(refreshVisible,300000);
  void load();
  return {dispose(){++serial;controller?.abort();window.clearInterval(timer);panes?.dispose();document.removeEventListener('visibilitychange',refreshVisible);window.removeEventListener('focus',refreshVisible);}};
}
