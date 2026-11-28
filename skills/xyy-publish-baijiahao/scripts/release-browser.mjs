import { receiptFromTab, savedReceipts, watchSubmission } from '../../../lib/editor-receipt.mjs';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makePage, prepareArticleEditor } from './browser.mjs';
import { scheduleForm } from './schedule.mjs';
import { until } from '../../../lib/publishing-browser.mjs';
import { onArticle, withWordImages } from './article-media.mjs';

const origin = 'https://baijiahao.baidu.com';
const edit = '/builder/rc/edit';

// Old draft-mode work may have stopped in the exact task's live editor. Its local journal
// identifies that one session; unrelated saved drafts do not participate in a formal batch.
async function previousEditor(progress, article) {
  if (!progress.dataDir || !progress.accountKey) return null;
  const key = createHash('sha256').update(JSON.stringify([progress.accountKey, article.title])).digest('hex');
  try {
    const raw = await readFile(join(progress.dataDir, 'baijiahao-drafts', key + '.json'), 'utf8');
    const entry = JSON.parse(raw);
    return entry.taskId === progress.slot.taskId && /^xyy-bjh-[0-9a-f-]{36}-editor$/.test(entry.editorSession) ? entry.editorSession : null;
  } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

const editorRoutes = new Map();
const connectedBatches = new Set();
const official = tab => { try { return new URL(tab.url).origin === origin; } catch { return false; } };
const atEditor = tab => official(tab) && new URL(tab.url).pathname === edit;
async function releaseEditor(progress, article, tab, create) {
  const key = progress.browserSession + '-' + progress.slot.position;
  const shared = progress.browserSession + '-editor';
  // On an upgrade or reconnect, retain the in-flight page until the platform returns its receipt.
  let name = editorRoutes.get(key);
  if (!name) {
    const reconnect = !connectedBatches.has(progress.browserSession);
    connectedBatches.add(progress.browserSession);
    const candidates = reconnect ? [await previousEditor(progress, article),key].filter(Boolean) : [];
    for (const candidate of candidates) {
      const legacy = makePage(candidate, progress.profile);
      const found = (await legacy.tabs()).find(t=>atEditor(t) && (!tab || t.page === tab));
      if (!found) continue;
      legacy.setActivePage(found.page);
      if (await legacy.evaluate(title => document.querySelector('[data-testid="news-title-input"] [contenteditable=true]')?.innerText.trim() === title, article.title)) {
        name = candidate; break;
      }
    }
    name ||= shared;
    editorRoutes.set(key,name);
  }
  const page = makePage(name,progress.profile);
  const tabs = await page.tabs();
  const target = tab ? tabs.find(t=>t.page===tab) : tabs.find(atEditor) || tabs.find(official);
  if (target) page.setActivePage(target.page);
  if (target && atEditor(target)) {
    if (!create) return page;
    const view = await page.evaluate(()=>({ task:document.documentElement.dataset.xyyReleaseTask || '',
      title:document.querySelector('[data-testid="news-title-input"] [contenteditable=true]')?.innerText.trim() || '' }));
    if (!view.title || view.title === article.title) return page;
    if (view.title !== progress.previousTitle && (!view.task || !progress.processedTasks?.includes(view.task)))
      throw new Error('本批编辑页里已有另一篇稿件《'+view.title+'》。');
  }
  if (!create || tab) throw new Error('当前篇编辑器已离开，请读取平台结果。');
  await page.goto(origin + edit + '?type=news', { waitUntil:'load',settleMs:200 });
  await until(()=>page.evaluate(title=>{
    const field=document.querySelector('[data-testid="news-title-input"] [contenteditable=true]');
    return field && (!field.innerText.trim() || field.innerText.trim()===title);
  },article.title),'百家号尚未切换到下一篇编辑页。',8500);
  return page;
}

export async function prepareReleaseEditor(progress, article) {
  if (progress.requiresReconciliation) throw new Error('本篇已有提交意图，请先核对平台回执。');
  const page = await releaseEditor(progress, article, null, true);
  try {
    await withWordImages({ ...article,directRelease:true }, (ready, files) => prepareArticleEditor(page, ready, files, { allowPendingImage:true }));
  } catch (error) {
    const ui = await page.evaluate(() => {
      const list = [...document.querySelectorAll('.cheetah-modal-content,.cheetah-message,[role=alert]')].filter(e=>e.checkVisibility() && e.getBoundingClientRect().width>0);
      const area = document.querySelector('.cover-radio-group')?.closest('.cheetah-form-item-control-input-content');
      return {dialogs:list.map(e=>e.innerText.trim().slice(0,90)).filter(Boolean).slice(0,2), cover:area?.innerText.trim().slice(0,66)};
    }).catch(()=>null);
    throw new Error(error.message + (ui ? ' ' + [ui.dialogs.join(' '),ui.cover].filter(Boolean).join(' · ') : ''));
  }
  await page.evaluate(task => { document.documentElement.dataset.xyyReleaseTask = task; }, progress.slot.taskId);
  return { opened:true, page:page.getActivePage(), cover:'正文首图（单图）' };
}

// Evaluated in the official editor. Inspect and click share the same criteria.
export function releaseButton(view, article, slot, dialogOnly, activate) {
  if (!view || view.preview || !view.coverMatches) return false;
  const visible = el => el.checkVisibility() && el.getBoundingClientRect().width > 0;
  const dialogs = [...document.querySelectorAll('[role=dialog],.cheetah-modal-content')].filter(el =>
    visible(el) && !el.closest('[aria-hidden="true"],[inert],[class*="cheetah-zoom-leave"]'));
  const dialog = dialogs.find(el => el.innerText.includes(article.title));
  const timed = slot.action === 'scheduled';
  if (timed && !(Date.parse(slot.scheduledAt) > Date.now())) return false;
  const date = slot.scheduledAt?.slice(0, 10);
  const time = slot.scheduledAt?.slice(11, 16);
  const normalizeDate = s => s.replace(/年|月|\/|\./g, '-').replace(/日/g, '');
  const checked = [...document.querySelectorAll('input:checked,[aria-checked=true],select option:checked')];
  const timedMode = checked.some(el => {
    const label = el.closest('label,[role=radio],[role=checkbox]') || el.parentElement;
    return label?.checkVisibility() && /定时/.test(label.innerText || el.getAttribute('aria-label') || '');
  });
  if (dialogOnly) {
    if (!dialog) return false;
    if (
      timed &&
      (!/定时/.test(dialog.innerText) ||
        !normalizeDate(dialog.innerText).includes(date) ||
        !dialog.innerText.includes(time))
    )
      return false;
    if (!timed && /定时发布/.test(dialog.innerText)) return false;
  } else {
    if (dialogs.length || timed !== timedMode) return false;
    if (timed) {
      const values = [
        ...document.querySelectorAll(
          '.cheetah-picker input,input[type=date],input[type=time],input[type=datetime-local],input[placeholder*="日期"],input[placeholder*="时间"]'
        ),
      ]
        .filter(visible)
        .map(el => normalizeDate(el.value));
      const dates = values.flatMap(v => v.match(/\d{4}-\d{2}-\d{2}/g) || []);
      const times = values.flatMap(v => v.match(/\b\d{2}:\d{2}\b/g) || v.match(/T(\d{2}:\d{2})/)?.slice(1) || []);
      if (
        !dates.includes(date) ||
        dates.some(v => v !== date) ||
        !times.includes(time) ||
        times.some(v => v !== time)
      )
        return false;
    }
  }
  const labels = dialogOnly
    ? timed
      ? ['确认定时发布', '确认发布', '确定', '确认']
      : ['确认发布', '确定', '确认']
    : timed
      ? ['定时发布', '发布']
      : ['立即发布', '发布'];
  const buttons = [...(dialogOnly ? dialog : document).querySelectorAll('button')].filter(
    b =>
      visible(b) &&
      !b.disabled &&
      b.getAttribute('aria-disabled') !== 'true' &&
      labels.includes(b.innerText.trim())
  );
  if (buttons.length !== 1) return false;
  if (activate) {
    buttons[0].click();
    if (dialogOnly) window.__xyyFinalSubmit?.(article.title);
  }
  return true;
}

function settingControl(ref, click) {
  if (location.origin !== 'https://baijiahao.baidu.com' || location.pathname !== '/builder/rc/edit') return false;
  const el = document.querySelector('[data-opencli-ref="' + ref + '"]');
  if (!el?.checkVisibility()) return false;
  const picker = el.closest('[class*="picker" i],[role=listbox]');
  const choice = el.closest('label,[role=radio],[role=checkbox]');
  if (
    !picker &&
    !el.matches('input[type=date],input[type=time],input[type=datetime-local]') &&
    (!choice || !/定时/.test(choice.innerText))
  )
    return false;
  const button = el.closest('button,[role=button]');
  if (button && /发布|提交|审核|删除/.test(button.innerText || button.getAttribute('aria-label') || ''))
    return false;
  if (click) el.click();
  return true;
}

export async function releaseBrowser(input, progress, article, consume) {
  if (input.action === 'collect-returned') {
    const page = makePage(progress.browserSession+'-editor',progress.profile);
    const tab = (await page.tabs()).find(official);
    if (!tab) return [];
    page.setActivePage(tab.page);
    return savedReceipts(page,origin,progress.pendingTasks);
  }
  article = { ...article, directRelease:true };
  const slot = progress.slot;
  if (!slot) throw new Error('该批次已全部处理。');
  if (input.action === 'read-receipt') {
    const owner = editorRoutes.get(progress.browserSession+'-'+slot.position) || progress.browserSession+'-editor';
    const editor = makePage(owner,progress.profile);
    const tab = (await editor.tabs()).find(t=>official(t) && (!input.tab || t.page===input.tab));
    if (!tab) return null;
    editor.setActivePage(tab.page);
    return receiptFromTab(editor,origin,progress);
  }
  if (input.action === 'feedback') {
    const owner = editorRoutes.get(progress.browserSession+'-'+slot.position) || progress.browserSession+'-editor';
    const editor = makePage(owner,progress.profile);
    const tab = (await editor.tabs()).find(t=>official(t) && (!input.tab || t.page===input.tab));
    if (!tab) return {notices:['本篇原发布页已关闭。']};
    editor.setActivePage(tab.page);
    return editor.evaluate(() => {
      if (location.pathname!=='/builder/rc/edit') return {notices:[]};
      const notices = [...document.querySelectorAll('.cheetah-message,.cheetah-form-item-explain-error,[role=alert],.cheetah-modal-content,.cheetah-notification-notice,h1,h2,[class*="success" i]')]
        .filter(e=>e.checkVisibility() && e.getBoundingClientRect().width).map(e=>e.innerText.trim().slice(0,160)).filter(Boolean);
      const refusal = notices.find(text => /发布失败|(?:达到|已达).{0,12}上限|发布配额|重复发布|内容重复|请完成.{0,6}验证/.test(text));
      return {refusal,notices:[...new Set(notices)]};
    });
  }
  if (input.action === 'prepare-editor' || input.action === 'open-draft') return prepareReleaseEditor(progress, article);
  if (input.action === 'tabs') {
    const owner=editorRoutes.get(progress.browserSession+'-'+slot.position) || progress.browserSession+'-editor';
    return (await makePage(owner,progress.profile).tabs()).filter(atEditor).map(t=>({page:t.page,path:edit}));
  }
  const page=await releaseEditor(progress,article,input.tab,false);
  if (input.action === 'inspect') return page.snapshot({ source: 'dom', compact: true, maxTextLength: 150 });
  if (input.action === 'choose' || input.action === 'fill-time') {
    if (!slot.scheduledAt || !/^[0-9]+$/.test(input.ref || '')) throw new Error('本篇没有可编辑的定时控件。');
    if (!(await page.evaluate(settingControl, input.ref, input.action === 'choose')))
      throw new Error('只可操作定时选项和日期时间控件。');
    if (input.action === 'fill-time') {
      const stamp = slot.scheduledAt.slice(0, 16);
      if (![stamp, stamp.replace('T', ' '), stamp.slice(0, 10), stamp.slice(11)].includes(input.value))
        throw new Error('填写时间必须与当前篇计划一致。');
      await page.fillText(input.ref, input.value);
    }
    return { configured: true };
  }
  if (input.action === 'schedule-slot') {
    const form = action => page.evaluate(scheduleForm, article.title, '', action);
    let opened = false;
    try {
      return await until(async()=>{
        const window=await form('window');
        if (window) return window;
        if (!opened) opened=await form('open');
        return false;
      },'百家号尚未显示可用的定时范围。',8500);
    } catch (error) {
      throw new Error(error.message+JSON.stringify(await form('feedback')));
    }
  }
  if (input.action === 'set-schedule') {
    const at = slot.scheduledAt;
    if (!at || Date.parse(at) <= Date.now()) throw new Error('本篇定时点已过。');
    const form = (action, unit) => page.evaluate(scheduleForm, article.title, at, action, unit);
    await until(() => form('open'), '未找到百家号定时发布按钮。', 4000);
    await until(() => form('describe'), '百家号未显示定时发文窗口。', 5500);
    const window = await form('window');
    if (window && (Date.parse(at) < Date.now()+window.minMinutes*60000 || Date.parse(at) > Date.now()+window.maxDays*86400000))
      throw new Error('百家号提示「' + window.notice + '」，本篇目标为 ' + at.slice(0,16).replace('T',' ') + '。');
    for (const unit of [0,1,2]) {
      const field = await form('field',unit);
      if (field === 'done') continue;
      if (field === 'field') await form('expand',unit);
      const message = '平台定时控件未接受目标' + ['日期','小时','分钟'][unit] + '。';
      try {
        await until(async () => {
          const field = await form('field',unit);
          if (field === 'done') return true;
          if (field === 'field') {
            await form('expand',unit);
            return false;
          }
          const choice = await form('option',unit);
          return choice === 'done' || (choice === 'selected' && await form('field',unit) === 'done');
        }, message, 3500);
      } catch {
        // A virtualized menu may not mount the target item. Its native combobox also supports arrow keys.
        for (let presses=0; presses<62; presses++) {
          if (await form('field',unit) === 'done') break;
          const key = await form('keyboard',unit);
          if (key === 'closed') {
            await form('expand',unit);
            if (await form('field',unit)==='field') await page.click('[data-xyy-schedule-field="' + unit + '"]');
            if (await form('field',unit)==='field') break;
            continue;
          }
          if (key !== 'moved') break;
        }
        if (await form('field',unit) !== 'done') throw new Error(message + JSON.stringify(await form('choices',unit)) + JSON.stringify(await form('describe')));
      }
    }
    if (!await form('ready')) throw new Error('百家号尚未接受本篇目标时间。' + JSON.stringify(await form('describe')));
    return { configured:true };
  }
  // The first click on 定时发布 opens the picker. Only the picker confirmation may submit a timed slot.
  if (slot.scheduledAt && ['ready','submit'].includes(input.action)) {
    {
      if (!await onArticle(page, article, v => Boolean(v?.coverMatches)) ||
          !await page.evaluate(scheduleForm, article.title, slot.scheduledAt, 'ready')) return false;
      if (input.action === 'ready') return true;
      await watchSubmission(page,origin,progress);
      await consume(false,{finalControl:true});
      if (!await page.evaluate(scheduleForm, article.title, slot.scheduledAt, 'commit')) throw new Error('百家号定时表单发生变化，请核对回执。');
      return {clicked:true,finalSubmitted:true};
    }
  }
  if (input.action === 'ready' || input.action === 'dialog-ready') {
    return onArticle(page, article, releaseButton, slot, input.action === 'dialog-ready', false);
  }
  if (!['submit', 'confirm-dialog'].includes(input.action)) throw new Error('未知的百家号发布操作。');
  {
    const isDialog = input.action === 'confirm-dialog';
    if (!(await onArticle(page, article, releaseButton, slot, isDialog, false)))
      throw new Error('标题、正文、首图单图封面、发布方式或时间尚未核对一致。');
    await watchSubmission(page,origin,progress);
    const ticket = await consume(isDialog);
    if (!(await onArticle(page, article, releaseButton, slot, isDialog, true)))
      throw new Error('提交前页面已变化，请核对平台结果。');
    if (isDialog) return {clicked:true,finalSubmitted:true};
    const receipt = await receiptFromTab(page,origin,progress);
    if (receipt) return {clicked:true,receipt};
    if (await onArticle(page,article,releaseButton,slot,true,false)) return {clicked:true,dialogTicket:ticket};
    return {clicked:true,finalSubmitted:true};
  }
}

export async function verifyReceipt(input, progress) {
  const item=await releaseBrowser({...input,action:'read-receipt'},progress,{});
  if (!item || item.platformAt!==input.platformAt || item.receiptState!==input.receiptState ||
      item.observedTitle!==input.observedTitle) throw new Error('发布页还没有返回本篇对应的状态和时间。');
}
