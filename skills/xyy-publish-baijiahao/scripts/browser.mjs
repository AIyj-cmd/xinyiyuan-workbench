import { randomUUID } from 'node:crypto';
import { imageDialog, confirmInlineImage } from './inline-upload.mjs';
import { insertArticleText } from '../../../lib/publishing-format.mjs';
import { onArticle } from './article-media.mjs';
import { editorState, ensureTopCover } from './cover.mjs';
export { readIllustratedArticle, withWordImages } from './article-media.mjs';
import { matchAccount, readable, until } from '../../../lib/publishing-browser.mjs';
export { makePage, readable } from '../../../lib/publishing-browser.mjs';

const origin = 'https://baijiahao.baidu.com';
const editorPath = '/builder/rc/edit';
const listPath = '/builder/rc/content';
const titleField = '[data-testid="news-title-input"] [contenteditable="true"]';
const bodyFrame = 'iframe[id^="ueditor_"]';

export const checkAccount = (page, binding) => matchAccount(page, binding, {
  url: origin + '/builder/rc/settings/accountSet', platformId: 'baijiahao', name: '百家号',
});

export function draftListUrl(number = 1) {
  const url = new URL(listPath, origin);
  url.search = new URLSearchParams({ currentPage: String(number), pageSize: '10', search: '', type: '', collection: 'draft', startDate: '', endDate: '' });
  return url.href;
}

function readList(title, number) {
  const url = new URL(location.href);
  const value = key => url.searchParams.get(key);
  if (url.origin !== 'https://baijiahao.baidu.com' || url.pathname !== '/builder/rc/content' ||
      value('collection') !== 'draft' || value('search') !== '' || value('currentPage') !== String(number) ||
      document.querySelector('[role=tab][id$="-tab-draft"]')?.ariaSelected !== 'true' ||
      document.querySelector('input[placeholder*="标题"]')?.value !== '') return null;
  const list = document.querySelector('[class$="_articleList"]');
  const rows = [...(list?.querySelectorAll('[class$="_articleItem"]') ?? [])];
  const empty = [...document.querySelectorAll('.cheetah-empty-description')].some(el => el.checkVisibility() && el.innerText.trim() === '暂无数据');
  const next = document.querySelector('.cheetah-pagination-next');
  const busy = document.querySelector('.cheetah-spin-spinning,[aria-busy="true"]');
  if (busy?.checkVisibility() || (!rows.length && !empty) || (rows.length && !next)) return null;
  if (number > 1 && document.querySelector('.cheetah-pagination-item-active')?.innerText.trim() !== String(number)) return null;
  const matches = [];
  for (const row of rows) {
    const link = row.querySelector('[class$="_articleTitle"] .title a');
    if (!link) throw new Error('草稿列表的标题结构已变化，请核对页面。');
    if (link.innerText.trim() === title) matches.push(link.href);
  }
  return { matches, more: Boolean(next && !next.classList.contains('cheetah-pagination-disabled') && next.getAttribute('aria-disabled') !== 'true') };
}

export async function findDraftEntry(page, title) {
  const matches = [];
  for (let number = 1; ; number++) {
    await page.goto(draftListUrl(number), { waitUntil: 'none' });
    const result = await until(() => page.evaluate(readList, title, number), '未能读取百家号「作品管理 → 草稿」列表。');
    matches.push(...result.matches.map(href => ({ href, pageNumber: number })));
    if (matches.length > 1) throw new Error('草稿箱有多篇完全同名的稿件，请在平台核对后重试。');
    if (!result.more) {
      if (!matches.length) return null;
      const link = new URL(matches[0].href);
      if (!['https:', 'http:'].includes(link.protocol) || link.hostname !== 'baijiahao.baidu.com' || link.port ||
          link.username || link.password || link.pathname !== '/builder/preview/s' || !link.searchParams.get('id')) {
        throw new Error('同名草稿的预览入口已变化，请在平台核对。');
      }
      link.protocol = 'https:';
      return { link: link.href, pageNumber: matches[0].pageNumber };
    }
  }
}

export async function findDraft(page, title) {
  return (await findDraftEntry(page, title))?.link ?? null;
}

