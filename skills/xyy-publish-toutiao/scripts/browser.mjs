import { evaluateBold, insertArticleText } from '../../../lib/publishing-format.mjs';
import { matchAccount, readable, until } from '../../../lib/publishing-browser.mjs';
export { readIllustratedArticle, withUploadImages as withWordImages } from '../../../lib/publishing-images.mjs';
import { Page } from '@jackwener/opencli/browser/page';

// Keep ordinary Chrome navigation within the tab leased to this OpenCode session.
export function makePage(session, profile) {
  const page = new Page(session, 1800, profile, 'background');
  page.goto = async url => {
    if (new URL(url).origin !== origin) throw new Error('头条创作页面地址不符。');
    if (!page.getActivePage()) {
      const leased = (await page.tabs()).find(tab => tab.url?.startsWith(origin + '/'));
      if (leased) page.setActivePage(leased.page);
      else { page.setActivePage(await page.newTab(url)); return; }
    }
    await page.evaluate(target => {
      setTimeout(() => location.assign(target), 0);
      return true;
    }, url);
  };
  return page;
}

export const origin = 'https://mp.toutiao.com';
export const draftPath = '/profile_v4/manage/draft';
export const worksPath = '/profile_v4/manage/content/all';
export const editPath = '/profile_v4/graphic/publish';
const titleField = '.publish-editor-title textarea[placeholder*="标题"]';
const bodyField = '.syl-editor .ProseMirror[contenteditable="true"]';

export const checkAccount = (page, binding) => matchAccount(page, binding, {
  url: origin + '/', platformId: 'toutiao', name: '头条号',
});

export function readEditor() {
  if (location.origin !== 'https://mp.toutiao.com' || location.pathname !== '/profile_v4/graphic/publish') return null;
  const title = document.querySelector('.publish-editor-title textarea[placeholder*="标题"]');
  const body = document.querySelector('.syl-editor .ProseMirror[contenteditable="true"]');
  if (!title?.checkVisibility() || !body?.checkVisibility()) return null;
  const lines = [], imagesAt = [];
  for (const block of body.children) {
    if (block.querySelector('img')) { imagesAt.push(lines.length); continue; }
    const copy = block.cloneNode(true);
    copy.querySelectorAll('.syl-placeholder,.ProseMirror-widget,[contenteditable=false]').forEach(el => el.remove());
    const line = copy.textContent.replace(/[\u200b\ufeff]/g,'').trim();
    if (line) lines.push(line);
  }
  return { title:title.value, body:lines.join('\n'), imagesAt, media:!!body.querySelector('img,video,iframe,table') };
}

function textOf(article) {
  return article.blocks?.filter(b => typeof b === 'string').join('\n') ?? article.body;
}

export async function verifyEditor(page, article) {
  let line = 0;
  const imagePositions = (article.blocks || []).flatMap(block => typeof block === 'string' ? (line++, []) : [line]);
  await until(async () => {
    const state = await page.evaluate(readEditor);
    return state && state.title === article.title && readable(state.body) === readable(textOf(article)) &&
      JSON.stringify(state.imagesAt) === JSON.stringify(imagePositions) &&
      (!article.bold || await evaluateBold(page, (matches, a) =>
        matches(document.querySelector('.syl-editor .ProseMirror'), a), article));
  }, '头条编辑页的图文尚未与任务快照一致。');
}

export async function openBlankEditor(page) {
  await page.goto(origin + editPath, { waitUntil: 'none' });
  const state = await until(() => page.evaluate(readEditor), '未找到头条图文编辑器。');
  if (state.title || readable(state.body) || state.media) throw new Error('头条恢复了已有内容，请先核对原草稿。');
}

function imagePosition(before, ordinal) {
  const root = document.querySelector('.syl-editor .ProseMirror');
  if (!root) return null;
  let lines = 0, images = 0;
  for (const row of root.children) {
    if (row.querySelector('img')) { images++; continue; }
    const blank = !row.textContent.replace(/[\s\u200b\ufeff]/g,'');
    if (lines === before && images === ordinal) {
      root.focus({preventScroll:true});
      row.scrollIntoView({block:'center',behavior:'instant'});
      const range = document.createRange(); range.selectNodeContents(row); range.collapse(true);
      const sel = document.getSelection(); sel.removeAllRanges(); sel.addRange(range);
      return true;
    }
    if (!blank) lines++;
  }
  return false;
}

