import { needsExecution, publicationLabels, publicationState } from './publication.mjs';

const datePattern = /^\d{4}-\d{2}-\d{2}$/;

export function queueFilters(params) {
  const requested = publicationState(params.get('status'));
  const known = Object.hasOwn(publicationLabels, requested);
  const historical = known ? !needsExecution(requested) : params.get('view') === 'history';
  const mode = historical ? 'history' : 'work';
  return {
    mode, status: known ? requested : 'all',
    day: (historical || params.get('view') === 'work') && datePattern.test(params.get('day')) ? params.get('day') : '',
    platform: params.get('platform') || '', q: params.get('q') || '',
    page: positivePage(params.get('page')), batchPage: positivePage(params.get('batchPage')),
  };
}

export function queueHref({ mode = 'work', status = 'all', day, platform, q, page, batchPage } = {}) {
  const params = new URLSearchParams();
  if (mode === 'history' || day) params.set('view', mode);
  if (status !== 'all') params.set('status', status);
  if (day) params.set('day', day);
  if (platform) params.set('platform', platform);
  if (q) params.set('q', q);
  if (page > 1) params.set('page', page);
  if (batchPage > 1) params.set('batchPage', batchPage);
  return params.size ? '#queue?' + params : '#queue';
}

function positivePage(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : 1;
}

export function paginate(items, requestedPage, size) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const page = Math.min(positivePage(requestedPage), pages);
  const start = (page - 1) * size;
  return { items: items.slice(start, start + size), matched: items.length, page, pages };
}
