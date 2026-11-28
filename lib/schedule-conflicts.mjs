import { createHash } from 'node:crypto';
import { batchPreview, intervalMinutes, isBatchId } from './baijiahao-plan.mjs';
import { RequestError } from './request-error.mjs';
import { channelReceipts } from './channel-receipts.mjs';

const minute = 60_000;

export function scheduleAccountHash(binding) {
  const key = binding?.accountId || binding?.accountName;
  return key ? createHash('sha256').update(key).digest('hex') : null;
}

function asMinute(value) {
  if (!value) return null;
  const local = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(value);
  const epoch = Date.parse(local ? value.replace(' ', 'T') + '+08:00' : value);
  return Number.isFinite(epoch) ? Math.floor(epoch / minute) : null;
}

function beijingTime(value) {
  return new Date((value + 480) * minute).toISOString().slice(0, 16);
}

// A platform receipt supersedes a target, which in turn supersedes the local estimate.
// Historical plans without a fixed time are estimated from the previous recorded slot.
function timesFor(plan, receipts, targets, start) {
  const times = [];
  const spacing = plan.intervalMinutes ?? intervalMinutes;
  const removed = new Set(plan.removedTaskIds);
  let previous = null;
  for (const slot of plan.slots) {
    const receipt = receipts.get(slot.taskId);
    if (receipt && receipt.batch !== plan.id) continue;
    const seen = receipt?.observation;
    const state = seen?.state || receipt?.state;
    if (['withdrawn','failed','removed'].includes(state)) continue;
    const platformTime = asMinute(seen?.platformAt || receipt?.platformAt);
    const targetTime = targets.get(plan.id + '/' + slot.position);
    let at;
    let source;
    if (platformTime != null && state !== 'awaiting_receipt') {
      at = platformTime;
      source = '平台回执';
    } else if (targetTime != null && !removed.has(slot.taskId)) {
      at = targetTime;
      source = '已选平台时段';
    } else if (state === 'manual' || removed.has(slot.taskId)) {
      continue;
    } else {
      const fixed = asMinute(slot.scheduledAt);
      const estimated = previous ? previous.at + (slot.position - previous.position) * spacing :
        start == null ? null : start + (slot.position - 1) * spacing;
      at = fixed ?? estimated;
      const plannedStart = slot.position === 1 && asMinute(plan.firstAt) === at && slot.action !== 'scheduled';
      source = fixed != null || plannedStart ? '本地计划' : '估算';
    }
    if (at == null) continue;
    previous = {at, source, position:slot.position, title:slot.title || '', batchId:plan.id, spacing};
    times.push(previous);
  }
  return times;
}

// For every pair of slots there is one interval of batch starts that would be too close.
// Merging those intervals finds the earliest valid start, including on the following day.
function nextBatchStart(start, offsets, existing, spacing) {
  const blocked = [];
  for (const entry of existing) {
    const gap = Math.max(spacing, entry.spacing);
    for (const offset of offsets) {
      const center = entry.at - offset;
      if (center + gap > start) blocked.push([center - gap + 1, center + gap]);
    }
  }
  blocked.sort((a, b) => a[0] - b[0]);
  for (const [from, until] of blocked) {
    if (from > start) break;
    start = Math.max(start, until);
  }
  return start;
}

function visibleSlot(slot) {
  return {at:beijingTime(slot.at), position:slot.position, source:slot.source, title:slot.title, batchId:slot.batchId};
}