function readEditor(titleSelector, frameSelector) {
  if (location.origin !== 'https://baijiahao.baidu.com' || location.pathname !== '/builder/rc/edit') return null;
  const titles = document.querySelectorAll(titleSelector);
  const frames = document.querySelectorAll(frameSelector);
  const body = frames[0]?.contentDocument?.body;
  if (titles.length !== 1 || frames.length !== 1 || !titles[0].checkVisibility() || !body?.isContentEditable) return null;
  return { imageCount: body.querySelectorAll('img[data-bjh-type="IMG"]').length, title: titles[0].innerText.trim(), body: body.innerText, hasMedia: !!body.querySelector('img,video,audio,table,embed,object') };
}

export async function openBlankEditor(page) {
  await page.goto(origin + editorPath + '?type=news', { waitUntil: 'none' });
  const state = await until(() => page.evaluate(readEditor, titleField, bodyFrame), '未找到百家号图文编辑器的标题和正文。');
  if (state.title || readable(state.body) || state.hasMedia) throw new Error('编辑器已经有内容，请先处理平台恢复的草稿。');
}

// Follow the edit action of the exact matched draft, retaining the platform-provided URL in this managed tab.
export async function openDraftEditor(page, draft, article) {
  const id = new URL(draft.link).searchParams.get('id');
  await page.goto(draftListUrl(draft.pageNumber), { waitUntil: 'none' });
  await until(() => page.evaluate(readList, article.title, draft.pageNumber), '百家号草稿列表未就绪。');
  const route = await page.evaluate(async (title, id) => {
    const u = new URL(location.href);
    if (u.origin !== 'https://baijiahao.baidu.com' || u.pathname !== '/builder/rc/content' ||
        u.searchParams.get('collection') !== 'draft' || document.querySelector('[role=tab][id$="-tab-draft"]')?.ariaSelected !== 'true') return null;
    const rows = [...document.querySelectorAll('[class$="_articleItem"]')].filter(r => {
      const a = r.querySelector('[class$="_articleTitle"] .title a');
      return a?.innerText.trim() === title && new URL(a.href).searchParams.get('id') === id;
    });
    if (rows.length !== 1) return null;
    const edits = [...rows[0].querySelectorAll('[class$="_actions_edit"] .article-action-btn')].filter(
      e => e.checkVisibility() && /^(编辑|修改)$/.test(e.innerText.trim()));
    if (edits.length !== 1) return null;
    const open = window.open;
    let timer;
    try {
      return await new Promise(resolve => {
        window.open = function (url, ...args) {
          const target = new URL(url, location.href);
          if (target.origin !== location.origin || target.pathname !== '/builder/rc/edit') return open.call(this, url, ...args);
          resolve(target.searchParams.get('article_id') === id ? target.href : null);
          return null;
        };
        timer = setTimeout(() => resolve(null), 4500);
        edits[0].click();
      });
    } finally { clearTimeout(timer); window.open = open; }
  }, article.title, id);
  if (!route) throw new Error('未能从同一百家号草稿取得匹配的修改入口。');
  await page.goto(route, { waitUntil: 'none' });
  await until(() => onArticle(page, article, (v, a, id) => v && !v.preview &&
    new URL(location.href).searchParams.get('article_id') === id, id), '草稿编辑页与原稿标识、标题、正文或配图不符。');
}

// Place the caret in a blank paragraph at the image's intended position, between verified text paragraphs.
function imageSlot(title, before, after, inserted) {
  if (location.origin !== 'https://baijiahao.baidu.com' || location.pathname !== '/builder/rc/edit' ||
      document.querySelector('[data-testid="news-title-input"] [contenteditable=true]')?.innerText.trim() !== title) return false;
  const doc = document.querySelector('iframe[id^="ueditor_"]')?.contentDocument;
  const body = doc?.body;
  if (!body?.isContentEditable || body.querySelectorAll('img[data-bjh-type="IMG"]').length !== inserted) return false;
  const norm = s => s.replace(/[\u200b\u200d\ufeff]/g, '').replaceAll('\u00a0', ' ').trim();
  const children = [...body.children];
  const text = children.filter(e => !e.matches('.bjh-image-container,.bjh-image-caption') && !e.querySelector('img') && norm(e.innerText));
  const expected = [...before, ...after];
  if (text.length !== expected.length || !text.every((e, i) => norm(e.innerText) === expected[i])) return false;
  const caret = (el, start) => {
    const r = doc.createRange(); r.selectNodeContents(el); r.collapse(start);
    const sel = doc.getSelection(); sel.removeAllRanges(); sel.addRange(r);
  };
  body.focus();
  const next = text[before.length];
  if (next) {
    const existingBlank = next.previousElementSibling;
    if (existingBlank?.tagName === 'P' && !norm(existingBlank.innerText) && !existingBlank.querySelector('img') &&
        !existingBlank.matches('.bjh-image-caption,.bjh-image-container')) {
      caret(existingBlank,true); return true;
    }
    caret(next, true);
    if (!doc.execCommand('insertParagraph')) return false;
    const following = [...body.children].find(e => e.contains(doc.getSelection().anchorNode));
    const blank = following?.previousElementSibling;
    if (!blank || norm(blank.innerText) || blank.querySelector('img') || blank.matches('.bjh-image-caption')) return false;
    caret(blank, true);
  } else {
    const last = body.lastElementChild;
    if (!last) { caret(body, true); return true; }
    if (last.matches('.bjh-image-caption,.bjh-image-container') || last.querySelector('img')) {
      // Captions may be non-editable. Keep the next upload outside the previous picture.
      const blank = doc.createElement('p');
      blank.append(doc.createElement('br'));
      body.append(blank);
      caret(blank, true);
    } else if (norm(last.innerText)) {
      caret(last, false);
      if (!doc.execCommand('insertParagraph')) return false;
    } else caret(last, true);
  }
  return body.contains(doc.getSelection().anchorNode);
}

