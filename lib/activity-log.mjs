import { randomUUID } from 'node:crypto';
import { RequestError } from './request-error.mjs';
import { builtInChannels, logModules, logResults, logSources, safeRef, uuidPattern } from '../public/log-schema.mjs';

const bad=message=>new RequestError(400,message);
const pageSize=40;
const epoch=value=>typeof value==='number'?value:Date.parse(value);
const workbenchOutcomes=new Set([
  '新建稿件','保存稿件','删除稿件','导入 Word 稿件','恢复 Word 原稿表格','创建发布任务','修改发布任务','删除发布任务','登记手动发布任务','登记手动发布结果',
  '保存发布排期','保存百家号排期','保存头条号排期','撤回发布委托',
  '登记平台账号','添加平台','移除平台','恢复平台','保存账号绑定','解除账号绑定','Chrome 核验并绑定账号',
  '调整月目标','登记工作量','更新报告状态','新增工作量记录','修改工作量记录','删除工作量记录','导出工作量 Excel',
  '新增创作定时任务','修改创作数量','调整默认创作数量','暂停创作定时任务','继续创作定时任务','移除创作定时任务','保存模型设置',
  '调整数据监测规则','保存监测题库','生成 GEO 统计周报','生成五平台完整周报','新增采集定时任务','修改采集定时任务','删除采集定时任务','停止主 Agent 复测',
  '保存邮箱连接设置','断开官网邮箱','更新邮件跟进状态','保存邮件回复草稿',
  '启用 GEO 主 Agent','暂停 GEO 主 Agent','保存负责人邮箱','答复主 Agent 请示','修复创作员 Word 修订',
]);
const agentOutcomes=new Set([
  '发布已提交','本机记录到发布结果','更新本地发布状态','完成发布排期','排期有篇次缺少提交结果','发布排期未完成','存入平台草稿箱',
  '完成数据采集','数据采集未完成',
  '完成创作任务','创作任务未完成','完成官网邮件整理','官网邮件整理失败','邮件回复草稿已就绪','邮件拟稿未完成',
  '主 Agent 作出决定','主 Agent 决策未完成','主 Agent 行动完成','主 Agent 行动受阻','主 Agent 完成周报',
  '主 Agent 完成 GEO 研读',
]);
const delegationActions=new Set(['委托 Agent 发布','继续发布排期','保存排期并委托 Agent 发布','委托立即创作','重试创作任务',
  '开始数据采集','重试数据采集','请求收取邮件','收取更早的邮件','委托 Agent 拟回复','测试模型网关']);
export function isTaskResult({source,action,result,detail=''}){
  if(!Object.hasOwn(logResults,result))return false;
  if(source==='agent'){
    if(action==='完成官网邮件整理'&&/新增 0 封/.test(detail))return false;
    return agentOutcomes.has(action);
  }
  if(source!=='service')return false;
  if(action==='导入 Word 稿件'&&detail.includes('稿件已存在'))return false;
  if(action==='创建发布任务'&&detail.includes('新增 0 条'))return false;
  return workbenchOutcomes.has(action)||(result!=='success'&&delegationActions.has(action));
}

export function eventWriter(db,now=Date.now) {
  const insert=db.prepare('INSERT INTO activity_events(event_key,at,source,module,action,result,detail,trace,ref,historical) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(event_key) DO NOTHING');
  return function write({key=randomUUID(),at=now(),source,module,action,result,detail='',trace='',ref='',historical=false}) {
    if(!Number.isSafeInteger(at)||!isTaskResult({source,action,result,detail}))return;
    insert.run(key,at,source,module,action,result,String(detail).slice(0,480),uuidPattern.test(trace)?trace:'',safeRef(ref),Number(historical));
  };
}

export function failureNote(error,status) {
  const message=String(error?.message??error??'');
  for(const [pattern,label] of [
    [/API Key|密钥|模型访问|模型请求|网关|代理|额度/,'请检查模型、密钥或网关设置。'],
    [/邮箱验证|IMAP 权限|客户端安全密码/,'请检查邮箱账号及 IMAP 权限。'],
    [/阿里邮箱|收件箱/,'收信服务未完成本次请求。'],
    [/Chrome|浏览器|账号|登录|绑定/,'请检查浏览器连接及平台账号状态。'],
    [/排期|委托|回执/,'请查看该批次的执行状态。'],
    [/图片|封面|素材|稿件/,'请查看任务中的稿件或素材。'],
    [/OpenCode|启动.*Agent/,'本机 Agent 没有完成任务。'],
    [/超时|中断|断开|连接/,'连接中断或超时，可稍后重试。'],
  ]) if(pattern.test(message))return label;
  return ({400:'提交的数据未通过校验。',403:'请求未获授权。',404:'记录不存在。',409:'当前状态与操作不匹配。',413:'提交的数据超过大小限制。'})[status] || '请在对应模块查看处理结果。';
}

