import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../lib/store.mjs';
import { beijingDay, publicationDay } from '../public/publication.mjs';
import { paginate, queueFilters, queueHref } from '../public/queue-list.mjs';

test('工作队列带入往日待办并优先显示异常，当日统计按北京时间及平台接受回执', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-22T15:59:00Z') });
  const store = openStore(':memory:');
  t.after(() => store.close());
  const jobs = Array.from({ length: 7 }, (_, index) => {
    const draft = store.createDraft({ title: '每日稿件 ' + index, body: '原稿正文 ' + index });
    return store.createJobs({ draftId: draft.id, platformIds: ['toutiao'] }).jobs[0];
  });
  const reports = [
    { task: jobs[0].id, state: 'submitted', platformAt: '2026-11-22T23:59' },
    { task: jobs[1].id, state: 'scheduled', confirmedAt: '2026-11-22T16:01:00Z', platformAt: '2026-11-26T16:00' },
    { task: jobs[2].id, state: 'scheduled', platformAt: '2026-11-26T16:20' },
    { task: jobs[3].id, state: 'awaiting_receipt' },
    { task: jobs[4].id, state: 'manual', platformAt: '2026-11-21T10:00',
      observation: { state: 'withdrawn', observedAt: '2026-11-22T16:05:00Z' } },
  ];
  store.updateJob(jobs[5].id, { status: 'failed' });
  t.mock.timers.setTime(new Date('2026-11-22T16:10:00Z').getTime());
  const list = (view, filters) => store.jobs({ view, receipts: reports, ...filters });
  const work = list('work');
  assert.deepEqual(work.jobs.map(j => j.id), [jobs[5].id, jobs[3].id, jobs[6].id]);
  assert.equal(work.unfinished, 3);
  assert.deepEqual(work.today, { day: '2026-11-23', byPlatform: { toutiao: 1 } });
  assert.deepEqual(list('work', { q: '搜不到' }).today, work.today);
  const history = list('history');
  assert.equal(history.matched, 4);
  assert.equal(publicationDay(history.jobs.at(-1).publication), null);
  assert.deepEqual(list('history', { day: '2026-11-23' }).jobs.map(j => j.id), [jobs[4].id, jobs[1].id]);
  assert.equal(list('history', { day: '2026-11-26' }).matched, 0);
  assert.equal(list('history', { day: '2026-11-22' }).jobs[0].id, jobs[0].id);
  t.mock.timers.setTime(new Date('2026-11-23T16:00:00Z').getTime());
  assert.deepEqual(list('work').today, { day: '2026-11-24', byPlatform: {} });
  assert.equal(list('history').matched, 4);
});

test('历史按回执分页，跨页的排期、正文搜索和旧接口仍可找到', t => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const receipts = Array.from({ length: 23 }, (_, index) => {
    const draft = store.createDraft({ title: '记录 ' + index, body: '正文查找 ' + (index % 3) });
    const { jobs: [job] } = store.createJobs({ draftId: draft.id, platformIds: [index % 2 ? 'toutiao' : 'baijiahao'] });
    return { task: job.id, batch: 'batch-' + index % 3, state: 'manual', platformAt: '2026-11-15T10:' + String(index).padStart(2, '0') };
  });
  const list = filters => store.jobs({ receipts, view: 'history', ...filters });
  const pages = [1, 2, 3].map(page => list({ page }));
  assert.deepEqual(pages.map(p => p.jobs.length), [10, 10, 3]);
  assert.equal(pages[0].matched, 23);
  assert.deepEqual(pages.flatMap(p => p.jobs.map(j => j.id)), receipts.map(r => r.task).reverse());
  assert.deepEqual(list({ page: 50 }), pages[2]);
  assert.deepEqual(list({ platform: 'toutiao', q: '正文查找 2', day: '2026-11-15' }).batchIds, ['batch-2']);
  assert.deepEqual(new Set(list({ status: 'published', page: 3 }).batchIds), new Set(receipts.map(r => r.batch)));
  assert.equal(store.jobs({ status: 'manual', receipts }).jobs.length, 23);
  assert.equal(store.jobs({ status: 'published', receipts }).jobs.length, 23);
});

test('队列链接保留筛选与页码，旧的状态链接正确打开工作或历史，排期独立翻页', () => {
  const parse = hash => queueFilters(new URLSearchParams(hash.split('?')[1]));
  assert.equal(parse('#queue').mode, 'work');
  for (const status of ['published', 'scheduled', 'withdrawn']) assert.equal(parse('#queue?status=' + status).mode, 'history');
  for (const status of ['pending', 'planned', 'failed']) assert.equal(parse('#queue?status=' + status).mode, 'work');
  const filters = { mode: 'history', q: '仓 & 配', status: 'published', day: '2026-11-23', platform: 'toutiao', page: 2, batchPage: 3 };
  assert.deepEqual(parse(queueHref(filters)), filters);
  const todayWork = { ...filters, mode:'work', status:'planned', q:'', page:1, batchPage:1 };
  assert.deepEqual(parse(queueHref(todayWork)), todayWork);
  assert.equal(parse('#queue?view=history&page=-1&day=other').page, 1);
  assert.equal(parse('#queue?day=2026-11-22').day, '');
  assert.deepEqual(paginate([1,2,3,4,5,6], 2, 5), { items: [6], matched: 6, page: 2, pages: 2 });
  assert.equal(beijingDay(undefined), null);
});
