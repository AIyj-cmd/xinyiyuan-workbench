import { receiptFromTab, savedReceipts, watchSubmission } from '../../../lib/editor-receipt.mjs';
import { until } from '../../../lib/publishing-browser.mjs';
import { withUploadImages } from '../../../lib/publishing-images.mjs';
import { makePage, origin, editPath, readEditor, writeDraft } from './browser.mjs';
import { scheduleForm } from './schedule.mjs';
import { articleAds } from './ads.mjs';

async function leased(progress, role, explicit) {
  const owner = role === 'editor' && progress.replayedFirst ? 'replacement' : role;
  const page = makePage(progress.browserSession+'-'+owner,progress.profile);
  const tabs = await page.tabs();
  const tab = explicit ? tabs.find(t=>t.page===explicit) : tabs.find(t=>t.url.startsWith(origin+'/'));
  if (tab) page.setActivePage(tab.page);
  return page;
}

async function prepareEditor(progress, article) {
  const page = await leased(progress,'editor');
  if (page.getActivePage() && progress.slot.action==='scheduled') {
    await page.evaluate(title=>{
      if(document.querySelector('.publish-editor-title textarea')?.value!==title)return;
      const footer=document.querySelector('.garr-footer-publish-content');
      const back=[...(footer?.querySelectorAll('button')||[])].find(b=>b.checkVisibility()&&b.innerText.trim()==='返回编辑');
      if(back)back.click();
    },article.title);
  }
  let current = page.getActivePage() ? await page.evaluate(readEditor) : null;
  if (!current || (current.title && [progress.previousTitle,progress.displacedTitle].includes(current.title))) {
    const previous = current?.title;
    await page.goto(origin+editPath);
    current = await until(async () => {
      const read = await page.evaluate(readEditor);
      return read && (!previous || read.title !== previous) && read;
    }, '头条未打开新的图文编辑页。');
  }
  if (current.title && current.title !== article.title) throw new Error('当前编辑器中保留着另一篇稿件《'+current.title+'》。');
  await withUploadImages({...article,directRelease:true},(a,files)=>writeDraft(page,a,files));
  const ad = action=>page.evaluate(articleAds,article.title,action,progress.slot.taskId);
  if (await ad('set') !== 'off') {
    try {
      await until(async () => {
        if(await ad('state')==='off')return true;
        const point=await ad('point');
        if(point) await page.nativeClick(point.x,point.y);
        return false;
      },'头条右侧「不投放广告」尚未亮起。',4000);
    } catch(error) {throw new Error(error.message+JSON.stringify(await ad('describe')));}
  }
  return {page:page.getActivePage()};
}

export function releaseControl(title, timed, stage, activate) {
  if (location.origin !== 'https://mp.toutiao.com' || !['/profile_v4/graphic/publish','/profile_v4/graphic/preview'].includes(location.pathname)) return false;
  const visible = el => el?.checkVisibility() && el.getBoundingClientRect().width>0;
  const panels = [...document.querySelectorAll('[role=dialog],.byte-modal,.byte-drawer,.publish-preview-modal,.publish-confirm-modal')].filter(visible);
  const confirms = panels.filter(el => [...el.querySelectorAll('button')].some(b => visible(b) && /^(确认发布|立即发布|确认定时发布|确认发表|定时发布)$/.test(b.innerText.trim())));
  const panel = confirms.find(el => !confirms.some(other=>other!==el && el.contains(other)));
  const field = document.querySelector('.publish-editor-title textarea');
  const labels = stage==='dialog' ? (timed ? ['定时发布','确认定时发布','确认发布'] : ['确认发布','确认发表','立即发布']) : ['预览并发布'];
  const footer = document.querySelector('.garr-footer-publish-content,.publish-footer-content,.publish-footer');
  const footerLabels=[...(footer?.querySelectorAll('button')||[])].filter(visible).map(b=>b.innerText.trim());
  const finalPage = !panel && footer && (footerLabels.some(label=>['确认发布','确认发表','确认定时发布'].includes(label)) ||
    (timed && footerLabels.includes('返回编辑') && footerLabels.includes('定时发布')));
  const root = stage === 'dialog' ? panel || (finalPage && footer) : footer;
  const sameTitle = field?.value === title || (stage === 'dialog' && document.body?.innerText.includes(title));
  if (!root || !sameTitle || (stage !== 'dialog' && (panel || finalPage))) return false;
  for (const label of labels) {
    const buttons = [...root.querySelectorAll('button,[role=button]')].filter(el=>visible(el) && !el.disabled && el.getAttribute('aria-disabled')!=='true' &&
      el.innerText.replace(/\s/g,'') === label && !el.closest('[class*="picker"]'));
    if (buttons.length !== 1) continue;
    if (activate) {
      buttons[0].click();
      if (stage==='dialog') window.__xyyFinalSubmit?.(title);
    }
    return true;
  }
  return false;
}

