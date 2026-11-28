import { batchSizes } from './platforms.mjs';

const Temporal = globalThis.Temporal ?? (await import('temporal-polyfill')).Temporal;

export const batchPlatforms = Object.freeze(Object.keys(batchSizes));
export const batchSize = batchSizes.baijiahao; // Default for the original Baijiahao API.
export const intervalMinutes = 20;
export const batchZone = 'Asia/Shanghai';
export const isBatchId = id => typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

export class BatchInputError extends Error {}

export function validBatchSize(platformId, count, source) {
  const capacity = batchSizes[platformId];
  return Number.isInteger(count) && count > 0 &&
    (source === 'resident' ? count <= capacity : count === capacity);
}

export function validateDraftOrder(ids, platformId = 'baijiahao', source) {
  const size = batchSizes[platformId];
  if (
    !Array.isArray(ids) ||
    !validBatchSize(platformId, ids.length, source) ||
    !ids.every(isBatchId) ||
    new Set(ids).size !== ids.length
  ) {
    throw new BatchInputError(`请按发布顺序选择 ${source === 'resident' ? '1 至 ' : ''}${size} 篇不同的稿件。`);
  }
}

export function batchPreview(firstAt = null, articles = [], platformId = 'baijiahao', options = {}) {
  const size = options.source === 'resident' ? articles.length : batchSizes[platformId];
  return buildPreview(firstAt, articles, platformId, size, options);
}

export function rebaseSavedBatch(batch, firstAt) {
  // Historical batches retain every selected article when previewing another start time.
  return { ...batch, ...buildPreview(firstAt, batch.slots, batch.platformId, batch.slots.length, batch) };
}

export function currentBatchPlan(plan) {
  return batchPlatforms.includes(plan.platformId) && plan.slots.length === batchSizes[plan.platformId] && !plan.scheduleFrom ? rebaseSavedBatch(plan,plan.firstAt) : plan;
}

function buildPreview(firstAt, articles, platformId, size, { source, intervalMinutes: spacing = intervalMinutes, scheduleAfter = [] }) {
  if (!batchPlatforms.includes(platformId)) throw new BatchInputError('此渠道尚未接入批量排期。');
  if (!Number.isSafeInteger(spacing) || spacing < 1) throw new BatchInputError('定时间隔请使用正整数分钟。');
  if (!Array.isArray(scheduleAfter) || !scheduleAfter.every(isBatchId) || (scheduleAfter.length && source!=='resident'))
    throw new BatchInputError('续排需要同一委托已有的发布批次。');
  const continuation = scheduleAfter.length > 0;
  let start;
  if (firstAt !== null && firstAt !== '') {
    if (typeof firstAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(firstAt)) {
      throw new BatchInputError('首篇基准时间请使用北京时间，格式为 YYYY-MM-DDTHH:mm。');
    }
    try {
      start = Temporal.ZonedDateTime.from(firstAt + '[' + batchZone + ']', {
        disambiguation: 'reject',
        overflow: 'reject',
      });
    } catch {
      throw new BatchInputError('首篇基准时间无效，请检查日期和时间。');
    }
  }
  const nativeWindow = validBatchSize(platformId, size, source);
  const slots = Array.from({ length: size }, (_, index) => {
    const offsetMinutes = spacing * (nativeWindow && !continuation ? Math.max(0,index - 1) : index);
    const scheduledAt =
      !nativeWindow && index && start
        ? start.add({ minutes: offsetMinutes }).toString({ smallestUnit: 'minute', timeZoneName: 'never' })
        : null;
    const article = articles[index];
    return {
      position: index + 1,
      action: index === 0 && !continuation ? 'immediate' : 'scheduled',
      offsetMinutes,
      scheduledAt,
      draftId: article?.draftId ?? null,
      taskId: article?.taskId ?? null,
      title: article?.title ?? null,
    };
  });
  return {
    version: 1,
    kind: `xinyiyuan-${platformId}-batch`,
    platformId,
    ...(source === 'resident' && { source }),
    ...(continuation && {scheduleAfter}),
    mode: 'preview',
    timeZone: batchZone,
    firstAt: firstAt || null,
    intervalMinutes: spacing,
    ...(nativeWindow && { scheduleFrom:'platform-window' }),
    submitted: 0,
    slots,
  };
}
