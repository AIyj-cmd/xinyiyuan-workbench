import { pathToFileURL } from 'node:url';
import { runBilibiliTask, validateBilibiliInput } from '../../../lib/bilibili-publication.mjs';
import { assertPublishingChildEnabled } from '../../../lib/publishing-child-gate.mjs';

export function bilibiliRequest(input) {
  const { mode, taskId, scheduledAt, profile, expectedAccount } = input ?? {};
  const params = { mode, taskId, ...(scheduledAt !== undefined && { scheduledAt }), ...(profile !== undefined && { profile }),
    ...(expectedAccount !== undefined && {expectedAccount}) };
  validateBilibiliInput(params);
  return params;
}

export async function operateBilibili(input) {
  const params = bilibiliRequest(input);
  const grant = process.env.WORKBENCH_BILIBILI_REQUEST;
  if (grant && JSON.stringify(params) !== JSON.stringify(bilibiliRequest(JSON.parse(grant)))) {
    throw new Error('本次操作与工作台委托的 B 站任务、动作或时间不一致。');
  }
  assertPublishingChildEnabled('bilibili-operator');
  const port = Number(process.env.PORT ?? 4173);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('工作台本地端口无效。');
  return runBilibiliTask({
    ...params, baseUrl: 'http://127.0.0.1:' + port,
    runEditor: async options => {
      const { runBilibiliEditor } = await import('./browser.mjs');
      return runBilibiliEditor(options);
    },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await operateBilibili(JSON.parse(process.argv[2])))); }
  catch (error) {
    // OpenCode transports the structured failure to the caller, including reconciliation failures.
    console.log(JSON.stringify({ error: error.message, ...(error.uncertain && { uncertain: true }) }));
  }
}
