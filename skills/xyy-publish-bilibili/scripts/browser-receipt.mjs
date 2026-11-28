import {until} from '../../../lib/publishing-browser.mjs';
import {inFrame,remotePhotoMatches} from './editor.mjs';

const manager='https://member.bilibili.com/platform/upload-manager/opus';
export async function openManager(page) {
  await page.goto(manager,{waitUntil:'none'});
  await until(()=>inFrame(page,'/opus/management/opus',d=>d.defaultView.performance.getEntriesByType('resource').some(e=>new URL(e.name).pathname.endsWith('/opus/creationlist'))),'B 站图文管理列表未载入。');
}

export async function findReceipt(page,details,{latestOnly=false}={}) {
  const {taskId,binding,article,mode,scheduledAt}=details;
  // Read the list requested by the account's management UI. This has the full article title,
  // summary, platform IDs, and review state, including works without a public link yet.
  const matches=await inFrame(page,'/opus/management/opus',async(d,title,latestOnly)=>{
    const w=d.defaultView;
    const url=w.performance.getEntriesByType('resource').map(e=>new URL(e.name)).find(u=>
      u.origin==='https://api.bilibili.com' && u.pathname==='/x/polymer/web-dynamic/v1/opus/creationlist');
    if(!url)return null;
    const matches=[];
    for(let pn=1;;pn++){
      url.searchParams.set('pn',String(pn));
      const response=await w.fetch(url.href,{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(10000)});
      const data=await response.json();
      if(!response.ok || data.code!==0 || !Array.isArray(data.data?.items) || Number(data.data.pn)!==pn)
        throw new Error('B 站图文管理没有返回可核验的列表。');
      for(const row of data.data.items.filter(r=>r.title===title)){
        matches.push({id:row.dyn_id,uid:row.uid,rid:row.rid,summary:row.summary,pub:row.pub_time,filter:row.filter_group});
      }
      if(latestOnly || !data.data.has_more || pn*Number(data.data.ps)>=Number(data.data.total))return matches;
      if(!data.data.items.length)throw new Error('未能完整读取 B 站管理列表。');
    }
  },article.title,latestOnly);
  if(!matches)throw new Error('B 站图文管理会话已失效。');
  if(!matches.length)return null;
  if(matches.length!==1)throw new Error('B 站图文管理存在多条同名稿件，保留现状。');
  const [work]=matches;
  if(!/^\d+$/.test(work.id)||!work.uid||(binding.accountId&&String(work.uid)!==String(binding.accountId)))throw new Error('稿件与绑定账号不一致。');
  const clean=s=>String(s||'').replace(/\[图片\]|\s|\u200b|\ufeff/g,'');
  const expected=clean(article.blocks.filter(x=>typeof x==='string').join(''));
  const summary=clean(work.summary).replace(/[…\.]+$/,'');
  if(!summary || (summary!==expected && !(summary.length>=Math.min(expected.length,180)&&expected.startsWith(summary))))
    throw new Error('B 站已有同名稿件，其正文与本次快照不一致。');
  const filter=Number(work.filter?.filter_type);
  if(![1,2].includes(filter))throw new Error('同名稿件在 B 站未通过审核或状态待核对。');
  const marker=String(work.filter?.timing_waiting_pub||'0');
  const marked=marker!=='' && marker!=='0';
  const rawAt=String(work.pub||'').replace(' ','T').slice(0,16);
  let at=rawAt;
  if(marked){
    const stamp=Number(marker);
    if(Number.isFinite(stamp)&&stamp>1e9){
      const millis=stamp>=1e12?stamp:stamp*1000;
      at=new Date(millis+8*3600000).toISOString().slice(0,16);
    }else if(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d/.test(marker)){
      at=marker.replace(' ','T').slice(0,16);
    }
  }
  if(marked && mode==='publish')throw new Error('同名稿件已在平台定时。');
  if(mode==='schedule'){
    if(at!==scheduledAt)throw new Error('B 站管理记录的发文时间与目标分钟不同。');
    if(!marked && (!details.inspectOnly || filter!==2 || Date.now()<Date.parse(scheduledAt+':00+08:00')))
      throw new Error('平台尚未给出与指定时间相符的定时受理回执。');
  }
  const status=marked?'定时中':filter===2?'已通过':'审核中';
  const result={taskId,platformId:'bilibili',id:work.id,remoteId:work.id,platformAt:at,
    state:mode==='schedule'?'scheduled':'published',status:mode==='schedule'?'scheduled':'submitted',platformStatus:status,
    message:'B 站图文管理已确认《'+article.title+'》'+status+'。'};
  return result;
}

export async function resolvePublicLink(page,result,article,binding,{requireFull=false}={}) {
  if(result.platformStatus!=='已通过')return requireFull?null:result;
  const url='https://www.bilibili.com/opus/'+result.remoteId;
  try{
    await page.goto(url,{waitUntil:'none'});
    const content=await until(()=>page.evaluate((id,title,binding)=>{
      if(location.hostname!=='www.bilibili.com'||location.pathname!=='/opus/'+id)return false;
      if(document.querySelector('.opus-module-title__text')?.textContent.trim()!==title)return false;
      const byline=document.querySelector('.opus-module-author');
      const name=byline?.querySelector('.opus-module-author__name')?.textContent?.trim();
      const author=binding.accountName?name===binding.accountName:[...(byline?.querySelectorAll('a[href]')||[])].some(a=>{
        try{const u=new URL(a.href);return u.hostname==='space.bilibili.com'&&u.pathname==='/'+binding.accountId;}catch{return false;}
      });
      if(!author)return false;
      const root=document.querySelector('.opus-module-content');
      if(!root)return false;
      const blocks=[];
      for(const el of root.children){
        const img=el.querySelector('img');
        if(img){blocks.push({image:img.currentSrc||img.src});continue;}
        const s=el.textContent.replace(/[\u200b\ufeff]/g,'').trim();
        if(s)blocks.push(s);
      }
      return blocks.length?blocks:false;
    },result.remoteId,article.title,binding),'公开稿件尚待核验。',8000);
    if(requireFull){
      if(content.length!==article.blocks.length)throw new Error('同名公开稿的段落数量不同。');
      for(const [i,b] of article.blocks.entries()){
        if(typeof b==='string'){
          if(b!==content[i])throw new Error('同名公开稿的正文与此次稿件快照不同。');
        }else if(!content[i]?.image||!await remotePhotoMatches(content[i].image,article.images[b.image],b.image)){
          throw new Error('同名公开稿的图片与此次稿件快照不同。');
        }
      }
    }
    return {...result,status:result.status==='scheduled'?'scheduled':'published',url,message:'B 站已通过，公开页面标题和作者已核对。'};
  }catch(error){
    if(requireFull && error.message.startsWith('同名公开稿'))throw error;
    return requireFull?null:result;
  }
}