export function watchNotices(title) {
  // Every preview attempt gets fresh notices, including a retry in the same tab and title.
  window.__xyyArticleFeedback?.observer?.disconnect();
  const notes = new Set();
  const selector = '[role=alert],.byte-message-notice,.byte-message-notice-content,.byte-message,.byte-toast,.byte-notification-notice,.byte-form-item-explain,.byte-modal,[class*="toast-content"],[class*="error-tip"]';
  const record = item => {
    if (!item?.checkVisibility()) return;
    const text = item.innerText?.trim();
    if (text && text.length < 800) notes.add(text.slice(0,350));
  };
  const observer = new MutationObserver(events => {
    for (const event of events) {
      const target = event.target.nodeType === 1 ? event.target : event.target.parentElement;
      record(target?.closest(selector));
      for (const node of event.addedNodes) {
        if (node.nodeType !== 1) continue;
        record(node.closest(selector));
        node.querySelectorAll(selector).forEach(record);
      }
    }
  });
  observer.observe(document.body,{subtree:true,childList:true,characterData:true});
  window.__xyyArticleFeedback={title,notes,observer};
}

function editorFeedback() {
  if (location.pathname!=='/profile_v4/graphic/publish') return {notices:[],controls:[],panels:[]};
  const visible = e=>e.checkVisibility() && e.getBoundingClientRect().width;
  const remembered=[...(window.__xyyArticleFeedback?.notes || [])];
  const warnings=[...document.querySelectorAll('[class*="error"],[class*="warn"],[role=alert],.byte-modal')].filter(visible).map(e=>e.innerText.trim()).filter(s=>s && s.length<=220);
  const refusal=[...remembered,...warnings].find(s=>/重复发布|内容重复|已达.*上限|达到.*上限|为了.{0,8}安全|请完成.{0,6}验证|请勿重复提交|发布失败|保存失败/.test(s));
  return {path:location.pathname,refusal,notices:[...remembered,...warnings,...[...document.querySelectorAll('[role=alert],.byte-toast,.byte-message,.byte-notification,.byte-modal,[role=dialog],.publish-preview-modal,[class*="form-error"],[class*="toast-content"]')]
    .filter(visible).map(e=>e.innerText.trim().slice(0,300)).filter(Boolean)],
    controls:[...document.querySelectorAll('button')].filter(e=>visible(e) && /发布|确定|确认/.test(e.innerText)).map(e=>[e.innerText.trim(),e.disabled,e.parentElement.className]).slice(-10),
    panels:[...document.querySelectorAll('[role=dialog],.byte-modal,.byte-drawer,.publish-preview-modal,.publish-confirm-modal')].filter(visible).map(e=>[e.className,e.innerText.slice(0,120)])};
}