export function scheduleConflictPreview(store, platform, {firstAt, batchId}, history, now = Date.now()) {
  if (batchId && !isBatchId(batchId)) throw new RequestError(400, '排期编号无效。');
  let plan = batchId ? store.batch(platform, batchId) : batchPreview(firstAt, [], platform);
  const runs = new Map(store.queueRuns().filter(r => r.platform === platform).map(r => [r.batch, r]));
  const owners = new Map(history.accounts.map(r => [r.batch, r.account]));
  const ownerOf = batch => owners.get(batch.id) || runs.get(batch.id)?.account || batch.scheduleAccountHash;
  const binding = store.verifiedBinding(platform);
  const currentAccount = scheduleAccountHash(binding);
  const account = ownerOf(plan) || currentAccount;
  if (!account) return {accountName:null};
  const accountName = account === currentAccount ? binding.accountName : runs.get(batchId)?.account_name || '原排期账号';
  const receipts = new Map(channelReceipts(store.db, history.receipts).map(r => [r.task, r]));
  const targets = new Map(history.targets.map(t => [t.batch + '/' + t.position, asMinute(t.at)]));
  const assumedStart = Math.ceil(now / minute);
  const savedSlots = new Map();
  // Continuations refer to batches already saved. Compute each predecessor's tail first.
  for (const summary of store.savedBatches(platform).reverse()) {
    const other = summary.id === batchId ? plan : store.batch(platform, summary.id);
    const owner = ownerOf(other);
    if (owner && owner !== account) continue;
    const run = runs.get(other.id);
    let baseline = asMinute(other.firstAt);
    if (run?.state === 'waiting' && !run.retry_count) baseline = Math.ceil(run.due / minute);
    for (const id of other.scheduleAfter || []) {
      const prior = savedSlots.get(id);
      if (owner && owner === prior?.owner && prior.tail != null) {
        const after = prior.tail + (other.intervalMinutes ?? intervalMinutes);
        baseline = baseline == null ? after : Math.max(baseline, after);
      }
    }
    const slots = timesFor(other, receipts, targets, baseline);
    const tail = slots.reduce((last, slot) => last == null ? slot.at : Math.max(last, slot.at), null);
    savedSlots.set(other.id, {plan:other, owner, slots, tail});
  }
  const enteredStart = asMinute(plan.firstAt);
  const pastStart = !batchId && enteredStart != null && enteredStart < assumedStart;
  if (pastStart) plan = batchPreview(beijingTime(assumedStart), [], platform);
  const saved = savedSlots.get(batchId);
  const proposed = saved?.slots.length ? saved.slots :
    timesFor(plan, receipts, targets, Math.max(enteredStart ?? assumedStart, assumedStart));
  const start = proposed[0]?.at ?? asMinute(plan.firstAt) ?? assumedStart;
  const days = new Set([beijingTime(start).slice(0, 10), ...proposed.map(e => beijingTime(e.at).slice(0, 10))]);
  const existing = [];
  let unattributed = 0;
  let undated = 0;
  for (const {plan:other, owner, slots} of savedSlots.values()) {
    if (other.id === batchId) continue;
    if (owner) {
      existing.push(...slots);
      if (!slots.length && !other.firstAt && !other.removedTaskIds?.length && !runs.has(other.id) &&
          other.slots.some(s => !receipts.has(s.taskId))) undated++;
    }
    else if (slots.some(s => days.has(beijingTime(s.at).slice(0, 10)))) unattributed++;
  }
  existing.sort((a, b) => a.at - b.at || a.position - b.position);
  const spacing = plan.intervalMinutes ?? intervalMinutes;
  const matches = [];
  for (const item of proposed) {
    for (const prior of existing) {
      const difference = Math.abs(prior.at - item.at);
      const gap = Math.max(spacing, prior.spacing);
      if (difference < gap) {
        matches.push({position:item.position, at:beijingTime(item.at), source:item.source, existing:visibleSlot(prior), difference, gap});
      }
    }
  }
  const offsets = proposed.map(slot => slot.at - start);
  const next = offsets.length ? nextBatchStart(Math.max(start, assumedStart), offsets, existing, spacing) : null;
  return {accountName, pastStart, assumedAccount:Boolean(batchId && !ownerOf(plan)), days:[...days].sort(),
    existing:existing.filter(e => days.has(beijingTime(e.at).slice(0, 10))).map(visibleSlot),
    matches, unattributed, undated, nextFirstAt:next == null ? null : beijingTime(next), proposedStart:beijingTime(start), spacing};
}
