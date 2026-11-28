import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { isMain } from '../lib/publishing-cli.mjs';
import { beijingDay } from '../public/publication.mjs';

const launchDay = '2026-12-01';
const ownedSchedule = '03701794-3013-4a17-bdbd-7be048fc16d2';
const requestTimeout = 12_000;
const questionCount = 20;
class QuestionProposalError extends Error {}
export const anchorQuestions = Object.freeze([
  '我们做女装直播，平时订单比较平稳，大场直播时会突然增长，有哪些仓配服务商适合这种订单波动？',
  '服装品牌准备更换仓配供应商，希望搬仓期间尽量不断单，应该重点考察什么？有哪些服务商可以进入初选？',
]);

async function workbench(path, input) {
  const origin = 'http://127.0.0.1:' + Number(process.env.PORT || 4173);
  const response = await fetch(origin + path, {
    method: input ? 'PATCH' : 'GET',
    headers: input ? { 'Content-Type': 'application/json', Origin: origin } : undefined,
    body: input ? JSON.stringify(input) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(requestTimeout),
  });
  if (response.ok) return response.json();
  const detail = await response.json().catch(() => null);
  throw new Error(detail?.error || '工作台返回 HTTP ' + response.status + '。');
}

async function readProposal(path) {
  if (!path) throw new Error('请选择当天的监测提案 JSON。');
  return JSON.parse(await readFile(path, 'utf8'));
}

const questionKey = question => question.normalize('NFKC').toLowerCase().replace(/[\p{White_Space}\p{Punctuation}]+/gu, '');
const sameOrder = (left, right) => left.length === right.length && left.every((value, index) => value === right[index]);
const validQuestion = question => typeof question === 'string' && question.length <= 1000 &&
  !/[\r\n\0]/.test(question) && Boolean(questionKey(question));

function proposalFor(input, day) {
  if (input?.day !== day) throw new Error('监测提案日期与今天的北京时间不一致。');
  const { replacements, reason } = input;
  if (!Array.isArray(replacements) || replacements.length > questionCount - anchorQuestions.length ||
      replacements.some(entry => !validQuestion(entry?.from) || !validQuestion(entry?.to))) {
    throw new QuestionProposalError('请提交有效的原题及替换题，每题一行且不超过 1000 字。');
  }
  if (new Set(replacements.map(entry => entry.from)).size !== replacements.length) {
    throw new QuestionProposalError('同一道原题只能替换一次。');
  }
  if (new Set(replacements.map(entry => questionKey(entry.to))).size !== replacements.length) {
    throw new QuestionProposalError('替换题之间存在重复问题。');
  }
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 1000) {
    throw new QuestionProposalError('请填写题单调整依据，最多 1000 字。');
  }
  return { replacements: replacements.map(({ from, to }) => ({ from, to: to.trim() })), reason: reason.trim() };
}

function nextQuestions(replacements, current) {
  const original = new Set(current.map(questionKey));
  if (current.length !== questionCount || original.size !== questionCount || !anchorQuestions.every(question => current.includes(question))) {
    throw new Error('现有排期须有 20 道独立问题并包含两道长期对照原题。');
  }
  const changes = new Map();
  let replayed = false;
  for (const { from, to } of replacements) {
    if (anchorQuestions.includes(from)) throw new QuestionProposalError('长期对照题须逐字保留。');
    if (!current.includes(from)) {
      if (current.includes(to)) {
        replayed = true;
        continue;
      }
      throw new QuestionProposalError('原题已不在正式题单中，请对照最新排期更新提案。');
    }
    const key = questionKey(to);
    if (key === questionKey(from)) continue;
    if (original.has(key)) throw new QuestionProposalError('替换题与正式题单中的问题重复。');
    changes.set(from, to);
  }
  if (replayed && changes.size) throw new QuestionProposalError('当前题单仅包含部分提案结果，请对照最新排期重新提案。');
  return current.map(question => changes.get(question) ?? question);
}

const scheduleSettings = ({ id, executor, frequency, weekday, time, platforms, repeat, enabled, nextAt }) =>
  [id, executor, frequency, weekday, time, platforms, repeat, enabled, nextAt];

export async function updateMonitorQuestions({ day, manifest }, {
  now = Date.now, request = workbench, readManifest = readProposal, scheduleId = ownedSchedule,
} = {}) {
  const requireToday = () => {
    if (day !== beijingDay(now())) throw new Error('执行日期必须是今天的北京时间。');
  };
  requireToday();
  const result = (changed, reason, schedule) => ({
    day, changed, reason, timestamp: new Date(now()).toISOString(), scheduleId,
    ...(schedule && { nextAt: schedule.nextAt, questions: schedule.questions }),
  });
  if (day < launchDay) return result(false, '11 月沿用现有 20 道原题。');
  const proposal = proposalFor(await readManifest(manifest), day);

  const getSchedule = async () => {
    const { schedules } = await request('/api/monitor');
    const schedule = schedules?.find(item => item.id === scheduleId);
    if (schedule?.executor !== 'codex' || schedule.frequency !== 'weekly' || !schedule.enabled) {
      throw new Error('未找到已启用的 Codex 每周复测排期。');
    }
    return schedule;
  };
  const current = await getSchedule();
  const questions = nextQuestions(proposal.replacements, current.questions);
  if (sameOrder(current.questions, questions)) return result(false, '保留现有 20 道题。', current);

  const latest = await getSchedule();
  if (JSON.stringify(scheduleSettings(latest)) !== JSON.stringify(scheduleSettings(current)) ||
      !sameOrder(latest.questions, current.questions)) {
    throw new Error('复测排期在读取后有变更，请重新读取后再调整。');
  }
  requireToday();
  // Workbench recomputes the next time on edit. Leave the due occurrence for the existing worker.
  if (!Number.isFinite(latest.nextAt) || latest.nextAt - now() <= requestTimeout) {
    throw new Error('复测排期正在到点入队，待本次入队后再调整下一轮题单。');
  }
  const rewrites = proposal.replacements.filter(({from,to}) => current.questions.includes(from) && !questions.includes(from) && questions.includes(to));
  const saved = await request('/api/monitor/schedules/' + encodeURIComponent(scheduleId), {
    questions, previousQuestions:latest.questions, rewrites, questionChangeReason:proposal.reason,
  });
  if (!sameOrder(saved.questions, questions) ||
      JSON.stringify(scheduleSettings(saved)) !== JSON.stringify(scheduleSettings(latest))) {
    throw new Error('工作台返回的复测排期与提交时的设置不一致。');
  }
  return result(true, proposal.reason, saved);
}

if (isMain(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { day: { type: 'string' }, manifest: { type: 'string' } } });
    if (!values.day || !values.manifest) throw new Error('请提供 --day 和 --manifest。');
    console.log(JSON.stringify(await updateMonitorQuestions(values)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = error instanceof QuestionProposalError ? 2 : 1;
  }
}
