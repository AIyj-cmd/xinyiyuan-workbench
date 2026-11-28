import { logModules,logResults,logSources } from './log-schema.mjs';

const dayFormat=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
const timeFormat=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const timeLabel=at=>dayFormat.format(at)+' '+timeFormat.format(at);
const options=obj=>Object.entries(obj).map(([value,label])=>'<option value="'+value+'">'+label+'</option>').join('');

export function mountLogs(host,{api,escape,showDialog,defaultResult}) {
  host.innerHTML=`<div class="view-head"><div><h1>日志中心</h1></div><div class="actions"><button type="button" class="btn secondary" data-refresh>刷新</button></div></div>
    <section class="panel log-panel"><form class="log-filters" data-filters><label>搜索日志<input name="q" type="search" placeholder="操作、渠道或编号" maxlength="160"></label>
      <label>来源<select name="source"><option value="">全部来源</option>${options(logSources)}</select></label>
      <label>所属模块<select name="module"><option value="">全部模块</option>${options(logModules)}</select></label>
      <label>结果<select name="result"><option value="">全部结果</option>${options(logResults)}</select></label>
      <label>开始日期<input name="from" type="date"></label><label>结束日期<input name="to" type="date"></label>
      <button type="button" class="text-button" data-clear>清除筛选</button></form>
      <div class="log-heading"><div><h2 id="log-table-title">任务结果</h2><span data-total></span></div><div data-related></div></div>
      <p role="status" class="log-note" data-message>正在读取任务结果…</p>
      <div class="log-table-wrap" role="region" aria-labelledby="log-table-title" tabindex="0"><table class="log-table"><thead><tr>
        <th scope="col">时间（北京时间）</th><th scope="col">来源</th><th scope="col">模块</th><th scope="col">操作</th><th scope="col">结果</th><th scope="col"><span class="sr-only">操作详情</span></th>
      </tr></thead><tbody></tbody></table></div>
      <div class="log-pages"><button type="button" class="btn secondary" data-step="-1" disabled>上一页</button><span data-page></span>
        <button type="button" class="btn secondary" data-step="1" disabled>下一页</button></div></section>`;
  const form=host.querySelector('[data-filters]'), tbody=host.querySelector('tbody'), msg=host.querySelector('[data-message]');
  if(Object.hasOwn(logResults,defaultResult))form.elements.result.value=defaultResult;
  let page=1,anchor=null,scope=null,data,seq=0,timer,signature='';
  function filter() {clearTimeout(timer);page=1;anchor=null;void refresh();}
  function group(type,value) {
    form.reset();scope={type,value};filter();
  }
  function details(id){
    const row=data?.rows.find(r=>r.id===id);if(!row)return;
    const box=showDialog('操作详情','',`<div class="modal-info log-details"><h3>${escape(row.action)}</h3><dl>
      <dt>时间</dt><dd>${timeLabel(row.at)}（北京时间）</dd><dt>来源</dt><dd>${logSources[row.source]}${row.historical?' · 历史记录':''}</dd>
      <dt>模块</dt><dd>${logModules[row.module]}</dd><dt>结果</dt><dd>${logResults[row.result]}</dd>
      ${row.detail?'<dt>说明</dt><dd>'+escape(row.detail)+'</dd>':''}
      ${row.ref?'<dt>对象编号</dt><dd>'+escape(row.ref)+'</dd>':''}
      ${row.trace?'<dt>操作编号</dt><dd>'+escape(row.trace)+'</dd>':''}</dl><div class="actions">
      ${row.trace?'<button type="button" class="btn secondary" data-trace>同一次操作</button>':''}
      ${row.ref?'<button type="button" class="btn secondary" data-ref>关联工作记录</button>':''}</div></div>`);
    for(const key of ['trace','ref'])box.querySelector('[data-'+key+']')?.addEventListener('click',()=>{
      box.closest('dialog').close();group(key,row[key]);
    });
  }
  async function refresh(){
    if(!host.isConnected)return;
    const version=++seq, params=new URLSearchParams(new FormData(form));
    if(form.elements.from.value && form.elements.to.value && form.elements.from.value>form.elements.to.value){msg.textContent='开始日期应早于或等于结束日期。';return;}
    params.set('page',page);
    if(anchor!==null&&page>1)params.set('anchor',anchor);
    if(scope)params.set(scope.type,scope.value);
    try {
      const next=await api('logs?'+params);
      if(!host.isConnected||seq!==version)return;
      data=next;page=next.page;anchor=next.anchor;
      host.querySelector('[data-total]').textContent=next.total+' 条';
      host.querySelector('[data-page]').textContent=next.page+' / '+next.pages;
      host.querySelector('[data-step="-1"]').disabled=page===1;
      host.querySelector('[data-step="1"]').disabled=page>=next.pages;
      const related=host.querySelector('[data-related]');
      if(scope&&!related.firstChild)related.innerHTML='<button type="button" class="text-button" data-ungroup>退出关联筛选</button>';
      else if(!scope&&related.firstChild)related.replaceChildren();
      msg.textContent=next.pending?'后台有 '+next.pending+' 条任务结果等待写入。':next.total?'':'没有符合条件的任务结果。';
      const sig=JSON.stringify(next.rows.map(r=>r.id));
      if(signature===sig)return;
      signature=sig;
      const focus=tbody.contains(document.activeElement)?document.activeElement.dataset.logId:null;
      tbody.innerHTML=next.rows.map(r=>`<tr><td><time datetime="${new Date(r.at).toISOString()}">${timeFormat.format(r.at)}<small>${dayFormat.format(r.at)}</small></time></td>
        <td>${logSources[r.source]}</td><td>${logModules[r.module]}</td><td><strong>${escape(r.action)}</strong>${r.detail?'<small>'+escape(r.detail)+'</small>':''}</td>
        <td><span class="log-result" data-result="${r.result}">${logResults[r.result]}</span></td>
        <td><button type="button" class="text-button" data-log-id="${r.id}" aria-haspopup="dialog">详情</button></td></tr>`).join('');
      if(focus)tbody.querySelector('[data-log-id="'+focus+'"]')?.focus({preventScroll:true});
    } catch(error){if(host.isConnected&&version===seq)msg.textContent=error.message;}
  }
  form.onsubmit=e=>{e.preventDefault();filter();};
  form.elements.q.oninput=()=>{clearTimeout(timer);seq++;timer=setTimeout(filter,220);};
  form.onchange=e=>{if(e.target!==form.elements.q)filter();};
  host.onclick=e=>{
    const b=e.target.closest('button');if(!b)return;
    if(b.dataset.logId)details(Number(b.dataset.logId));
    else if(b.dataset.step){page+=Number(b.dataset.step);void refresh();}
    else if(b.hasAttribute('data-clear')){form.reset();scope=null;filter();}
    else if(b.hasAttribute('data-ungroup')){scope=null;filter();}
    else if(b.hasAttribute('data-refresh')){page=1;anchor=null;void refresh();}
  };
  void refresh();return {refresh};
}
