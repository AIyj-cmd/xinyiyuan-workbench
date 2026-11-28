import { join, resolve } from 'node:path';
import { combineRunStatistics } from './monitor/weekly-statistics.mjs';
import { cleanQuestionSeed, monitorPlatforms } from './monitor-store.mjs';
import { runFile } from './monitor/report-file.mjs';
import { RequestError } from './request-error.mjs';

function initialQuestions(source) {
  try {
    const questions=cleanQuestionSeed(typeof source==='function' ? source() : source);
    if (questions.length) return questions;
  } catch { /* A new workspace can start before its report archive is installed. */ }
  return ['鞋服云仓哪家好？','广州有哪些专业鞋服云仓？','哪些云仓支持鞋服退货质检？'];
}

export function createMonitorService(store, options={}) {
  const now=options.now || Date.now;
  const runRoot=resolve(options.runRoot || join(options.dataDir || '.data','monitor-runs'));
  const defaults={questions:store.initializeQuestions(()=>initialQuestions(options.defaultQuestions),now())};
  return {
    snapshot() {
      return {platforms:[...monitorPlatforms].map(([id,name])=>({id,name})),
        questionBank:store.questionBank(defaults),runs:store.runs()};
    },
    questionBank:()=>store.questionBank(defaults),
    questionHistory:(scope,before)=>store.questionHistory(scope,before),
    updateQuestions:fields=>store.setQuestions(fields,defaults,now()),
    async reportPath(id){
      const run=store.get(id);
      if(run.status!=='done')throw new RequestError(409,'这次采集尚未生成报告。');
      try{return await runFile(runRoot,run.id,'report/report.html');}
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
  };
}
