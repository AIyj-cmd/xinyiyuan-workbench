import { beijingDay, publicationLabels } from './publication.mjs';

const categories = ['仓点','服务范围','时效','产能','其他'];

export function showBrandFacts({api, escape, showDialog}) {
  const layout=showDialog('品牌事实台账','',
    '<section class="fact-workspace" data-fact-workspace><p role="status">正在读取事实…</p></section>','brand-facts-dialog');
  const host=layout.querySelector('[data-fact-workspace]');
  const dialog=host.closest('dialog');
  let generation=0;
  let catalog=[];
  let detail;
  let filter='';
  let editing;
  let factId;

  const live=ticket=>host.isConnected && dialog.open && ticket===generation;
  const cmd=(name,label,primary=false)=>'<button type="button" class="btn '+(primary?'primary':'secondary')+'" data-fact-action="'+name+'">'+label+'</button>';
  const status=message=>'<p role="status" class="fact-status">'+escape(message)+'</p>';

  function listRows() {
    const needle=filter.trim().toLocaleLowerCase();
    const filtered=catalog.filter(item=>[item.name,item.category,item.statement,item.conditions].join('\n').toLocaleLowerCase().includes(needle));
    const list=host.querySelector('[data-fact-list]');
    if (!filtered.length) {
      list.innerHTML=status(catalog.length?'没有匹配这次搜索的事实。':'尚未登记事实。可先添加一项已经核实的品牌说法。');
      return;
    }
    list.innerHTML=filtered.map(item=>`<button type="button" class="fact-card" data-fact-open="${escape(item.id)}">
      <span class="fact-card-title">${escape(item.name)}</span><span class="fact-card-meta">${escape(item.category)} · 核实于 ${escape(item.verifiedOn)}</span>
      <span class="fact-card-statement">${escape(item.statement)}</span></button>`).join('');
  }

  async function showList() {
    const ticket=++generation;
    host.innerHTML=status('正在读取事实…');
    try {
      const result=await api('brand-facts');
      if (!live(ticket)) return;
      catalog=result.facts;
      host.innerHTML=`<div class="fact-toolbar"><label class="field">查找事实<input type="search" data-fact-search value="${escape(filter)}" placeholder="名称、说法或适用条件"></label>
        ${cmd('new','新增事实',true)}</div><div data-fact-list aria-live="polite"></div>`;
      listRows();
    } catch(error) {
      if (live(ticket)) host.innerHTML=status(error.message)+cmd('list','重新读取');
    }
  }

  function results(title,rows,kind) {
    const links=rows.map(row=>{
      const href=kind==='drafts'?'#drafts/'+encodeURIComponent(row.id):'#queue?job='+encodeURIComponent(row.id);
      const m=row.match;
      return `<li><a class="text-link" href="${href}" data-fact-leave>${escape(row.title)}</a>
        ${row.platformName?`<small>${escape(row.platformName)} · ${escape(publicationLabels[row.state] || row.state)}</small>`:''}
        <p>${escape(m.field)} · ${escape(m.before)}<mark>${escape(m.phrase)}</mark>${escape(m.after)}</p></li>`;
    }).join('');
    return `<details class="fact-results" ${rows.length?'open':''}><summary>${title}（${rows.length}）</summary>
      ${rows.length?'<ul>'+links+'</ul>':status('没有找到匹配记录。')}</details>`;
  }

  function renderDetail() {
    const current=detail.fact;
    const selected=detail.versions.find(v=>v.version===detail.selectedVersion);
    const options=detail.versions.map(v=>`<option value="${v.version}" ${v.version===selected.version?'selected':''}>
      第 ${v.version} 版${v.version===current.version?'（当前）':''} · ${escape(v.verifiedOn)}</option>`).join('');
    const matches=detail.matches;
    host.innerHTML=`<div class="fact-top-actions">${cmd('list','返回台账')}${cmd('edit','编辑当前事实')}</div>
      <h3 class="fact-heading" tabindex="-1">${escape(current.name)}</h3>
      <label class="field fact-version">查看版本并反查用稿<select data-fact-version>${options}</select></label>
      ${selected.version!==current.version?'<p class="fact-current">当前说法（第 '+current.version+' 版） · '+escape(current.statement)+'</p>':''}
      <dl class="fact-values">
        <dt>事实名称</dt><dd>${escape(selected.name)}</dd><dt>分类</dt><dd>${escape(selected.category)}</dd>
        <dt>标准说法</dt><dd class="fact-statement">${escape(selected.statement)}</dd>
        <dt>适用条件</dt><dd>${escape(selected.conditions || '未填写')}</dd>
        <dt>证据来源</dt><dd>${escape(selected.evidence)}</dd><dt>核实日期</dt><dd>${escape(selected.verifiedOn)}</dd>
        ${selected.phrases.length?'<dt>匹配短语</dt><dd>'+selected.phrases.map(escape).join('、')+'</dd>':''}
      </dl><h4>引用排查</h4><p class="fact-status">在标题、摘要和正文中逐字查找所选版本的标准说法及匹配短语。</p>
      ${results('当前库稿',matches.drafts,'drafts')}${results('已发布快照',matches.published,'published')}${results('其他队列快照',matches.queue,'queue')}`;
    host.querySelector('.fact-heading').focus({preventScroll:true});
  }

  async function openFact(id,version) {
    const ticket=++generation;
    host.innerHTML=status('正在读取版本和用稿记录…');
    try {
      const result=await api('brand-facts/'+encodeURIComponent(id)+(version?'?version='+encodeURIComponent(version):''));
      if (!live(ticket)) return;
      detail=result;
      renderDetail();
    } catch(error) {
      if (live(ticket)) host.innerHTML=status(error.message)+cmd('list','返回台账');
    }
  }

  function editor(item) {
    generation++;
    editing=item;
    factId=item?.id || crypto.randomUUID();
    const v=(key)=>escape(item?.[key] ?? '');
    const opts=categories.map(s=>`<option${s===item?.category?' selected':''}>${s}</option>`).join('');
    host.innerHTML=`<form data-fact-form><h3 class="fact-heading">${item?'编辑当前事实':'新增事实'}</h3>
      <div class="fact-grid">
        <label class="field">事实名称<input name="name" required maxlength="120" value="${v('name')}"></label>
        <label class="field">分类<select name="category">${opts}</select></label>
      </div>
      <label class="field">标准说法<textarea name="statement" required maxlength="1000" rows="3">${v('statement')}</textarea></label>
      <label class="field">适用条件（选填）<textarea name="conditions" maxlength="1000" rows="2">${v('conditions')}</textarea></label>
      <label class="field">证据来源<textarea name="evidence" required maxlength="2000" rows="2" placeholder="资料名称、章节或已核实的来源地址">${v('evidence')}</textarea></label>
      <label class="field">核实日期<input type="date" name="verifiedOn" required value="${escape(item?.verifiedOn || beijingDay(Date.now()))}"></label>
      <label class="field">匹配短语（选填）<textarea name="phrases" rows="2" aria-describedby="fact-phrase-help">${escape((item?.phrases || []).join('\n'))}</textarea></label>
      <p id="fact-phrase-help" class="fact-status">稿件中出现过的简写或别称，每行一条，最多 10 条。</p>
      <p class="fact-error" role="alert"></p><div class="fact-footer">${cmd('cancel','取消')}<button class="btn primary" type="submit">保存事实</button></div></form>`;
    host.querySelector('[name=name]').focus();
  }

  host.addEventListener('click',event=>{
    const elem=event.target.closest('button,a');
    if (!elem) return;
    if (elem.hasAttribute('data-fact-leave')) { dialog.close(); return; }
    if (elem.dataset.factOpen) { void openFact(elem.dataset.factOpen); return; }
    switch (elem.dataset.factAction) {
      case 'list': void showList(); break;
      case 'edit': editor(detail.fact); break;
      case 'new': editor(null); break;
      case 'cancel': if(editing) void openFact(editing.id); else void showList(); break;
    }
  });
  host.addEventListener('input',event=>{
    if (event.target.hasAttribute('data-fact-search')) { filter=event.target.value; listRows(); }
  });
  host.addEventListener('change',event=>{
    if (event.target.hasAttribute('data-fact-version')) void openFact(detail.fact.id,event.target.value);
  });
  host.addEventListener('submit',async event=>{
    if (!event.target.hasAttribute('data-fact-form')) return;
    event.preventDefault();
    const form=event.target;
    const submit=form.querySelector('[type=submit]');
    if (submit.disabled) return;
    const data=Object.fromEntries(new FormData(form));
    if (editing) data.version=editing.version;
    else data.id=factId;
    data.phrases=data.phrases.split('\n').map(s=>s.trim()).filter(Boolean);
    const ticket=++generation;
    submit.disabled=true;
    form.querySelector('[data-fact-action="cancel"]').disabled=true;
    form.querySelector('.fact-error').textContent='';
    try {
      const view=await api('brand-facts'+(editing?'/'+encodeURIComponent(editing.id):''),{method:editing?'PUT':'POST',data});
      if (live(ticket)) await openFact(view.id);
    } catch(error) {
      if (live(ticket)) {
        form.querySelector('.fact-error').textContent=error.message;
        form.querySelector('[data-fact-action="cancel"]').disabled=false;
        submit.disabled=false;
      }
    }
  });
  void showList();
}