async function insertImages(page, article, files, existing = 0, adoptDialog = false) {
  let inserted = 0;
  for (const [i, block] of article.blocks.entries()) {
    if (typeof block === 'string') continue;
    const count = ++inserted;
    if (count <= existing) continue;
    const marker = randomUUID();
    if (adoptDialog) {
      const adopted = await until(() => page.evaluate(imageDialog, article.title, 'adopt', marker), '正文图片弹窗已经变化。', 4000);
      if (adopted === 'needs-file') await page.setFileInput([files[block.image]], '[data-xyy-upload-panel="' + marker + '"] input[type=file][accept*="image"]');
      adoptDialog = false;
    } else {
      const text = parts => parts.filter(b => typeof b === 'string');
      if (!await page.evaluate(imageSlot, article.title, text(article.blocks.slice(0, i)), text(article.blocks.slice(i + 1)), count - 1))
        throw new Error('无法确认 Word 配图的插入位置，已保留编辑页。');
      const marked = await page.evaluate(marker => {
        const button = [...document.querySelectorAll('.edui-for-insertimage .edui-button-body')].find(e=>e.checkVisibility() && e.getBoundingClientRect().width);
        if (!button) return false;
        button.dataset.xyyImageButton = marker;
        button.click();
        return true;
      }, marker);
      if (!marked) throw new Error('未找到百家号图文工具栏的图片按钮。');
      const claim = () => page.evaluate(imageDialog, article.title, 'claim', marker);
      try { await until(claim, '等待本地图片窗口。', 2800); }
      catch {
        if (await page.evaluate(imageDialog,article.title,'inspect','') === 'closed')
          await page.click('[data-xyy-image-button="' + marker + '"]');
        await until(claim, '未找到百家号正文图片的上传控件。', 6500);
      }
      await page.setFileInput([files[block.image]], '[data-xyy-upload-panel="' + marker + '"] input[type=file][accept*="image"]');
    }
    await confirmInlineImage(page, article.title, marker);
    await until(() => page.evaluate(count => {
      const imgs = document.querySelector('iframe[id^="ueditor_"]')?.contentDocument?.querySelectorAll('img[data-bjh-type="IMG"]');
      return imgs?.length === count && [...imgs].every(im => im.complete && im.naturalWidth);
    }, count), '编辑器尚未显示已上传的正文配图。');
  }
}

export async function savePrivateDraft(page, article) {
  const saved = await onArticle(page, article, (v, a) => {
    if (!v || v.preview || (a.blocks && !v.coverMatches) ||
        [...document.querySelectorAll('[role=dialog],.cheetah-modal-content')].some(el => el.checkVisibility())) return false;
    const buttons = [...document.querySelectorAll('button')].filter(b => b.checkVisibility() && b.innerText.trim() === '存草稿' &&
      !b.disabled && b.getAttribute('aria-disabled') !== 'true');
    if (buttons.length !== 1) return false;
    buttons[0].click(); return true;
  });
  if (!saved) throw new Error('稿件、封面或「存草稿」按钮尚未核对，已保留编辑页。');
}

