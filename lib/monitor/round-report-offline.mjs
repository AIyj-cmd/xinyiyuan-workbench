import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdtemp,open,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {pathsFor} from '../monitor-executor.mjs';

const execute=promisify(execFile);
export const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

export async function readRoundFile(root,id,name) {
  const expected=join(root,id,name);
  if(await realpath(expected)!==expected)throw new Error('周报附件不在对应采集任务目录。');
  const handle=await open(expected,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const st=await handle.stat();
    if(!st.isFile()||st.size>128*1024*1024)throw new Error('周报原始文件类型或大小异常。');
    return await handle.readFile();
  } finally {await handle.close();}
}

// The installed analyzers use the Python standard library. Keep this invocation offline even if a later
// Skill release adds a network dependency. The analyzer receives no API credentials or browser profile.
const offlineRunner=`import sys, runpy
def offline(event, args):
    if event.startswith("socket.") or event in ("subprocess.Popen", "os.system", "os.posix_spawn"):
        raise RuntimeError("Offline analysis does not permit network or subprocess calls")
sys.addaudithook(offline)
sys.argv=sys.argv[1:]
runpy.run_path(sys.argv[0],run_name="__main__")`;

export async function runOfflineAnalysis({run,runRoot,skillRoot,expectedHash}) {
  const filename=run.platform+'-crawl.json';
  const bytes=await readRoundFile(runRoot,run.id,filename);
  if(!expectedHash||digest(bytes)!==expectedHash)throw new Error('校验后原始答复文件发生变化。');
  const folder=await mkdtemp(join(tmpdir(),'geo-week-analyze-'));
  try {
    const input=join(folder,filename),output=join(folder,'report');
    await writeFile(input,bytes,{mode:0o600,flag:'wx'});
    const args=['-I','-B','-S','-c',offlineRunner,pathsFor(skillRoot,run.platform).analyze,input,
      '--target-entity',run.rule.target,'--entity-type',run.rule.entityType,'--out-dir',output];
    if(run.rule.aliases.length)args.push('--target-aliases',run.rule.aliases.join(','));
    if(run.platform==='deepseek')args.push('--semantic-review','off');
    await execute('python3',args,{cwd:folder,env:{PATH:process.env.PATH,LANG:'C.UTF-8'},
      timeout:90000,killSignal:'SIGKILL',maxBuffer:512*1024});
    return JSON.parse(await readFile(join(output,'summary.json'),'utf8'));
  } finally {await rm(folder,{recursive:true,force:true});}
}
