// The model picks up a single delegated task. The local tool owns its validated arguments and receipts.
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const transport = fileURLToPath(new URL('./media/agent_call.py', import.meta.url));

function requestTool(settingsPath, request, signal) {
  signal?.throwIfAborted();
  return new Promise((done,reject) => {
    const worker = spawn('python3', ['-B', transport, settingsPath], {stdio:['pipe','pipe','ignore'], signal});
    let reply = '';
    worker.stdin.on('error', () => {}); // Startup and early exit are reported by error/close.
    worker.stdout.setEncoding('utf8').on('data', chunk => { if (reply.length < 4096) reply += chunk; });
    worker.once('error', error => reject(signal?.aborted ? signal.reason : new Error(
      error.code === 'ENOENT' ? '启动 OpenAI 代理通道需要 Python 3。' : '无法启动 OpenAI 代理通道。')));
    worker.once('close', code => {
      if (signal?.aborted) {reject(signal.reason);return;}
      let result;
      try { result = JSON.parse(reply); } catch { /* An interrupted process may return no JSON. */ }
      if (code === 0 && result?.tool === request.tool) done();
      else reject(new Error(result?.error || 'OpenAI 工具调用未完成，请检查 API 设置后重试。'));
    });
    worker.stdin.end(JSON.stringify(request));
  });
}

export async function runOpenAiTool({agent, instructions, task, tool, description, settingsPath, signal, execute}) {
  if (!/^[a-z0-9_-]{1,64}$/.test(agent) || !/^[A-Za-z0-9_-]{1,64}$/.test(tool) || typeof execute !== 'function') {
    throw new Error('工作台 Agent 的工具配置无效。');
  }
  if (instructions === undefined) {
    instructions = await readFile(resolve(root,'.opencode/agents',agent+'.md'),'utf8');
    instructions = instructions.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/,'').trim();
    const publisher=/^(baijiahao|toutiao)-(draft|plan|release)$/.exec(agent);
    if(publisher){
      const directory=resolve(root,'skills','xyy-publish-'+publisher[1]);
      const files=['SKILL.md',...(publisher[2]==='release'?['references/confirmed-batch.md']:[])];
      const rules=await Promise.all(files.map(file=>readFile(resolve(directory,file),'utf8')));
      instructions+='\n当前渠道的业务规则如下。工作台已确定本次工具和参数。\n'+rules.join('\n');
    }
  }
  const path = settingsPath || process.env.WORKBENCH_MODEL_SETTINGS ||
    resolve(process.env.WORKBENCH_DATA_DIR || resolve(root,'.data'), 'creation','settings.json');
  await requestTool(path,{agent, instructions, task, tool, description},signal);
  signal?.throwIfAborted();
  return execute();
}
