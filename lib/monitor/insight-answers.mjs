import { readFile, stat } from 'node:fs/promises';
import { DomUtils, parseDocument } from 'htmlparser2';
import { RequestError } from '../request-error.mjs';
import { monitorPlatforms } from '../monitor-store.mjs';

const children = el => el?.children || [];
const tags = (el,name) => DomUtils.getElementsByTagName(name,children(el));
const text = el => el ? DomUtils.textContent(el).trim() : '';
const section = (doc,id) => DomUtils.getElementById(id,children(doc));
const tables = (doc,id) => tags(section(doc,id),'table');
const cells = row => children(row).filter(c=>c.name==='td' || c.name==='th');

function rows(table) {
  const [header,...data]=tags(table,'tr').map(cells);
  if(!header || !header.some(cell=>cell.name==='th'))return [];
  const columns=header.map(text);
  return data.map(row=>Object.fromEntries(columns.map((key,i)=>[key,row[i]])));
}
function platformFor(label) {
  return [...monitorPlatforms].find(([,name])=>label===name || (name==='DeepSeek' && label==='DeepSeek API'))?.[0];
}
function attachment(cell,platform,end) {
  for(const a of tags(cell,'a')) {
    const name=a.attribs.href || '';
    if(!name.endsWith(end+'.html') || /[/\\?#%\x00-\x1f]/.test(name) || platformFor(name.split('-')[0])!==platform)continue;
    return name;
  }
  return null;
}
function questionRefs(cell,rawName) {
  const result=new Set();
  for(const el of tags(cell,'a')){
    const [file,fragment]=String(el.attribs.href||'').split('#');
    const match=fragment?.match(/^q([1-9]\d{0,3})$/i);
    if(file===rawName && match)result.add(Number(match[1]));
  }
  return [...result];
}
function safeExternal(input) {
  if(!input || !/^https?:\/\//i.test(input))return null;
  try {
    const url=new URL(input);
    return url.username || url.password ? null : url.href;
  }catch{return null;}
}
function catalog(html) {
  const doc=parseDocument(html),platforms=new Map();
  for(const table of tables(doc,'appendix'))for(const row of rows(table)) {
    const name=text(row['平台']),id=platformFor(name);
    if(!id)continue;
    const entry=platforms.get(id) || {id,name};
    if(row['平台报告'])entry.reportFile=attachment(row['平台报告'],id,'GEO报告');
    const rawCol=Object.keys(row).find(k=>/^(?:\d+题)?原文$/.test(k));
    if(rawCol)entry.rawFile=attachment(row[rawCol],id,'采集原文');
    if(row['采集方式']) {
      entry.method=text(row['采集方式']);entry.model=text(row['模型 / 模式']);
      entry.sampledAt=text(row['采集时间']);entry.samples=text(row['样本']);
      entry.premiseText=text(row['回答含原题外前提']);
    }
    platforms.set(id,entry);
  }
  return [...platforms.values()].filter(p=>p.rawFile || p.reportFile);
}
function readRaw(html) {
  const doc=parseDocument(html);
  const result=[];
  for(const part of tags(doc,'section')){
    const match=part.attribs.id?.match(/^q([1-9]\d{0,3})$/);
    if(!match)continue;
    const id=Number(match[1]);
    const heading=text(tags(part,'h2')[0]).match(/^Q0*([1-9]\d*)\s+(.+)$/su);
    const pre=tags(part,'pre').find(p=>p.attribs.class?.split(/\s+/).includes('answer'));
    if(!pre || !heading || Number(heading[1])!==id || (pre.attribs['data-question'] && Number(pre.attribs['data-question'])!==id))continue;
    const meta=tags(part,'div').find(x=>x.attribs.class?.split(/\s+/).includes('meta'));
    const time=text(tags(meta,'span').find(span=>/\d{4}[/年-]\d/.test(text(span))));
    const session=tags(meta,'a').find(a=>text(a)==='原会话');
    result.push({id,question:heading[2].trim(),body:text(pre),time,session:safeExternal(session?.attribs.href)});
  }
  return result;
}
function platformReport(html,rawName) {
  const doc=parseDocument(html),byQuestion=new Map();
  const details=id=>{
    if(!byQuestion.has(id))byQuestion.set(id,{sources:[]});
    return byQuestion.get(id);
  };
  for(const table of tables(doc,'questions'))for(const row of rows(table)){
    for(const id of questionRefs(row['原文'],rawName)){
      const label=text(row['题目']).replace(/^Q\d+\s+/,'');
      Object.assign(details(id),{label,kind:text(row['类型']),result:text(row['结果'])});
      const visibility=text(row['来源面板']);
      if(visibility==='已观察'||visibility==='未留存')details(id).sourceKnown=visibility==='已观察';
    }
  }
  for(const table of tables(doc,'brand'))for(const row of rows(table)){
    for(const id of questionRefs(row['原文'],rawName))details(id).verification={item:text(row['验证项']),assessment:text(row['核对结果'])};
  }
  let hasSourceIndex=false;
  for(const table of tables(doc,'sources')){
    const cols=tags(table,'th').map(text);
    if(!cols.includes('来源') || !cols.includes('关联题目'))continue;
    hasSourceIndex=true;
    for(const row of rows(table)){
      const source=tags(row['来源'],'a')[0];
      const url=safeExternal(source?.attribs.href);
      if(!url)continue;
      const item={url,title:text(source)||url};
      for(const id of questionRefs(row['关联题目'],rawName))details(id).sources.push(item);
    }
  }
  const actions=tables(doc,'actions').flatMap(table=>rows(table).filter(row=>text(row['优化项'])).map(row=>({
    priority:text(row['优先级']),title:text(row['优化项']),instruction:text(row['执行内容']),questions:questionRefs(row['对应题目'],rawName),
  })));
  return {byQuestion,actions,hasSourceIndex};
}

// Store parsed text only. Re-read changed reports and cap the number of cached platform attachments.
const parsed = new Map();
async function readParsed(path,key,parser) {
  const info=await stat(path);
  if(info.size>32*1024*1024)throw new RequestError(422,'平台附件超出在线解析大小，可打开原文件查看。');
  const stamp=info.ctimeMs+':'+info.size;
  const cacheKey=key+':'+path;
  const found=parsed.get(cacheKey);
  if(found?.stamp===stamp)return found.data;
  const data=parser(await readFile(path,'utf8'));
  parsed.set(cacheKey,{stamp,data});
  if(parsed.size>48)parsed.delete(parsed.keys().next().value);
  return data;
}

export async function readInsightAnswers({params,file,fileUrl}) {
  const platform=params.get('platform');
  const rawId=params.get('id');
  if(platform && !monitorPlatforms.has(platform))throw new RequestError(400,'无法识别所选平台。');
  if(rawId!==null && (!platform || !/^[1-9]\d{0,3}$/.test(rawId)))throw new RequestError(400,'原答编号无效。');
  let main;
  try{main=file();}catch(e){if(e.status===404)return {platforms:[]};throw e;}
  const list=await readParsed(main.path,'catalog',catalog);
  const platforms=list.map(({reportFile,rawFile,...meta})=>({...meta,rawUrl:rawFile?fileUrl(rawFile):null,reportUrl:reportFile?fileUrl(reportFile):null}));
  if(!platform)return {platforms};
  const entry=list.find(p=>p.id===platform);
  if(!entry)throw new RequestError(404,'该周未留存这个平台的附件。');
  const meta=platforms.find(p=>p.id===platform);
  const optional=async (name,key,parser,fallback)=>{
    if(!name)return fallback;
    try{return await readParsed(file(name).path,key,parser);}
    catch(e){if(e.status===404 || e.code==='ENOENT')return fallback;throw e;}
  };
  const [raw,report]=await Promise.all([
    optional(entry.rawFile,'raw',readRaw,[]),
    optional(entry.reportFile,entry.rawFile || 'report',html=>platformReport(html,entry.rawFile),{actions:[],byQuestion:new Map(),hasSourceIndex:false}),
  ]);
  const header={platform:meta,actions:report.actions};
  const detailsFor=record=>{
    const metadata=report.byQuestion.get(record.id);
    // A repeated ordinal may point at a renamed question after an archive correction.
    return metadata && (!metadata.label || metadata.label===record.question) ? metadata : null;
  };
  if(rawId===null)return {...header,answers:raw.map(record=>({id:record.id,question:record.question,kind:detailsFor(record)?.kind || '',result:detailsFor(record)?.result || ''}))};
  const record=raw.find(r=>r.id===Number(rawId));
  if(!record)throw new RequestError(404,'该平台档案没有这条原答。');
  const metaAnswer=detailsFor(record);
  return {...header,answer:{...record,kind:metaAnswer?.kind || '',result:metaAnswer?.result || '',sources:metaAnswer?.sources || [],
    hasSourceIndex:metaAnswer?.sourceKnown ?? (report.hasSourceIndex && (!report.byQuestion.has(record.id) || Boolean(metaAnswer))),verification:metaAnswer?.verification || null,
    rawUrl:meta.rawUrl+'#q'+record.id}};
}
