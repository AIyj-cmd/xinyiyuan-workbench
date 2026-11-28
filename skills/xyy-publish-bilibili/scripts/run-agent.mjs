import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { assertPublishingChildEnabled } from '../../../lib/publishing-child-gate.mjs';
import { bilibiliRequest } from './operate.mjs';
import { freezeBilibiliAccount } from '../../../lib/bilibili-publication.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const supervisor = fileURLToPath(new URL('../../../lib/monitor/command.mjs', import.meta.url));
const agent = 'bilibili-operator';
const run = promisify(execFile);

export function readOperatorReceipt(stdout, request) {
  let receipt;
  try { receipt = JSON.parse(JSON.parse(stdout).result.output); }
  catch { throw new Error('B 站专栏运营员未返回可读取的工具回执。'); }
  if (receipt?.error) throw Object.assign(new Error(String(receipt.error)), { uncertain: !!receipt.uncertain });
  if (!receipt || receipt.taskId !== request.taskId || receipt.mode !== request.mode) {
    throw new Error('B 站回执与委托的任务或操作不符。');
  }
  const accepted = { draft: ['verified_draft'], plan: ['preview'], publish: ['submitted', 'published'], schedule: ['scheduled'] };
  if (!accepted[request.mode].includes(receipt.status)
      || (request.mode === 'plan' && receipt.submitted !== 0)
      || (request.mode !== 'plan' && !String(receipt.remoteId || receipt.id || '').trim())
      || (request.mode === 'schedule' && receipt.platformAt !== request.scheduledAt)) {
    throw new Error('B 站专栏运营员尚未取得该项操作的完整回执。');
  }
  return receipt;
}

export async function invokeBilibiliAgent(input, { port, dataDir, signal } = {}) {
  const params = bilibiliRequest(input);
  params.expectedAccount=freezeBilibiliAccount({dataDir,expectedAccount:params.expectedAccount});
  assertPublishingChildEnabled(agent, dataDir);
  const args = ['debug', 'agent', agent, '--tool', 'bilibili_operate', '--params', JSON.stringify(params)];
  const windows = process.platform === 'win32';
  const result = await run(windows ? 'opencode' : process.execPath,
    windows ? args : [supervisor, 'opencode', ...args], {
      cwd: root, timeout: 16 * 60000, signal, maxBuffer: 131072,
      env: { ...process.env, ...(port && { PORT: String(port) }), ...(dataDir && { WORKBENCH_DATA_DIR: dataDir }),
        WORKBENCH_BILIBILI_REQUEST: JSON.stringify(params) },
    });
  return readOperatorReceipt(result.stdout, params);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values, positionals } = parseArgs({ args: process.argv.slice(2), allowPositionals: true,
      options: { at: { type: 'string' }, profile: { type: 'string' } } });
    if (positionals.length !== 2) {
      throw new Error('用法：npm run bilibili:agent -- <draft|plan|publish|schedule> <任务UUID> [--at YYYY-MM-DDTHH:mm] [--profile 配置]');
    }
    const [mode, taskId] = positionals;
    const result = await invokeBilibiliAgent({ mode, taskId, scheduledAt: values.at, profile: values.profile });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
