import { randomUUID } from 'node:crypto';
import { RequestError } from '../request-error.mjs';

const decode = row => row && {...row, entries:JSON.parse(row.entries), changes:JSON.parse(row.changes)};
const same = (left,right) => JSON.stringify(left)===JSON.stringify(right);

export function createQuestionVersions(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS monitor_question_versions(
    id INTEGER PRIMARY KEY, scope TEXT NOT NULL, mode TEXT NOT NULL, event TEXT NOT NULL,
    at INTEGER NOT NULL, entries TEXT NOT NULL, changes TEXT NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS monitor_versions_scope ON monitor_question_versions(scope,id);
    CREATE TABLE IF NOT EXISTS monitor_run_question_versions(
      run_id TEXT PRIMARY KEY REFERENCES monitor_runs(id), version INTEGER NOT NULL REFERENCES monitor_question_versions(id)) STRICT;`);
  const byScope=db.prepare('SELECT * FROM monitor_question_versions WHERE scope=? ORDER BY id DESC LIMIT 1');
  const nextId=db.prepare('SELECT coalesce(max(id),0)+1 AS id FROM monitor_question_versions');
  const insert=db.prepare('INSERT INTO monitor_question_versions(id,scope,mode,event,at,entries,changes) VALUES(?,?,?,?,?,?,?)');
  const latest=scope=>decode(byScope.get(scope));
  function record(scope,questions,{mode,event,at,rewrites=[],inherited,reason=''}) {
    const previous=latest(scope);
    const prior=previous?.entries||[];
    const priorTexts=prior.map(entry=>entry.question);
    if(previous?.mode===mode && same(priorTexts,questions) && (!inherited||same(prior,inherited)))return previous;
    const removed=priorTexts.filter(q=>!questions.includes(q));
    const added=questions.filter(q=>!priorTexts.includes(q));
    if(!Array.isArray(rewrites)||rewrites.length>100||rewrites.some(r=>!removed.includes(r?.from)||!added.includes(r?.to))||
        new Set(rewrites.map(r=>r.from)).size!==rewrites.length||new Set(rewrites.map(r=>r.to)).size!==rewrites.length) {
      throw new RequestError(400,'每个改写关系须对应一道移除的原题和一道新增的问题，且一一对应。');
    }
    // All versions in one edit are recorded inside its write transaction. IDs order edits even within one millisecond.
    const {id}=nextId.get();
    const byText=new Map(prior.map(e=>[e.question,e]));
    const byNew=new Map(rewrites.map(r=>[r.to,r.from]));
    const entries=inherited??questions.map(question=>{
      if(byText.has(question))return byText.get(question);
      const old=byText.get(byNew.get(question));
      return old?{id:old.id,question,ancestors:[...new Set([...(old.ancestors||[]),old.question])]}:{id:randomUUID(),question,...(previous&&{addedAt:at,addedVersion:id})};
    });
    // When following a shared update, its saved lineage can establish the same change for followers.
    const resolved=[...byNew].map(([to,from])=>({from,to}));
    if(inherited)for(const to of added){
      const entry=entries.find(e=>e.question===to);
      const old=prior.find(e=>e.id===entry.id && removed.includes(e.question) && entry.ancestors?.includes(e.question));
      if(old)resolved.push({from:old.question,to});
    }
    const unchanged=questions.filter(q=>byText.has(q));
    const changes=previous?{added:added.filter(q=>!resolved.some(r=>r.to===q)),removed:removed.filter(q=>!resolved.some(r=>r.from===q)),
      rewrites:resolved,orderChanged:!same(unchanged,priorTexts.filter(q=>questions.includes(q))),...(reason&&{reason})}:{};
    insert.run(id,scope,mode,previous?event:'baseline',at,JSON.stringify(entries),JSON.stringify(changes));
    return {id,scope,mode,event:previous?event:'baseline',at,entries,changes};
  }
  const stamp=db.prepare('INSERT INTO monitor_run_question_versions(run_id,version) VALUES(?,?)');
  const byRun=db.prepare(`SELECT v.id,v.scope,v.at,v.entries FROM monitor_question_versions v JOIN monitor_run_question_versions r
    ON r.version=v.id WHERE r.run_id=?`);
  function attachRun(runId,scope,questions) {
    const version=latest(scope);
    if(version&&same(version.entries.map(e=>e.question),questions))stamp.run(runId,version.id);
  }
  function includeLineage(days) {
    const runs=new Map();
    return days.map(day=>{
      if(!runs.has(day.runId)){
        const row=byRun.get(day.runId);
        runs.set(day.runId,row?{id:row.id,scope:row.scope,at:row.at,entries:JSON.parse(row.entries)}:null);
      }
      const version=runs.get(day.runId);
      return version?{...day,questionVersion:version}:day;
    });
  }
  function history(scope,before) {
    const cursor=before==null?Number.MAX_SAFE_INTEGER:Number(before);
    if(!Number.isSafeInteger(cursor)||cursor<1)throw new RequestError(400,'题单历史游标无效。');
    const rows=db.prepare('SELECT * FROM monitor_question_versions WHERE scope=? AND id<? ORDER BY id DESC LIMIT 11').all(scope,cursor);
    const versions=rows.slice(0,10).map(row=>{
      const {entries,...info}=decode(row);
      return {...info,questions:entries.map(e=>e.question)};
    });
    return {versions,nextBefore:rows.length>10?versions.at(-1).id:null};
  }
  return {record,latest,history,attachRun,includeLineage};
}
