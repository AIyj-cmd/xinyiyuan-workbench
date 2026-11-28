import {mountEvidenceStats} from './insight-evidence-stats.mjs';
import {mountInsightAnswers} from './insight-answers.mjs';
import {mountInsightLive} from './insight-live.mjs';

const titles={charts:'概览图表',archive:'周报明细',answers:'平台原答',live:'工作台实采',monthly:'月报'};

export function mountInsightViews(host,week,{initial,api,escape,liveAvailable,renderCharts,renderMonth,onViewChange}){
  const keys=[...(week.available || (!week.reportUrl && !liveAvailable)?['charts']:[]),...(week.reportUrl?['archive','answers']:[]),...(liveAvailable?['live']:[]),'monthly'];
  const instances=new Map(),requests=new Map();
  const version=new AbortController();
  let active='';
  host.innerHTML='<div class="ix-tabs" role="tablist" aria-label="监测看板视图">'+keys.map(key=>
    '<button type="button" id="ix-tab-'+key+'" role="tab" data-ix-tab="'+key+'">'+titles[key]+'</button>').join('')+'</div>'+
    keys.map(key=>'<section role="tabpanel" aria-labelledby="ix-tab-'+key+'" class="ix-pane" data-ix-panel="'+key+'" hidden></section>').join('');
  const buttons=[...host.querySelectorAll('[data-ix-tab]')];
  const panels=new Map([...host.querySelectorAll('[data-ix-panel]')].map(p=>[p.dataset.ixPanel,p]));
  const scopedApi=(path,opts)=>api(path,{signal:version.signal,...opts});
  async function ensure(key){
    if(instances.has(key))return instances.get(key);
    if(requests.has(key))return requests.get(key);
    const panel=panels.get(key);
    const task=(async()=>{
      try{
        let component;
        if(key==='charts') renderCharts(panel,showEvidence);
        else if(key==='monthly')component=renderMonth(panel);
        else if(key==='archive'){
          panel.innerHTML='<p role="status">正在读取本周原报明细…</p>';
          const data=await scopedApi('monitor/weekly/evidence?'+new URLSearchParams({week:week.start}));
          if(!panel.isConnected || version.signal.aborted)return;
          if(data.available)component=mountEvidenceStats(panel,data,{escape});
          else panel.innerHTML='<p role="status">本周没有留存可读取的原始周报。</p>';
        }else if(key==='answers'){
          component=mountInsightAnswers(panel,week,{api:scopedApi,escape});
          const directory=panel.querySelector('details');
          if(directory)directory.open=true;
        }else if(key==='live')component=mountInsightLive(panel,week,{api:scopedApi,escape});
        instances.set(key,component);
        return component;
      }catch(error){
        if(version.signal.aborted||!panel.isConnected)return;
        panel.innerHTML='<p role="status">'+escape(error.message || '明细读取失败。')+'</p><button type="button" class="btn secondary">重新读取</button>';
        panel.querySelector('button').onclick=()=>ensure(key);
      }
    })();
    requests.set(key,task);
    try{return await task;}finally{requests.delete(key);}
  }
  async function select(key,{focus=false,record=false}={}){
    if(!keys.includes(key))key=keys[0];
    if(!key)return;
    active=key;
    for(const button of buttons){
      const id=button.dataset.ixTab;
      const on=id===key;
      button.setAttribute('aria-selected',String(on));
      button.tabIndex=on?0:-1;
      panels.get(id).hidden=!on;
      if(on&&focus)button.focus();
    }
    onViewChange(key,record);
    return ensure(key);
  }
  async function showEvidence(key,platform,question){
    if(!keys.includes(key))return;
    const module=await select(key,{focus:true,record:true});
    if(active===key&&!version.signal.aborted)await module?.openQuestion?.(platform,question);
  }
  for(const [i,button] of buttons.entries()){
    button.onclick=()=>void select(button.dataset.ixTab,{record:true});
    button.onkeydown=event=>{
      const next={ArrowLeft:(i+buttons.length-1)%buttons.length,ArrowRight:(i+1)%buttons.length,Home:0,End:buttons.length-1}[event.key];
      if(next===undefined)return;
      event.preventDefault();
      void select(keys[next],{record:true,focus:true});
    };
  }
  void select(initial);
  return {get active(){return active;},refreshMonth(){return instances.get('monthly')?.refresh();},dispose(){version.abort();for(const instance of instances.values())instance?.dispose?.();}};
}
