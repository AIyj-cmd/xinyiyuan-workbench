export function scheduleForm(title, stamp, action, unit) {
  if (location.origin !== 'https://mp.toutiao.com' || location.pathname !== '/profile_v4/graphic/publish' ||
      document.querySelector('.publish-editor-title textarea')?.value !== title) return false;
  const visible=e=>e?.checkVisibility() && e.getBoundingClientRect().width>0;
  const enabled=e=>visible(e) && !e.disabled && e.getAttribute('aria-disabled')!=='true' && !e.closest('.disabled,.byte-select-option-disabled');
  const modal=[...document.querySelectorAll('.common-timing-picker')].find(visible);
  const text=modal?.innerText || '';
  const when=text.match(/本文将于北京时间\s*(\d{4}-\d{2}-\d{2})\s+(\d{2}):(\d{2})/);
  const observed=when && when[1]+'T'+when[2]+':'+when[3];
  const target=stamp?.slice(0,16);
  const nodes=root=>[...(root?.querySelectorAll('button,[role],span,div,li,select') || [])].filter(visible);
  const label=e=>e.innerText.trim();
  const match=val=>nodes(modal).find(e=>!e.children.length && label(e)===val);
  if(action==='open') {
    if(modal)return true;
    const button=[...document.querySelectorAll('.garr-footer-publish-content button,.publish-footer button')].find(b=>enabled(b)&&label(b)==='定时发布');
    if(!button)return false;button.click();return true;
  }
  if(action==='describe') return {selected:observed, widgets:modal && nodes(modal).filter(e=>e.children.length<=1&&label(e).length<=12).map(e=>[e.className,label(e)]).slice(0,25),
    choices:nodes(document).filter(e=>e.matches('[role=option],.byte-select-option,.byte-select-option-wrapper')&&enabled(e)).map(label).slice(0,12), notice:text.slice(0,160)};
  if(!modal || !when) return false;
  if(action==='window') {
    const m=text.match(/当前时间后\s*(\d+(?:\.\d+)?)\s*(小时|分钟|天)/);
    return m ? {minMinutes:Math.ceil(+m[1]*({'分钟':1,'小时':60,'天':1440}[m[2]]))} : false;
  }
  if (!target) return false;
  if (action==='ready') return observed===target;
  if (action==='commit') {
    const button=[...modal.querySelectorAll('button')].find(b=>enabled(b)&&label(b)==='预览并定时发布');
    if(observed!==target || !button)return false;
    sessionStorage.setItem('xyy.toutiao.schedule',JSON.stringify({title,at:observed}));button.click();return true;
  }
  if (!Number.isInteger(unit) || unit<0 || unit>2) return false;
  const current=[when[1],when[2],when[3]][unit],desired=[target.slice(0,10),target.slice(11,13),target.slice(14,16)][unit];
  if(current===desired)return 'done';
  const md=s=>Number(s.slice(5,7))+'月'+Number(s.slice(8,10))+'日';
  const optionalDay=s=>s.replace(/\s/g,'').replace(/（.*?）|\(.*?\)/g,'');
  const fields=[...modal.querySelectorAll('select,[role=combobox],.byte-select,.byte-select-wrapper')].filter(visible)
    .filter((e,i,arr)=>!arr.some(x=>x!==e&&e.contains(x)));
  const field=fields.length===3?fields[unit]:match(unit===0?md(current):String(Number(current))) || match(current);
  if(action==='field') {
    if(!field)return false;
    if(field.matches('select')) {
      const option=[...field.options].find(o=>unit===0?optionalDay(o.label).includes(md(desired)):String(Number(o.label))===String(+desired));
      if(!option||option.disabled)return false;field.value=option.value;field.dispatchEvent(new Event('change',{bubbles:true}));return 'selected';
    }
    field.click();return 'opened';
  }
  if(action==='option') {
    const options=nodes(document).filter(e=>enabled(e) && (e.matches('[role=option],.byte-select-option,.byte-select-option-wrapper,[class*="option-item"],li') ||
      !e.children.length && e.closest('[role=listbox],.byte-select-dropdown,[class*="option-list"],[class*="dropdown"],[class*="select-panel"]')));
    const item=options.find(el=>{
      const t=optionalDay(label(el));
      return unit===0 ? (t.startsWith(md(desired)) || t===desired) : /^\d{1,2}$/.test(t) && Number(t)===Number(desired);
    });
    if(!item)return false;
    item.scrollIntoView({block:'nearest',behavior:'instant'});item.click();return 'selected';
  }
  return false;
}
