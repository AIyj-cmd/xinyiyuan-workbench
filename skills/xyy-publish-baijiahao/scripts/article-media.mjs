import { execFile } from 'node:child_process';
export { readIllustratedArticle } from '../../../lib/publishing-images.mjs';
import { withUploadImages } from '../../../lib/publishing-images.mjs';
import { matchesBold } from '../../../lib/publishing-format.mjs';
import { promisify } from 'node:util';

const run = promisify(execFile);
// Fingerprint the original decoded image, since the platform recompresses uploaded files.
const thumbnail = `
import base64, json, sys
from PIL import Image, ImageOps
with Image.open(sys.argv[1]) as source:
    image = ImageOps.exif_transpose(source).convert("RGBA")
    white = Image.new("RGB", image.size, "white")
    white.paste(image, mask=image.getchannel("A"))
    pixels = white.resize((32, 24), Image.Resampling.LANCZOS).tobytes()
    print(json.dumps(dict(w=image.width, h=image.height, rgb=base64.b64encode(pixels).decode())))
`;

export function withWordImages(article, work) {
  return withUploadImages(article, async (ready, paths) => {
    if (ready.directRelease || !ready.blocks) return work(ready,paths);
    const samples = {};
    for (const [hash,path] of Object.entries(paths)) {
      const {stdout} = await run('python3',['-I','-c',thumbnail,path],{timeout:12000});
      samples[hash] = JSON.parse(stdout);
    }
    return work({ ...ready,samples },paths);
  });
}

// All reads and the optional action run in one browser turn. Only local function definitions are code.
// The article, including all user text, is passed as serialized data.
export function onArticle(page, article, action, ...args) {
  const source = '(' + action.toString() + ')((' + inspectArticle.toString() + ')(a,' + matchesBold.toString() + '), a, ...args)';
  return page.evaluate('((a,...args) => ' + source + ')(...' + JSON.stringify([article, ...args]) + ')');
}

