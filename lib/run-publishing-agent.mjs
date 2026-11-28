// OpenCode enforces the project role. Its tools dispatch through the configured OpenAI model.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { batchSizes } from './platforms.mjs';
import { assertPublishingChildEnabled } from './publishing-child-gate.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const supervisor=fileURLToPath(new URL('./monitor/command.mjs',import.meta.url));

export async function invokePublishingAgent(platform, operation, params, {port,dataDir,modelSettings,signal} = {}) {
  if (!Object.hasOwn(batchSizes,platform) || !['plan','draft'].includes(operation)) throw new Error('发布子 Agent 无效。');
  const planning = operation === 'plan';
  const role = platform+'-'+operation;
  assertPublishingChildEnabled(role,dataDir);
  const args=['debug','agent',role,'--tool',platform+'_'+operation,'--params',JSON.stringify(params)];
  const {stdout} = await promisify(execFile)(process.platform==='win32'?'opencode':process.execPath,
    process.platform==='win32'?args:[supervisor,'opencode',...args], { cwd:root, timeout:360000,maxBuffer:65536,signal,env:{
    ...process.env,...(port && {PORT:String(port)}),...(dataDir && {WORKBENCH_DATA_DIR:dataDir}),
    ...(modelSettings && {WORKBENCH_MODEL_SETTINGS:modelSettings}),
  }});
  const message = JSON.parse(stdout).result.output;
  let output;
  try { output = JSON.parse(message); }
  catch { throw new Error(/OpenAI|网关|系统代理/.test(message) ? String(message).slice(0,300) : 'OpenCode 未返回有效的工具结果。'); }
  if (output.error) throw new Error(String(output.error).slice(0,300));
  if (planning) {
    const validSlots = Array.isArray(output.slots) && (params.batchId
      ? output.id === params.batchId && output.slots.length > 0 : output.slots.length === batchSizes[platform]);
    if (output.platformId !== platform || output.mode !== 'preview' || !validSlots || output.submitted !== 0)
      throw new Error('排期回执无效。');
  } else if (output.status !== 'verified_draft' || output.taskId !== params.taskId) {
    throw new Error(output.message || '草稿状态尚待核对。');
  }
  return output;
}

export async function runAgent(platform, args) {
  const planning = args[0] === '--plan';
  try {
    let params;
    if (planning) {
      const { values } = parseArgs({ args: args.slice(1), options: {
        'first-at': { type:'string' }, batch:{ type:'string' }, draft:{ type:'string',multiple:true },
      }});
      params = { batchId:values.batch, firstAt:values['first-at'], draftIds:values.draft };
    } else {
      const [taskId,profile] = args;
      if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(taskId) ||
          (profile && !/^[\w-]{1,64}$/.test(profile)) || args.length > 2)
        throw new Error(`用法：npm run ${platform}:draft -- 任务UUID [Chrome配置]`);
      params = {taskId,profile};
    }
    const output = await invokePublishingAgent(platform,planning?'plan':'draft',params);
    console.log(planning ? JSON.stringify(output,null,2) : output.message + (output.reused ? ' 已复用现有草稿。' : ''));
  } catch (err) {
    console.error(err.code === 'ENOENT' ? '未找到 OpenCode。请先安装 OpenCode CLI。' : err.message);
    process.exitCode = 1;
  }
}