export async function releaseBrowser(input, progress, article, consume) {
  const { action } = input;
  if (action==='collect-returned') return savedReceipts(await leased(progress,'editor'),origin,progress.pendingTasks);
  const { slot } = progress;
  if (action === 'prepare-editor' || action === 'open-draft') return prepareEditor(progress,article);
  if (action === 'read-receipt') return receiptFromTab(await leased(progress,'editor',input.tab),origin,progress);
  if (action === 'tabs') {
    const tab=(await leased(progress,'editor')).getActivePage();
    return tab ? [tab] : [];
  }
  const page = await leased(progress,'editor',input.tab);
  if (action === 'feedback') return page.getActivePage() ? page.evaluate(editorFeedback) : {notices:[]};
  if (action === 'inspect') return page.snapshot({source:'dom',compact:true,maxTextLength:160});
  if (!page.getActivePage()) throw new Error('头条编辑页已关闭。');
  const form = (op,unit) => page.evaluate(scheduleForm,article.title,slot.scheduledAt,op,unit);
  if (action === 'open-preview') {
    if (!progress.requiresReconciliation || slot.action!=='immediate' || await page.evaluate(articleAds,article.title,'state')!=='off')
      return false;
    await page.evaluate(watchNotices,article.title);
    return page.evaluate(title=>{
      if(document.querySelector('.publish-editor-title textarea')?.value!==title) return false;
      const buttons=[...document.querySelectorAll('.garr-footer-publish-content button,.publish-footer button')].filter(b=>
        b.checkVisibility() && !b.disabled && b.innerText.trim()==='预览并发布');
      if(buttons.length!==1) return false;
      buttons[0].click();return true;
    },article.title);
  }
  if (action === 'schedule-slot') {
    await page.evaluate(watchNotices,article.title);
    let nextClick=0;
    try {
      return await until(async()=>{
        const window=await form('window');if(window)return window;
        if(Date.now()>=nextClick){await form('open');nextClick=Date.now()+2400;}
        return false;
      },'头条定时窗口尚未显示。',11000);
    } catch(error){throw new Error(error.message+JSON.stringify(await form('describe')));}
  }
  if (action === 'set-schedule') {
    for (let unit=0;unit<3;unit++) {
      const result=await form('field',unit);
      if(result==='done' || result==='selected') continue;
      if(result!=='opened') throw new Error('未找到头条定时选项。'+JSON.stringify(await form('describe')));
      try { await until(()=>form('option',unit),'未找到可用的定时选项。',2200); }
      catch (error) {throw new Error(error.message+JSON.stringify(await form('describe')));}
    }
    if (!await form('ready')) throw new Error('头条未选中目标时间。'+JSON.stringify(await form('describe')));
    return {configured:true};
  }
  const timed=slot.action==='scheduled';
  const final=click=>page.evaluate(releaseControl,article.title,timed,'dialog',click);
  const checkAds=action=>page.evaluate(articleAds,article.title,action,slot.taskId);
  if(action==='dialog-ready')return final(false);
  if(action==='ready') {
    if(await final(false))return await checkAds('final')==='off';
    if(await checkAds('snapshot')!=='off')throw new Error('头条右侧「不投放广告」尚未亮起。');
    await page.evaluate(watchNotices,article.title);
    let nextClick=0;
    try {
      await until(async()=>{
        if(await final(false))return true;
        const feedback=await page.evaluate(editorFeedback);
        if(feedback.refusal)throw new Error('头条提示「'+feedback.refusal+'」。');
        if(Date.now()>=nextClick && await checkAds('state')==='off'){
          if(timed)await form('commit');
          else await page.evaluate(releaseControl,article.title,false,'primary',true);
          nextClick=Date.now()+2600;
        }
        return false;
      },'头条尚未打开本篇最终确认页面。',12500);
    } catch(error){
      const feedback=await page.evaluate(editorFeedback);
      if(feedback.refusal)throw new Error('头条在进入最终确认页前提示「'+feedback.refusal+'」。');
      throw error;
    }
    return await checkAds('final')==='off';
  }
  if(!['submit','confirm-dialog'].includes(action))throw new Error('未知头条发布操作。');
  if(!await final(false) || await checkAds('final')!=='off')throw new Error('头条最终确认页或广告选项已变化。');
  if(timed && !await page.evaluate((title,at)=>{
    try {const saved=JSON.parse(sessionStorage.getItem('xyy.toutiao.schedule'));return saved.title===title && saved.at===at.slice(0,16);}
    catch{return false;}
  },article.title,slot.scheduledAt))throw new Error('最终预览未对应本篇选定的定时时刻。');
  await watchSubmission(page,origin,progress);
  await consume(action==='confirm-dialog',{adMode:'off',finalControl:true});
  if(!await final(true))throw new Error('头条最终确认控件已变化，请读取平台回执。');
  return {clicked:true,finalSubmitted:true};
}

export async function verifyReceipt(input,progress) {
  const result = await receiptFromTab(await leased(progress,'editor',input.tab),origin,progress);
  if (!result || result.platformAt!==input.platformAt || result.receiptState!==input.receiptState ||
    result.observedTitle!==input.observedTitle) throw new Error('当前发布页尚未返回本篇的结果。');
}