// Call only after checking the bound account and reserving this title in the local journal.
async function fillEmptyEditor(page, article, hasTitle) {
  if (!hasTitle) await page.typeText(titleField, article.title);
  const focusBody = () => page.evaluate((selector,title,direct) => {
    const frame = document.querySelector(selector), doc = frame?.contentDocument, body = doc?.body;
    if (location.origin !== 'https://baijiahao.baidu.com' || location.pathname !== '/builder/rc/edit' ||
        document.querySelector('[data-testid="news-title-input"] [contenteditable=true]')?.innerText.trim() !== title ||
        !body?.isContentEditable) return false;
    body.focus({preventScroll:true});
    const range = doc.createRange(); range.selectNodeContents(body); range.collapse(false);
    const selection = doc.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    return (direct || (document.activeElement === frame && doc.activeElement === body)) && body.contains(selection.anchorNode);
  }, bodyFrame,article.title,Boolean(article.directRelease));
  if (!await focusBody()) {
    await page.click(bodyFrame);
    if (!await focusBody()) throw new Error('正文编辑区未获得输入焦点，已保留编辑页。');
  }
  await insertArticleText(page, article, 'baijiahao');
}

// Prepare the current queue slot in place. An interrupted upload may already contain all text and some images.
export async function prepareArticleEditor(page, article, files, { allowPendingImage = false } = {}) {
  const state = await until(() => page.evaluate(readEditor, titleField, bodyFrame), '未找到当前百家号图文编辑器。');
  const emptyBody = !readable(state.body) && !state.hasMedia;
  let remainingDialog = false;
  if (emptyBody && (!state.title || state.title === article.title)) {
    await fillEmptyEditor(page, article, Boolean(state.title));
  } else {
    if (state.title !== article.title) throw new Error('百家号编辑器中是另一篇稿件，已保留原内容。');
    if (article.directRelease && (await editorState(page, article))?.ready) return;
    let count = 0;
    const partial = article.blocks ? { ...article, blocks:article.blocks.filter(b => typeof b === 'string' || ++count <= state.imageCount) } : article;
    if (state.imageCount > count || !await editorState(page, partial)) {
      const detail = await onArticle(page, { ...partial, diagnose:true }, v => v?.issue);
      throw new Error('本篇编辑页核对失败。' + (detail || '标题、正文或插图与排期快照不符。'));
    }
    const modal = await page.evaluate(imageDialog, article.title, 'inspect', '');
    if (modal !== 'closed' && !(article.directRelease && state.imageCount === count)) {
      if (!allowPendingImage || !['pending','ready','select-local'].includes(modal) || state.imageCount >= count)
        throw new Error('编辑器存在尚未核对的弹窗，请核对当前稿件。');
      remainingDialog = true;
    }
  }
  if (article.blocks) {
    await insertImages(page, article, files, state.imageCount, remainingDialog);
    await ensureTopCover(page, article);
  } else if (!await editorState(page, article)) throw new Error('编辑器正文与本篇任务不符。');
}

export async function writeDraft(page, article, files) {
  await prepareArticleEditor(page, article, files);
  await savePrivateDraft(page, article);
}

export async function verifyPreview(page, link, article) {
  await page.goto(link, { waitUntil: 'none' });
  const id = new URL(link).searchParams.get('id');
  return until(() => onArticle(page, article, (v, a, id) => v?.preview === true &&
    new URL(location.href).searchParams.get('id') === id, id),
  '已找到同名草稿，但预览中的文字、图片或位置与任务未能核对一致。');
}

export async function verifyDraftCover(list, editor, article, link) {
  const draft = await findDraftEntry(list, article.title);
  if (draft?.link !== link) throw new Error('同名草稿的条目已变化，请核对原稿。');
  await openDraftEditor(editor, draft, article);
  const { changed } = await ensureTopCover(editor, article);
  if (changed) {
    await savePrivateDraft(editor, article);
    // The editing tab stays open while another managed tab verifies the persisted cover.
    await until(async () => {
      const again = await findDraftEntry(list, article.title);
      if (again?.link !== link) throw new Error('保存后未找到同一份百家号草稿。');
      await openDraftEditor(list, again, article);
      return (await editorState(list, article))?.ready;
    }, '从草稿箱重新打开后，封面与正文首图不一致。', 45000);
    return;
  }
  if (!(await editorState(editor, article))?.ready) throw new Error('从草稿箱重新打开后，封面与正文首图不一致。');
}
