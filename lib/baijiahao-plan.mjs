import { batchSizes } from './platforms.mjs';

const Temporal = globalThis.Temporal ?? (await import('temporal-polyfill')).Temporal;

export const batchPlatforms = Object.freeze(Object.keys(batchSizes));
export const intervalMinutes = 20;
export const batchZone = 'Asia/Shanghai';
export const isBatchId = id => typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

export class BatchInputError extends Error {}

export function validateDraftOrder(ids, platformId = 'baijiahao') {
  const size = batchSizes[platformId];
  if (
    !Array.isArray(ids) ||
    ids.length !== size ||
    !ids.every(isBatchId) ||
    new Set(ids).size !== ids.length
  ) {
    throw new BatchInputError(`请按发布顺序选择 ${size} 篇不同的稿件。`);
  }
}

export function batchPreview(firstAt = null, articles = [], platformId = 'baijiahao') {
  return buildPreview(firstAt, articles, platformId, batchSizes[platformId], intervalMinutes);
}

export function rebaseSavedBatch(batch, firstAt) {
  const preview = buildPreview(firstAt, batch.slots, batch.platformId, batch.slots.length,
    batch.intervalMinutes ?? intervalMinutes, Boolean(batch.scheduleAfter?.length));
  return { ...batch, ...preview };
}

function buildPreview(firstAt, articles, platformId, size, spacing, continuation = false) {
  if (!batchPlatforms.includes(platformId)) throw new BatchInputError('此渠道尚未接入批量排期。');
  if (!Number.isSafeInteger(spacing) || spacing < 1) throw new BatchInputError('定时间隔请使用正整数分钟。');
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
  const slots = Array.from({ length: size }, (_, index) => {
    const offsetMinutes = spacing * index;
    const scheduledAt =
      start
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
    mode: 'preview',
    timeZone: batchZone,
    firstAt: firstAt || null,
    intervalMinutes: spacing,
    scheduleFrom: 'firstAt',
    submitted: 0,
    slots,
  };
}
