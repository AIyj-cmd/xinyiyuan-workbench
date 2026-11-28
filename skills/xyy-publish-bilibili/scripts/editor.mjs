import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import MarkdownIt from 'markdown-it';
import { readIllustratedArticle } from '../../../lib/publishing-images.mjs';
import { until } from '../../../lib/publishing-browser.mjs';

const markdown = new MarkdownIt();
const allowedImages = new Set(['image/jpeg','image/png','image/webp','image/gif']);

export async function articleData(article, baseUrl) {
  if (!article?.title?.trim() || article.title.length > 50 || /[\r\n]/.test(article.title) || !article.body?.trim())
    throw new Error('B 站专栏需要有效的单行标题与正文。');
  const parsed = readIllustratedArticle(article.title,article.body,markdown.parse(article.body,{}));
  const blocks = parsed.blocks || parsed.body.split(/\n+/).filter(Boolean);
  const images = {};
  const origin = new URL(baseUrl);
  if (origin.protocol !== 'http:' || !['localhost','127.0.0.1','[::1]'].includes(origin.hostname))
    throw new Error('稿件图片必须来自本机工作台。');
  for (const item of blocks.filter(x => typeof x !== 'string')) {
    if (images[item.image]) continue;
    const result = await fetch(new URL('/api/word-images/'+item.image,origin),{redirect:'error',signal:AbortSignal.timeout(15000)});
    const type=result.headers.get('content-type')?.split(';')[0];
    if (!result.ok || !allowedImages.has(type)) throw new Error('无法读取此稿的 Word 配图。');
    const bytes=Buffer.from(await result.arrayBuffer());
    if (createHash('sha256').update(bytes).digest('hex')!==item.image) throw new Error('Word 图片指纹与快照不一致。');
    images[item.image]={type,base64:bytes.toString('base64')};
  }
  return {title:article.title,blocks,bold:parsed.bold||{},images};
}

// The creator center embeds its editor and management surfaces on the same origin.
export function inFrame(page, pathname, action, ...args) {
  const script = '((path,args)=>{if(location.origin!=="https://member.bilibili.com")return null;'+
    'const frame=[...document.querySelectorAll("iframe")].find(f=>{try{return f.contentDocument?.location.pathname===path}catch{return false}});'+
    'if(!frame)return null;return ('+action.toString()+')(frame.contentDocument,...args);})('+
    JSON.stringify(pathname)+','+JSON.stringify(args)+')';
  return page.evaluate(script);
}
export const editor = (page, action,...args) => inFrame(page,'/york/read-editor',action,...args);
const drafts = (page, action,...args) => inFrame(page,'/york/read-draft',action,...args);

export async function openDraft(page,title,requireExisting=false) {
  await page.goto('https://member.bilibili.com/platform/upload/text',{waitUntil:'none'});
  const result=await until(()=>drafts(page,(d,title,requireExisting)=>{
    const create=d.querySelector('.new-creation_button');
    const label=d.body.innerText.match(/草稿箱\s*[（(](\d+)[）)]/);
    if (!create || !label) return null;
    const count=Number(label[1]),cards=[...d.querySelectorAll('.draft-card')];
    if (cards.length<count) return {problem:'草稿列表尚未完整加载，请核对草稿箱。'};
    const match=cards.filter(c=>c.querySelector('.draft-card_title')?.textContent.trim()===title);
    if (match.length>1) return {problem:'草稿箱内有多篇同名稿件。'};
    if (match.length) {
      const edit=[...match[0].querySelectorAll('button')].find(b=>b.textContent.trim()==='编辑');
      if (!edit) return {problem:'未找到同名草稿的编辑入口。'};
      edit.click();return {existing:true};
    }
    if (requireExisting) return null;
    create.click();return {existing:false};
  },title,requireExisting),'未能从 B 站专栏草稿箱打开目标稿件。');
  if(result.problem)throw new Error(result.problem);
  await until(()=>editor(page,d=>!!d.querySelector('.ProseMirror[contenteditable=true]')&&!!d.querySelector('textarea.title-input__inner')),'B 站专栏编辑器未就绪。');
  return result.existing;
}

