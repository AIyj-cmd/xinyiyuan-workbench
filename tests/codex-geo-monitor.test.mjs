import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { anchorQuestions, updateMonitorQuestions } from '../ops/codex-geo-monitor.mjs';
import { createWorkbenchServer } from '../server.mjs';

const day = '2026-12-01';
const stamp = Date.parse(day + 'T09:00:00+08:00');
const now = () => stamp;
const previousQuestions = Array.from({ length: 20 }, (_, i) => `旧题 ${i + 1}？`);
previousQuestions[6] = anchorQuestions[0];
previousQuestions[9] = anchorQuestions[1];
const replacement = { from: previousQuestions[10], to: '跨境服装的国内备货和出库质检怎么衔接？' };
const proposal = { day, replacements: [replacement], reason: '同题原答有服务范围混淆。' };

test('11 月保持原题，执行日期和提案日期校验阻止过期操作', async () => {
  const before = Date.parse('2026-11-30T23:59:59+08:00');
  const fail = () => assert.fail('日期拒绝时不得访问工作台');
  const unchanged = await updateMonitorQuestions({ day: '2026-11-30', manifest: '/unread' }, {
    now: () => before, request: fail, readManifest: fail,
  });
  assert.equal(unchanged.changed, false);
  assert.match(unchanged.reason, /20 道原题/);
  await assert.rejects(updateMonitorQuestions({ day }, { now: () => before, request: fail, readManifest: fail }), /今天/);
  await assert.rejects(updateMonitorQuestions({ day }, { now, request: fail, readManifest: () => ({ ...proposal, day: '2026-11-30' }) }), /提案日期/);
});

