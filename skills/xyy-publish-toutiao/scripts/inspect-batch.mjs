import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { makePage, origin, worksPath } from './browser.mjs';
import { until } from '../../../lib/publishing-browser.mjs';
import { isBatchId } from '../../../lib/baijiahao-plan.mjs';

const {batchId,view} = JSON.parse(process.argv[2]);
if (!isBatchId(batchId) || !['works','editor','replacement'].includes(view)) throw new Error('无效的批次或查看位置。');
const api='http://127.0.0.1:'+Number(process.env.PORT || 4173)+'/api/';
const get=async path=>{const r=await fetch(api+path,{redirect:'error',signal:AbortSignal.timeout(6000)});if(!r.ok)throw Error('工作台未就绪。');return r.json();};
const [plan,{bindings}]=await Promise.all([get('toutiao/batches/'+batchId),get('workspace')]);
const binding=bindings.find(b=>b.platformId==='toutiao' && b.source==='chrome');
const hash=createHash('sha256').update(binding.accountId || binding.accountName).digest('hex');
const db=new DatabaseSync(resolve(process.env.WORKBENCH_DATA_DIR || '.data','toutiao-release.sqlite'),{readOnly:true});
const run=db.prepare('SELECT profile FROM runs WHERE batch=? AND account=?').get(batchId,hash);db.close();
if(!run)throw Error('此批次未绑定当前头条账号。');
const page=makePage('xyy-toutiao-release-'+batchId+'-'+view,run.profile);
const tab=(await page.tabs()).find(t=>t.url.startsWith(origin+'/'));
if(!tab && view!=='works'){console.log(JSON.stringify({view,open:false}));process.exit(0);}
if(tab)page.setActivePage(tab.page);
if(view==='works') {
  const before=tab?await page.evaluate(()=>performance.timeOrigin):0;
  await page.goto(origin+worksPath);
  await until(()=>page.evaluate(before=>performance.timeOrigin!==before && location.pathname==='/profile_v4/manage/content/all' && !!document.querySelector('.article-card-wrap,.byte-empty-description'),before),'头条作品列表未刷新。');
}
const result=await page.evaluate((view,titles)=>{
  const shown=e=>e?.checkVisibility() && e.getBoundingClientRect().width>0;
  const attrs=e=>e && [e.tagName,e.className, e.getAttribute('role'),e.getAttribute('aria-checked'),e.getAttribute('type'),e.matches('input')?e.checked:null];
  if(view==='works') {
    const rows=[...document.querySelectorAll('.article-card-wrap')].filter(shown);
    return {visible:rows.length,matched:rows.flatMap(row=>{
      const title=row.querySelector('.title-wrap .title,.title')?.innerText.trim();
      return titles.includes(title)?[{title,status:row.innerText.replace(title,'').trim().slice(0,220)}]:[];})};
  }
  const adLabels=[...document.querySelectorAll('label,span,div')].filter(e=>!e.children.length && /^(投放广告赚收益|不投放广告)$/.test(e.textContent.trim()));
  const picker=document.querySelector('.common-timing-picker');
  const widget=picker && [...picker.querySelectorAll('input,select,button,[role],div,span')].filter(e=>shown(e) && e.children.length<=1 &&
    ((e.innerText||'').length<16 ||e.getAttribute('role'))).map(e=>[e.tagName,e.className,String(e.innerText||'').trim().slice(0,24),e.parentElement.className]).slice(0,45);
  const footer=document.querySelector('.garr-footer-publish-content');
  const timing=[...document.querySelectorAll('p,span,div')].filter(e=>shown(e) && !e.children.length && (e.innerText?.length||0)<110 && /定时|将于|发布于|不投放广告|发布时间|返回修改|03:|17:/.test(e.innerText||'')).map(e=>[e.className,e.innerText.trim()]).slice(-18);
  return {footer:footer?.innerText,footerButtons:footer && [...footer.querySelectorAll('button')].map(b=>[b.innerText,b.className]),timing,
    path:location.pathname,title:document.querySelector('.publish-editor-title textarea')?.value,ads:adLabels.map(el=>({
    label:el.textContent.trim(),ancestors:[attrs(el),attrs(el.parentElement),attrs(el.parentElement.parentElement)],
    control:attrs(el.closest('label')?.querySelector('input')),html:el.parentElement.outerHTML.slice(0,550)})),widget,
    buttons:[...document.querySelectorAll('button')].filter(e=>shown(e)&&/发布|上一步|返回修改/.test(e.innerText)).map(e=>e.innerText.trim())};
},view,plan.slots.map(s=>s.title));
console.log(JSON.stringify(result));