async function uploadImage(page, file, before, ordinal) {
  const input = '.mp-ic-img-drawer .upload-image-panel .btn-upload-handle input[type=file]';
  if (!await page.evaluate(sel => Boolean(document.querySelector(sel)), input)) {
    if (!await page.evaluate(imagePosition, before, ordinal)) throw new Error('未找到本篇正文插图位置。');
    const button = '.syl-toolbar-tool.image.static button';
    const opened = await page.evaluate(selector => {
      const b = document.querySelector(selector); if (!b || b.disabled) return false;
      b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true,view:window}));
      b.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,cancelable:true,view:window}));
      b.click();
      return true;
    },button);
    if (!opened) throw new Error('头条尚未启用正文图片按钮。');
  }
  try {
    await until(() => page.evaluate(sel => Boolean(document.querySelector(sel)), input),'头条图片上传控件未出现。',5000);
  } catch(error) {
    const detail=await page.evaluate(()=>({
      files:[...document.querySelectorAll('input[type=file]')].map(e=>[e.className,e.parentElement.className,e.accept]),
      panel:[...document.querySelectorAll('[role=dialog],.byte-drawer,[class*="img-drawer"],[class*="image-panel"],[class*="popover-content"],.byte-modal')].filter(e=>e.checkVisibility()).map(e=>[e.className,e.innerText.slice(0,230)]).slice(-4),
      toolbar:document.querySelector('.syl-toolbar-tool.image.static')?.innerText,
      actions:[...document.querySelectorAll('button')].filter(b=>b.checkVisibility()).map(b=>b.innerText.trim()).filter(Boolean).slice(-14)
    }));
    throw new Error(error.message+JSON.stringify(detail));
  }
  const hasImage = await page.evaluate(() => !!document.querySelector('.mp-ic-img-drawer .upload-image-panel img'));
  if (!hasImage) await page.setFileInput([file],input);
  await until(() => page.evaluate(() => {
    const panel = document.querySelector('.mp-ic-img-drawer .upload-image-panel');
    const confirm = [...(panel?.querySelectorAll('.confirm-btns button') || [])].find(el => el.innerText.trim() === '确定' && !el.disabled);
    if (!confirm || !panel.querySelector('img')) return false;
    confirm.click(); return true;
  }), '头条尚未完成本张图片上传。');
  await until(async () => (await page.evaluate(readEditor))?.imagesAt.length > ordinal, '头条尚未将图片插入正文。',9000);
}

export async function writeDraft(page, article, files = {}) {
  let state = await page.evaluate(readEditor);
  if (!state || (state.title && state.title !== article.title)) throw new Error('当前头条编辑页已有其他稿件。');
  if (!state.title) {
    if (state.body || state.media) throw new Error('请保留编辑页已有的未命名稿件。');
    await page.typeText(titleField, article.title);
  }
  if (!state.body && !state.media) {
    await page.evaluate(sel => document.querySelector(sel)?.focus(),bodyField);
    await insertArticleText(page, article, 'toutiao');
    state = await until(async () => { const s = await page.evaluate(readEditor); return s?.body && s; },'头条尚未载入本篇正文。',6500);
  } else if (readable(state.body) !== readable(textOf(article))) {
    throw new Error('当前编辑页中同名稿件的正文不同。');
  }
  let lines = 0, ordinal = 0;
  for (const block of article.blocks ?? []) {
    if (typeof block === 'string') { lines++; continue; }
    if (ordinal >= state.imagesAt.length) await uploadImage(page, files[block.image], lines, ordinal);
    ordinal++;
  }
  if (!article.directRelease) await verifyEditor(page,article);
}

