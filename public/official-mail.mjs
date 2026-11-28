import { icon } from './icons.mjs';

const kinds={inquiry:'客户询盘',service:'售后问题',partner:'商务合作',notice:'通知',other:'其他来信'};
const states={pending:'待跟进',done:'已处理',info:'仅留存'};
const date=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const stamp=t=>t?date.format(new Date(t)):'';
const link='<a class="btn secondary" href="https://qiye.aliyun.com/alimail/" target="_blank" rel="noopener noreferrer">'+icon('external')+'打开阿里邮箱</a>';

export function mountMail(host,{api,escape,showDialog,modalButtons,notify}) {
  host.innerHTML=`<div class="view-head"><div><h1>官网邮件</h1><p data-account>新亦源 · 阿里企业邮箱</p></div>
    <div class="actions" data-toolbar>${link}</div></div><p class="mail-feedback" role="status" data-feedback>正在读取邮箱…</p><div data-inbox></div>`;
  const inbox=host.querySelector('[data-inbox]'), feedback=host.querySelector('[data-feedback]');
  let data, identity, active=0, selected, page=1, seq=0, choice=0, searchTimer, listKey='', toolbarKey='';
  const filters={q:'',state:'',category:''}, buffers=new Map();
  const activeDrafts=new Set();

  function connectionFields(cfg) {
    return `<label class="field">官网收件邮箱<input name="address" type="email" required autocomplete="username" placeholder="邮箱名@56xyy.com" value="${escape(cfg?.address || '')}"></label>
      <label class="field">三方客户端安全密码<input name="secret" type="password" ${cfg?.connected?'':'required'} autocomplete="off" placeholder="${cfg?.connected?'同一邮箱留空沿用已保存的密码':'填写阿里邮箱生成的客户端密码'}" aria-describedby="mail-password-help"></label>
      <p id="mail-password-help" class="modal-copy">可在阿里邮箱的「设置 → 账户与安全」生成。 <a href="https://help.aliyun.com/zh/document_detail/36576.html" target="_blank" rel="noopener noreferrer">设置说明 ${icon('external')}</a></p>
      <details class="mail-scope" ${cfg?.rule?'open':''}><summary>收件范围${cfg?.rule?' · 按关键词':''}</summary>
        <label class="field">发件人或主题包含<input name="rule" maxlength="160" value="${escape(cfg?.rule || '')}" placeholder="留空整理整个收件箱"></label></details>
      <label class="mail-auto"><input name="automatic" type="checkbox" ${cfg?.automatic===false?'':'checked'}>每 15 分钟自动收取并整理新邮件</label>`;
  }
  function bindForm(form,close) {
    const status=form.querySelector('[data-form-status]');
    form.onsubmit=async e=>{
      e.preventDefault();e.stopPropagation();
      const button=form.querySelector('[type=submit]');button.disabled=true;status.textContent='正在连接阿里邮箱…';
      try {
        await api('mail/account',{method:'PUT',data:{address:form.elements.address.value,secret:form.elements.secret.value,
          rule:form.elements.rule.value,automatic:form.elements.automatic.checked}});
        form.elements.secret.value='';close?.();notify('官网邮箱已连接');await refresh();
      } catch(error){status.textContent=error.message;}
      finally{button.disabled=false;}
    };
  }
  function settings() {
    const panel=showDialog('邮箱设置','',`<form class="modal-form">${connectionFields(data)}<p class="modal-copy" data-form-status role="status"></p>
      <p class="modal-copy"><button class="text-button" type="button" data-disconnect>断开邮箱连接</button></p>${modalButtons('保存设置')}</form>`);
    const form=panel.querySelector('form'), close=()=>panel.closest('dialog')?.close();
    bindForm(form,close);
    form.querySelector('[data-disconnect]').onclick=async e=>{
      e.currentTarget.disabled=true;
      try {await api('mail/account',{method:'DELETE'});close();await refresh();notify('已断开邮箱连接');}
      catch(error){form.querySelector('[data-form-status]').textContent=error.message;form.querySelector('[data-disconnect]').disabled=false;}
    };
  }
  function drawShell(connected) {
    active=0;selected=null;choice++;listKey='';toolbarKey='';buffers.clear();
    if (!connected) {
      inbox.innerHTML=`<section class="panel mail-connect"><div class="mail-connect-title"><span class="mail-mark">${icon('mail')}</span>
        <div><h2>连接官网收件邮箱</h2><p>Agent 帮你整理客户询盘、售后与合作来信。</p></div></div>
        <form class="modal-form">${connectionFields()}<p class="modal-copy mail-form-status" data-form-status role="status"></p>
          <div class="mail-connect-actions"><button class="btn primary" type="submit">连接并整理邮件 ${icon('arrow')}</button></div></form></section>`;
      bindForm(inbox.querySelector('form'));return;
    }
    inbox.innerHTML=`<div class="mail-grid"><section class="panel mail-list"><div class="mail-section-head"><h2>收件箱</h2><span data-count></span></div>
      <div class="mail-filters"><label class="mail-search">${icon('search')}<input type="search" aria-label="搜索邮件" placeholder="搜索主题、发件人或正文"></label>
        <div><select aria-label="跟进状态" data-state-filter><option value="">全部状态</option>${options(states)}</select>
          <select aria-label="邮件分类" data-kind-filter><option value="">全部分类</option>${options(kinds)}</select></div></div>
      <div data-rows></div><div class="mail-pager" data-pages></div></section>
      <section class="panel mail-detail" aria-label="邮件详情" data-detail></section></div>`;
    const search=inbox.querySelector('input[type=search]');search.value=filters.q;
    search.oninput=()=>{clearTimeout(searchTimer);filters.q=search.value;page=1;seq++;searchTimer=setTimeout(refresh,220);};
    for(const [selector,key] of [['[data-state-filter]','state'],['[data-kind-filter]','category']]) {
      const el=inbox.querySelector(selector);el.value=filters[key];
      el.onchange=()=>{filters[key]=el.value;page=1;void refresh();};
    }
  }
  function options(obj) {return Object.entries(obj).map(([v,label])=>'<option value="'+v+'">'+label+'</option>').join('');}
  function drawList() {
    inbox.querySelector('[data-count]').textContent=data.counts.allCount+' 封 · 待跟进 '+data.counts.pending;
    const rows=inbox.querySelector('[data-rows]');
    rows.innerHTML=data.letters.map(m=>`<button type="button" data-letter="${m.id}" aria-pressed="${m.id===active}" class="mail-row">
      <span><span class="mail-kind">${kinds[m.category]}</span><small>${escape(stamp(m.received))}</small></span>
      <strong>${escape(m.subject)}</strong><span><span class="mail-sender">${escape(m.sender || '未知发件人')}</span><small>${states[m.state]}</small></span></button>`).join('')
      || '<p class="mail-blank">'+(filters.q||filters.state||filters.category?'没有符合条件的邮件。':data.busy?'Agent 正在收取邮件…':'暂无已收取的邮件。')+'</p>';
    const pages=Math.max(1,Math.ceil(data.total/data.pageSize));
    inbox.querySelector('[data-pages]').innerHTML=(pages>1?`<button type="button" class="text-button" data-page="-1" ${page<=1?'disabled':''}>上一页</button>
      <span>${page} / ${pages}</span><button type="button" class="text-button" data-page="1" ${page>=pages?'disabled':''}>下一页</button>`:'')
      +(data.hasOlder?`<button type="button" class="text-button" data-older ${data.busy?'disabled':''}>收取更早邮件</button>`:'');
  }
  function detail(m) {
    selected=m;
    const el=inbox.querySelector('[data-detail]');
    el.innerHTML=`<div class="mail-meta"><span class="mail-kind">${kinds[m.category]}</span><label>跟进状态
      <select data-status>${options(states)}</select></label></div>
      <h2>${escape(m.subject)}</h2><p class="mail-envelope">${escape(m.sender || '未知发件人')} · ${escape(stamp(m.received) || '时间未提供')}</p>
      <div class="mail-digest"><h3>Agent 摘要</h3><p>${escape(m.summary)}</p><p class="mail-next">${escape(m.action)}</p></div>
      <details class="mail-original"><summary>查看邮件正文${m.clipped?'（节选）':''}</summary><p>${escape(m.body || '邮件无可显示的文字，可在网页版查看原件。')}</p></details>
      <section class="mail-reply"><div class="mail-section-head"><h3>回复草稿</h3>
        ${!m.draft && data.modelReady?'<button type="button" class="text-button" data-compose>让 Agent 拟回复</button>':''}</div>
        ${!data.modelReady&&!m.draft?'<p class="mail-note">启用 Agent 拟稿可在<a href="#platforms?settings=api">通用 API 设置</a>填写密钥。</p>':''}
        ${data.modelReady&&!m.draft?'<p class="mail-note">拟稿时会将这封邮件的主题和正文交给工作台已配置的文本模型。</p>':''}
        <label class="sr-only" for="mail-reply-text">回复草稿正文</label><textarea id="mail-reply-text" maxlength="12000" rows="4" placeholder="在这里写回复草稿"></textarea>
        <div class="actions"><button type="button" class="btn secondary" data-save>保存草稿</button>
          <button type="button" class="text-button" data-copy>复制回复</button></div><p class="mail-note" role="status" data-reply-status></p></section>`;
    const select=el.querySelector('[data-status]');select.value=m.state;
    select.onchange=async()=>{
      select.disabled=true;
      try {const next=await api('mail/letters/'+m.id,{method:'PATCH',data:{state:select.value}});
        if(selected?.id===m.id)selected.state=next.state;await refresh();}
      catch(error){select.value=m.state;notify(error.message);}finally{select.disabled=false;}
    };
    const box=el.querySelector('textarea'), save=el.querySelector('[data-save]'), copy=el.querySelector('[data-copy]');
    const note=el.querySelector('[data-reply-status]'), compose=el.querySelector('[data-compose]');
    box.value=buffers.get(m.id)??m.draft;
    const changed=()=>{save.disabled=box.value===m.draft;copy.disabled=!box.value.trim();};
    box.oninput=()=>{buffers.set(m.id,box.value);changed();};changed();
    save.onclick=async()=>{
      const value=box.value;save.disabled=true;
      try {const next=await api('mail/letters/'+m.id,{method:'PATCH',data:{draft:value}});
        if(box.isConnected){m.draft=next.draft;if(box.value===value)buffers.delete(m.id);note.textContent='草稿已保存';}}
      catch(error){note.textContent=error.message;}finally{changed();}
    };
    copy.onclick=async()=>{try{await navigator.clipboard.writeText(box.value);note.textContent='回复已复制';}
      catch{box.focus();box.select();note.textContent='已选中草稿，可直接复制。';}};
    if(compose) {
      compose.disabled=activeDrafts.has(m.id);
      if(compose.disabled)note.textContent='Agent 正在拟稿…';
      compose.onclick=async()=>{
        activeDrafts.add(m.id);compose.disabled=true;note.textContent='Agent 正在拟稿…';
        try {const next=await api('mail/letters/'+m.id+'/draft',{method:'POST',data:{}});
          if(host.isConnected && active===m.id)detail(next);}
        catch(error){if(host.isConnected&&active===m.id)notify(error.message);}
        finally{activeDrafts.delete(m.id);if(active===m.id){const retry=inbox.querySelector('[data-compose]');if(retry)retry.disabled=false;
          if(note.isConnected)note.textContent='';}}
      };
    }
  }
  async function choose(id) {
    const version=++choice;active=id;selected=null;
    const el=inbox.querySelector('[data-detail]');if(!el)return;
    for(const row of inbox.querySelectorAll('[data-letter]'))row.setAttribute('aria-pressed',String(Number(row.dataset.letter)===id));
    el.innerHTML='<p class="mail-blank" role="status">'+(id?'正在读取邮件…':'选择一封邮件查看详情。')+'</p>';
    if(!id)return;
    try{const m=await api('mail/letters/'+id);if(host.isConnected&&choice===version)detail(m);}
    catch(error){if(host.isConnected&&choice===version){el.textContent=error.message;active=0;}}
  }
  async function refresh() {
    if(!host.isConnected)return;
    const version=++seq;
    try {
      const next=await api('mail?'+new URLSearchParams({...filters,page}));
      if(!host.isConnected || version!==seq)return;
      data=next;
      const key=next.connected?JSON.stringify([next.address,next.rule]):'disconnected';
      if(identity!==key){identity=key;drawShell(next.connected);}
      const toolbar=JSON.stringify([next.connected,next.busy]);
      if(toolbarKey!==toolbar) {
        host.querySelector('[data-toolbar]').innerHTML=link+(next.connected?`<button type="button" class="btn secondary" data-settings>邮箱设置</button>
          <button type="button" class="btn primary" data-sync ${next.busy?'disabled':''}>${next.busy?'Agent 整理中…':'立即收取并整理'}</button>`:'');
        toolbarKey=toolbar;
      }
      host.querySelector('[data-account]').textContent=next.connected?next.address+(next.automatic?' · 每 15 分钟自动整理':' · 手动收取'):'新亦源 · 阿里企业邮箱';
      feedback.textContent=next.error || (next.busy?'正在收取并整理来信…':next.lastSync?'上次整理 '+stamp(next.lastSync):'');
      if(!next.connected)return;
      page=next.page;
      const list=JSON.stringify([next.letters,next.counts,next.total,next.page,next.busy,next.hasOlder]);
      if(listKey!==list){listKey=list;drawList();}
      if(!next.letters.some(m=>m.id===active)){
        const first=next.letters[0]?.id||0;
        if(first!==active || !inbox.querySelector('[data-detail]').firstChild)void choose(first);
      }
    } catch(error){if(version===seq && host.isConnected)feedback.textContent=error.message;}
  }
  host.onclick=async e=>{
    const button=e.target.closest('button');
    if(!button)return;
    if(button.hasAttribute('data-settings'))return settings();
    if(button.dataset.letter)return choose(Number(button.dataset.letter));
    if(button.dataset.page){page+=Number(button.dataset.page);return refresh();}
    if(button.hasAttribute('data-sync')||button.hasAttribute('data-older')){
      button.disabled=true;
      try{await api('mail/sync',{method:'POST',data:{older:button.hasAttribute('data-older')}});await refresh();}
      catch(error){feedback.textContent=error.message;}finally{if(!data?.busy)button.disabled=false;}
    }
  };
  void refresh();
  return {refresh};
}
