// The official time dialog uses three searchable comboboxes for calendar day, hour and minute.
export function scheduleForm(title, target, action, unit) {
  if (location.origin !== 'https://baijiahao.baidu.com' || location.pathname !== '/builder/rc/edit' ||
      document.querySelector('[data-testid="news-title-input"] [contenteditable=true]')?.innerText.trim() !== title) return false;
  const shown = el => el?.checkVisibility({visibilityProperty:true}) && el.getBoundingClientRect().width > 0;
  const text = el => (el?.innerText || '').trim();
  const label = el => text(el).replace(/\s+/g,'');
  const enabled = el => !el.disabled && el.getAttribute('aria-disabled') !== 'true' && !el.className?.includes('option-disabled');
  const candidates = [...document.querySelectorAll('.cheetah-modal-content,[role=dialog]')].filter(el => shown(el) &&
    /定时发文|定时发布/.test(text(el)) && el.querySelectorAll('[role=combobox],input[type=search]').length >= 3)
    .filter((el,i,list)=>!list.some(other=>other!==el && el.contains(other))).reverse();
  const modal = candidates.find(el=>{
    const rect=el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
  }) || candidates[0];
  if (action==='feedback') return [...document.querySelectorAll('.cheetah-modal-content,[role=alert],.cheetah-message')].filter(shown)
    .map(el=>({text:text(el).slice(0,165),tabs:el.querySelectorAll('[role=combobox]').length})).slice(-3);
  if (action === 'open') {
    if (modal) return true;
    const buttons = [...document.querySelectorAll('.op-btn-outter-content button')].filter(b => shown(b) && enabled(b) && label(b) === '定时发布');
    if (buttons.length !== 1) return false;
    buttons[0].click();
    return true;
  }
  if (!modal) return null;
  const limit = text(modal).match(/可在当前时间后\s*(\d+)\s*小时\s*[-至到~～]\s*(\d+)\s*天内进行定时/);
  const at = Date.parse(target);
  if (action === 'window') return limit && { minMinutes:+limit[1]*60, maxDays:+limit[2], notice:limit[0] };
  const boxes = [...modal.querySelectorAll('[role=combobox],input[type=search]')].filter(el=>el.getClientRects().length);
  if (boxes.length !== 3) return false;
  const displays = boxes.map(el => {
    let parent = el.parentElement;
    while (parent && parent !== modal && !parent.querySelector('[class*="selection-item"],[class*="content-value"]')) parent = parent.parentElement;
    return parent && parent !== modal ? parent : el.closest('[class*="select-selector"]') || el.parentElement.parentElement;
  });
  const normalized = (value, i) => {
    const pattern = i === 0 ? /(\d{1,2})\s*月\s*(\d{1,2})\s*日/ : i === 1 ? /^(\d{1,2})\s*(?:点|时)?$/ : /^(\d{1,2})\s*分?$/;
    const parts = value.trim().match(pattern);
    return parts ? parts.slice(1).map(Number).join('-') : '';
  };
  const wanted = [Number(target.slice(5,7)) + '-' + Number(target.slice(8,10)), String(Number(target.slice(11,13))), String(Number(target.slice(14,16)))];
  const values = displays.map((el,i)=>normalized(text(el.querySelector('[class*="selection-item"],[class*="content-value"]') || el),i));
  const commit = [...modal.querySelectorAll('button')].filter(b => shown(b) && enabled(b) && label(b) === '定时发布');
  if (action === 'describe') return { text:text(modal).slice(0,260), selection:values };
  if (action === 'ready' || action === 'commit') {
    if (!values.every((v,i)=>v === wanted[i]) || commit.length !== 1 || !Number.isFinite(at) || at <= Date.now()) return false;
    if (action === 'commit') {
      commit[0].click();
      window.__xyyFinalSubmit?.(title);
    }
    return true;
  }
  if (values[unit] === wanted[unit]) return 'done';
  const box = boxes[unit];
  if (!box) return false;
  const id = box.getAttribute('aria-controls') || box.getAttribute('aria-owns');
  if (action === 'choices') {
    const expanded = box.getAttribute('aria-expanded');
    const list = id && document.getElementById(id);
    const wrap = list?.closest('[class*="-select-dropdown"]') || [...document.querySelectorAll('[class*="-select-dropdown"]')].find(shown);
    const items = [...(wrap?.querySelectorAll('[class*="option-content"],[role=option]') || [])].filter(shown);
    const rect=displays[unit].getBoundingClientRect();
    const hit=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
    return {expanded,id,active:box.getAttribute('aria-activedescendant'),focus:document.activeElement?.id,field:displays[unit].className,
      hit:hit && [hit.tagName,hit.className],modal:modal.className,
      options:items.filter((_,i)=>i<2 || i>=items.length-2).map(e=>[text(e),e.className]),
      scroll:[...(wrap?.querySelectorAll('div') || [])].filter(e=>e.clientHeight && e.scrollHeight>e.clientHeight+2).slice(0,3).map(e=>[e.className,e.scrollTop,e.clientHeight,e.scrollHeight]),
      menu:wrap?.className?.includes('leave')?'closing':'open' };
  }
  if (action === 'field') {
    const field = box.closest('[class*="select-selector"],[class*="select-content"]') || displays[unit];
    for (const old of document.querySelectorAll('[data-xyy-schedule-field="'+unit+'"]')) if (old!==field) delete old.dataset.xyyScheduleField;
    field.dataset.xyyScheduleField = String(unit);
    return box.getAttribute('aria-expanded') === 'true' ? 'expanded' : 'field';
  }
  if (action === 'expand') {
    if (box.getAttribute('aria-expanded')==='true') return true;
    box.focus({preventScroll:true});
    box.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',code:'ArrowDown',keyCode:40,which:40,bubbles:true,cancelable:true}));
    return true;
  }
  if (action === 'keyboard') {
    if (box.getAttribute('aria-expanded') !== 'true') return 'closed';
    box.focus();
    if (document.activeElement !== box) return false;
    const activeId = box.getAttribute('aria-activedescendant');
    const active = activeId && document.getElementById(activeId);
    const raw = active && (active.getAttribute('aria-label') || active.textContent || active.title);
    const selected = normalized(raw || '',unit) || (unit>0 && /_list_\d+$/.test(activeId || '') ? String(Number(activeId.split('_').at(-1))) : '');
    if (unit === 0 || !selected) return false;
    const key = selected === wanted[unit] ? 'Enter' : Number(selected) < Number(wanted[unit]) ? 'ArrowDown' : 'ArrowUp';
    const code = {Enter:13,ArrowDown:40,ArrowUp:38}[key];
    // The native select library uses keyCode/which when navigating unmounted options.
    for (const type of ['keydown','keyup']) box.dispatchEvent(new KeyboardEvent(type, {
      key,code:key,keyCode:code,which:code,bubbles:true,cancelable:true,view:window,
    }));
    return 'moved';
  }
  if (action === 'option') {
    const container = (id && document.getElementById(id)?.closest('[class*="-select-dropdown"]')) ||
      [...document.querySelectorAll('[class*="-select-dropdown"]')].find(shown);
    if (!container) return false;
    let options = [...container.querySelectorAll('[class*="item-option-content"]')].filter(shown);
    if (!options.length) options = [...container.querySelectorAll('[role=option]')].filter(el=>shown(el) && el.getBoundingClientRect().width>5);
    const option = options.find(e => normalized(text(e),unit) === wanted[unit] && enabled(e.closest('[class*="item-option"]') || e));
    if (option) { option.click(); return 'selected'; }
    const list = [...container.querySelectorAll('div')].find(e=>e.clientHeight && e.scrollHeight > e.clientHeight+5 && (e.className?.includes('holder') || /auto|scroll/.test(getComputedStyle(e).overflowY)));
    if (!list) return false;
    const positions = options.map(e=>normalized(text(e),unit)).filter(Boolean);
    const before = unit > 0 && positions.length && Number(wanted[unit]) < Number(positions[0]);
    const previous = list.scrollTop;
    const delta = (before?-1:1) * Math.max(80,list.clientHeight-26);
    list.dispatchEvent(new WheelEvent('wheel',{deltaY:delta,bubbles:true,cancelable:true}));
    list.scrollTop += delta;
    return previous !== list.scrollTop ? 'scroll' : false;
  }
  return false;
}
