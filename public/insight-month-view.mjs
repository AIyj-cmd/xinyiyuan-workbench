import {renderInsightMonthly} from './insight-monthly.mjs';

export function mountInsightMonth(panel,{api,escape,select,initial,onMonthChange}) {
  let selected=initial, controller, displayedMonth, rendered;
  async function load(reloadMonths=false) {
    controller?.abort();
    controller=new AbortController();
    const {signal}=controller;
    panel.setAttribute('aria-busy','true');
    if(!rendered || displayedMonth!==selected) {
      rendered=undefined;
      panel.innerHTML='<p class="insight-message" role="status">正在读取月报…</p>';
    }
    try {
      if(reloadMonths) {
        const {months}=await api('monitor/monthly/months',{signal});
        if(signal.aborted)return;
        selected=months.includes(selected)?selected:months[0];
        select.replaceChildren(...months.map(month=>new Option(month.slice(0,4)+' 年 '+Number(month.slice(5))+' 月',month)));
        select.disabled=!selected;
        onMonthChange(selected,false);
        if(!selected){
          displayedMonth=rendered=undefined;
          panel.innerHTML='<p class="insight-message" role="status">暂无已归档月报。</p>';
          return;
        }
        select.value=selected;
      }
      const data=await api('monitor/monthly?'+new URLSearchParams({month:selected}),{signal});
      if(signal.aborted)return;
      const next=renderInsightMonthly(data,{escape});
      // Periodic refresh must preserve a reader's position inside an unchanged archive.
      if(next!==rendered)panel.innerHTML=next;
      rendered=next;
      displayedMonth=selected;
    } catch(error) {
      if(signal.aborted)return;
      rendered=undefined;
      displayedMonth=undefined;
      panel.innerHTML='<div class="insight-message" role="status"><span>'+escape(error.message || '月报暂时无法读取。')+'</span><button type="button" class="text-button">重新读取</button></div>';
      panel.querySelector('button').onclick=()=>load(true);
    } finally {
      if(!signal.aborted)panel.removeAttribute('aria-busy');
    }
  }
  function choose(){
    selected=select.value;
    onMonthChange(selected,true);
    void load();
  }
  select.disabled=true;
  select.addEventListener('change',choose);
  void load(true);
  return {refresh:()=>load(true),dispose(){
    controller.abort();
    select.removeEventListener('change',choose);
  }};
}
