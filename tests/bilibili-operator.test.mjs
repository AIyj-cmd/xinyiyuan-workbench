import test from 'node:test';
import assert from 'node:assert/strict';
import { bilibiliRequest, operateBilibili } from '../skills/xyy-publish-bilibili/scripts/operate.mjs';
import { readOperatorReceipt } from '../skills/xyy-publish-bilibili/scripts/run-agent.mjs';

const taskId = '55555555-5555-4555-8555-555555555555';
const wrapped = result => JSON.stringify({ result: { output: JSON.stringify(result) } });

test('平台定时须指定有效的北京时间，立即发布不得带定时时间', () => {
  assert.throws(() => bilibiliRequest({ mode: 'schedule', taskId }), /定时/);
  assert.throws(() => bilibiliRequest({ mode: 'schedule', taskId, scheduledAt: '2027-02-29T18:00' }), /日期或时间/);
  assert.throws(() => bilibiliRequest({ mode: 'publish', taskId, scheduledAt: '2028-02-29T18:00' }), /定时/);
  const plan = { mode: 'plan', taskId, scheduledAt: '2028-02-29T18:00' };
  assert.deepEqual(bilibiliRequest(plan), plan);
});

test('单篇草稿委托不能在同一 OpenCode 运行中变为公开发布', async () => {
  const previous = process.env.WORKBENCH_BILIBILI_REQUEST;
  process.env.WORKBENCH_BILIBILI_REQUEST = JSON.stringify({ mode: 'draft', taskId });
  try { await assert.rejects(operateBilibili({ mode: 'publish', taskId }), /委托.*不一致/); }
  finally {
    if (previous === undefined) delete process.env.WORKBENCH_BILIBILI_REQUEST;
    else process.env.WORKBENCH_BILIBILI_REQUEST = previous;
  }
});

test('预演回执不能代替提交回执，定时目标必须与回执完全一致', () => {
  const preview = { taskId, mode: 'plan', status: 'preview', submitted: 0 };
  assert.deepEqual(readOperatorReceipt(wrapped(preview), { taskId, mode: 'plan' }), preview);
  assert.throws(() => readOperatorReceipt(wrapped(preview), { taskId, mode: 'publish' }), /委托的任务或操作/);
  assert.throws(() => readOperatorReceipt(wrapped({ ...preview, submitted: 1 }), { taskId, mode: 'plan' }), /完整回执/);
  const request = { taskId, mode: 'schedule', scheduledAt: '2028-12-15T10:04' };
  const result = { ...request, status: 'scheduled', remoteId: 'test-work', platformAt: request.scheduledAt };
  assert.deepEqual(readOperatorReceipt(wrapped(result), request), result);
  assert.throws(() => readOperatorReceipt(wrapped({ ...result, platformAt: '2028-12-15T11:04' }), request), /完整回执/);
  assert.throws(() => readOperatorReceipt(wrapped({ ...result, remoteId: '' }), request), /完整回执/);
});

test('原工具报告的待核对状态保留给调度层', () => {
  assert.throws(() => readOperatorReceipt(wrapped({ error: '已提交，等待管理页回读', uncertain: true }), { taskId, mode: 'publish' }),
    error => error.uncertain && error.message.includes('等待管理页回读'));
});
