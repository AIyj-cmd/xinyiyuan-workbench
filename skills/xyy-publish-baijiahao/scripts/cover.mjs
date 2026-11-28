import { setTimeout as delay } from 'node:timers/promises';
import { until } from '../../../lib/publishing-browser.mjs';
import { onArticle } from './article-media.mjs';

const state = view => view && !view.preview && { ready: view.coverMatches, hasImage: Boolean(view.first) };
export const editorState = (page, article) => onArticle(page, article, state);

// Each action is scoped to this article's single-cover form or its own active image picker.
export function coverControl(v, article, step) {
  if (!v?.first || !v.single || !v.area) return false;
  const shown = el => {
    if (!el.getBoundingClientRect().width || el.closest?.('[aria-hidden="true"],[inert],[class*="cheetah-zoom-leave"]')) return false;
    if (el.checkVisibility({opacityProperty:true,visibilityProperty:true})) return true;
    // Chrome can suspend the entry animation indefinitely in a background tab.
    // The live picker is already mounted and React has enabled its own controls.
    return document.visibilityState === 'hidden' && el.checkVisibility({visibilityProperty:true}) &&
      !!el.closest?.('[role="dialog"][class*="cheetah-zoom-appear"],[role="dialog"][class*="cheetah-zoom-enter"]');
  };
  if (step === 'single') {
    if (!v.singleChecked) v.single.click();
    return true;
  }
  if (!v.singleChecked) return false;
  const coverTab = dialog => [...dialog.querySelectorAll('[role=tab]')].find(tab =>
    /^(?:正文\s*[/／]\s*本地上传|正文图片|正文配图)/.test(tab.innerText.trim()) && shown(tab));
  const dialogs = [...document.querySelectorAll('.cheetah-modal-content,[role=dialog]')].filter(el => shown(el) && coverTab(el))
    .filter((el,i,list) => !list.some(other => el !== other && el.contains(other)));
  if (step === 'confirm' && !dialogs.length && v.coverMatches) return 'ready';
  if (step === 'open') {
    if (dialogs.length) return true;
    const controls = [...v.area.querySelectorAll('button,[role=button],label,div,span')].filter(e =>
      (v.cover ? e.tagName === 'BUTTON' && e.innerText.trim() === '更换' : shown(e) && e.innerText.trim() === '选择封面'));
    const label = controls.find(e => !controls.some(other => e !== other && e.contains(other)));
    if (!label || label.disabled) return false;
    label.click(); return true;
  }
  if (dialogs.length !== 1) return false;
  const dialog = dialogs[0];
  const tab = coverTab(dialog);
  if (!tab || !shown(tab)) return false;
  if (tab.getAttribute('aria-selected') !== 'true') {
    if (step === 'pick') {
      dialog.dataset.xyyChangedCoverTab='1';
      tab.click();
    }
    return false;
  }
  const confirm = [...dialog.querySelectorAll('button')].filter(b => shown(b) && !b.disabled &&
    b.getAttribute('aria-disabled') !== 'true' && /^确定\s*[（(]\s*1\s*[)）]$/.test(b.innerText.trim()));
  function confirmSelection() {
    if (confirm.length !== 1) return false;
    if (article.directRelease) v.area.dataset.xyyCoverPending = v.firstKey;
    confirm[0].click();
    return true;
  }
  const onlyBodyImage = article.directRelease && article.blocks?.filter(block => block?.image).length === 1 &&
    /^(正文\s*[/／]\s*本地上传|正文图片|正文配图)\s*[（(]\s*1\s*[)）]$/.test(tab.innerText.trim());
  // In a fresh picker the platform can already have selected the sole body image, using a new thumbnail URL.
  if (onlyBodyImage && !dialog.dataset.xyyChangedCoverTab && confirm.length === 1) {
    return step === 'pick' || confirmSelection();
  }
  const panel = document.getElementById(tab.getAttribute('aria-controls'));
  if (!panel || !dialog.contains(panel) || !shown(panel)) return false;
  const key = raw => {
    if (!raw) return '';
    const u = new URL(raw, location.href);
    if (!['http:', 'https:'].includes(u.protocol)) return '';
    u.protocol = 'https:'; return u.href;
  };
  const sources = new Set([v.first.currentSrc, v.first.src, v.first.getAttribute('data-bjh-origin-src')].map(key).filter(Boolean));
  const items = [...panel.querySelectorAll('[class$="-imgItem"]')].map(item => ({ item, im: item.querySelector('[class*="-imgWrapper"] img') }));
  const target = items.find(({ im }) => im && sources.has(key(im.currentSrc || im.src))) ||
    (onlyBodyImage && items.length === 1 && items[0].im && items[0]);
  if (!target) return false;
  const selected = items.filter(({ item }) => {
    const checkbox = item.querySelector('[class*="-checkbox"]');
    return checkbox && [...checkbox.classList].some(c => c.endsWith('-selected'));
  });
  const other = selected.find(entry => entry !== target);
  if (other || !selected.includes(target)) {
    if (step !== 'pick') return false;
    const item = (other || target).item;
    const hit = item.querySelector('[class$="-hotArea"]');
    if (hit && shown(hit)) hit.click();
    return false; // Re-read the checkbox state before any confirmation.
  }
  if (step === 'pick') return true;
  const preview = panel.querySelector('[class$="-coverItem"] img');
  const cropper = panel.querySelector('canvas[class$="-imgCanvas"]');
  if (!article.directRelease && (!preview?.complete || !preview.naturalWidth || !sources.has(key(preview.currentSrc || preview.src)) ||
      !cropper || cropper.width < 9 || cropper.height < 9)) return false;
  return confirmSelection();
}

