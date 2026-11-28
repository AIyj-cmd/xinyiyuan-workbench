// Runs in the Baijiahao editor. The platform replaces its file input after an upload.
export function imageDialog(title, operation, marker, timeout = 0) {
  const shown = el => el?.checkVisibility() && el.getBoundingClientRect().width > 0;
  const compact = s => (s || '').replace(/\s+/g, '');
  const scope = () => {
    if (location.origin !== 'https://baijiahao.baidu.com' || location.pathname !== '/builder/rc/edit' ||
        document.querySelector('[data-testid="news-title-input"] [contenteditable=true]')?.innerText.trim() !== title) return {state:'wrong-editor'};
    const dialogs = [...document.querySelectorAll('[role=dialog],.cheetah-modal,dialog[open]')].filter(el=>shown(el) && !el.closest('[class*="zoom-leave"]'))
      .filter((el,i,all) => !all.some(other => other !== el && el.contains(other)));
    if (!dialogs.length) return {state:'closed'};
    if (dialogs.length !== 1) return {state:'other-dialog'};
    const dialog = dialogs[0];
    const local = [...dialog.querySelectorAll('[role=tab]')].find(el => compact(el.innerText) === '本地图片');
    if (local && local.getAttribute('aria-selected') !== 'true') return {state:'select-local',tab:local};
    const panel = local && document.getElementById(local.getAttribute('aria-controls'));
    if (!panel || !dialog.contains(panel) || !shown(panel)) return {state:'other-dialog'};
    const text = compact(panel.innerText);
    const count = /(\d+)张上传成功/.exec(text);
    if (/上传失败|格式不支持|上传出错/.test(text)) return {state:'failed'};
    if (count && Number(count[1]) > 1) return {state:'multiple'};
    const ok = [...dialog.querySelectorAll('button')].filter(el => shown(el) && !el.disabled &&
      el.getAttribute('aria-disabled') !== 'true' && compact(el.innerText) === '确认');
    const input = [...panel.querySelectorAll('input[type=file][accept*="image"]')].filter(el => !el.disabled);
    return { state:count && Number(count[1]) === 1 && ok.length === 1 ? 'ready' : 'pending',
      button:ok[0], panel, input:input.length === 1 ? input[0] : null };
  };
  const root = document.documentElement;
  const read = () => scope().state;
  if (operation === 'inspect') return read();
  if (operation === 'claim' || operation === 'adopt') {
    const current = scope();
    if (current.state === 'select-local') { current.tab.click(); return false; }
    if (operation === 'claim' ? current.state !== 'pending' || !current.input : !['pending','ready'].includes(current.state)) return false;
    root.dataset.xyyInlineUpload = marker;
    if (current.input) current.panel.setAttribute('data-xyy-upload-panel', marker);
    if (operation === 'adopt' && current.state === 'pending' && current.input && !current.input.files?.length &&
        !/上传中|上传成功|\d+%/.test(current.panel.innerText) &&
        !current.panel.querySelector('[role=progressbar],[class*="uploading"]')) return 'needs-file';
    return true;
  }
  if (root.dataset.xyyInlineUpload !== marker) return 'stale';
  if (operation === 'confirm') {
    const current = scope();
    if (current.state !== 'ready') return current.state;
    delete root.dataset.xyyInlineUpload;
    current.button.click();
    return 'clicked';
  }
  if (operation !== 'wait') return 'stale';
  const state = read();
  if (state !== 'pending' || !timeout) return state;
  return new Promise(resolve => {
    const signal = AbortSignal.timeout(timeout);
    const finish = result => { observer.disconnect(); signal.removeEventListener('abort', expired); resolve(result); };
    const check = () => {
      const next = root.dataset.xyyInlineUpload === marker ? read() : 'stale';
      if (next !== 'pending') finish(next);
    };
    const expired = () => finish(read());
    const observer = new MutationObserver(check);
    observer.observe(root, {subtree:true, childList:true, characterData:true, attributes:true,
      attributeFilter:['class','style','disabled','aria-disabled','aria-selected','hidden']});
    signal.addEventListener('abort', expired, {once:true});
    check();
  });
}

export async function confirmInlineImage(page, title, marker) {
  const end = Date.now() + 60000;
  do {
    const state = await page.evaluate(imageDialog, title, 'wait', marker, 3500);
    if (state === 'ready' && await page.evaluate(imageDialog, title, 'confirm', marker) === 'clicked') return;
    if (state !== 'pending' && state !== 'ready') {
      const reason = { failed:'平台提示上传失败', multiple:'弹窗包含多张图片', closed:'图片弹窗已关闭',
        'other-dialog':'当前弹窗已变化', 'wrong-editor':'当前稿件已变化', stale:'上传操作已变化' };
      throw new Error((reason[state] || '图片状态已变化') + '，请核对原编辑页。');
    }
  } while (Date.now() < end);
  throw new Error('百家号在 60 秒内未返回这张正文图片的上传成功状态。');
}