export function createActivityLog(db,transaction,now=Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS activity_events(
    id INTEGER PRIMARY KEY, event_key TEXT NOT NULL UNIQUE, at INTEGER NOT NULL,
    source TEXT NOT NULL,module TEXT NOT NULL,action TEXT NOT NULL,result TEXT NOT NULL,
    detail TEXT NOT NULL,trace TEXT NOT NULL,ref TEXT NOT NULL,historical INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX IF NOT EXISTS activity_time ON activity_events(at DESC,id DESC);
  CREATE INDEX IF NOT EXISTS activity_source_time ON activity_events(source,at DESC,id DESC);
  CREATE INDEX IF NOT EXISTS activity_module_time ON activity_events(module,at DESC,id DESC);
  CREATE INDEX IF NOT EXISTS activity_ref ON activity_events(ref) WHERE ref<>'';
  CREATE INDEX IF NOT EXISTS activity_trace ON activity_events(trace) WHERE trace<>'';
  CREATE TABLE IF NOT EXISTS activity_install(version INTEGER PRIMARY KEY,at INTEGER NOT NULL) STRICT;`);
  const append=eventWriter(db,now);
  // Backfill only events with an original timestamp. Workload reporting dates and scheduled publication times are not execution times.
  if(!db.prepare('SELECT 1 FROM activity_install WHERE version=1').get())transaction(()=>{
    if(db.prepare('SELECT 1 FROM activity_install WHERE version=1').get())return;
    const sources=[
      ['queue','登记手动发布任务',"SELECT id,created_at AS stamp FROM manual_jobs"],
      ['queue','保存百家号排期',"SELECT id,created_at AS stamp FROM baijiahao_batches"],
      ['queue','保存头条号排期',"SELECT id,created_at AS stamp FROM toutiao_batches"],
      ['platforms','登记平台账号',"SELECT platform_id AS id,bound_at AS stamp FROM account_bindings"],
    ];
    for(const [module,action,sql] of sources)for(const r of db.prepare(sql).iterate()) {
      append({key:'existing:'+action+':'+r.id,at:epoch(r.stamp),source:'service',module,action,result:'success',
        detail:Object.hasOwn(builtInChannels,r.id)?builtInChannels[r.id]:'',ref:r.id,historical:true});
    }
    db.prepare('INSERT INTO activity_install VALUES(1,?)').run(now());
  });
  const since=db.prepare('SELECT at FROM activity_install WHERE version=1').get().at;
  if(!db.prepare('SELECT 1 FROM activity_install WHERE version=2').get())transaction(()=>{
    if(db.prepare('SELECT 1 FROM activity_install WHERE version=2').get())return;
    const read=db.prepare('SELECT id,source,action,result,detail FROM activity_events WHERE id>? ORDER BY id LIMIT 500');
    const remove=db.prepare('DELETE FROM activity_events WHERE id=?');
    let after=0;
    for(let rows=read.all(after);rows.length;rows=read.all(after)){
      for(const row of rows)if(!isTaskResult(row))remove.run(row.id);
      after=rows.at(-1).id;
    }
    db.prepare('INSERT INTO activity_install VALUES(2,?)').run(now());
  });
  function recordReceipts(rows) {
    transaction(()=>{
      for(const r of rows) {
        const channel=Object.hasOwn(builtInChannels,r.platform)?builtInChannels[r.platform]:'', ref=r.batch;
        if(!channel || !safeRef(ref))continue;
        const position=Number(r.position);
        const base={source:'agent',module:'queue',ref,detail:channel+' · 第 '+position+' 篇'};
        const confirmed=epoch(r.confirmedAt), observed=epoch(r.observation?.observedAt);
        const observedResult=r.observation?.state;
        if(Number.isSafeInteger(observed)&&['withdrawn','failed'].includes(observedResult)){
          append({...base,key:'release:observation:'+r.task+':'+observed,at:observed,action:'更新本地发布状态',
            result:'warning',detail:base.detail+(observedResult==='withdrawn'?' · 已撤回':' · 平台处理失败'),historical:observed<since});
        }
        const acceptedObservation=Number.isSafeInteger(observed)&&['scheduled','submitted','published'].includes(observedResult);
        const accepted=['submitted','published','scheduled','manual'].includes(r.state);
        if(!accepted&&!acceptedObservation)continue;
        const platformTime=/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(r.platformAt)?r.platformAt:'';
        const at=Number.isSafeInteger(confirmed)?confirmed:acceptedObservation?observed:
          r.state!=='scheduled' && platformTime?epoch(platformTime+'+08:00'):NaN;
        if(!Number.isSafeInteger(at))continue;
        const byObservation=!Number.isSafeInteger(confirmed)&&acceptedObservation;
        const basis=byObservation?' · 按本地结果记录时间':'';
        const schedule=r.state==='scheduled'&&platformTime?' · 定时 '+platformTime.replace('T',' '):'';
        append({...base,key:'release:result:'+r.task+':'+r.state+':'+(r.platformAt||r.confirmedAt||at),
          source:r.state==='manual'?'service':'agent',at,action:r.state==='manual'?'登记手动发布结果':byObservation?'本机记录到发布结果':'发布已提交',
          result:'success',detail:base.detail+schedule+basis,historical:at<since});
      }
    });
  }
  // Keep service and Agent events for retry if the database is temporarily busy.
  const deferred=new Map();
  function drain(){
    for(const [key,event] of deferred){
      try{append(event);deferred.delete(key);}
      catch{break;}
    }
  }
  function record(event){
    if(!isTaskResult(event))return;
    const item={...event,key:event.key??randomUUID(),at:event.at??now()};
    if(deferred.size)drain();
    try{append(item);}
    catch{
      if(!deferred.size)console.error('工作台日志暂时无法写入，等待重试。');
      deferred.set(item.key,item);
    }
  }
  function list(params=new URLSearchParams()) {
    if(deferred.size)drain();
    const clauses=[],args=[];
    function test(sql,value){clauses.push(sql);args.push(value);}
    for(const [key,choices] of [['source',logSources],['module',logModules],['result',logResults]]){
      const v=params.get(key);if(!v)continue;
      const legacy={source:['ui'],module:['overview','system','logs'],result:['recorded','accepted','started','interrupted']};
      if(!Object.hasOwn(choices,v)&&!legacy[key].includes(v))throw bad('请选择有效的日志筛选项。');
      test(key+'=?',v);
    }
    const from=params.get('from'),to=params.get('to');
    for(const [date,upper] of [[from,false],[to,true]])if(date){
      const at=Date.parse(date+'T00:00:00+08:00');
      if(!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(at)||new Date(at+8*3600000).toISOString().slice(0,10)!==date)throw bad('日志日期无效。');
      test(upper?'at<?':'at>=?',upper?at+86400000:at);
    }
    if(from&&to&&from>to)throw bad('开始日期应早于或等于结束日期。');
    for(const [key,valid] of [['trace',v=>uuidPattern.test(v)],['ref',v=>Boolean(safeRef(v))]]){
      const v=params.get(key);if(v){if(!valid(v))throw bad('关联编号无效。');test(key+'=?',v);}
    }
    const q=(params.get('q')||'').trim().slice(0,160);
    if(q)test("instr(lower(action||' '||detail||' '||ref||' '||trace),lower(?))>0",q);
    const latest=db.prepare('SELECT coalesce(max(id),0) AS id FROM activity_events').get().id;
    const anchor=params.has('anchor')?Number(params.get('anchor')):latest;
    if(!Number.isSafeInteger(anchor)||anchor<0)throw bad('日志分页位置无效。');
    test('id<=?',Math.min(latest,anchor));
    const where=' WHERE '+clauses.join(' AND ');
    const total=db.prepare('SELECT count(*) AS n FROM activity_events'+where).get(...args).n;
    const pages=Math.max(1,Math.ceil(total/pageSize));
    const page=Math.min(pages,Math.max(1,parseInt(params.get('page'),10)||1));
    const rows=db.prepare('SELECT id,at,source,module,action,result,detail,trace,ref,historical FROM activity_events'+where+
      ' ORDER BY at DESC,id DESC LIMIT ? OFFSET ?').all(...args,pageSize,(page-1)*pageSize);
    return {rows,total,page,pages,anchor:Math.min(latest,anchor),since,pending:deferred.size};
  }
  const agentError=db.prepare("SELECT 1 FROM activity_events WHERE trace=? AND source='agent' AND result='failed' LIMIT 1");
  return {since,append:record,list,recordReceipts,hasAgentFailure:trace=>Boolean(agentError.get(trace))};
}
