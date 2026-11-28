// Runs in the original publishing tab. The receipt belongs to a single public submission.
export function editorReceipt(operation, origin, task, title, reservedAt, scheduledAt) {
  if (location.origin !== origin || !reservedAt) return null;
  const key = 'xyy.release.acknowledgement';
  const taskKey = key + '.' + task;
  const load = name => {
    try { return JSON.parse(sessionStorage.getItem(name)); } catch { return null; }
  };
  let entry = [load(taskKey),load(key)].find(item => item?.task === task && item.reservedAt === reservedAt);
  if (entry?.result) return entry.result;
  if (operation === 'stored') return null;

  const notice = '[role=alert],[role=status],.cheetah-message,.cheetah-notification-notice,.byte-toast,.byte-message,.byte-notification,.ant-message-notice,[class*="toast-content"]';
  const result = '[class*="success" i],[class*="result-title"],h1,h2,h3,[role=heading]';
  const excluded = '[contenteditable=true],textarea,button,a,[aria-disabled=true],[data-testid=news-title-input],.publish-editor-title,[class*="steps-item-wait"],[class*="step-pending"],[class$="_articleItem"],.article-card-wrap,.article-item,.content-card';
  const listPage = () => ['/builder/rc/content','/profile_v4/manage/content/all'].includes(location.pathname);
  const signal = /^(?:(?:您的?|该|本)?(?:篇)?(?:作品|文章|图文|内容)[，,:：\s]*)?(?:已(?:成功)?(?:设置定时发布|预约发布|定时发布|发布|发表|提交(?:审核)?)|(?:定时(?:发布|发表|设置)?|发布|发表|提交(?:审核)?)(?:成功|完成)|进入审核|正在审核|审核中)(?=$|[！!。，,、：:\s（(])/;
  const positive = text => typeof text === 'string' && text.length <= 400 && signal.test(text) &&
    !/失败|未成功|未完成|未发布|尚未|是否|如果|未提交|请确认|待确认|上传成功|保存成功|草稿|(?:完成|成功)[，,\s]*后/.test(text);
  function notices() {
    const isList = listPage();
    const elements = [...document.querySelectorAll(isList ? notice : notice + ',' + result)];
    // A result card may consist only of an unlabelled div or span.
    if (!isList && document.body && document.evaluate) {
      const nodes = document.evaluate('//*[not(*) and (contains(text(),"发布完成") or contains(text(),"发表完成") or contains(text(),"发布成功") or contains(text(),"发表成功") or contains(text(),"提交成功") or contains(text(),"提交完成") or contains(text(),"定时设置完成"))]',document.body,null,7,null);
      for (let i=0; i<nodes.snapshotLength; i++) elements.push(nodes.snapshotItem(i));
    }
    return elements.filter(el => el.checkVisibility() && !el.closest(excluded))
      .map(el => el.innerText?.trim()).filter(positive);
  }
  function record(text) {
    if (entry.result || !positive(text) || (!scheduledAt && /定时|预约发布/.test(text))) return;
    persist(scheduledAt ? 'scheduled' : /提交|审核/.test(text) ? 'submitted' : 'published');
  }
  function persist(state,receiptSource) {
    const minute = new Date(Date.now()+8*3600000).toISOString().slice(0,16);
    entry.result = {observedTitle:title,receiptState:state,platformAt:scheduledAt ? scheduledAt.slice(0,16) : minute,
      ...(receiptSource && {receiptSource})};
    sessionStorage.setItem(key,JSON.stringify(entry));
    sessionStorage.setItem(taskKey,JSON.stringify(entry));
    window.__xyyReleaseAckObserver?.disconnect();
  }
  if (operation === 'arm') {
    window.__xyyReleaseAckObserver?.disconnect();
    const before = notices();
    entry = {task,reservedAt,documentStart:performance.timeOrigin,before};
    sessionStorage.setItem(key,JSON.stringify(entry));
    sessionStorage.setItem(taskKey,JSON.stringify(entry));
    window.__xyyFinalSubmit = submittedTitle => {
      if (!entry.result && submittedTitle===title) persist(scheduledAt ? 'scheduled' : 'submitted','agent_submit');
    };
    let previous = new Set(before);
    const collect = () => {
      const current = new Set(notices());
      for (const text of current) if (!previous.has(text)) record(text);
      previous = current;
    };
    const observer = new MutationObserver(collect);
    observer.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','hidden']});
    window.__xyyReleaseAckObserver=observer;
    if (window.addEventListener) window.addEventListener('pagehide',()=>{ if(window.__xyyReleaseAckObserver===observer) collect(); },{once:true});
    return true;
  }
  if (!entry) return null;
  for (const text of notices()) {
    if (performance.timeOrigin !== entry.documentStart || !entry.before?.includes(text)) record(text);
  }
  return entry.result || null;
}

export async function receiptFromTab(page,origin,progress) {
  if (!page?.getActivePage()) return null;
  const {slot,reservedAt}=progress;
  return page.evaluate(editorReceipt,'read',origin,slot.taskId,slot.title,reservedAt,slot.scheduledAt);
}

export async function watchSubmission(page,origin,progress) {
  const {slot,reservedAt}=progress;
  await page.evaluate(editorReceipt,'arm',origin,slot.taskId,slot.title,reservedAt,slot.scheduledAt);
}

// Only read acknowledgements that this batch already captured in this tab. This never reads a platform page.
export async function savedReceipts(page, origin, tasks) {
  if (!page?.getActivePage() || !tasks.length) return [];
  return page.evaluate((origin,tasks) => {
    if (location.origin!==origin) return [];
    const returned=[];
    for (const {task,reservedAt} of tasks) {
      try {
        const entry=JSON.parse(sessionStorage.getItem('xyy.release.acknowledgement.'+task));
        if (entry?.task===task && entry.reservedAt===reservedAt && entry.result)
          returned.push({task,reservedAt,...entry.result});
      } catch { /* No saved result for this submission. */ }
    }
    return returned;
  },origin,tasks);
}
