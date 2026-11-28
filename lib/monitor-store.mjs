import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Temporal } from 'temporal-polyfill';
import { RequestError } from './request-error.mjs';
import { createQuestionVersions } from './monitor/question-versions.mjs';
import { createSampleHistory } from './monitor/sample-history.mjs';
import { initChildControl } from './resident-child-control.mjs';

export const monitorPlatforms = new Map([
  ['doubao', '豆包'], ['yuanbao', '元宝'], ['wenxin', '文心'], ['deepseek', 'DeepSeek'], ['qianwen', '千问'],
]);
const bad = msg => new RequestError(400, msg);
const zone = 'Asia/Shanghai';
export function requireMonitorPlatform(id) {
  if (!monitorPlatforms.has(id)) throw bad('请选择已接入的采集平台。');
  return id;
}
function platformsFor(values) {
  if (!Array.isArray(values) || !values.length) throw bad('请至少选择一个采集平台。');
  return [...new Set(values.map(requireMonitorPlatform))];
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
export function normalizedRule(input) {
  const questions = strings(input.questions, '监测问题');
  const aliases = strings(input.aliases, '品牌别名', {max:50,length:120,empty:true});
  const {repeat,entityType,minMinutes,maxMinutes}=input;
  const target = typeof input.target === 'string' && input.target.trim();
  if (!target || target.length>120 || /[\r\n\0]/.test(target)) throw bad('请填写目标实体名称，最多 120 个字。');
  if (!['person','company','product'].includes(entityType)) throw bad('请选择实体类型。');
  if (!Number.isInteger(repeat) || repeat<1 || repeat>50) throw bad('每题采集轮数可选 1 到 50。');
  if (!Number.isFinite(minMinutes) || !Number.isFinite(maxMinutes) || minMinutes<0 || maxMinutes<minMinutes || maxMinutes>1440) throw bad('采集间隔请填写 0 到 1440 分钟，最长间隔应大于或等于最短间隔。');
  if (typeof input.profile!=='string' || !/^[\w.-]{0,100}$/.test(input.profile)) throw bad('浏览器配置名仅支持字母、数字、点、短横线和下划线。');
  return {questions,repeat,target,aliases,entityType,profile:input.profile,minMinutes,maxMinutes};
}
function nextAt(spec, now) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(spec.time)) throw bad('请输入有效的北京时间。');
  const current = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone);
  let day=current.toPlainDate();
  if (spec.frequency==='once') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(spec.date)) throw bad('请选择执行日期。');
    try { day=Temporal.PlainDate.from(spec.date); } catch { throw bad('执行日期无效。'); }
  } else if (spec.frequency==='weekly') {
    if (!Number.isInteger(spec.weekday) || spec.weekday<1 || spec.weekday>7) throw bad('请选择每周执行日。');
    day=day.add({days:(spec.weekday-day.dayOfWeek+7)%7});
  } else if (spec.frequency!=='daily') throw bad('请选择单次、每日或每周定时。');
  let due=day.toZonedDateTime({timeZone:zone,plainTime:spec.time});
  if (due.epochMilliseconds<=now && spec.frequency!=='once') due=due.add({days:spec.frequency==='weekly'?7:1});
  return due.epochMilliseconds;
}
const runQuery='SELECT id,platform,status,phase,source,executor,schedule AS scheduleId,occurrence,created AS createdAt,started AS startedAt,finished AS finishedAt,done,total,error,attempt FROM monitor_runs';
function view({executor,scheduleId,occurrence,...row}) {
  const base=row.status==='done'?'/api/monitor/runs/'+row.id:'';
  return {...row,...(executor==='codex'&&{executor}),...(row.source==='schedule'&&{scheduleId,occurrence}),
    reportPath:base?base+'/report':'',statisticsPath:base?base+'/statistics':''};
}
let bootId='';
try{bootId=readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim();}catch{ /* Non-Linux hosts can still check process liveness. */ }
function processIdentity(pid){
  if(!Number.isSafeInteger(pid)||pid<=0)return '';
  try{
    process.kill(pid,0);
    if(!bootId)return String(pid);
    const stat=readFileSync('/proc/'+pid+'/stat','utf8');
    const fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');
    return fields[0]==='Z'?'':bootId+':'+fields[19];
  }catch{return '';}
}
const ownerStamp=processIdentity(process.pid);
function scheduleView(row) {
  return {id:row.id,...JSON.parse(row.config),enabled:Boolean(row.enabled),nextAt:row.due};
}

