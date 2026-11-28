import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../',import.meta.url));
const supervisor=fileURLToPath(new URL('./monitor/command.mjs',import.meta.url));
export function runWorkbenchTool({agent,tool,prefix,label,jobPath,unit,signal}) {
  return new Promise((resolve,reject) => {
    const child = spawn(process.execPath,[supervisor,'opencode','debug','agent',agent,'--tool',tool,'--params',JSON.stringify({unit})],{
      cwd:root,env:{...process.env,[prefix+'_JOB']:jobPath,[prefix+'_UNIT']:unit},
      stdio:['pipe','pipe','ignore'],
    });
    const stop = () => {
      child.stdin.end();
    };
    signal.addEventListener('abort',stop,{once:true});
    child.stdin.on('error',()=>{});
    if (signal.aborted) stop();
    let result='';
    child.stdout.on('data',chunk=>{ if(result.length<16000) result+=chunk; });
    child.once('error',error=>reject(new Error(error.code==='ENOENT'?'本机未找到 OpenCode。':'无法启动'+label+' Agent。')));
    child.once('close',code=>{
      signal.removeEventListener('abort',stop);
      if(code===127){reject(new Error('本机未找到 OpenCode。'));return;}
      try {
        const receipt=JSON.parse(JSON.parse(result).result.output);
        if (code!==0 || receipt.unit!==unit) throw Error();
        if (receipt.error) {reject(new Error(String(receipt.error).slice(0,300)));return;}
        resolve();
      } catch { reject(new Error('OpenCode 未完成'+label+'任务。')); }
    });
  });
}
