import { closeSync, constants, fstatSync, openSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import { DomUtils, parseDocument } from 'htmlparser2';
import { RequestError } from '../request-error.mjs';

const monthly = /月报|月度(?:监测|分析)?报告/;
const ignored = /副本|复制|模板|样例|草稿|初稿|备份|工作台采集|工作台周报|\bcopy\b|\(\d+\)\.html$/i;
const validMonth = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const missing = error => ['ENOENT','ENOTDIR','EACCES','ELOOP'].includes(error.code);

function monthInLabel(label) {
  const numeric = label.match(/(?:^|\D)(1[0-2]|0?[1-9])\s*月/);
  if (numeric) return Number(numeric[1]);
  const months = ['一','二','三','四','五','六','七','八','九','十','十一','十二'];
  const chinese = label.match(/(十一|十二|[一二三四五六七八九十])月/);
  return chinese ? months.indexOf(chinese[1])+1 : null;
}

function datedMonth(text, number) {
  for (const m of text.matchAll(/(?:^|[^\d])(20\d{2})\s*[-._/年]\s*(1[0-2]|0?[1-9])(?=\D|$)/g)) {
    if (!number || Number(m[2]) === number) return m[1]+'-'+m[2].padStart(2,'0');
  }
}

const hasClass = (node,name) => node.attribs?.class?.split(/\s+/).includes(name);
const ignoredElement = node => ['script','style','template','nav','noscript','button','aside'].includes(node.name)
  || node.attribs?.role==='navigation' || node.attribs?.['aria-hidden']==='true'
  || Object.hasOwn(node.attribs || {},'hidden') || hasClass(node,'source-ref');

function visibleText(node) {
  if (!node || ignoredElement(node)) return '';
  if (node.type==='text') return node.data;
  if (node.name==='br') return ' ';
  return (node.children || []).map(visibleText).join('');
}
const clean = node => visibleText(node).replace(/\s+/g,' ').trim();
function ancestors(node) {
  const result = [];
  for (let item=node.parent;item;item=item.parent) result.push(item);
  return result;
}

function excerptsFor(doc, month) {
  const number = Number(month.slice(5));
  const review = new RegExp('^'+number+'\\s*月(?:四轮|四周)?监测数据回顾$');
  // Only sample an explicitly marked monthly conclusion, or that month's monitoring review.
  const headings = DomUtils.findAll(el=>hasClass(el,'sec-title') || el.name==='h2',doc.children);
  for (const head of headings) {
    if (!/^(?:本月)?核心结论$|^(?:本月|月度|月报)摘要$/.test(clean(head)) && !review.test(clean(head))) continue;
    const parents = ancestors(head);
    if (parents.some(ignoredElement)) continue;
    const section = parents.find(el=>el.name==='section');
    if (!section) continue;
    const excerpts = [];
    function add(text) {
      const sentences = text.match(/[^。！？]+[。！？]/g);
      if (!sentences) return;
      const excerpt = sentences.slice(0,2);
      for (const sentence of excerpt) {
        const labelled = /^\s*(?:(20\d{2})年\s*)?(1[0-2]|[1-9])\s*月/.exec(sentence);
        if (labelled && (Number(labelled[2])!==number || (labelled[1] && labelled[1]!==month.slice(0,4)))) return;
      }
      const quote = excerpt.filter(sentence=>!/如下[。！？]$/.test(sentence.trim())).join('').trim();
      if (!quote || quote.length>220 || excerpts.includes(quote)) return;
      excerpts.push(quote);
    }
    let inline = '';
    for (let node=head.next; node; node=node.next) {
      if (node.type==='text' || ['span','strong','em','b','br'].includes(node.name)) inline+=visibleText(node);
      else if (hasClass(node,'sec-desc') || node.name==='p') add(clean(node));
      else if (node.name) break;
    }
    add(inline.replace(/\s+/g,' ').trim());
    for (const label of DomUtils.findAll(el=>hasClass(el,'highlight-title'),section.children)) {
      if (ancestors(label).some(ignoredElement) || !/^(?:📌\s*)?月度判断$|^本月数据观察$|^(?:📈\s*)?三周趋势/.test(clean(label))) continue;
      const body = label.parent.children.find(el=>hasClass(el,'highlight-desc') || el.name==='p');
      if (body) add(clean(body));
    }
    return excerpts.slice(0,3);
  }
  return [];
}

function inspect(file) {
  const fd = openSync(file,constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    // The older reports embed large images before their first heading. Their period is in the introduction.
    const prefix = Buffer.alloc(Math.min(fstatSync(fd).size, 512*1024));
    const html = prefix.toString('utf8',0,readSync(fd,prefix,0,prefix.length,0));
    const doc = parseDocument(html);
    const first = tag => DomUtils.getElementsByTagName(tag,doc.children).find(el=>!ancestors(el).some(ignoredElement));
    const cover = clean(first('h1')), pageTitle = clean(first('title'));
    const headings = [pageTitle,cover].join(' ').trim();
    const name = basename(file);
    if (!headings || !/新亦源/.test(headings+' '+name) || !/GEO/i.test(headings+' '+name) || ignored.test(headings) || /周报/.test(headings)) return null;
    const labelMonth = monthInLabel(name);
    const headingMonth = monthInLabel(headings);
    if (labelMonth && headingMonth && labelMonth !== headingMonth) return null;
    const number = headingMonth || labelMonth;
    const headingDate = datedMonth(headings,number), fileDate = datedMonth(name);
    if (fileDate && ((number && Number(fileDate.slice(5))!==number) || (headingDate && fileDate!==headingDate))) return null;
    const month = headingDate || fileDate || (number && datedMonth(clean(doc).slice(0,2500),number));
    if (!month) return null;
    return {month,preview:{title:monthInLabel(pageTitle) ? pageTitle : cover || pageTitle,excerpts:excerptsFor(doc,month)}};
  } finally { closeSync(fd); }
}

export function createMonthlyArchive(root) {
  const cache = new Map();
  function catalog() {
    const found = new Map();
    function walk(base, dir, depth) {
      let entries;
      try { entries = readdirSync(dir,{withFileTypes:true}); }
      catch(error) { if (missing(error)) return; throw error; }
      for (const entry of entries) {
        if (entry.name.startsWith('.') || ignored.test(entry.name)) continue;
        const path = join(dir,entry.name);
        if (entry.isDirectory() && depth < 3) walk(base,path,depth+1);
        if (!entry.isFile() || !/\.html$/i.test(entry.name) || !monthly.test(entry.name) || /周报/.test(entry.name)) continue;
        let hit;
        try {
          if (realpathSync(path)!==path) continue;
          const st = statSync(path), stamp = [st.ino,st.size,st.ctimeMs].join('/');
          hit = cache.get(path);
          if (hit?.stamp !== stamp) {
            hit = {stamp,...inspect(path)};
            cache.set(path,hit);
          }
        } catch(error) { if (missing(error)) continue; throw error; }
        if (!hit.month) continue;
        const parts = relative(base,path).split(sep);
        // Prefer a report inside its own month's folder, then the shortest archived path.
        const number = Number(hit.month.slice(5));
        const ownFolder = parts.slice(0,-1).some(part=>new RegExp('^0?'+number+'月(?:$|[-_])').test(part));
        const rank = (ownFolder ? 0 : 10) + parts.length;
        const prior = found.get(hit.month);
        if (!prior || rank < prior.rank || (rank===prior.rank && path < prior.path))
          found.set(hit.month,{rank,path,name:entry.name,preview:hit.preview});
      }
    }
    try { const base = realpathSync(root); walk(base,base,0); }
    catch(error) { if (!missing(error)) throw error; }
    return found;
  }
  return {
    months() { return [...catalog().keys()].sort().reverse(); },
    preview(month) { return validMonth.test(month) ? catalog().get(month)?.preview || null : null; },
    file(month) {
      if (typeof month!=='string' || !validMonth.test(month)) throw new RequestError(400,'请选择有效的月份。');
      const item = catalog().get(month);
      if (!item) throw new RequestError(404,'该月尚未归档月报原文。');
      return {name:item.name,path:item.path};
    }
  };
}