export async function fillEditor(page,article) {
  const {title,blocks,bold,images}=article;
  const did=await editor(page,(d,title,blocks,bold,images)=>{
    const root=d.querySelector('.ProseMirror'),field=d.querySelector('textarea.title-input__inner');
    if (field.value || root.textContent.replace(/[\s\u200b\ufeff]/g,'') || root.querySelector('img')) return false;
    field.focus();field.value=title;field.dispatchEvent(new d.defaultView.Event('input',{bubbles:true}));
    root.focus();
    const out=d.createElement('div');let row=0;
    for (const block of blocks) {
      if (typeof block!=='string'){
        const src=images[block.image],image=d.createElement('img');
        image.src='data:'+src.type+';base64,'+src.base64;out.append(image);continue;
      }
      const p=d.createElement('p');out.append(p);
      let start=0;
      for (const [left,right] of bold[row]||[]) {
        p.append(block.slice(start,left));const strong=d.createElement('strong');strong.textContent=block.slice(left,right);p.append(strong);start=right;
      }
      p.append(block.slice(start));row++;
    }
    const w=d.defaultView,clip=new w.DataTransfer();
    clip.setData('text/html',out.innerHTML);clip.setData('text/plain',out.textContent);
    root.dispatchEvent(new w.ClipboardEvent('paste',{clipboardData:clip,bubbles:true,cancelable:true}));
    return true;
  },title,blocks,bold,images);
  if(!did)throw new Error('新建专栏编辑器已带入内容，已保留现场。');

}

export async function editorSnapshot(page) {
  return editor(page,d=>{
    const root=d.querySelector('.ProseMirror'),field=d.querySelector('textarea.title-input__inner');
    if(!root||!field)return null;
    const blocks=[];
    for(const el of root.children){
      const img=el.matches('img')?el:el.querySelector('img');
      if(img){const src=img.currentSrc||img.src;blocks.push({url:src.startsWith('data:')?'embedded':src,loaded:img.complete&&img.naturalWidth>0});continue;}
      const s=el.textContent.replace(/[\u200b\ufeff]/g,'').trim();if(s)blocks.push(s);
    }
    return {title:field.value,blocks,id:new URL(d.URL).searchParams.get('aid'),path:d.location.href};
  });
}

export async function checkEditor(page,article) {
  const state=await until(async()=>{
    const s=await editorSnapshot(page);if(!s||s.title!==article.title||s.blocks.length!==article.blocks.length)return false;
    return article.blocks.every((b,i)=>typeof b==='string'?s.blocks[i]===b:s.blocks[i]?.loaded)&&s;
  },'B 站专栏的标题、正文分段或配图位置与稿件快照不一致。');
  for(const [i,b] of article.blocks.entries()) {
    if(typeof b==='string')continue;
    const src=article.images[b.image];
    const url=state.blocks[i].url;
    if(url==='embedded'){
      const digest=await editor(page,async(d,ordinal)=>{
        const im=d.querySelector('.ProseMirror').querySelectorAll('img')[ordinal];
        const bytes=Uint8Array.from(atob(im.src.split(',')[1]),x=>x.charCodeAt(0));
        return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
      },article.blocks.slice(0,i).filter(x=>typeof x!=='string').length);
      if(digest!==b.image)throw new Error('编辑器内图片与原 Word 不一致。');
      continue;
    }
    if(!await remotePhotoMatches(url,src,b.image))throw new Error('平台已显示配图但尚未核实为原 Word 图片。');
  }
  return state;
}

// The platform re-encodes photos. Compare the decoded picture independently of its filename.
function samePhoto(a,b) {
  const code = `import io,sys,base64,json
from PIL import Image,ImageOps,ImageChops,ImageStat
def sample(data):
    im=ImageOps.exif_transpose(Image.open(io.BytesIO(base64.b64decode(data)))).convert('RGB')
    return im.width / im.height, im.resize((32,24), Image.Resampling.LANCZOS)
r,x=sample(sys.stdin.readline()); s,y=sample(sys.stdin.readline())
print(json.dumps(abs(r/s-1)<0.015 and max(ImageStat.Stat(ImageChops.difference(x,y)).mean)<6))`;
  return new Promise((resolve,reject)=>{
    const child=execFile('python3',['-I','-c',code],{timeout:18000},(err,stdout)=>err?reject(err):resolve(stdout.trim()==='true'));
    child.stdin.on('error',reject);child.stdin.end(a+'\n'+b+'\n');
  });
}

export async function remotePhotoMatches(url,source,expectedHash){
    const target=new URL(url);
    if(!['http:','https:'].includes(target.protocol)||!/(?:^|\.)(?:biliimg\.com|hdslb\.com)$/.test(target.hostname))
      throw new Error('B 站尚未返回可核对的图片地址。');
    target.protocol='https:';target.pathname=target.pathname.split('@')[0];
    const res=await fetch(target,{redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!res.ok)throw new Error('无法回读平台已保存的图片。');
    const got=Buffer.from(await res.arrayBuffer());
    if(createHash('sha256').update(got).digest('hex')===expectedHash)return true;
    return await samePhoto(source.base64,got.toString('base64'));
}