function codexScope(input) {
  const questions=strings(input?.questions,'Codex 复测问题');
  const repeat=input.repeat??1;
  if(!Number.isInteger(repeat)||repeat<1||repeat>50)throw bad('每题采集轮数可选 1 到 50。');
  return {executor:'codex',questions,repeat};
}

export function createMonitorStore(db, transaction) {
  initChildControl(db);
  db.exec(`CREATE TABLE IF NOT EXISTS monitor_rules(platform TEXT PRIMARY KEY,rule TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS monitor_question_lists(scope TEXT PRIMARY KEY,questions TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS monitor_schedules(id TEXT PRIMARY KEY,config TEXT NOT NULL,enabled INTEGER NOT NULL,due INTEGER) STRICT;
    CREATE TABLE IF NOT EXISTS monitor_runs(
      id TEXT PRIMARY KEY,platform TEXT NOT NULL,status TEXT NOT NULL,phase TEXT NOT NULL DEFAULT '',source TEXT NOT NULL,
      schedule TEXT,occurrence INTEGER,created INTEGER NOT NULL,started INTEGER,finished INTEGER,
      rule TEXT NOT NULL,done INTEGER NOT NULL DEFAULT 0,total INTEGER NOT NULL,error TEXT NOT NULL DEFAULT '',
      attempt INTEGER NOT NULL DEFAULT 1,owner INTEGER,owner_stamp TEXT,metrics TEXT,
      executor TEXT NOT NULL DEFAULT 'openai' CHECK(executor IN ('openai','codex')),
      UNIQUE(schedule,occurrence,platform)) STRICT;
    CREATE INDEX IF NOT EXISTS monitor_run_status ON monitor_runs(status,created);
    CREATE UNIQUE INDEX IF NOT EXISTS monitor_single_browser ON monitor_runs(status) WHERE status='running';`);
  const columns=new Set(db.prepare('PRAGMA table_info(monitor_runs)').all().map(column=>column.name));
  if(!columns.has('owner_stamp'))db.exec('ALTER TABLE monitor_runs ADD COLUMN owner_stamp TEXT');
  if(!columns.has('executor'))db.exec("ALTER TABLE monitor_runs ADD COLUMN executor TEXT NOT NULL DEFAULT 'openai' CHECK(executor IN ('openai','codex'))");
  const versions=createQuestionVersions(db);
  const sampleHistory=createSampleHistory(db,transaction);
  function schedule(id) {
    const row=db.prepare('SELECT * FROM monitor_schedules WHERE id=?').get(id);
    if (!row) throw new RequestError(404,'找不到该定时任务。');
    return scheduleView(row);
  }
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
        for(const {platform,rule} of db.prepare('SELECT platform,rule FROM monitor_rules').all()) {
          if(!monitorPlatforms.has(platform))continue;
          const {questions,...parameters}=JSON.parse(rule);
          if(!Array.isArray(questions))continue;
          if(!sameQuestions(questions,seed))saveList.run(platform,JSON.stringify(questions));
          db.prepare('UPDATE monitor_rules SET rule=? WHERE platform=?').run(JSON.stringify(parameters),platform);
        }
      }
      const bank=questionBank({questions:seed});
      if(!versions.latest('shared'))recordBank('shared',bank,now);
      for(const id of monitorPlatforms.keys())if(!versions.latest(id))recordBank(id,bank,now);
      for(const row of db.prepare('SELECT * FROM monitor_schedules').all()){
        const task=scheduleView(row);
        if(task.executor==='codex'&&!versions.latest('schedule:'+task.id)){
          versions.record('schedule:'+task.id,task.questions,{mode:'schedule',event:'baseline',at:now});
        }
      }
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
  function ruleFor(platform,defaults,bank=questionBank(defaults)) {
    requireMonitorPlatform(platform);
    const row=db.prepare('SELECT rule FROM monitor_rules WHERE platform=?').get(platform);
    return {...defaults,...(row && JSON.parse(row.rule)),questions:bank.overrides[platform]??bank.shared};
  }
  function enqueue(platforms, defaults, now, scheduleId=null, occurrence=null) {
    return platforms.map(platform=>{
      if (!scheduleId) {
        const active=db.prepare("SELECT id FROM monitor_runs WHERE platform=? AND executor='openai' AND source!='resident' AND status IN ('running','queued') ORDER BY created LIMIT 1").get(platform);
        if (active) return get(active.id);
      }
      const rule=ruleFor(platform,defaults),id=randomUUID();
      db.prepare(`INSERT INTO monitor_runs(id,platform,status,source,schedule,occurrence,created,rule,total)
        VALUES(?,?,'queued',?,?,?,?,?,?)`).run(id,platform,scheduleId?'schedule':'manual',scheduleId,occurrence,now,JSON.stringify(rule),rule.repeat*rule.questions.length);
      versions.attachRun(id,platform,rule.questions);
      return get(id);
    });
  }
  function enqueueCodex(platforms, scope, defaults, now, {source,scheduleId,occurrence}) {
    const previous=db.prepare("SELECT rule FROM monitor_runs WHERE executor='codex' AND schedule=? AND occurrence=? LIMIT 1").get(scheduleId,occurrence);
    if(previous){
      const rule=JSON.parse(previous.rule);
      if(rule.repeat!==scope.repeat||!sameQuestions(rule.questions,scope.questions))throw bad('同一 Codex 监测任务的问题和轮数已经固定。');
    }
    const before=db.prepare("SELECT id FROM monitor_runs WHERE executor='codex' AND schedule=? AND occurrence=? AND platform=?");
    const insert=db.prepare(`INSERT INTO monitor_runs(id,platform,status,source,schedule,occurrence,created,rule,total,executor)
      VALUES(?,?,'queued',?,?,?,?,?,?,'codex')`);
    return platforms.map(platform=>{
      const existing=before.get(scheduleId,occurrence,platform);
      if(existing)return get(existing.id);
      const saved=ruleFor(platform,defaults);
      const rule=normalizedRule({...saved,questions:scope.questions,repeat:scope.repeat,target:defaults.target,
        aliases:defaults.aliases,entityType:defaults.entityType,minMinutes:Math.max(5,saved.minMinutes),maxMinutes:Math.max(5,saved.maxMinutes)});
      const id=randomUUID();
      insert.run(id,platform,source,scheduleId,occurrence,now,JSON.stringify(rule),rule.repeat*rule.questions.length);
      if(source==='schedule')versions.attachRun(id,'schedule:'+scheduleId,rule.questions);
      return get(id);
    });
  }
  return {
    initializeQuestions, questionBank, ruleFor, get,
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
    setRule(platform,input,defaults,now=Date.now()) {
      return transaction(()=>{
        const bank=questionBank(defaults),current=ruleFor(platform,defaults,bank);
        const rule=normalizedRule({...current,...input});
        const {questions,...parameters}=rule;
        // Older clients submit every field even when they change only a collection parameter.
        if(!sameQuestions(questions,current.questions)) {
          if(sameQuestions(questions,bank.shared))removeList.run(platform);
          else saveList.run(platform,JSON.stringify(questions));
          recordBank(platform,questionBank(defaults),now);
        }
        db.prepare('INSERT INTO monitor_rules VALUES(?,?) ON CONFLICT(platform) DO UPDATE SET rule=excluded.rule').run(platform,JSON.stringify(parameters));
        return rule;
      });
    },
    runs() { return db.prepare(runQuery+" ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END,created DESC,rowid DESC LIMIT 150").all().map(view); },
    schedules() { return db.prepare('SELECT * FROM monitor_schedules ORDER BY enabled DESC,due IS NULL,due,rowid').all().map(scheduleView); },
    saveSchedule(fields,id,now) {
      return transaction(()=>{
        const previous=id?schedule(id):{};
        if(Object.hasOwn(fields,'previousQuestions')&&(!Array.isArray(previous.questions)||
            !sameQuestions(strings(fields.previousQuestions,'原题单'),previous.questions)))throw new RequestError(409,'复测排期题单已在其他页面更新。');
        const input={...previous,...fields};
        const platforms=platformsFor(input.platforms);
        const name=typeof input.name==='string'?input.name.trim():'';
        if (!name || name.length>120) throw bad('请填写定时任务名称，最多 120 个字。');
        if (input.enabled!==undefined && typeof input.enabled!=='boolean') throw bad('启用状态无效。');
        const enabled=input.enabled!==false;
        const spec={name,platforms,frequency:input.frequency,date:input.date||'',time:input.time,weekday:input.weekday??1};
        if(input.executor==='codex'){
          if(!['once','weekly'].includes(input.frequency))throw bad('Codex 监测支持单次或每周定时。');
          Object.assign(spec,codexScope(input));
        }
        const due=nextAt(spec,now);
        if (enabled && spec.frequency==='once' && due<=now) throw bad('单次定时请选择将来的北京时间。');
        const key=id||randomUUID();
        db.prepare('INSERT INTO monitor_schedules VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET config=excluded.config,enabled=excluded.enabled,due=excluded.due')
          .run(key,JSON.stringify(spec),Number(enabled),enabled?due:null);
        if(spec.executor==='codex') {
          const reason=fields.questionChangeReason??'';
          if(typeof reason!=='string'||reason.length>2000)throw bad('题单调整原因最多 2000 字。');
          versions.record('schedule:'+key,spec.questions,{mode:'schedule',event:'edit',at:now,rewrites:fields.rewrites,reason});
        }
        return schedule(key);
      });
    },
    deleteSchedule(id) {schedule(id);db.prepare('DELETE FROM monitor_schedules WHERE id=?').run(id);},
    start(input,defaults,now) {return transaction(()=>enqueue(platformsFor(input?.platforms),defaults,now));},
    startCodex(input,defaults,now) {
      const {key}=input;
      if(typeof key!=='string'||!/^[\w.:-]{1,100}$/.test(key))throw bad('请提供本次 Codex 监测的唯一任务编号。');
      return transaction(()=>{
        return enqueueCodex(platformsFor(input.platforms),codexScope(input),defaults,now,
          {source:'manual',scheduleId:'codex:'+key,occurrence:0});
      });
    },
    due(defaults,now) {
      transaction(()=>{
        for (const row of db.prepare('SELECT * FROM monitor_schedules WHERE enabled=1 AND due<=? ORDER BY due').all(now)) {
          const task=scheduleView(row);
          if(task.executor==='codex'){
            enqueueCodex(task.platforms,task,defaults,now,{source:'schedule',scheduleId:task.id,occurrence:task.nextAt});
          }else enqueue(task.platforms,defaults,now,task.id,task.nextAt);
          const recurring=task.frequency!=='once';
          db.prepare('UPDATE monitor_schedules SET due=?,enabled=? WHERE id=?').run(recurring?nextAt(task,now):null,Number(recurring),task.id);
        }
      });
    },
    claim(now) {
      return transaction(()=>{
        const active=db.prepare("SELECT id,owner,owner_stamp FROM monitor_runs WHERE status='running'").get();
        if (active) {
          if(active.owner_stamp&&processIdentity(active.owner)===active.owner_stamp)return null;
          db.prepare("UPDATE monitor_runs SET status='queued',phase='',owner=NULL WHERE id=?").run(active.id);
        }
        const row=db.prepare(`SELECT id,rule FROM monitor_runs r WHERE status='queued' AND NOT EXISTS (
          SELECT 1 FROM resident_child_controls c WHERE c.agent_id='monitor-'||r.platform AND c.paused=1
        ) ORDER BY created,r.rowid LIMIT 1`).get();
        if(!row)return null;
        db.prepare("UPDATE monitor_runs SET status='running',phase='准备采集',started=?,finished=NULL,error='',owner=?,owner_stamp=? WHERE id=?").run(now,process.pid,ownerStamp,row.id);
        return {...get(row.id),rule:JSON.parse(row.rule)};
      });
    },
    progress(id,phase,done) {
      db.prepare("UPDATE monitor_runs SET phase=?,done=COALESCE(?,done) WHERE id=? AND status='running'").run(phase,done??null,id);
    },
    finish(id,now,outcome) {
      return transaction(()=>{
        const updated=db.prepare("UPDATE monitor_runs SET status=?,phase='',done=COALESCE(?,done),error=?,metrics=?,finished=?,owner=NULL WHERE id=? AND status='running' RETURNING platform")
          .get(outcome.error?'failed':'done',outcome.metrics?.totalSamples??null,outcome.error||'',outcome.metrics?JSON.stringify(outcome.metrics):null,now,id);
        if(updated && !outcome.error && outcome.metrics)sampleHistory.save(id,updated.platform,outcome.metrics);
        return Boolean(updated);
      });
    },
    release(id) { db.prepare("UPDATE monitor_runs SET status='queued',phase='',owner=NULL WHERE id=? AND status='running' AND owner=?").run(id,process.pid); },
    interrupt(platform,reason,now) {
      requireMonitorPlatform(platform);
      return db.prepare("UPDATE monitor_runs SET status='cancelled',phase='',error=?,finished=?,owner=NULL,owner_stamp=NULL WHERE platform=? AND status='running' RETURNING id")
        .all(reason,now,platform).map(row=>row.id);
    },
    retry(id) {
      if (!db.prepare("UPDATE monitor_runs SET status='queued',phase='',error='',finished=NULL,attempt=attempt+1 WHERE id=? AND status='failed'").run(id).changes) {
        get(id);throw new RequestError(409,'只有失败的采集可以重试。');
      }
      return get(id);
    },
    sampleDays(start,end) { return versions.includeLineage(sampleHistory.between(start,end)); },
    roundSamples(scheduleId,occurrence) { return versions.includeLineage(sampleHistory.round(scheduleId,occurrence)); },
    sampleWeeks() { return sampleHistory.weeks(); },
  };
}
