export const publicationLabels = {
  pending:'待处理', prepared:'待发布', planned:'本地已排期', awaiting_receipt:'提交处理中',
  published:'已发布', failed:'需处理', withdrawn:'已撤回',
};

// The operator counts an accepted submission, including native scheduling, as a published task.
export function publicationState(state) {
  return ['scheduled','submitted','manual'].includes(state) ? 'published' : state;
}
export const stateOf = job => publicationState(job.publication?.state || job.status);
export const isPublished = job => stateOf(job) === 'published';
export const needsExecution = state => ['pending','prepared','planned','awaiting_receipt','failed'].includes(state);
export const articleQuantity = job => job.kind === 'manual' ? job.quantity : 1;
export const countArticles = jobs => jobs.reduce((sum, job) => sum + articleQuantity(job), 0);

export function beijingDay(value) {
  if (value == null || value === '') return null;
  const local = typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(value);
  const time = typeof value === 'number' ? value : Date.parse(local ? value + '+08:00' : value);
  return Number.isFinite(time) ? new Date(time + 8 * 3600000).toISOString().slice(0, 10) : null;
}

export function publicationDay(publication) {
  if (publication?.state === 'published') return publication.recordedDay || beijingDay(publication.at);
  if (publication?.state === 'withdrawn') return beijingDay(publication.updatedAt);
  return null;
}

// Closed work follows the queue's record date, even if the task was edited another day.
export function queueTaskDay(job, publication = job.publication) {
  const state = publicationState(publication?.state || job.status);
  if (!needsExecution(state)) return publicationDay(publication);
  if (job.kind === 'manual') return job.day;
  return publication?.plannedDay || beijingDay(publication?.updatedAt || job.updatedAt || job.createdAt);
}

export function jobsByDraft(jobs) {
  const groups = new Map();
  for (const job of jobs) {
    if (!job.draftId) continue;
    if (!groups.has(job.draftId)) groups.set(job.draftId, []);
    groups.get(job.draftId).push(job);
  }
  return groups;
}

export function publicationCounts(jobs) {
  const counts = Object.fromEntries(Object.keys(publicationLabels).map(key => [key,0]));
  for (const job of jobs) counts[stateOf(job)] += articleQuantity(job);
  return counts;
}
