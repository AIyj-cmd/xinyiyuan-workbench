// Run the existing release Agent with the operator's batch-scoped queue grant.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { batchSizes } from './platforms.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const supervisor=fileURLToPath(new URL('./monitor/command.mjs',import.meta.url));
export function launchQueueAgent({ platform, batch, size = batchSizes[platform], scheduledCount = size - 1, account, token, port, dataDir, modelSettings, codexSelected=false, signal }) {
  if (!batchSizes[platform]) throw new Error('该平台尚未接入正式发布工具。');
  const args = ['debug','agent',platform+'-release','--tool',platform+'_publish','--params',JSON.stringify({batchId:batch})];
  return new Promise((resolve, reject) => {
    const supervised=process.platform!=='win32';
    const child = spawn(supervised?process.execPath:'opencode', supervised?[supervisor,'opencode',...args]:args, {
      cwd: root, env: { ...process.env, PORT: String(port), WORKBENCH_DATA_DIR: dataDir,
        WORKBENCH_QUEUE_PLATFORM: platform, WORKBENCH_QUEUE_BATCH: batch, WORKBENCH_QUEUE_TOKEN: token,
        WORKBENCH_QUEUE_SIZE: String(size),
        WORKBENCH_CODEX_SELECTED_BATCH: codexSelected ? batch : '',
        ...(modelSettings && {WORKBENCH_MODEL_SETTINGS:modelSettings}), WORKBENCH_QUEUE_ACCOUNT: account },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let detail = '', toolOutput = '';
    let idle;
    const stop = () => {
      if (!child.pid) return;
      if(supervised)child.stdin.end();
      else child.kill();
    };
    const resetIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(() => { detail = 'Agent 长时间没有返回进展，请检查 Chrome 连接。'; stop(); }, 46 * 60_000);
      idle.unref();
    };
    resetIdle();
    signal.addEventListener('abort', stop, { once: true });
    child.stdin.on('error',()=>{});
    if (signal.aborted) stop();
    // Only display tool-controlled error details. Model prose is never a publication receipt.
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      resetIdle();
      if (toolOutput.length < 65536) toolOutput += line + '\n';
    });
    child.stderr.resume();
    child.once('error', e => { detail = e.code === 'ENOENT' ? '本机未找到 OpenCode CLI。' : '无法启动本机 OpenCode。'; });
    child.once('close', code => {
      clearTimeout(idle);
      signal.removeEventListener('abort', stop);
      if(code===127)detail='本机未找到 OpenCode CLI。';
      if (!detail && code === 0) {
        try {
          const result = JSON.parse(JSON.parse(toolOutput).result.output);
          if (result.error || result.confirmed + (result.pending || 0) !== size ||
              (!result.pending && result.scheduled + (result.manual || 0) !== scheduledCount))
            detail = String(result.error || '尚未收齐本批次的平台回执。').slice(0,500);
        } catch { detail = 'OpenCode 未返回有效的批次执行结果。'; }
      }
      if (detail || code !== 0) reject(new Error(detail || 'OpenCode 执行中断，请检查 Chrome 和工作台。'));
      else resolve();
    });
  });
}
