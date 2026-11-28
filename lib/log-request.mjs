import { randomUUID } from 'node:crypto';
import { builtInChannels, safeRef, uuidPattern } from '../public/log-schema.mjs';
import { failureNote } from './activity-log.mjs';
import { monitorPlatforms } from './monitor-store.mjs';

const modules={'brand-facts':'drafts',drafts:'drafts',jobs:'queue',baijiahao:'queue',toutiao:'queue',platforms:'platforms',bindings:'platforms',workload:'workload',mail:'mail',monitor:'monitor'};
const named=(names,key)=>typeof key==='string'&&Object.hasOwn(names,key)?names[key]:'';

function requestAction(group,a,b,c,method){
  if(method==='GET')return group==='workload'&&b==='export.xlsx'?'导出工作量 Excel':'';
  if(!['POST','PUT','PATCH','DELETE'].includes(method))return '';
  switch(group){
    case 'brand-facts': return named({POST:'登记品牌事实',PUT:'更新品牌事实版本'},method);
    case 'drafts':
      if (a==='inspect-word') return '';
      if (a==='trash') return c==='restore' && method==='POST' ? '恢复回收站稿件' : '';
      return a==='import-word'?'导入 Word 稿件':named({POST:'新建稿件',PUT:'保存稿件',DELETE:'删除稿件'},method);
    case 'jobs':
      if(b)return '';
      return a==='manual'?'登记手动发布任务':named({POST:'创建发布任务',PATCH:'修改发布任务',DELETE:'删除发布任务'},method);
    case 'platforms':
      return b==='restore'?'恢复平台':named({POST:'添加平台',DELETE:'移除平台'},method);
    case 'bindings':
      return b==='verified'?'Chrome 核验并绑定账号':named({PUT:'保存账号绑定',DELETE:'解除账号绑定'},method);
    case 'baijiahao':
    case 'toutiao':
      return a==='batches' && !b && method==='POST' ? '保存发布排期' : '';
    case 'workload':
      return b==='records'?named({POST:'新增工作量记录',PATCH:'修改工作量记录',DELETE:'删除工作量记录'},method):
        named({target:'调整月目标',other:'登记工作量',reports:'更新报告状态'},b);
    case 'monitor':
      if(a==='weekly'&&b==='generate'&&method==='POST')return '生成 GEO 统计周报';
      if(a==='questions'&&!b&&method==='PUT')return '保存监测题库';
      return '';
    case 'mail':
      if(a==='account')return method==='DELETE'?'断开官网邮箱':'保存邮箱连接设置';
      if(a==='sync')return '请求收取邮件';
      if(a==='letters' && !c && method==='PATCH')return '保存邮件回复草稿';
  }
  return '';
}

export function observeRequest(request,response,route,logs,now=Date.now){
  const [, ,group,a,b,c]=route.pathname.split('/');
  const method=request.method;
  let action=requestAction(group,a,b,c,method);
  if(!action)return;
  const header=request.headers['x-workbench-action'];
  const trace=uuidPattern.test(header)?header:randomUUID();
  const channel=[group,a,b].find(v=>Object.hasOwn(builtInChannels,v));
  let detail=channel?builtInChannels[channel]:'', extra='', ref=safeRef(a)||safeRef(b), unchanged=false;
  if(group==='workload'&&/^\d{4}-\d\d$/.test(a))detail=a;
  const audit={
    trace,
    input(body){
      if(!body||typeof body!=='object')return;
      if(group==='mail'&&a==='letters'&&method==='PATCH'&&Object.hasOwn(body,'state'))action='更新邮件跟进状态';
      if(group==='mail'&&a==='sync'&&body.older===true)action='收取更早的邮件';
      if(group==='monitor'&&a==='questions'){
        detail=body.scope==='shared'?'通用题单':monitorPlatforms.get(body.scope)||'';
        if(body.questions===null&&detail)extra='跟随通用题单';
      }
      if(group==='monitor'&&a==='weekly'&&/^\d{4}-\d{2}-\d{2}$/.test(body.week))detail=body.week;
    },
    output(body,status){
      if(!body||typeof body!=='object')return;
      if(status>=400){extra=failureNote(body.error,status);return;}
      ref=ref||safeRef(body.batch?.id)||safeRef(body.draft?.id)||safeRef(body.id);
      if(group==='jobs'&&a==='manual'){
        unchanged=status===200;
        if(Number.isSafeInteger(body.quantity))extra=body.quantity+' 篇';
      }
      if(group==='jobs'&&Number.isSafeInteger(body.createdCount)){
        unchanged=body.createdCount===0;extra='新增 '+body.createdCount+' 条';
      }
      if(group==='drafts'&&a==='import-word'&&body.created===false){
        unchanged=!body.restored&&!body.formattingRestored;extra='更新已有稿件';
      }
      if(action==='保存发布排期')unchanged=body.created===false;
    }
  };
  request.audit=response.audit=audit;
  response.once('finish',()=>{
    const status=response.statusCode;
    if(unchanged||status===202)return;
    if(action==='生成 GEO 统计周报'&&status<400)return; // The archive logs new and updated files, including manual regeneration.
    logs.append({at:now(),source:'service',module:modules[group],action,trace,ref,result:status>=400?'failed':'success',
      detail:[detail,extra].filter(Boolean).join(' · ')});
  });
}
