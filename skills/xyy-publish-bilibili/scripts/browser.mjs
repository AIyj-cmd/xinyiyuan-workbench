import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {makePage,until} from '../../../lib/publishing-browser.mjs';
import {createDraftRunner} from '../../../lib/publishing-task.mjs';
import {articleData,checkEditor,editor,fillEditor,openDraft} from './editor.mjs';
import {findReceipt,openManager,resolvePublicLink} from './browser-receipt.mjs';
import {configureRelease} from './browser-schedule.mjs';

async function checkAccount(page,binding){
  let lastError;
  for(let attempt=0;attempt<2;attempt++){
    try{
      await page.goto('https://account.bilibili.com/account/home',{waitUntil:'none'});
      const account=await until(()=>page.evaluate(async()=>{
        if(location.origin!=='https://account.bilibili.com'||location.pathname!=='/account/home')return false;
        const links=[...document.querySelectorAll('.index-info .home-head a.gotoSpace[href], .index-info .home-right a.home-to-space[href]')];
        const ids=new Set(links.filter(a=>a.origin==='https://space.bilibili.com').map(a=>a.pathname.match(/^\/(\d+)\/?$/)?.[1]).filter(Boolean));
        const name=document.querySelector('.index-info .home-top-msg-name')?.textContent.trim();
        if(ids.size===1&&name)return {id:[...ids][0],name};
        // The account center requests this self-identity endpoint before it paints its profile.
        const nav=performance.getEntriesByType('resource').map(e=>new URL(e.name)).find(u=>
          u.origin==='https://api.bilibili.com'&&u.pathname==='/x/web-interface/nav');
        if(!nav)return false;
        const json=await (await fetch(nav.href,{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(4000)})).json();
        if(json.data?.isLogin===false)return {loggedOut:true};
        if(json.code!==0||json.data?.isLogin!==true||!json.data?.mid||!json.data?.uname)return false;
        return {id:String(json.data.mid),name:json.data.uname};
      }),'B 站账号中心未返回可核验的账号。',16000);
      return !account.loggedOut && (binding.accountId?String(binding.accountId)===account.id:binding.accountName===account.name);
    }catch(error){lastError=error;}
  }
  throw lastError;
}
const {verifiedProfile}=createDraftRunner({platformId:'bilibili',name:'B 站',prefix:'xyy-bilibili',maxTitleLength:50,browser:{makePage,checkAccount}});

async function saveAndReopen(page,article){
  await checkEditor(page,article);
  const clicked=await editor(page,(d,title)=>{
    if(d.querySelector('.title-input__inner')?.value!==title)return false;
    const save=[...d.querySelectorAll('button')].find(b=>b.textContent.trim()==='保存为草稿'&&!b.disabled);
    if(!save)return false;
    save.click();return true;
  },article.title);
  if(!clicked)throw new Error('B 站没有可用的保存为草稿按钮。');
  await until(()=>editor(page,d=>/保存成功/.test(d.body.innerText)).then(x=>x||false),'B 站尚未显示保存成功。');
  await openDraft(page,article.title,true);
  return checkEditor(page,article);
}

async function submissionPrompt(page,title){
  return editor(page,(d,title)=>{
    const root=d.querySelector('.ProseMirror'),field=d.querySelector('.title-input__inner');
    if(!root||field?.value!==title)return null;
    const visible=e=>e.getClientRects().length&&e.checkVisibility();
    const dialogs=[...d.querySelectorAll('[role=dialog],.vui_modal,.vui_dialog,.bili-modal,.vui_dialog--wrap')].filter(visible);
    const rejection=[...dialogs.map(x=>x.innerText),...Array.from(d.querySelectorAll('[role=alert],.vui_toast,.bili-toast'),x=>x.innerText)]
      .find(t=>/投稿次数已达|次数已达上限|今日.*发布.*上限|今日.*投稿.*上限|验证码|账号异常|发布失败|投稿失败/.test(t));
    if(rejection)return {rejection:rejection.slice(0,200)};
    for(const dlg of dialogs){
      if(!/确认.{0,8}发布|是否.{0,8}发布|确定.{0,8}发布/.test(dlg.innerText))continue;
      const btn=[...dlg.querySelectorAll('button')].find(b=>/^(确认发布|确定发布|确认|确定)$/.test(b.innerText.trim())&&visible(b)&&!b.disabled);
      if(btn){btn.click();return {confirmed:true};}
    }
    return null;
  },title);
}

