import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RequestError } from './request-error.mjs';
import { readPrivateJson, writePrivateJson } from './model-settings.mjs';
import { runWorkbenchTool } from './run-workbench-tool.mjs';
import { failureNote } from './activity-log.mjs';

const categories = new Set(['inquiry','service','partner','notice','other']);
const states = new Set(['pending','done','info']);
const interval = 15 * 60 * 1000;
const pageSize = 25;
const scopeOf = c => JSON.stringify([c.address, c.rule.toLowerCase()]);
const briefFields = 'id,uid,subject,sender,received,category,summary,state';

async function runMailJob(job, {dir,signal}) {
  const folder = await mkdtemp(join(dir,'job-'));
  const unit = randomUUID(), jobPath = join(folder,'request.json');
  try {
    writePrivateJson(jobPath,{...job,unit});
    await runWorkbenchTool({agent:'official-mail',tool:'mail_manage',prefix:'WORKBENCH_MAIL',label:'邮件',jobPath,unit,signal});
    const result = readPrivateJson(join(folder,'result.json'),null);
    if (!result || result.error) throw new RequestError(502,result?.error || '邮件 Agent 未返回结果。');
    return result;
  } finally {
    await rm(folder,{recursive:true,force:true});
  }
}

function prepareDb(dir) {
  const file=join(dir,'inbox.sqlite');
  const db=new DatabaseSync(file);
  chmodSync(file,0o600);
  db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS mailbox_state (
      scope TEXT PRIMARY KEY, validity TEXT NOT NULL DEFAULT '', newest INTEGER NOT NULL DEFAULT 0,
      oldest INTEGER NOT NULL DEFAULT 0, hasOlder INTEGER NOT NULL DEFAULT 0, checked INTEGER NOT NULL DEFAULT 0,
      attempted INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS letters (
      id INTEGER PRIMARY KEY, scope TEXT NOT NULL, validity TEXT NOT NULL, uid INTEGER NOT NULL,
      sender TEXT NOT NULL, subject TEXT NOT NULL, received INTEGER NOT NULL, body TEXT NOT NULL, clipped INTEGER NOT NULL,
      category TEXT NOT NULL, summary TEXT NOT NULL, action TEXT NOT NULL, state TEXT NOT NULL, draft TEXT NOT NULL DEFAULT '',
      UNIQUE(scope,validity,uid));
    CREATE INDEX IF NOT EXISTS letters_inbox ON letters(scope,validity,uid DESC);`);
  if (!db.prepare("PRAGMA table_info(letters)").all().some(column=>column.name==='reply_address'))
    db.exec("ALTER TABLE letters ADD COLUMN reply_address TEXT");
  return db;
}

export function createMailService({dir,modelSettings,execute=runMailJob,now=Date.now,logs,isPaused=()=>false}) {
  const settingsFile=join(dir,'account.json');
  const controller=new AbortController(), drafting=new Map(), workers=new Set();
  let db, timer, sync, revision=0, closed=false, started=false;
  function config({ background = false } = {}) {
    try {
      const saved = readPrivateJson(settingsFile, null);
      if (saved !== null) {
        if (typeof saved.address !== 'string' || !saved.address || typeof saved.secret !== 'string' || !saved.secret)
          throw new Error('Invalid mailbox account');
        checkSorting(saved.rule, saved.automatic);
      }
      return saved;
    } catch {
      updateMailTimer(false);
      if (background) return null;
      throw new RequestError(503, '无法读取邮箱配置。请检查邮件目录中 account.json 的内容和读取权限，修复后刷新邮箱页面。');
    }
  }
  function log(action,result,detail='',trace='',ref='') {
    if(!closed)logs?.append({at:now(),module:'mail',source:'agent',action,result,detail,trace,ref});
  }
  function database() {
    if (!db) {mkdirSync(dir,{recursive:true,mode:0o700});db=prepareDb(dir);}
    return db;
  }
  function invoke(job) {
    mkdirSync(dir,{recursive:true,mode:0o700});
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(180000)]);
    const work=Promise.resolve().then(()=>{signal.throwIfAborted();return execute({...job,settings:modelSettings},{dir,signal});});
    workers.add(work);
    return work.finally(()=>workers.delete(work));
  }
  function account() {
    const c=config();
    if (!c?.address) throw new RequestError(409,'请先连接官网收件邮箱。');
    return c;
  }
  function position(scope) {
    const db=database();
    db.prepare('INSERT OR IGNORE INTO mailbox_state(scope) VALUES(?)').run(scope);
    return db.prepare('SELECT * FROM mailbox_state WHERE scope=?').get(scope);
  }
  function current(scope,version) {
    if (closed || version!==revision) return false;
    const c=config({background:true});
    return Boolean(c?.address && scopeOf(c)===scope);
  }
  function persist(scope,result) {
    const db=database();
    const insert=db.prepare(`INSERT INTO letters(scope,validity,uid,sender,subject,received,body,clipped,category,summary,action,state,reply_address)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(scope,validity,uid) DO NOTHING`);
    db.exec('BEGIN IMMEDIATE');
    try {
      let added=0;
      for (const m of result.letters) added+=Number(insert.run(scope,result.validity,m.uid,m.sender,m.subject,m.received,m.body,
        Number(m.clipped),m.category,m.summary,m.action,m.category==='notice'?'info':'pending',m.replyAddress??null).changes);
      db.prepare('UPDATE mailbox_state SET validity=?,newest=?,oldest=?,hasOlder=?,checked=?,error=? WHERE scope=?')
        .run(result.validity,result.newest,result.oldest,Number(result.hasOlder),now(),'',scope);
      db.exec('COMMIT');
      return added;
    } catch (error) {db.exec('ROLLBACK');throw error;}
  }
  function collect(older=false,trace='',trigger='手动收取') {
    const c=account(), scope=scopeOf(c), version=revision;
    if (sync?.scope===scope && sync.version===version) {
      if (sync.older!==older) return Promise.resolve({status:'pending',detail:'正在执行另一项收取任务。'});
      return sync.work;
    }
    if (isPaused()) throw new RequestError(409,'官网邮件 Agent 已暂停收取新任务。');
    const active={scope,version,ref:randomUUID(),trace,older};
    const reason=older?'收取更早邮件':trigger;
    sync=active;
    async function work() {
      let op=older?'older':'sync';
      let added=0;
      let previousError;
      try {
        let more;
        do {
          const pos=position(scope);
          previousError??=pos.error;
          database().prepare("UPDATE mailbox_state SET attempted=?,error='' WHERE scope=?").run(now(),scope);
          const result=await invoke({op,address:c.address,secret:c.secret,rule:c.rule,validity:pos.validity,
            newest:pos.newest,oldest:pos.oldest});
          if (!current(scope,version))return {status:'blocked',detail:'邮箱配置已变化，收取任务已停止。'};
          added+=persist(scope,result);
          more=op==='sync' && result.hasNewer && result.newest>pos.newest;
          op='sync';
        } while (more && !isPaused());
        if(added)log('完成官网邮件整理','success',reason+' · 新增 '+added+' 封',trace,active.ref);
        if(more)return {status:'pending',detail:'已整理本批邮件，恢复接单后继续收取。'};
        return {status:'done',detail:'官网邮箱同步完成，本次新增 '+added+' 封。',ref:active.ref};
      } catch(error) {
        if(current(scope,version)){
          const note=failureNote(error);
          if(reason!=='定时收取'||!previousError||failureNote(previousError)!==note)
            log('官网邮件整理失败','failed',(added?'已新增 '+added+' 封 · ':'')+note,trace,active.ref);
          database().prepare('UPDATE mailbox_state SET error=? WHERE scope=?').run(error.message || '收取邮件失败，请重试。',scope);
        }
        return {status:'pending',detail:'官网邮箱同步未完成。'+failureNote(error)};
      } finally { if (sync===active) sync=undefined; }
    }
    active.work=work();
    return active.work;
  }
  async function tick() {
    try {
      const c=config({background:true});
      updateMailTimer(c?.automatic);
      if (!closed && c?.automatic && !sync && !isPaused() && now()-position(scopeOf(c)).attempted>=interval)
        await collect(false,'','定时收取');
    } catch (error) {
      updateMailTimer(false);
      console.error('官网邮箱自动收取已暂停。', failureNote(error));
    }
  }
  function updateMailTimer(automatic) {
    if (!started || !automatic || closed) {
      clearInterval(timer);
      timer=undefined;
    } else if (!timer) {
      timer=setInterval(tick,60000);
      timer.unref();
    }
  }
  async function connect(input,trace='') {
    const previous=config(), address=typeof input?.address==='string'?input.address.trim().toLowerCase():'';
    if (address.length>254 || !/^[^\s@\x00-\x1f]+@[^\s@\x00-\x1f]+\.[^\s@\x00-\x1f]+$/.test(address))
      throw new RequestError(400,'请填写完整的收件邮箱地址。');
    if (typeof input.secret!=='string' || input.secret.length>512 || /[\x00\r\n]/.test(input.secret))
      throw new RequestError(400,'请填写有效的客户端安全密码。');
    const same=previous?.address===address;
    const secret=input.secret || (same?previous.secret:'');
    if (!secret) throw new RequestError(400,'请填写该邮箱的三方客户端安全密码。');
    const rule=input.rule==null?'':input.rule;
    checkSorting(rule,input.automatic);
    const version=revision;
    if (!same || input.secret) {
      const result=await invoke({op:'verify',address,secret});
      if(!result.verified)throw new RequestError(400,'邮箱尚未通过阿里邮箱验证。');
    }
    if (version!==revision || closed) throw new RequestError(409,'邮箱设置已变化，请刷新页面。');
    writePrivateJson(settingsFile,{address,secret,rule:rule.trim(),automatic:input.automatic});
    revision++;
    updateMailTimer(input.automatic);
    if (!isPaused()) collect(false,trace,'连接设置已保存');
  }
  function checkSorting(rule,automatic) {
    if (typeof rule!=='string' || rule.length>160 || /[\x00\r\n]/.test(rule) || typeof automatic!=='boolean')
      throw new RequestError(400,'邮箱设置格式无效。');
  }
  function disconnect() {
    revision++;
    updateMailTimer(false);
    if (config()?.address) writePrivateJson(settingsFile,null);
    sync=undefined;
  }
  function getLetter(id) {
    const scope=scopeOf(account()), validity=position(scope).validity;
    const letter=database().prepare(`SELECT `+briefFields+`,body,clipped,action,draft FROM letters WHERE scope=? AND validity=? AND id=?`)
      .get(scope,validity,id);
    if (!letter) throw new RequestError(404,'当前邮箱中没有这封邮件。');
    return letter;
  }
  function list(params=new URLSearchParams()) {
    const c=config(), modelReady=Boolean(readPrivateJson(modelSettings,null)?.apiKey);
    updateMailTimer(c?.automatic);
    if (!c?.address) return {connected:false,modelReady};
    const scope=scopeOf(c), state=position(scope), db=database(), args=[scope,state.validity];
    let where=' WHERE scope=? AND validity=?';
    const status=params.get('state'), kind=params.get('category'), q=(params.get('q')||'').trim().slice(0,250);
    if (status && states.has(status)) {where+=' AND state=?';args.push(status);}
    if (kind && categories.has(kind)) {where+=' AND category=?';args.push(kind);}
    if (q) {where+=" AND instr(lower(subject || ' ' || sender || ' ' || body),lower(?))>0";args.push(q);}
    const {total}=db.prepare('SELECT count(*) AS total FROM letters'+where).get(...args);
    const page=Math.min(Math.max(1,Number.parseInt(params.get('page'),10)||1),Math.max(1,Math.ceil(total/pageSize)));
    const letters=db.prepare('SELECT '+briefFields+' FROM letters'+where+' ORDER BY uid DESC LIMIT ? OFFSET ?').all(...args,pageSize,(page-1)*pageSize);
    const counts=db.prepare("SELECT count(*) AS allCount,count(CASE WHEN state='pending' THEN 1 END) AS pending FROM letters WHERE scope=? AND validity=?")
      .get(scope,state.validity);
    return {connected:true,address:c.address,rule:c.rule,automatic:c.automatic,modelReady,
      busy:sync?.scope===scope && sync.version===revision,lastSync:state.checked,error:state.error,hasOlder:Boolean(state.hasOlder),
      counts,page,pageSize,total,letters};
  }
  function edit(id,input) {
    getLetter(id);
    if (input && Object.hasOwn(input,'state') && states.has(input.state))
      database().prepare('UPDATE letters SET state=? WHERE id=?').run(input.state,id);
    else if (typeof input?.draft==='string' && input.draft.length<=12000)
      database().prepare('UPDATE letters SET draft=? WHERE id=?').run(input.draft,id);
    else throw new RequestError(400,'请选择跟进状态，或填写 12000 字以内的回复草稿。');
    return getLetter(id);
  }
  function draft(id,trace='') {
    const letter=getLetter(id);
    if (letter.draft) return letter;
    if (!readPrivateJson(modelSettings,null)?.apiKey) throw new RequestError(409,'请先在「平台与 Skill → 通用 API 设置」填写 API Key。');
    if (drafting.has(id)) return drafting.get(id);
    if (isPaused()) throw new RequestError(409,'官网邮件 Agent 已暂停拟稿。');
    const version=revision, scope=scopeOf(account());
    const task=invoke({op:'draft',settings:modelSettings,letter:{subject:letter.subject,body:letter.body || letter.summary}})
      .then(result=>{
        if (!current(scope,version)) throw new RequestError(409,'邮箱已切换，请刷新页面。');
        if (typeof result.draft!=='string'||!result.draft.trim())throw new RequestError(502,'邮件 Agent 未返回回复草稿。');
        database().prepare("UPDATE letters SET draft=? WHERE id=? AND draft=''").run(result.draft,id);
        const saved=getLetter(id);
        log('邮件回复草稿已就绪','success','草稿保存在本机',trace,id);
        return saved;
      }).catch(error=>{log('邮件拟稿未完成','failed',failureNote(error),trace,id);throw error;}).finally(()=>drafting.delete(id));
    drafting.set(id,task);
    return task;
  }
  return {list,connect,disconnect,collect,getLetter,edit,draft,
    start() {
      started=true;
      tick();
    },
    async close() {
      closed=true;clearInterval(timer);controller.abort();
      await Promise.allSettled([...workers,sync?.work,...drafting.values()]);db?.close();
    }};
}
