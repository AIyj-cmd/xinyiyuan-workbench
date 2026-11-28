import { existsSync,readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join,resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createMonitorExecutor,pathsFor,boundedFile } from './monitor-executor.mjs';
import { combineRunStatistics } from './monitor/weekly-statistics.mjs';
import { selectAnswerExamples } from './monitor/sample-metrics.mjs';
import { cleanQuestionSeed,monitorPlatforms,normalizedRule,requireMonitorPlatform } from './monitor-store.mjs';
import { RequestError } from './request-error.mjs';

function initialQuestions(root,source) {
  try {
    const questions=cleanQuestionSeed(typeof source==='function'?source():source);
    if(questions.length)return questions;
  } catch { /* The archive can be unavailable on first launch. */ }
  try {
    const file=join(root,'yao-doubao-crawler','questions-shoe-apparel-cloud-warehouse-20260710.txt');
    const questions=cleanQuestionSeed(readFileSync(file,'utf8').split(/\r?\n/));
    if(questions.length)return questions;
  } catch { /* A fresh installation can also start from the built-in questions. */ }
  return ['鞋服云仓哪家好？','广州有哪些专业鞋服云仓？','哪些云仓支持鞋服退货质检？'];
}
function explain(error) {
  const text=String(error?.message||'');
  if(/ENOENT|文件缺失|文件不存在/.test(text))return '本地采集 Skill、运行工具或结果文件缺失。';
  if(/JSON/.test(text))return '采集文件不完整，重试可继续使用有效样本。';
  if(/EACCES|EPERM|ENOSPC|EROFS/.test(text))return '采集目录不可写或空间不足，请检查本机存储。';
  // Avoid storing private browser diagnostics, environment contents or gateway output in the journal.
  if(/(?:密钥|OpenAI|模型|API|网关|额度|代理)/i.test(text))return 'OpenAI 请求未完成，请在 API 设置中检查密钥、网关与模型后重试。';
  if(/^(请在当前 Chrome|请检查 Chrome|本地 Skill|平台采集|部分样本|样本不完整|采集样本轮次|未取得平台|Skill |报告归档|任务目录)/.test(text))return text.slice(0,220);
  return '采集执行中断，请检查本机 Skill 与浏览器连接后重试。';
}
// Extended SQLite result codes retain the primary code in their low byte.
function isDatabaseBusy(error) {
  const primary=error?.errcode & 0xff;
  return error?.code==='ERR_SQLITE_ERROR' && (primary===5 || primary===6);
}
export function createMonitorService(store,options={}) {
  const now=options.now||Date.now, skillRoot=resolve(options.skillRoot||join(homedir(),'.codex','skills'));
  const runRoot=resolve(options.runRoot||join(options.dataDir||'.data','monitor-runs'));
  const questions=store.initializeQuestions(()=>initialQuestions(skillRoot,options.defaultQuestions),now());
  const defaults=normalizedRule({questions,repeat:1,target:'新亦源鞋服云仓',aliases:['新亦源','新亦源云仓'],entityType:'company',profile:'',minMinutes:5,maxMinutes:20});
  const execute=options.executor||createMonitorExecutor({...options,skillRoot,runRoot,now});
  let worker=null,timer=null,controller=null,activePlatform='',closed=false,requested=false,started=false;
  const shutdown=new AbortController();
  let pendingScheduleCheck=null;
  async function waitForStore(operation,signal){
    let delay=150;
    while(!signal.aborted){
      try{await wait(delay,undefined,{signal});}
      catch(error){if(signal.aborted)return;throw error;}
      if(signal.aborted)return;
      try{return operation();}
      catch(error){if(!isDatabaseBusy(error))throw error;}
      delay=Math.min(delay*2,3000);
    }
  }
  function retryStore(operation,signal=shutdown.signal){
    if(signal.aborted)return;
    try{return operation();}
    catch(error){if(!isDatabaseBusy(error))throw error;}
    return waitForStore(operation,signal);
  }
  async function releaseOnClose(id){
    // The process may be stopping under a write lock. Allow a short release window;
    // if it expires, claim() can reclaim the dead process identity on next startup.
    const released=await retryStore(()=>{store.release(id);return true;},AbortSignal.timeout(1500));
    if(!released)console.warn('退出时采集库仍被占用，下次进程启动将恢复任务',id);
  }
  function info(id,bank) {
    requireMonitorPlatform(id);
    const paths=pathsFor(skillRoot,id);
    return {id,name:monitorPlatforms.get(id),skill:'yao-'+id+'-crawler',rule:store.ruleFor(id,defaults,bank),
      ready:[paths.skill,paths.preflight,paths.batch,paths.analyze,paths.crawler].every(p=>existsSync(p))};
  }
  function requireCodexPlatforms(platforms) {
    if(!Array.isArray(platforms)||!platforms.length)throw new RequestError(400,'请至少选择一个采集平台。');
    for(const id of new Set(platforms)){
      requireMonitorPlatform(id);
      const {skill,preflight,batch,crawler}=pathsFor(skillRoot,id);
      if(![skill,preflight,batch,crawler].every(existsSync))throw new RequestError(409,monitorPlatforms.get(id)+'的本地网页采集 Skill 尚未就绪。');
    }
  }
  async function drain(){
    while(!closed){
      const run=await retryStore(()=>store.claim(now()));
      if(!run)return;
      if(closed){await releaseOnClose(run.id);return;}
      controller=new AbortController();
      activePlatform=run.platform;
      const {signal}=controller;
      // Progress and lease reads are advisory. A locked database is checked again at the next update.
      function observe(operation){
        if(closed || signal.aborted)return;
        try{operation();}
        catch(error){if(!isDatabaseBusy(error))controller.abort(error);}
      }
      const leaseCheck=setInterval(()=>observe(()=>{
        if(store.get(run.id).status!=='running')controller.abort(new Error('采集执行已停止。'));
      }),3000);
      leaseCheck.unref();
      let settled=false;
      try{
        let event;
        try{
          const metrics=await execute(run,{signal,progress:(phase,done)=>observe(()=>store.progress(run.id,phase,done))});
          signal.throwIfAborted();
          if(!metrics||metrics.totalSamples!==run.total)throw new Error('样本不完整，重试可继续采集。');
          if(!await retryStore(()=>store.finish(run.id,now(),{metrics})))continue;
          event={key:'monitor:done:'+run.id,action:'完成数据采集',result:'success',
            detail:monitorPlatforms.get(run.platform)+' · '+metrics.totalSamples+' 个有效样本'};
        }catch(error){
          const message=explain(error);
          if(!await retryStore(()=>store.finish(run.id,now(),{error:message})))continue;
          event={key:'monitor:failed:'+run.id+':'+run.attempt,action:'数据采集未完成',result:'failed',
            detail:monitorPlatforms.get(run.platform)+' · '+message};
        }
        settled=true;
        try{
          if(run.source==='schedule' && event.result==='success')await options.onScheduledComplete?.(run);
        }catch(error){console.error('监测完成后处理失败',error.code || error.name);}
        try{
          await retryStore(()=>options.logs?.append({...event,source:'agent',module:'monitor',ref:run.id,at:now()}));
        }catch(error){console.error('监测日志写入失败',error.code || error.name);}
      }finally{
        clearInterval(leaseCheck);controller=null;activePlatform='';
        if(closed && !settled)await releaseOnClose(run.id);
      }
    }
  }
  async function tick(){
    if(closed||options.enabled===false)return;
    // The clock must still enqueue due work while an earlier browser batch is sampling.
    if(!pendingScheduleCheck){
      const retry=retryStore(()=>{store.due(defaults,now());updateScheduleTimer();});
      if(retry)pendingScheduleCheck=retry.finally(()=>{pendingScheduleCheck=null;});
    }
    if(pendingScheduleCheck)await pendingScheduleCheck;
    if(closed)return;
    requested=true;
    if(!worker)worker=Promise.resolve().then(async()=>{
      try{
        while(requested&&!closed){requested=false;await drain();}
      }finally{worker=null;}
    });
    return worker;
  }
  function wake(){void tick().catch(error=>console.error('监测队列处理失败',error.code || error.name));}
  function updateScheduleTimer(){
    if(!started || closed)return;
    const enabled=store.schedules().some(schedule=>schedule.enabled);
    if(enabled && !timer){
      timer=setInterval(wake,15000);
      timer.unref();
    }else if(!enabled && timer){
      clearInterval(timer);
      timer=null;
    }
  }
  return {
    snapshot(){
      const questionBank=store.questionBank(defaults);
      return {questionBank,platforms:[...monitorPlatforms.keys()].map(id=>info(id,questionBank)),schedules:store.schedules(),runs:store.runs()};
    },
    questionBank(){return store.questionBank(defaults);},
    collectionSettings(){
      const questions=store.questionBank(defaults);
      const platformRules=Object.fromEntries([...monitorPlatforms.keys()].map(id=>{
        const {questions:platformQuestions,...parameters}=store.ruleFor(id,defaults,questions);
        return [id,parameters];
      }));
      return {questions,platformRules};
    },
    questionHistory(scope,before){return store.questionHistory(scope,before);},
    updateQuestions(fields){return store.setQuestions(fields,defaults,now());},
    async skill(id){
      const platform=info(id);
      let content;
      try{content=await readFile(pathsFor(skillRoot,id).skill,'utf8');}
      catch{throw new RequestError(404,platform.name+'本地 Skill 文件无法读取。');}
      return {...platform,content};
    },
    updateRule(id,fields){return store.setRule(id,fields,defaults,now());},
    start(input){
      if(input?.executor!=='codex'){
        const runs=store.start(input,defaults,now());wake();return {runs};
      }
      requireCodexPlatforms(input.platforms);
      const runs=store.startCodex(input,defaults,now());
      if(runs.some(run=>run.status==='queued'))wake();
      return {runs};
    },
    async answerExamples(id,limit=4){
      const {run,metrics}=store.runMetrics(id);
      if(!metrics.target.includes('新亦源'))return [];
      const file=await boundedFile(runRoot,join(runRoot,run.id,run.platform+'-crawl.json'));
      const dataset=JSON.parse(await readFile(file,'utf8'));
      const questions=new Map((metrics.days||[]).flatMap(day=>(day.questions||[]).map(q=>[q.question,q.kind])));
      const examples=[];
      for(const sample of dataset.samples||[]){
        if(!sample.ok || !questions.has(sample.question))continue;
        const text=sample.result?.answer?.text;
        if(typeof text!=='string' || !text.trim())continue;
        const index=text.indexOf('新亦源'), from=index<0?0:Math.max(0,index-130);
        examples.push({platform:run.platform,runId:id,sampleId:sample.sample_id,question:sample.question,
          collectedAt:sample.result.collected_at||sample.finished_at||null,
          kind:questions.get(sample.question),excerpt:text.slice(from,from+650),accuracy:'待对照公司资料',
          references:(sample.result?.references?.items||[]).slice(0,4).map(r=>({title:r.title,url:r.url})),mentioned:index>=0});
      }
      return selectAnswerExamples(examples,limit);
    },
    retry(id){const row=store.retry(id);wake();return row;},
    schedules:()=>store.schedules(),
    interrupt(platform,reason){
      const ids=store.interrupt(platform,reason,now());
      if(activePlatform===platform)controller?.abort(new Error(reason));
      return ids;
    },
    saveSchedule(fields,id){
      const previous=id?store.schedules().find(schedule=>schedule.id===id):null;
      const {executor,enabled,platforms}={...previous,...fields};
      if(executor==='codex'&&enabled!==false)requireCodexPlatforms(platforms);
      const schedule=store.saveSchedule(fields,id,now());
      updateScheduleTimer();
      return schedule;
    },
    deleteSchedule(id){store.deleteSchedule(id);updateScheduleTimer();},
    async reportPath(id){
      const run=store.get(id);
      if(run.status!=='done')throw new RequestError(409,'这次采集尚未生成报告。');
      try{return await boundedFile(runRoot,join(runRoot,run.id,'report','report.html'));}
      catch{throw new RequestError(404,'报告文件已移走或删除。');}
    },
    resultStatistics(id){
      const {run,metrics}=store.runMetrics(id);
      return combineRunStatistics(run,metrics);
    },
    weeklySamples(start,end){
      if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end)return [];
      return store.sampleDays(start,end);
    },
    roundSamples:(scheduleId,occurrence)=>store.roundSamples(scheduleId,occurrence),
    sampleWeeks(){return store.sampleWeeks();},
    tick,
    startWorker(){if(closed||started||options.enabled===false)return;started=true;wake();},
    async close(){closed=true;shutdown.abort();clearInterval(timer);controller?.abort();await Promise.all([worker,pendingScheduleCheck]);},
  };
}