export async function ensureTopCover(page, article) {
  const before = await until(() => editorState(page, article), '编辑页中的标题、正文或配图与任务不一致。');
  if (!before.hasImage) throw new Error('百家号需要正文配图作为封面，请在稿件中补入要用的图片。');
  if (before.ready) return { changed: false };
  const control = step => onArticle(page, article, coverControl, step);
  if (!await control('single')) throw new Error('未找到百家号的「单图」封面设置。');
  await until(() => control('open'), '未找到百家号单图封面的选择入口。');
  await until(() => control('pick'), '封面窗口找不到与正文第一张图片对应的原图。');
  // The dialog can enable 确定 (1) before its crop is ready. Retry only the same cover dialog
  // when the platform explicitly asks for another click; never repeat a draft or release submission.
  const deadline = Date.now() + 45000;
  do {
    const confirmed = await until(() => control('confirm'), '封面窗口未能确认仅选中正文首图。');
    if (confirmed === 'ready') return { changed: true };
    const outcome = await until(() => onArticle(page, article, (v, a) => {
      const message = [...document.querySelectorAll('.cheetah-message,[role=alert]')].some(el =>
        el.checkVisibility() && /封面裁剪处理中.{0,20}稍后再点击/.test(el.innerText));
      const dialog = [...document.querySelectorAll('.cheetah-modal-content,[role=dialog]')].some(el => el.checkVisibility() &&
        !el.closest('[aria-hidden="true"],[inert],[class*="cheetah-zoom-leave"]') &&
        [...el.querySelectorAll('[role=tab]')].some(tab => /^(?:正文\s*[/／]\s*本地上传|正文图片|正文配图)/.test(tab.innerText.trim())));
      if (dialog) return message ? 'processing' : false;
      if (v?.coverMatches) return 'ready';
      if (a.directRelease && v?.first && v.singleChecked && v.cover?.complete && v.cover.naturalWidth &&
          !message && v.area.dataset.xyyCoverPending === v.firstKey) {
        v.area.dataset.xyyCoverFor = v.firstKey;
        v.area.dataset.xyyCoverSrc = v.cover.src;
        delete v.area.dataset.xyyCoverPending;
        return 'ready';
      }
      return false;
    }), article.directRelease ? '百家号尚未返回封面设置结果。' : '平台生成的封面未能与正文首图的裁剪画面核对。', 18000);
    if (outcome === 'ready') return { changed: true };
    await delay(1200);
  } while (Date.now() < deadline);
  throw new Error('百家号仍在处理首图裁剪，请稍后核对同一草稿的封面。');
}