// Runs in the visible creator UI. Only a recognized list or an explicit empty state counts.
export function inspectList(path, title, action, targetPage) {
  if (location.origin !== 'https://mp.toutiao.com' || location.pathname !== path) return null;
  const drafts = path === '/profile_v4/manage/draft';
  if (!drafts && path !== '/profile_v4/manage/content/all') return null;
  const scope = drafts ? document.querySelector('.draft-page') : document;
  if (!scope || scope.querySelector('[aria-busy="true"],.byte-spin-loading,.article-card-skeleton')) return null;
  const visible = el => el?.checkVisibility() && el.getBoundingClientRect().width > 0;
  const pager = scope.querySelector('.fake-pagination,.byte-pagination') || document.querySelector('.content-pagination');
  const active = pager?.querySelector('.fake-pagination-item.active,.byte-pagination-item-active,[aria-current="page"]');
  const number = pager ? Number(active?.textContent.trim()) : 1;
  if (!Number.isInteger(number) || number < 1) return null;
  const next = pager?.querySelector('.fake-pagination-item:last-child,.byte-pagination-next');
  const more = !!next && visible(next) && !next.matches('.disabled,.byte-pagination-disabled,[aria-disabled="true"],[disabled]');
  const cards = [...scope.querySelectorAll('.article-card-wrap,.draft-card,.draft-item,.article-item')].filter(visible);
  const titleElement = c => c.querySelector('.title-wrap .title,.title,.article-title,.draft-title');
  const names = cards.map(c => titleElement(c)?.innerText.trim());
  if (!names.length && !(visible(scope.querySelector('.byte-empty-description')) &&
        /暂无草稿|暂无作品|暂无内容/.test(scope.querySelector('.byte-empty-description').innerText))) return null;
  if (names.some(n => !n)) return null;
  if (action === 'next') {
    if (number + 1 !== targetPage || !more) return null;
    next.click();
    return true;
  }
  const matching = cards.filter((_, i) => names[i] === title);
  if (action === 'edit') {
    if (!drafts || number !== targetPage || matching.length !== 1) return false;
    const card = matching[0];
    const controls = [...card.querySelectorAll('a,button,[role=button],.operation,.action-item,span')].filter(el =>
      visible(el) && !el.children.length && /^(编辑|继续编辑|修改)$/.test(el.innerText.trim()));
    const control = controls.length === 1 ? controls[0] : titleElement(card)?.closest('a[href]');
    if (!control || controls.length > 1) return false;
    const href = control.closest('a[href]')?.getAttribute('href');
    if (href && !href.startsWith('javascript:') && href !== '#') {
      const url = new URL(href, location.href);
      if (url.origin !== location.origin || url.pathname !== '/profile_v4/graphic/publish') return false;
    }
    control.click();
    return true;
  }
  return { number, more, matches: matching.length, signature: JSON.stringify(names) };
}

async function listPage(page, path, title, number, previous) {
  return until(async () => {
    const data = await page.evaluate(inspectList, path, title, 'read', number);
    return data?.number === number && data.signature !== previous && data;
  }, '头条列表未显示可核对的稿件或明确的空列表。');
}

export async function openListPage(page, path, number = 1, title = '') {
  if (![draftPath, worksPath].includes(path) || !Number.isInteger(number) || number < 1) throw new Error('列表页参数无效。');
  await page.goto(origin + path, { waitUntil: 'none' });
  let state = await listPage(page, path, title, 1);
  while (state.number < number) state = await advance(page, path, title, state);
  return state;
}

async function advance(page, path, title, state) {
  const number = state.number + 1;
  if (!state.more || !(await page.evaluate(inspectList, path, title, 'next', number)))
    throw new Error('头条列表未能翻到指定页。');
  return listPage(page, path, title, number, state.signature);
}

export async function findDraft(page, title) {
  let state = await openListPage(page, draftPath, 1, title);
  let entry = null;
  for (;;) {
    if (state.matches > 1 || (state.matches && entry)) throw new Error('头条草稿箱有多个同名稿件，请先核对。');
    if (state.matches) entry = { title, pageNumber: state.number };
    if (!state.more) return entry;
    state = await advance(page, draftPath, title, state);
  }
}

export async function verifyPreview(page, entry, article) {
  if (entry.title !== article.title) throw new Error('草稿标题与任务不符。');
  await openListPage(page, draftPath, entry.pageNumber, entry.title);
  const before = new Set((await page.tabs()).map(t => t.page));
  const listTab = page.getActivePage();
  if (!(await page.evaluate(inspectList, draftPath, entry.title, 'edit', entry.pageNumber)))
    throw new Error('头条草稿箱未显示唯一可识别的图文编辑入口。');
  const tab = await until(async () => {
    const editors = (await page.tabs()).filter(t => {
      try {
        const u = new URL(t.url);
        return (t.page === listTab || !before.has(t.page)) && u.origin === origin && u.pathname === editPath;
      } catch { return false; }
    });
    return editors.length === 1 && editors[0];
  }, '未找到本次打开的头条草稿编辑页。');
  page.setActivePage(tab.page);
  await verifyEditor(page, article);
}
