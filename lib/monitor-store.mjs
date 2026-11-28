import { RequestError } from './request-error.mjs';
import { createQuestionVersions } from './monitor/question-versions.mjs';
import { createSampleHistory } from './monitor/sample-history.mjs';

export const monitorPlatforms = new Map([
  ['doubao', '豆包'], ['yuanbao', '元宝'], ['wenxin', '文心'], ['deepseek', 'DeepSeek'], ['qianwen', '千问'],
]);
const bad = msg => new RequestError(400, msg);
export function requireMonitorPlatform(id) {
  if (!monitorPlatforms.has(id)) throw bad('请选择已接入的采集平台。');
  return id;
}
const questionLimit=100, questionLength=1000;
function strings(value, label, {max=questionLimit, length=questionLength, empty=false}={}) {
  if (!Array.isArray(value) || value.length > max || (!empty && !value.length)) throw bad(label+'数量无效。');
  if (value.some(s => typeof s !== 'string' || !s.trim() || /[\r\n\0]/.test(s) || s.length > length)) throw bad(label+'包含空白、换行或过长的条目。');
  return [...new Set(value.map(s=>s.trim()))];
}
export function cleanQuestionSeed(values) {
  const questions=new Set();
  if(Array.isArray(values))for(const item of values) {
    if(typeof item!=='string')continue;
    const question=item.replace(/[\r\n]+/g,' ').trim();
    if(question && !question.includes('\0') && question.length<=questionLength)questions.add(question);
    if(questions.size===questionLimit)break;
  }
  return [...questions];
}
function sameQuestions(left,right) {
  return left.length===right.length && left.every((question,index)=>question===right[index]);
}
const runQuery='SELECT id,platform,status,phase,source,schedule AS scheduleId,occurrence,created AS createdAt,started AS startedAt,finished AS finishedAt,done,total,error,attempt FROM monitor_runs';
function view({scheduleId,occurrence,...row}) {
  const base=row.status==='done'?'/api/monitor/runs/'+row.id:'';
  return {...row,...(row.source==='schedule'&&{scheduleId,occurrence}),
    reportPath:base?base+'/report':'',statisticsPath:base?base+'/statistics':''};
}
export function createMonitorStore(db, transaction) {
  db.exec(`CREATE TABLE IF NOT EXISTS monitor_question_lists(scope TEXT PRIMARY KEY,questions TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS monitor_runs(
      id TEXT PRIMARY KEY,platform TEXT NOT NULL,status TEXT NOT NULL,phase TEXT NOT NULL DEFAULT '',source TEXT NOT NULL,
      schedule TEXT,occurrence INTEGER,created INTEGER NOT NULL,started INTEGER,finished INTEGER,
      rule TEXT NOT NULL,done INTEGER NOT NULL DEFAULT 0,total INTEGER NOT NULL,error TEXT NOT NULL DEFAULT '',
      attempt INTEGER NOT NULL DEFAULT 1,metrics TEXT) STRICT;`);
  const versions=createQuestionVersions(db);
  const sampleHistory=createSampleHistory(db,transaction);
  function get(id) {
    const row=db.prepare(runQuery+' WHERE id=?').get(id);
    if (!row) throw new RequestError(404,'找不到这次采集。');
    return view(row);
  }
  const saveList=db.prepare('INSERT INTO monitor_question_lists(scope,questions) VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET questions=excluded.questions');
  const removeList=db.prepare('DELETE FROM monitor_question_lists WHERE scope=?');
  function initializeQuestions(loadSeed,now=Date.now()) {
    return transaction(()=>{
      const saved=db.prepare("SELECT questions FROM monitor_question_lists WHERE scope='shared'").get();
      const seed=saved?JSON.parse(saved.questions):loadSeed();
      if(!saved){
        saveList.run('shared',JSON.stringify(seed));
        const hasRules=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='monitor_rules'").get();
        for(const {platform,rule} of hasRules ? db.prepare('SELECT platform,rule FROM monitor_rules').all() : []) {
          if(!monitorPlatforms.has(platform))continue;
          const {questions}=JSON.parse(rule);
          if(!Array.isArray(questions))continue;
          if(!sameQuestions(questions,seed))saveList.run(platform,JSON.stringify(questions));
        }
      }
      const bank=questionBank({questions:seed});
      if(!versions.latest('shared'))recordBank('shared',bank,now);
      for(const id of monitorPlatforms.keys())if(!versions.latest(id))recordBank(id,bank,now);
      return seed;
    });
  }
  function recordBank(scope,bank,at,rewrites=[]) {
    if(scope==='shared'){
      const shared=versions.record(scope,bank.shared,{mode:'shared',event:'edit',at,rewrites});
      for(const id of monitorPlatforms.keys())if(!Object.hasOwn(bank.overrides,id)){
        versions.record(id,bank.shared,{mode:'follow',event:'shared',at,inherited:shared.entries});
      }
    }else if(Object.hasOwn(bank.overrides,scope)){
      versions.record(scope,bank.overrides[scope],{mode:'override',event:'edit',at,rewrites});
    }else{
      versions.record(scope,bank.shared,{mode:'follow',event:'follow',at,inherited:versions.latest('shared')?.entries});
    }
  }
  function questionBank(defaults) {
    const bank={shared:defaults.questions,overrides:{}};
    for(const {scope,questions} of db.prepare('SELECT scope,questions FROM monitor_question_lists').all()) {
      if(scope==='shared')bank.shared=JSON.parse(questions);
      else if(monitorPlatforms.has(scope))bank.overrides[scope]=JSON.parse(questions);
    }
    return bank;
  }
  return {
    initializeQuestions, questionBank, get,
    runMetrics(id){
      const run=get(id);
      if(run.status!=='done')throw new RequestError(409,'采集完成后可查看统计报告。');
      const row=db.prepare('SELECT metrics,rule FROM monitor_runs WHERE id=?').get(id);
      if(!row.metrics)throw new RequestError(404,'该次任务没有留存统计数据。');
      return {run,metrics:{target:JSON.parse(row.rule).target,...JSON.parse(row.metrics)}};
    },
    questionHistory(scope,before) {
      if(scope!=='shared'&&!monitorPlatforms.has(scope)&&!(typeof scope==='string'&&scope.startsWith('schedule:')&&versions.latest(scope)))throw bad('未知的题单范围。');
      return versions.history(scope,before);
    },
    setQuestions(input,defaults,now=Date.now()) {
      const {scope,questions}=input??{};
      if(scope!=='shared')requireMonitorPlatform(scope);
      const next=questions===null && scope!=='shared' ? null : JSON.stringify(strings(questions,'监测问题'));
      return transaction(()=>{
        if(Object.hasOwn(input,'previous')){
          const current=db.prepare('SELECT questions FROM monitor_question_lists WHERE scope=?').get(scope)?.questions??null;
          const previous=input.previous===null ? null : JSON.stringify(strings(input.previous,'原题单'));
          if(current!==previous && current!==next)throw new RequestError(409,'这份题单已在其他页面更新。');
        }
        if(Object.hasOwn(input,'previousEffective')&&scope!=='shared'&&next!==null){
          const bank=questionBank(defaults);
          if(!Object.hasOwn(bank.overrides,scope)&&!sameQuestions(strings(input.previousEffective,'原题单'),bank.shared))
            throw new RequestError(409,'通用题单已在其他页面更新。');
        }
        if(next===null)removeList.run(scope);
        else saveList.run(scope,next);
        const bank=questionBank(defaults);
        recordBank(scope,bank,now,input.rewrites);
        return bank;
      });
    },
    runs() { return db.prepare(runQuery+" ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END,created DESC,rowid DESC LIMIT 150").all().map(view); },
    sampleDays(start,end) { return versions.includeLineage(sampleHistory.between(start,end)); },
    roundSamples(scheduleId,occurrence) { return versions.includeLineage(sampleHistory.round(scheduleId,occurrence)); },
    sampleWeeks() { return sampleHistory.weeks(); },
  };
}
