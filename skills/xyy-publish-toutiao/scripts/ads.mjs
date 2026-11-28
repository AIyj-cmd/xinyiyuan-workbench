// Toutiao renders the red selection dot separately from its hidden native radio.
export function articleAds(title, action, taskId = '') {
  if (location.origin !== 'https://mp.toutiao.com' || !['/profile_v4/graphic/publish','/profile_v4/graphic/preview'].includes(location.pathname)) return false;
  const visible = el => el?.checkVisibility() && el.getBoundingClientRect().width > 0;
  const clean = el => el?.textContent?.replace(/\s/g,'').trim();
  const field = document.querySelector('.publish-editor-title textarea');
  const editing = field?.value === title;
  const preview = [...document.querySelectorAll('.garr-footer-publish-content button,.byte-modal button')].some(b =>
    visible(b) && /^(确认发布|确认定时发布|确认发表)$/.test(clean(b)));
  const timedPreview=[...document.querySelectorAll('.garr-footer-publish-content button')].some(b=>visible(b) && clean(b)==='返回编辑');
  if (!editing && !((preview||timedPreview) && document.body?.innerText.includes(title))) return false;
  const labels = [...document.querySelectorAll('label,[role=radio]')];
  function choice(text) {
    const label = labels.find(e=>clean(e)===text);
    if (!label) return null;
    const dot=label.querySelector('.byte-radio-inner');
    const native=label.querySelector('input[type=radio]');
    const selected=dot ? dot.classList.contains('checked') : label.hasAttribute('aria-checked') ?
      label.getAttribute('aria-checked')==='true' : native && visible(native) ? native.checked : null;
    return {label,dot,selected};
  }
  const off=choice('不投放广告'), on=choice('投放广告赚收益');
  const key='xyy.toutiao.ad-selection';
  const provesOff=Boolean(off?.selected===true && on?.selected===false);
  if (action==='describe') return {advertising:provesOff?'不投放广告':on?.selected?'投放广告赚收益':'未读到选择',
    optOut:off?.selected,earn:on?.selected,visible:visible(off?.label)};
  if (action==='snapshot') {
    if (!provesOff) return false;
    sessionStorage.setItem(key,JSON.stringify({taskId,title,mode:'off'}));return 'off';
  }
  if (action==='final' && !off && !on && (preview||timedPreview) && taskId) {
    if ([...document.querySelectorAll('label,[class*="setting"],[class*="summary"]')].some(el=>
      visible(el) && /^投放广告[：:]?投放广告赚收益$/.test(clean(el)))) return false;
    try {const saved=JSON.parse(sessionStorage.getItem(key));return saved.taskId===taskId && saved.title===title && saved.mode==='off' ? 'off':false;} catch {return false;}
  }
  if (provesOff) return 'off';
  if (action==='set' && off && visible(off.label)) {
    // Its wrapper listens to clicks on its visible content. Clicking the label alone can toggle only the native input.
    const target=off.label.querySelector('.byte-radio-inner-text') || off.dot || off.label;
    target.scrollIntoView({block:'center',behavior:'instant'});target.click();return 'selecting';
  }
  if (action==='point' && off && visible(off.label)) {
    const target=off.label.querySelector('.byte-radio-inner-text') || off.dot || off.label;
    target.scrollIntoView({block:'center',behavior:'instant'});const r=target.getBoundingClientRect();
    const x=r.left+r.width/2,y=r.top+r.height/2;
    return off.label.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
  }
  if (action==='set' && !visible(off?.label)) {
    const trigger=[...document.querySelectorAll('button,span,div')].find(el=>!el.children.length && visible(el) && /^(发文设置|发布设置|更多设置)$/.test(clean(el)));
    if (trigger && trigger.dataset.xyyAdOpen!==title) {trigger.dataset.xyyAdOpen=title;trigger.click();return 'opening';}
  }
  return false;
}
