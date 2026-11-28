// Local Yao adapter. Observe the completed answer and its sources in the same visible Browser Bridge tab.
import { execFile } from 'node:child_process';
import { mkdir,readFile,rename,unlink,writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs,promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { selectModel,setFeature,sendMessage } from '../../node_modules/@jackwener/opencli/clis/deepseek/utils.js';

function browserPage(session,profile) {
  const args=profile?['--profile',profile,'browser',session]:['browser',session];
  async function command(...subcommand) {
    const {stdout}=await promisify(execFile)('opencli',[...args,...subcommand],{timeout:45000,maxBuffer:12*1024*1024});
    return stdout.trim();
  }
  return {command,async evaluate(expression){
    const raw=await command('eval',expression);
    const value=JSON.parse(raw);
    return typeof value==='string'&&value.startsWith('{')?JSON.parse(value):value;
  }};
}

// Serialized into the named tab. Only fields and controls from the current visible conversation are read.
function pageState() {
  const visible=el=>el?.getClientRects().length&&getComputedStyle(el).visibility!=='hidden';
  const label=el=>[el.getAttribute('aria-label'),el.title,el.innerText].filter(Boolean).join(' ').trim();
  const box=document.querySelector('textarea[placeholder*="DeepSeek"]');
  let composer=box;
  while(composer&&!composer.querySelector('div[role="button"]'))composer=composer.parentElement;
  const buttons=Array.from(composer?.querySelectorAll('div[role="button"]:not(.ds-toggle-button),button:not(.ds-toggle-button)')||[]).filter(visible);
  const submit=buttons.at(-1);
  const icon=Array.from(submit?.querySelectorAll('svg path,svg use,svg rect')||[]).map(n=>n.outerHTML).join('');
  const disabled=submit?.getAttribute('aria-disabled')==='true'||Boolean(submit?.disabled)||Boolean(submit?.classList.contains('ds-icon-button--disabled'));
  const controls=Array.from(document.querySelectorAll('button,[role="button"]')).filter(visible);
  const stop=controls.some(e=>/^(停止生成|停止回答|停止输出|停止回复|Stop generating|Stop response|Stop generation|停止|Stop)$/i.test(label(e)));
  const bubbles=Array.from(document.querySelectorAll('.ds-message')).filter(visible);
  const last=bubbles.at(-1),blocks=Array.from(last?.querySelectorAll('.ds-markdown')||[]).filter(e=>visible(e)&&!e.closest('.ds-markdown--think,[class*="thinking"],[class*="thought"]'));
  const answer=blocks.at(-1)?.innerText.trim()||'';
  const answerTools=Array.from(last?.parentElement?.querySelectorAll('button,[role="button"]')||[])
    .some(e=>visible(e)&&/^(朗读|重新生成|Read aloud|Regenerate response)$/i.test(label(e)));
  return {input:!!box,url:location.href,count:bubbles.length,previous:bubbles.at(-2)?.innerText.trim()||'',answer,icon,disabled,stop,answerTools,
    ready:!!box&&!box.value.trim()&&!box.disabled&&!box.readOnly&&!!submit};
}
const stateExpression='('+pageState.toString()+')()';
const threadUrl=url=>/^https:\/\/chat\.deepseek\.com\/a\/chat\/s\/[a-f\d-]+(?:[/?#]|$)/i.test(url);
const norm=s=>s.replace(/\s+/g,' ').trim();
export async function completedAnswer({probe,initial,prompt,timeoutMs,onThread,expectedUrl,wait=sleep,now=Date.now}) {
  const end=now()+timeoutMs;
  let prior,observed=false;
  while(now()<end){
    const state=await probe();
    const namedThread=threadUrl(state.url)&&(!expectedUrl||expectedUrl===state.url);
    const fresh=namedThread&&state.count>=initial.count+2&&norm(state.previous)===norm(prompt);
    if(fresh&&!observed&&onThread){await onThread(state.url);observed=true;}
    // The idle composer must have restored its original send icon (the active stop glyph differs).
    const composerReset=state.disabled&&!!initial.icon&&initial.icon===state.icon;
    const finished=fresh&&!state.stop&&state.ready&&(composerReset||state.answerTools);
    const text=state.answer?.trim();
    if(finished&&text&&norm(text)!==norm(prompt)){
      if(prior===text)return state;
      prior=text;
    }else prior=undefined;
    await wait(2000);
  }
  throw new Error('DeepSeek 未显示答复完成状态。');
}
function sourcePanel(open) {
  const visible=e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden';
  const title=el=>(el.getAttribute('aria-label')||el.title||el.innerText||'').trim();
  const isSource=s=>/^(?:搜索结果|参考来源|引用来源|网页来源|参考资料|相关网页|来源|Sources|Web search results|Search results)(?:\s|[\d（(]|$)/i.test(s);
  const panels=Array.from(document.querySelectorAll('aside,[role="dialog"],[role="complementary"],[class*="drawer"],[class*="source-panel"],[class*="citation-panel"]')).filter(visible);
  const panel=panels.find(p=>isSource(title(p))||[...p.querySelectorAll('h1,h2,h3,h4,[role="heading"],header')].some(e=>visible(e)&&isSource(title(e))));
  if(panel){
    const items=[...panel.querySelectorAll('a[href]')].filter(visible).filter(a=>a.protocol==='http:'||a.protocol==='https:')
      .filter(a=>a.hostname!==location.hostname).map(a=>({title:title(a).split('\n')[0],url:a.href,domain:a.hostname}));
    if(items.length)return {captured:true,items};
  }
  if(open){
    const button=[...document.querySelectorAll('button,[role="button"]')].filter(visible).find(b=>{
      const s=title(b);
      return s.length<90&&(/(?:已搜索|已参考|搜索到|阅读了|找到)\s*\d+\s*(?:个|篇|条|份)?\s*(?:网页|网站|结果|来源)/.test(s)||
        /^(?:查看来源|参考来源|搜索来源|搜索结果|View sources|Search results)(?:\s|$)/i.test(s));
    });
    if(button){button.click();return {opened:true};}
  }
  return {captured:false,items:[]};
}
async function sources(page,requested) {
  let data=requested?await page.evaluate('('+sourcePanel.toString()+')(true)'):{};
  if(data.opened)for(let i=0;i<5&&!data.captured;i++){await sleep(600);data=await page.evaluate('('+sourcePanel.toString()+')(false)');}
  const urls=new Map();
  for(const item of data.items||[])if(!urls.has(item.url))urls.set(item.url,{...item,source:item.domain,number:urls.size+1});
  const items=[...urls.values()];
  return {requested,captured:Boolean(data.captured),count:items.length,items,
    note:data.captured?'仅计入当前答复来源面板可见的网页链接。':'未取得当前答复的可见来源面板链接，来源数未知。'};
}
export async function collectDeepseekSample(page,values,{existing=null,onThread}={}){
  try{
    let initial={count:0,icon:''};
    if(existing){
      if(!threadUrl(existing)||new URL(existing).origin!=='https://chat.deepseek.com')throw new Error('无效的会话地址。');
      await page.command('open',existing);
    }else{
      await page.command('open','https://chat.deepseek.com/');
      for(let i=0;i<16;i++){initial=await page.evaluate(stateExpression);if(initial.input&&initial.icon)break;await sleep(600);}
      if(!initial.input||!initial.icon||initial.count>0)throw new Error('DeepSeek 新对话输入框未就绪。');
      await selectModel(page,'instant');
      await setFeature(page,'DeepThink',false);
      if(!(await setFeature(page,'Search',!values['no-search'])).ok)throw new Error('DeepSeek 搜索设置未就绪。');
      initial=await page.evaluate(stateExpression);
      if(!(await sendMessage(page,values.prompt)).ok)throw new Error('DeepSeek 问题未提交。');
    }
    const state=await completedAnswer({probe:()=>page.evaluate(stateExpression),initial,prompt:values.prompt,
      expectedUrl:existing,onThread,timeoutMs:Number(values.timeout)*1000});
    const references=await sources(page,!values['no-search']);
    return {ok:true,collected_at:new Date().toISOString(),engine:'deepseek',transport:'opencli-browser-deepseek',
      question:values.prompt,answer:{text:state.answer},references,conversation_url:state.url};
  }catch{throw new Error('DeepSeek 网页未返回完整答复，请检查当前标签的登录、搜索与输入状态。');}
  finally{await page.command('close').catch(()=>{});}
}
async function main(){
  const {values}=parseArgs({options:{prompt:{type:'string'},session:{type:'string'},profile:{type:'string'},target:{type:'string'},
    timeout:{type:'string',default:'300'},out:{type:'string'},'no-search':{type:'boolean',default:false}}});
  const page=browserPage(values.session,values.profile);
  await mkdir(dirname(values.out),{recursive:true});
  const checkpoint=values.out+'.thread.json';
  const previous=await readFile(checkpoint,'utf8').then(JSON.parse).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if(previous&&previous.question!==values.prompt)throw new Error('保存的会话问题与采集任务不一致。');
  const record=await collectDeepseekSample(page,values,{existing:previous?.url,onThread:async url=>{
    await writeFile(checkpoint+'.tmp',JSON.stringify({question:values.prompt,url}),{mode:0o600});await rename(checkpoint+'.tmp',checkpoint);
  }});
  await writeFile(values.out+'.tmp',JSON.stringify(record,null,2),{mode:0o600});await rename(values.out+'.tmp',values.out);
  await unlink(checkpoint).catch(error=>{if(error.code!=='ENOENT')throw error;});
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error(e.message);process.exitCode=1;});
