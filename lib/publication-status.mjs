import { beijingDay, publicationLabels, publicationState } from '../public/publication.mjs';
export { publicationLabels };

const inBeijing = value => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? value+'+08:00' : value || null;

export function publicationStatus(job, receipt, planned = false) {
  if (job.kind === 'manual') {
    return { state:job.status, source:'manual', at:null, updatedAt:job.updatedAt,
      ...(job.status === 'published' && {recordedDay:job.day}) };
  }
  // A manually registered public link is also a receipt. Keep whichever explicit result came last.
  const linked = job.status === 'published' && /^https?:\/\//i.test(job.url || '');
  const observation = receipt?.observation;
  const useLink = linked && !(observation && (!job.publishedAt || Date.parse(observation.observedAt)>=Date.parse(job.publishedAt)));
  if (useLink) return {state:'published',source:'link',at:job.publishedAt || null,updatedAt:job.publishedAt || job.updatedAt};
  if (!receipt) {
    let state = job.status;
    if (state==='published') state='awaiting_receipt';
    else if (state==='pending' && planned) state='planned';
    return {state,source:'local',at:null,updatedAt:job.updatedAt};
  }
  const state = publicationState(observation?.state || receipt.state);
  // A scheduled article is credited when the Agent gets acceptance. The target date belongs to the schedule.
  const received = receipt.state==='scheduled' ? receipt.confirmedAt :
    inBeijing(receipt.platformAt) || receipt.confirmedAt || observation?.observedAt;
  // Older scheduled receipts have no exact confirmation time. Credit a day only when both bounds agree.
  const checkedDay = beijingDay(observation?.observedAt);
  const recordedDay = beijingDay(received) || (checkedDay===beijingDay(receipt.reservedAt) ? checkedDay : null);
  return {
    state, source:'receipt', ...(receipt.receiptSource==='agent_submit' && {receiptSource:'agent_submit'}), at:state==='published' ? received || null : null,
    ...(state==='published' && recordedDay && {recordedDay}),
    updatedAt:observation?.observedAt || receipt.confirmedAt || received || job.updatedAt,
    ...(receipt.state==='manual' && {manual:true}),
  };
}
