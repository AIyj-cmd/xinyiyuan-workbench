import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { closeSync,constants,fstatSync,openSync,readSync } from 'node:fs';
import { mkdir,readFile,realpath,rename,stat,unlink,writeFile } from 'node:fs/promises';
import { delimiter,join,resolve,sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runOpenAiTool } from './agent-openai.mjs';
import { monitorPlatforms } from './monitor-store.mjs';
import { measureDataset } from './monitor/sample-metrics.mjs';
import { combineRunStatistics } from './monitor/weekly-statistics.mjs';
import { renderRunDocument } from './monitor/weekly-archive.mjs';

export { measureDataset };

const project=fileURLToPath(new URL('../',import.meta.url));
const supervisor=fileURLToPath(new URL('./monitor/command.mjs',import.meta.url));
const semanticAnalyzer=fileURLToPath(new URL('./media/skill_analyze.py',import.meta.url));
const deepseekAdapter=fileURLToPath(new URL('./monitor/deepseek-web.mjs',import.meta.url));
function command(program,args,{cwd,signal,onLine,profileCheck=false}) {
  signal.throwIfAborted();
  return new Promise((accept,reject)=>{
    const env={...process.env,PATH:join(project,'node_modules','.bin')+delimiter+process.env.PATH};
    if (profileCheck) {
      env.WORKBENCH_OPENCLI_BIN=join(project,'node_modules','.bin','opencli');
      env.PATH=join(project,'lib','monitor','profile-bin')+delimiter+env.PATH;
    }
    // Model credentials stay in the shared API gateway. Platform samplers need only the browser.
    for(const key of Object.keys(env))if(/^(OPENAI_|AZURE_OPENAI_|DEEPSEEK_API_KEY$)/.test(key))delete env[key];
    const child=spawn(process.execPath,[supervisor,program,...args],{cwd,env,stdio:['pipe','pipe','pipe']});
    const abort=()=>child.stdin.end();
    signal.addEventListener('abort',abort,{once:true});
    child.stdin.on('error',()=>{});
    let output='',tail='';
    child.stdout.setEncoding('utf8').on('data',chunk=>{output=(output+chunk).slice(-96*1024);});
    child.stderr.setEncoding('utf8').on('data',chunk=>{
      const lines=(tail+chunk).split('\n');
      tail=lines.pop().slice(-1024);
      if(onLine)for(const line of lines)onLine(line);
    });
    child.once('error',reject);
    child.once('close',code=>{
      signal.removeEventListener('abort',abort);
      if(signal.aborted)reject(signal.reason);
      else accept({code,output});
    });
  });
}
export async function boundedFile(root,path) {
  const [base,actual]=await Promise.all([realpath(root),realpath(path)]);
  if(!actual.startsWith(base+sep) || !(await stat(actual)).isFile())throw new Error('采集结果文件路径无效。');
  return actual;
}
export function pathsFor(skillRoot,platform) {
  if(!monitorPlatforms.has(platform))throw new Error('未知采集平台。');
  const root=join(skillRoot,'yao-'+platform+'-crawler'), scripts=join(root,'scripts');
  return {root,skill:join(root,'SKILL.md'),preflight:join(scripts,'preflight.mjs'),
    batch:join(scripts,platform+'_batch_crawl.mjs'),analyze:join(scripts,'analyze_'+platform+'_results.py'),
    crawler:platform==='deepseek'?deepseekAdapter:join(scripts,platform+(platform==='doubao'?'_browser_bridge_crawl.mjs':'_browser_crawl.mjs'))};
}
// Yao writes the totals object last after each sample. Read only that tail while a batch may be several MB.
function completedOnDisk(path,total) {
  let fd;
  try{
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
    const size=fstatSync(fd).size,buffer=Buffer.alloc(Math.min(size,4096));
    const length=readSync(fd,buffer,0,buffer.length,size-buffer.length);
    const match=/"totals"\s*:\s*\{[^{}]*"ok_samples"\s*:\s*(\d+)[^{}]*\}\s*\}\s*$/.exec(buffer.subarray(0,length).toString('utf8'));
    if(match&&Number(match[1])<=total)return Number(match[1]);
  }catch{ /* The next sample or final read will see a complete write. */ }
  finally{if(fd!==undefined)closeSync(fd);}
}
function preflightError(output) {
  let failed=[];
  try{failed=JSON.parse(output).checks.filter(c=>c.status==='fail').map(c=>c.key);}catch{}
  if(failed.some(k=>/profile|bridge|doctor|opencli/.test(k)))return '请检查 Chrome 的 OpenCLI Browser Bridge 已连接，并确认 Skill 中填写的浏览器配置。';
  if(failed.some(k=>/login|whoami|page|region/.test(k)))return '请在当前 Chrome 打开该平台，确认登录且能够发送问题后重试。';
  return '本地 Skill 环境检查未通过，请确认 Python、OpenCLI 和浏览器采集脚本可用。';
}
async function deliverReport(root,run,metrics,name,stamp) {
  // The enqueue time and UUID keep the destination stable across retries and distinct across batches.
  const local=new Date((run.createdAt??stamp)+8*3600000).toISOString();
  const day=local.slice(0,10),clock=local.slice(11,16).replace(':','');
  await mkdir(root,{recursive:true,mode:0o700});
  let directory=await realpath(root);
  for(const part of [Number(day.slice(5,7))+'月','工作台采集',day]){
    const next=join(directory,part);
    await mkdir(next,{recursive:true,mode:0o700});
    if(await realpath(next)!==next)throw new Error('报告归档目录包含无效链接。');
    directory=next;
  }
  await writeLocalReport(directory,name+'-'+clock+'-'+run.id+'.html',run,metrics,stamp);
}
async function writeLocalReport(directory,filename,run,metrics,stamp) {
  const target=join(directory,filename);
  const temporary=join(directory,'.'+randomUUID()+'.tmp');
  try{
    const summary=combineRunStatistics({...run,finishedAt:stamp},metrics);
    await writeFile(temporary,await renderRunDocument(summary,stamp),{flag:'wx',mode:0o600});
    await rename(temporary,target);
  }finally{await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}
}
export function createMonitorExecutor({skillRoot,runRoot,archiveRoot,settingsPath,now=Date.now,businessProfile=()=>'',callTool=runOpenAiTool,runCommand=command}) {
  return async function execute(run,{signal,progress}) {
    const paths=pathsFor(skillRoot,run.platform),name=monitorPlatforms.get(run.platform);
    const skill=await readFile(paths.skill,'utf8').catch(()=>{throw new Error(name+'本地采集 Skill 缺失。');});
    const {rule}=run;
    const dir=join(runRoot,run.id),report=join(dir,'report');
    const selected=rule.profile||businessProfile();
    const profile=selected?['--profile',selected]:[];
    const target=['--target-entity',rule.target,'--entity-type',rule.entityType];
    if(rule.aliases.length)target.push('--target-aliases',rule.aliases.join(','));
    async function collect(){
      await mkdir(dir,{recursive:true,mode:0o700});
      const [root,real]=await Promise.all([realpath(runRoot),realpath(dir)]);
      if(real!==resolve(root,run.id))throw new Error('任务目录路径无效。');
      progress('检查浏览器连接');
      const opts={cwd:paths.root,signal};
      const checked=await runCommand(process.execPath,[paths.preflight,'--json','--crawler-script',paths.crawler,...profile],{...opts,profileCheck:!!selected});
      if(checked.code!==0)throw new Error(preflightError(checked.output));
      const questions=join(dir,'questions.json');
      await writeFile(questions,JSON.stringify(rule.questions),{mode:0o600});
      progress('采集网页答复');
      const raw=join(dir,run.platform+'-crawl.json');
      const collected=await runCommand(process.execPath,[paths.batch,...profile,'--questions',questions,'--repeat',String(rule.repeat),
        ...target,'--out-dir',dir,'--crawler-script',paths.crawler,'--delay-min-minutes',String(rule.minMinutes),
        '--delay-max-minutes',String(rule.maxMinutes),'--resume'],{...opts,onLine:line=>{
          const result=/success=(\d+), failed=\d+, planned=/.exec(line);
          if(result)progress('采集网页答复',Math.min(Number(result[1]),run.total));
          const sample=/^\[(\d+)\/(\d+)\] /.exec(line);
          if(sample)progress('正在采集第 '+sample[1]+' / '+sample[2]+' 个样本',completedOnDisk(raw,run.total));
          else if(line.startsWith('[delay]'))progress('样本间隔，等待下一条采集',completedOnDisk(raw,run.total));
        }});
      const dataset=await readFile(await boundedFile(runRoot,raw).catch(()=>{throw new Error('未取得平台采集文件，请检查账号登录和浏览器连接。');}),'utf8').then(s=>JSON.parse(s));
      if(Number.isInteger(dataset.totals?.ok_samples))progress('检查采集结果',Math.min(dataset.totals.ok_samples,run.total));
      if(collected.code!==0)throw new Error('平台采集未完成，请检查浏览器连接及账号登录，然后重试缺少的样本。');
      const metrics=measureDataset(dataset,run,now(),selected);
      progress('生成 GEO 报告',metrics.totalSamples);
      if(run.executor==='codex'){
        await mkdir(report,{recursive:true,mode:0o700});
        const reportDirectory=resolve(real,'report');
        if(await realpath(report)!==reportDirectory)throw new Error('报告归档目录包含无效链接。');
        await writeLocalReport(reportDirectory,'report.html',run,metrics,now());
      }else{
        const analysisArgs=run.platform==='deepseek' && settingsPath ? [semanticAnalyzer,settingsPath,paths.analyze] : [paths.analyze];
        const analyzed=await runCommand('python3',['-B',...analysisArgs,raw,...target,'--out-dir',report],opts);
        if(analyzed.code!==0)throw new Error('Skill 报告生成失败，已采集的样本可在重试时复用。');
        const resultFile=await boundedFile(runRoot,join(report,'report.html')).catch(()=>{throw new Error('Skill 未生成可读取的 HTML 报告。');});
        if(run.platform==='deepseek'){
          const panels=dataset.samples.filter(s=>s.result.references?.captured===true).length;
          const note='<p lang="zh-CN" style="margin:1rem auto;padding:.7rem 1rem;max-width:76rem;background:#eef4fa;color:#34516b">来源统计来自本次网页答复中可读取的 DeepSeek 来源面板。共 '+run.total+' 个样本，其中 '+panels+' 个取得可见来源链接。其余样本的来源数量未知。品牌提及按已完成的回答正文统计。</p>';
          const html=await readFile(resultFile,'utf8');
          await writeFile(resultFile,html.replace(/<body(?: [^>]*)?>/i,body=>body+note));
        }
      }
      if(archiveRoot)await deliverReport(archiveRoot,run,metrics,name,now());
      return metrics;
    }
    if(run.executor==='codex')return collect();
    progress('连接 OpenAI');
    return callTool({agent:'monitor-'+run.platform,instructions:skill,task:{platform:name,questions:rule.questions,repeat:rule.repeat,target:rule.target,entityType:rule.entityType,
      aliases:rule.aliases,intervalMinutes:[rule.minMinutes,rule.maxMinutes]},tool:'collect_'+run.platform,description:'按已保存的规则采集'+name+'网页答复并生成 GEO 报告',
      settingsPath,signal,execute:collect});
  };
}
