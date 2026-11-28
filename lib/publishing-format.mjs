import { publishingParagraphs } from './publishing-text-blocks.mjs';

// The same visible text/ranges feed both editor insertion and independent draft readback.
export function formattedArticle(title, body, tokens, imageKey) {
  const blocks = [], bold = {};
  let lineNumber = 0, hasImages = false;
  const unsupported = () => new Error(imageKey
    ? '支持段落、标题、列表、表格、加粗及稿件库 Word 配图。请先处理外链或其他排版。'
    : '此渠道支持文字段落、标题、列表、表格及加粗。请先处理图片、链接或其他排版。');
  for (const children of publishingParagraphs(tokens,unsupported)) {
    let line = '', ranges = [], depth = 0;
    function flush() {
      const trimmed = line.trim();
      if (trimmed) {
        const start = line.length - line.trimStart().length;
        const adjusted = ranges.map(([a,b]) => [Math.max(0, a-start), Math.min(trimmed.length, b-start)])
          .filter(([a,b]) => a < b);
        if (adjusted.length) bold[lineNumber] = adjusted;
        lineNumber++;
        blocks.push(trimmed);
      }
      line = ''; ranges = [];
    }
    for (const child of children) {
      if (child.type === 'strong_open') { depth++; continue; }
      if (child.type === 'strong_close') { depth--; continue; }
      if (child.type === 'text') {
        if (depth && child.content) {
          const last = ranges.at(-1);
          if (last?.[1] === line.length) last[1] += child.content.length;
          else ranges.push([line.length, line.length + child.content.length]);
        }
        line += child.content;
        continue;
      }
      if (['softbreak','hardbreak'].includes(child.type)) { flush(); continue; }
      const image = child.type === 'image' && imageKey?.(child.attrGet('src'));
      if (!image) throw unsupported();
      flush(); hasImages = true;
      blocks.push({ image });
    }
    flush();
  }
  return { title, body: hasImages ? body : blocks.join('\n\n'),
    ...(hasImages && { blocks }), ...(Object.keys(bold).length && { bold }) };
}

export async function insertArticleText(page, article, platform) {
  const lines = article.blocks?.filter(b => typeof b === 'string') ?? article.body.split(/\r?\n/).filter(s => s.trim());
  const imageSlots = platform === 'toutiao' && article.blocks?.map(b => typeof b !== 'string');
  if (!article.bold && !article.directRelease && !imageSlots) {
    const text = article.blocks ? lines.join('\n') : article.body;
    if (text) await page.insertText(text);
    return;
  }
  const inserted = await page.evaluate((platform, title, lines, bold, direct, imageSlots) => {
    const bj = platform === 'baijiahao';
    const target = bj ? 'https://baijiahao.baidu.com/builder/rc/edit' : 'https://mp.toutiao.com/profile_v4/graphic/publish';
    if (location.origin + location.pathname !== target) return false;
    const frame = bj && document.querySelector('iframe[id^=ueditor_]');
    const root = bj ? frame?.contentDocument?.body : document.querySelector('.syl-editor .ProseMirror');
    const heading = bj ? document.querySelector('[data-testid="news-title-input"] [contenteditable=true]')?.innerText :
      document.querySelector('.publish-editor-title textarea')?.value;
    if (heading?.trim() !== title || !root?.isContentEditable) return false;
    const selection = root.ownerDocument.getSelection();
    const hasCaret = selection?.rangeCount && root.contains(selection.anchorNode);
    const hasFocus = root.ownerDocument.activeElement === root && (!bj || document.activeElement === frame);
    if (!(direct && bj ? hasCaret : hasFocus)) return false;
    const copy = root.cloneNode(true);
    copy.querySelectorAll('.syl-placeholder[contenteditable=false]').forEach(n => n.remove());
    if (copy.textContent.replace(/[\s\u200b\ufeff]/g, '') || copy.querySelector('img,video,table')) return false;
    const doc = root.ownerDocument, template = doc.createElement('div');
    let textIndex = 0;
    (imageSlots || lines.map(() => false)).forEach(isImage => {
      const p = doc.createElement('p');
      if (isImage) { p.append(doc.createElement('br')); template.append(p); return; }
      const i = textIndex++, line = lines[i];
      let offset = 0;
      for (const [from,to] of bold?.[i] || []) {
        p.append(line.slice(offset,from));
        const strong = doc.createElement('strong');
        strong.textContent = line.slice(from,to); p.append(strong); offset = to;
      }
      p.append(line.slice(offset)); template.append(p);
    });
    // Use a native editing operation so UEditor/ProseMirror receive the change.
    // The markup contains only locally constructed p/strong elements and escaped text nodes.
    if (!bj) {
      const data = new DataTransfer();
      data.setData('text/html', template.innerHTML);
      data.setData('text/plain', template.innerText || lines.join('\n'));
      const paste = new ClipboardEvent('paste', { clipboardData:data, bubbles:true, cancelable:true });
      if (!root.dispatchEvent(paste)) return true;
    }
    return doc.execCommand('insertHTML', false, template.innerHTML);
  }, platform, article.title, lines, article.bold, Boolean(article.directRelease), imageSlots || null);
  if (!inserted) throw new Error('未能把加粗正文写入指定稿件的空编辑器。');
}

// Self-contained because this runs inside the editor or authenticated preview.
export function matchesBold(root, article) {
  if (!article.bold) return true;
  if (!root) return false;
  const lines = article.blocks?.filter(b => typeof b === 'string') || article.body.split(/\r?\n/).filter(s => s.trim());
  const paras = [...root.querySelectorAll('p,div,h1,h2,h3,h4,li')].filter(p =>
    !p.querySelector('p,div,h1,h2,h3,h4,li,img') && !p.closest('.bjh-image-container,.bjh-image-caption,.syl-placeholder') && !p.matches('[contenteditable=false]') &&
    p.checkVisibility() && p.innerText.replace(/[\s\u200b\u200d\ufeff]/g,''));
  if (paras.length !== lines.length) return false;
  return paras.every((p,i) => {
    const textNodes = root.ownerDocument.createTreeWalker(p, 4);
    let text = '', mask = '';
    for (let n = textNodes.nextNode(); n; n = textNodes.nextNode()) {
      const el = n.parentElement;
      if (!el.checkVisibility()) continue;
      const s = n.data.replace(/[\u200b\u200d\ufeff]/g,'').replaceAll('\u00a0',' ');
      text += s;
      const weight = Number(el.ownerDocument.defaultView.getComputedStyle(el).fontWeight);
      mask += (weight >= 600 ? '1' : '0').repeat(s.length);
    }
    const line = text.trim(), start = text.length - text.trimStart().length;
    if (line !== lines[i].replaceAll('\u00a0',' ').trim()) return false;
    const expected = Array(line.length).fill('0');
    for (const [from,to] of article.bold[i] || []) expected.fill('1',from,to);
    return expected.every((v,j) => /\s/.test(line[j]) || v === mask[start+j]);
  });
}

export function evaluateBold(page, action, ...args) {
  return page.evaluate('(' + action.toString() + ')(' + matchesBold.toString() + ',...' + JSON.stringify(args) + ')');
}