// Evaluated inside the official editor or private preview. Match the body before using any controls.
function inspectArticle(article, matchesBold) {
  if (location.origin !== 'https://baijiahao.baidu.com') return null;
  const preview = location.pathname === '/builder/preview/s';
  if (!preview && location.pathname !== '/builder/rc/edit') return null;
  const visible = el => el?.checkVisibility() && el.getBoundingClientRect().width > 0;
  const norm = s => s.replaceAll('\u00a0', ' ').replace(/[\u200b\u200d\ufeff]/g, '').trim();
  const titles = [...document.querySelectorAll(preview ? 'h1,#only-title' : '[data-testid="news-title-input"] [contenteditable="true"]')];
  if (!titles.some(e => visible(e) && norm(e.innerText) === article.title)) return null;
  const root = preview ? document.querySelector('#ui-content') : document.querySelector('iframe[id^=ueditor_]')?.contentDocument?.body;
  if (!root || (preview ? !visible(root) : !root.isContentEditable) || root.querySelector('video,audio,table,embed,object')) return null;

  const expected = article.blocks || article.body.split(/\r?\n/).map(norm).filter(Boolean);
  function coverState(first, picturesMatch) {
    const area = document.querySelector('.cover-radio-group')?.closest('.cheetah-form-item-control-input-content');
    const single = [...(area?.querySelectorAll('.cover-radio-group label') || [])].find(e => e.innerText.trim() === '单图');
    const covers = [...(area?.querySelectorAll('img[class$="-coverImg"]') || [])].filter(visible);
    const cover = covers.length === 1 && covers[0];
    const singleChecked = Boolean(single?.querySelector('input:checked'));
    const firstKey = first && JSON.stringify([article.title, first.getAttribute('data-bjh-origin-src') || first.src]);
    const applied = area?.dataset.xyyCoverFor === firstKey && area?.dataset.xyyCoverSrc === cover?.src;
    const coverMatches = Boolean(first && singleChecked && cover?.naturalHeight && (article.directRelease ?
      (expected.filter(b=>typeof b !== 'string').length === 1 || applied || cover.src === first.src) : picturesMatch(cover,first)));
    return { preview: false, area, single, singleChecked, first, firstKey, cover, coverMatches };
  }
  if (article.directRelease && !preview) {
    const images = [...root.querySelectorAll('img[data-bjh-type="IMG"]')];
    const required = expected.filter(block => typeof block !== 'string').length;
    // The queue supplies the original files and their positions. The platform owns image processing.
    if (images.length !== required || (expected.some(b => typeof b === 'string') && !root.innerText.trim())) return null;
    return coverState(images[0], null);
  }
  const actual = [];
  function walk(el) {
    if (el.nodeType === 3) { if (norm(el.textContent)) actual.push(norm(el.textContent)); return; }
    if (el.nodeType !== 1 || !visible(el) || el.matches('script,style')) return;
    if (!preview && el.matches('.bjh-image-caption') && ['', '请点击输入图片描述（最多18字）'].includes(norm(el.innerText))) return;
    if (el.matches('img')) { actual.push(el); return; }
    if (!preview && el.matches('.bjh-image-container')) {
      actual.push(...el.querySelectorAll('img[data-bjh-type="IMG"]')); return;
    }
    if (!el.querySelector('img') && (el.matches('p,h1,h2,h3,h4,li') || !el.childElementCount)) {
      actual.push(...el.innerText.split(/\r?\n/).map(norm).filter(Boolean)); return;
    }
    for (const child of el.childNodes) walk(child);
  }
  for (const child of root.childNodes) walk(child);
  if (actual.length !== expected.length) return article.diagnose ? {issue:'正文区块数量 ' + actual.length + '/' + expected.length} : null;
  if (!matchesBold(root, article)) return article.diagnose ? {issue:'正文加粗范围不符'} : null;

  const canvas = article.directRelease ? null : document.createElement('canvas');
  if (canvas) { canvas.width = 32; canvas.height = 24; }
  const ctx = canvas?.getContext('2d', { willReadFrequently: true });
  function sample(im, crop) {
    if (!im?.complete || !im.naturalWidth || !ctx) return null;
    const w = im.naturalWidth, h = im.naturalHeight;
    const sw = crop ? Math.min(w, h * crop) : w;
    const sh = crop ? Math.min(h, w / crop) : h;
    ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 32, 24);
    ctx.imageSmoothingQuality = 'high';
    try {
      ctx.drawImage(im, (w - sw) / 2, (h - sh) / 2, sw, sh, 0, 0, 32, 24);
      return ctx.getImageData(0, 0, 32, 24).data.filter((_, i) => i % 4 !== 3);
    } catch { return null; }
  }
  function samePicture(a, b) {
    if (!a || !b || !a.length || a.length !== b.length) return false;
    let total = 0, large = 0;
    for (let i = 0; i < a.length; i++) {
      const delta = Math.abs(a[i] - b[i]);
      total += delta;
      if (delta > 24) large++;
    }
    return total / a.length <= 4 && large / a.length <= 0.025;
  }
  let first;
  for (const [i, block] of expected.entries()) {
    if (typeof block === 'string') { if (actual[i] !== norm(block)) return article.diagnose ? {issue:'第 ' + (i+1) + ' 个段落文字不符'} : null; continue; }
    const im = actual[i], ref = article.samples?.[block.image];
    if (im?.tagName !== 'IMG' || !im.complete || !im.naturalWidth) return null;
    if (!article.directRelease && (!ref || Math.abs((im.naturalWidth / im.naturalHeight) / (ref.w / ref.h) - 1) > 0.01 ||
        !samePicture(sample(im), Uint8Array.from(atob(ref.rgb), c => c.charCodeAt(0))))) return null;
    first ??= im;
  }
  if (preview) return { preview: true };
  return coverState(first, (cover, first) => samePicture(sample(cover), sample(first, cover.naturalWidth / cover.naturalHeight)));
}
