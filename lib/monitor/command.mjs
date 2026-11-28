// Pipe EOF signals loss of the workbench parent, including an unclean service exit.
// Terminate the complete crawler process group (each batch can start OpenCLI grandchildren).
import { spawn } from 'node:child_process';
const [program,...args]=process.argv.slice(2);
let timer,stopping=false;
const child=spawn(program,args,{detached:true,stdio:['ignore','inherit','inherit']});
function stop() {
  if (stopping || !child.pid) return;
  stopping=true;
  try {process.kill(-child.pid,'SIGTERM');} catch {return;}
  timer=setTimeout(()=>{try{process.kill(-child.pid,'SIGKILL');}catch{}},1500);
}
process.stdin.resume();
process.stdin.on('end',stop);
process.on('SIGTERM',stop);
child.once('error',error=>process.exit(error.code==='ENOENT'?127:1));
child.once('close',code=>{
  clearTimeout(timer);
  if(stopping){try{process.kill(-child.pid,'SIGKILL');}catch{}}
  process.exit(code??1);
});