export async function runBilibiliEditor(options){
  const {mode,taskId,binding,profile,baseUrl='http://127.0.0.1:4173',inspectOnly=false,onBeforeSubmit}=options;
  if(!['draft','schedule','publish'].includes(mode) || !taskId || !(binding?.accountId||binding?.accountName))
    throw new Error('B 站操作缺少任务或绑定账号。');
  const scheduledAt=options.scheduledAt?.replace(' ','T');
  if(mode==='schedule'&&!scheduledAt)throw new Error('请提供北京时间的 B 站定时时刻。');
  const article=await articleData(options.article,baseUrl);
  const key='xyy-bili-'+randomUUID(), context=await verifiedProfile(binding,key,profile);
  const manager=makePage(key+'-manager',context),page=makePage(key+'-editor',context);
  const details={taskId,binding,article,mode,scheduledAt,inspectOnly};
  let submitted=false;
  try{
    await openManager(manager);
    const earlier=await findReceipt(manager,details);
    if(earlier){
      if(!inspectOnly)throw new Error('图文管理已有同名稿件；本次正式操作尚未开始，请核对原任务的受理记录。');
      if(options.submissionRemoteId && earlier.remoteId!==options.submissionRemoteId)throw new Error('管理记录与本次提交时留存的 B 站作品号不一致。');
      return await resolvePublicLink(page,earlier,article,binding,{requireFull:!options.submissionRemoteId});
    }
    if(inspectOnly)return null;
    const existing=await openDraft(page,article.title);
    if(!existing)await fillEditor(page,article);
    const proof=existing?await checkEditor(page,article):await saveAndReopen(page,article);
    if(!proof?.id || !/^\d+$/.test(proof.id))throw new Error('B 站草稿箱回读缺少可定位的稿号。');
    if(mode==='draft')return {taskId,platformId:'bilibili',status:'verified_draft',state:'draft',id:proof.id,
      remoteId:proof.id,url:'https://member.bilibili.com/platform/upload/text/new-edit?aid='+proof.id,
      platformStatus:'已存草稿',message:'草稿箱已核对标题、全篇正文和配图。',platformAt:new Date().toISOString()};
    await configureRelease(page,mode==='schedule'?scheduledAt:null);
    const enabled=await editor(page,(d,title)=>{
      const btn=[...d.querySelectorAll('button')].find(b=>b.textContent.trim()==='发布');
      const audience=[...d.querySelectorAll('label')].find(l=>l.textContent.includes('所有人可见'))?.querySelector('input');
      return d.querySelector('.title-input__inner')?.value===title&&btn?.checkVisibility()&&!btn.disabled&&audience?.checked;
    },article.title);
    if(!enabled)throw new Error('B 站尚未选中公开发布或发布按钮尚未就绪。');
    if(typeof onBeforeSubmit!=='function')throw new Error('缺少正式委托的防重回执记录。');
    await verifiedProfile(binding,key+'-final',context);
    await onBeforeSubmit({draftRemoteId:proof.id});
    submitted=true;
    const clicked=await editor(page,(d,title)=>{
      if(d.querySelector('.title-input__inner')?.value!==title)return false;
      const b=[...d.querySelectorAll('button')].find(b=>b.textContent.trim()==='发布'&&b.checkVisibility()&&!b.disabled);
      if(!b)return false;
      b.click();return true;
    },article.title);
    if(clicked===false)throw Object.assign(new Error('发布按钮未点击，页面状态已变化。'),{rejected:true});
    if(!clicked)throw new Error('专栏编辑页已变化，提交结果待核对。');
    const started=Date.now();
    let confirmed=false;
    do{
      const state=confirmed?null:await submissionPrompt(page,article.title);
      if(state?.rejection)throw Object.assign(new Error(state.rejection),{rejected:true});
      if(state?.confirmed)confirmed=true;
      const receipt=await findReceipt(manager,details,{latestOnly:true});
      if(receipt){
        if(options.onPlatformReceipt)await options.onPlatformReceipt(receipt);
        return await resolvePublicLink(page,receipt,article,binding);
      }
      await delay(1200);
    }while(Date.now()-started<45000);
    throw new Error('B 站暂未在图文管理返回这篇稿件的受理记录，需按原任务复核。');
  }catch(err){
    if(submitted&&!err.rejected)err.uncertain=true;
    throw err;
  }finally{
    for(const tab of [page,manager])if(tab.getActivePage())await tab.closeWindow().catch(()=>{});
  }
}