test('只通过 HTTP 原位替换自有周排期的指定问题，保留其他题、轮数、平台和下次时间', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xyy-geo-monitor-'));
  const skillRoot = join(root, 'skills');
  for (const id of ['wenxin', 'qianwen']) {
    const path = join(skillRoot, 'yao-' + id + '-crawler');
    await mkdir(join(path, 'scripts'), { recursive: true });
    for (const name of ['SKILL.md', 'scripts/preflight.mjs', `scripts/${id}_batch_crawl.mjs`, `scripts/${id}_browser_crawl.mjs`]) {
      await writeFile(join(path, name), '');
    }
  }
  const server = createWorkbenchServer({ databasePath: join(root, 'workbench.sqlite'), now,
    monitorOptions: { reportRoot: join(root, 'reports'), skillRoot, enabled: false } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const actions = [];
  async function send(path, input, method = input ? 'PATCH' : 'GET') {
    actions.push({ path, input, method });
    const response = await fetch(origin + path, {
      method, headers: input ? { Origin: origin, 'Content-Type': 'application/json' } : undefined,
      body: input ? JSON.stringify(input) : undefined,
    });
    const data = await response.json();
    assert.ok(response.ok, JSON.stringify(data));
    return data;
  }
  const schedules = '/api/monitor/schedules';
  const original = await send(schedules, {
    executor: 'codex', frequency: 'weekly', weekday: 6, time: '17:35', name: '正式每周复测', repeat: 2,
    platforms: ['wenxin', 'qianwen'], questions: previousQuestions,
  }, 'POST');
  const other = await send(schedules, { ...original, name: '其他排期' }, 'POST');
  const before = await send('/api/monitor');
  const manifest = join(root, 'proposal.json');
  const replacements = [replacement, ...[0, 4, 17].map(i => ({ from: previousQuestions[i], to: `新问题 ${i + 1}？` }))];
  await writeFile(manifest, JSON.stringify({ ...proposal, replacements }));
  const options = { now, request: send, scheduleId: original.id };
  const updated = await updateMonitorQuestions({ day, manifest }, options);
  const expected = previousQuestions.map(question => replacements.find(entry => entry.from === question)?.to ?? question);
  assert.equal(updated.questions.length, 20);
  assert.equal(updated.questions[6], anchorQuestions[0]);
  assert.equal(updated.questions[9], anchorQuestions[1]);
  assert.deepEqual(updated, { day, changed: true, reason: proposal.reason, timestamp: new Date(stamp).toISOString(),
    scheduleId: original.id, nextAt: original.nextAt, questions: expected });
  assert.equal((await updateMonitorQuestions({ day, manifest }, options)).changed, false);
  const after = await send('/api/monitor');
  assert.deepEqual(after.schedules, [{ ...original, questions: expected }, other]);
  assert.deepEqual(after.questionBank, before.questionBank);
  assert.deepEqual(after.runs, []);
  const {versions}=await send('/api/monitor/questions/history?scope='+encodeURIComponent('schedule:'+original.id));
  assert.deepEqual(versions.map(v=>v.questions),[expected,previousQuestions]);
  assert.deepEqual(versions[0].changes.rewrites,replacements);
  assert.equal(versions[0].changes.reason,proposal.reason);

  assert.deepEqual(actions.filter(request => request.method === 'PATCH'), [
    { method: 'PATCH', path: schedules + '/' + original.id, input: { questions: expected, previousQuestions, rewrites:replacements, questionChangeReason:proposal.reason } },
  ]);
});

test('空提案沿用 20 道题，拒绝缺失原题、重复替换和改动长期对照题', async () => {
  const schedule = { id: 'owned', executor: 'codex', frequency: 'weekly', enabled: true,
    nextAt: stamp + 86400000, questions: previousQuestions };
  const options = { now, scheduleId: schedule.id, request: (path, input) => {
    assert.equal(path, '/api/monitor');
    assert.equal(input, undefined);
    return { schedules: [schedule] };
  } };
  const apply = replacements => updateMonitorQuestions({ day }, { ...options,
    readManifest: () => ({ ...proposal, replacements }) });
  const preserved = await apply([]);
  assert.equal(preserved.changed, false);
  assert.deepEqual(preserved.questions, previousQuestions);
  await assert.rejects(apply([{ ...replacement, from: '不在题单的问题？' }]), /原题已不在/);
  await assert.rejects(apply([replacement, { from: '不在题单的问题？', to: previousQuestions[1] }]), /仅包含部分提案结果/);
  await assert.rejects(apply([replacement, replacement]), /原题只能替换一次/);
  await assert.rejects(apply([{ ...replacement, from: anchorQuestions[0] }]), error =>
    error.constructor.name === 'QuestionProposalError' && /对照题须逐字保留/.test(error.message));
  await assert.rejects(apply([{ ...replacement, to: anchorQuestions[1].replace('？', '?') }]), /正式题单中的问题重复/);
  await assert.rejects(apply([replacement, { ...replacement, from: previousQuestions[0] }]), /替换题之间存在重复/);
});

test('已有不同题单或即将到点时保留现场，等待下一轮应用', async () => {
  const original = { id: 'owned', executor: 'codex', frequency: 'weekly', enabled: true,
    time: '17:35', weekday: 6, repeat: 1, platforms: ['wenxin'], nextAt: stamp + 86400000, questions: previousQuestions };
  const options = { now, scheduleId: original.id, readManifest: () => proposal };
  let reads = 0;
  await assert.rejects(updateMonitorQuestions({ day }, { ...options, request: (path, input) => {
    assert.equal(path, '/api/monitor');
    assert.equal(input, undefined);
    return { schedules: [{ ...original, questions: ++reads === 1 ? previousQuestions : [...previousQuestions.slice(0, -1), '刚被改过？'] }] };
  } }), /读取后有变更/);
  assert.equal(reads, 2);
  await assert.rejects(updateMonitorQuestions({ day }, { ...options, request: (path, input) => {
    assert.equal(path, '/api/monitor');
    assert.equal(input, undefined);
    return { schedules: [{ ...original, nextAt: stamp + 1000 }] };
  } }), /正在到点/);
});
