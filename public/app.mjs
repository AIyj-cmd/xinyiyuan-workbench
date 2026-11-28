import { beijingDay, countArticles, publicationDay, queueTaskDay, publicationLabels, stateOf, isPublished, jobsByDraft, needsExecution } from './publication.mjs';
import { paginate, queueFilters, queueHref } from './queue-list.mjs';
import { icon } from './icons.mjs';
import { boardChartData, drawBoardCharts } from './board-charts.mjs';
import { mountActivityScroll } from './board-activity.mjs';
import { mountPlatformBatch } from './baijiahao-batch.mjs';
import { runBadge } from './queue-execution.mjs';
import { openBilibiliOperator } from './bilibili-operator.mjs';
import { showModelSettings } from './model-settings.mjs';
import { renderMarkdown } from './markdown.mjs';
import { openSkillReader } from './skill-reader.mjs';
import { showBrandFacts } from './brand-facts.mjs';
import { showDraftTrash } from './draft-trash.mjs';
import { createWordImporter } from './word-import.mjs';
import { mountWorkload } from './workload.mjs';
import { mountMail } from './official-mail.mjs';
import { clearLegacyInteractionBuffer } from './interaction-log.mjs';
import { mountLogs } from './logs.mjs';
import { mountInsights } from './insights.mjs';
import { mountMonitor } from './monitor.mjs';
import {
  confirmBrowserAccount, isCurrentCheck, readBrowserCheckHistory, readBrowserHealth,
  rememberBrowserChecks, startBrowserHealth,
} from './browser-login.mjs';

const main = document.querySelector('main');
clearLegacyInteractionBuffer();
const modal = document.querySelector('#modal');
const modalContent = document.querySelector('#modal-content');
const fileInput = document.querySelector('#md-import');
const toast = document.querySelector('#toast');
const statuses = {
  pending: '待处理',
  prepared: '待发布',
  published: '已发布',
  failed: '需处理',
};
const routeNames = {
  overview: '发布工作台',
  insights: '监测看板',
  drafts: '稿件库',
  queue: '发布队列',
  platforms: '平台与 Skill',
  workload: '我的工作量统计',
  mail: '官网邮件',
  logs: '日志中心',
  monitor: '数据监测',
};
const queueStatuses = publicationLabels;
const dateFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone:'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});
const clockFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone:'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const weekdayFormatter = new Intl.DateTimeFormat('zh-CN', { timeZone:'Asia/Shanghai', weekday: 'short' });
let workspace;
let loadError = '';
let toastTimer;
let importedDraft;
let search = '';
let draftState = 'all';
let draftSearchTimer;
let draftListRequest;
let queueRequest;
let queueSearchTimer;
let previousRoute;
let featuredDraftId;
let busy = false;
let disconnectCharts;
let disconnectActivity;
let overviewChartData;
let overviewDate = '';
let workloadView;
let mailView;
let logsView;
let monitorView;
let insightsView;
let browserChecks = new Map();
let browserHistory = readBrowserCheckHistory();
let browserCheckState = '';
let browserBatch = null;
let startingBrowserHealth = false;
let authorizationSince = 0;
let browserCheckNotice = '';
let browserPollTimer;
let readingBrowserChecks = false;
let readingSkills = false;
let queuedBrowserRefresh = false;
let browserReadFailures = 0;
const editorBuffers = new Map();

const escapeCharacters = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (match) => escapeCharacters[match]);
const byDraft = (id) => workspace.drafts.find((draft) => draft.id === id);
const byJob = (id) => workspace.jobs.find((job) => job.id === id);
const byPlatform = id => workspace.platforms.find(p => p.id === id) || workspace.removedPlatforms?.find(p => p.id === id);
function recordPlatforms() {
  const used = new Set(workspace.jobs.map(j => j.platformId));
  return [...workspace.platforms, ...(workspace.removedPlatforms || []).filter(p => used.has(p.id))];
}
const platformBinding = (id) => (workspace.bindings ?? []).find((binding) => binding.platformId === id);
const verifiedBindingCount = () => (workspace.bindings ?? []).filter((binding) => binding.source === 'chrome').length;
const shortDate = (value) => dateFormatter.format(new Date(value));
const reportFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone:'Asia/Shanghai', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23',
});
const reportTime = value => reportFormatter.format(new Date(value));
const receiptClock = new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
let publicationReadError = '';
function showReadError(message) {
  publicationReadError=message;
  const note=document.querySelector('[data-publication-read-error]');
  if (note) { note.hidden=!message; note.textContent=message; }
}
function readNotice() {
  return `<p class="publication-note" data-publication-read-error role="status" ${publicationReadError ? '' : 'hidden'}>${escape(publicationReadError)}</p>`;
}

function updateClock() {
  const now = new Date();
  const day = beijingDay(now.getTime());
  const label = clockFormatter.format(now);
  const clock = document.querySelector('.clock-time');
  if (clock.textContent !== label || clock.dataset.day !== day) {
    document.querySelector('.clock-date').textContent = day.slice(5).replace('-','/') + ' ' + weekdayFormatter.format(now);
    clock.textContent = label;
    clock.dateTime = day + 'T' + label + '+08:00';
    clock.dataset.day = day;
  }
  if (overviewDate && overviewDate !== day) render();
  const summary = document.querySelector('#queue-today');
  if (summary?.dataset.day && summary.dataset.day !== day) refreshQueueList();
}

function draftHasChanges(id) {
  const edited = editorBuffers.get(id);
  const saved = byDraft(id);
  return Boolean(edited && Object.keys(edited).some((key) => edited[key] !== saved?.[key]));
}

function route() {
  const [path, query] = location.hash.slice(1).split('?');
  const [page, id] = path.split('/');
  const params = new URLSearchParams(query);
  return {
    page: Object.hasOwn(routeNames, page) ? page : 'overview',
    id: id || '',
    nextQueue: params.get('next') === 'queue',
    apiSettings: params.get('settings')==='api',
    insightWeek: page === 'insights' ? params.get('week') : null,
    monitorQuestions: page === 'monitor' && params.get('view') === 'questions',
    monitorReports: page === 'monitor' && params.get('view') === 'reports',
    queueDraft: params.get('draft'),
    queueJob: params.get('job'),
    queue: queueFilters(params),
    queueBack: params.get('back'),
    bind: params.get('bind'),
    restore: params.get('restore'),
    addPlatform: params.has('add'),
    checked: params.get('checked'),
    batch: params.get('batch'),
    skill: params.get('skill'),
    file: params.get('file'),
  };
}

const go = (hash) => {
  if (location.hash === '#' + hash) render();
  else location.hash = hash;
};

async function api(path, options = {}) {
  const trace=options.trace||(options.method&&options.method!=='GET'?crypto.randomUUID():'');
  const response = await fetch('/api/' + path, {
    method: options.method ?? 'GET',
    signal: options.signal,
    headers: { ...(options.file ? { 'Content-Type': 'application/octet-stream' } : options.data ? { 'Content-Type': 'application/json' } : {}),
      ...(trace?{'x-workbench-action':trace}:{}), ...options.headers },
    body: options.file ?? (options.data ? JSON.stringify(options.data) : undefined),
  });
  if (response.status === 204) return;
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const error = new Error(data?.error || '工作台暂时无法处理此请求，请重试。');
    error.status = response.status;
    throw error;
  }
  return data;
}

let publicationRequest;
async function refreshPublicationView() {
  const page=route();
  if (page.page === 'overview' && document.visibilityState === 'visible') updateClock();
  if (page.page === 'workload' && document.visibilityState === 'visible') return workloadView?.refresh();
  if (page.page === 'mail' && document.visibilityState === 'visible') return mailView?.refresh();
  if (page.page === 'logs' && document.visibilityState === 'visible') return logsView?.refresh();
  if (!workspace || document.visibilityState!=='visible' || !['overview','drafts','queue'].includes(page.page)) return;
  if (publicationRequest) return publicationRequest;
  const original=workspace;
  const originalDrafts=workspace.drafts;
  const knownDrafts=new Set(originalDrafts.map(draft=>draft.id));
  const before=JSON.stringify(workspace.jobs);
  publicationRequest=(async()=>{
    const {jobs,draftIds}=await api('publications',{signal:AbortSignal.timeout(7000)});
    const active=new Set(draftIds ?? knownDrafts);
    const added=[...active].some(id=>!knownDrafts.has(id));
    const libraryChanged=added || active.size!==knownDrafts.size;
    const drafts=added ? (await api('drafts',{signal:AbortSignal.timeout(7000)})).drafts :
      libraryChanged ? originalDrafts.filter(draft=>active.has(draft.id)) : originalDrafts;
    if (publicationReadError) showReadError('');
    if (workspace!==original || workspace.drafts!==originalDrafts || JSON.stringify(workspace.jobs)!==before) return;
    if (!libraryChanged && before===JSON.stringify(jobs)) return;
    if (jobs.some(j => !byPlatform(j.platformId))) {
      await syncPlatformCatalog();
      if (workspace !== original) return;
    }
    workspace.jobs=jobs;
    workspace.drafts=drafts;
    const current=route();
    if (current.page==='overview') render();
    if (current.page==='drafts' && !current.id) refreshDraftList();
    if (current.page==='drafts' && knownDrafts.has(current.id) && !active.has(current.id) && !editorBuffers.has(current.id)) go('drafts');
    if (current.page==='queue' && !current.id) refreshQueueList();
    const detail=document.querySelector('[data-detail-progress]');
    if(detail)detail.innerHTML=draftPublication(jobs.filter(j=>j.draftId===detail.dataset.detailProgress),true);
    updateQueueChip();
  })().catch(()=>{
    showReadError('本地回执暂时无法读取，正在显示上次结果。');
  }).finally(()=>{publicationRequest=null;});
  return publicationRequest;
}

async function refresh() {
  workspace = await api('workspace');
  const verified = (workspace.bindings ?? []).filter((binding) => binding.source === 'chrome')
    .map(({ platformId, checkedAt }) => ({ platformId, checkedAt, status: 'signed-in' }));
  browserHistory = rememberBrowserChecks(browserHistory, verified);
  loadError = '';
}

function cacheDraft(draft) {
  workspace.drafts = [draft, ...workspace.drafts.filter((item) => item.id !== draft.id)];
}

function rememberDraft(draft, created = false) {
  const index = workspace.drafts.findIndex(item => item.id === draft.id);
  if (created || index < 0) cacheDraft(draft);
  else workspace.drafts[index] = draft;
}

const openWordImport = createWordImporter({
  showDialog,
  inspect: file => api('drafts/inspect-word?' + new URLSearchParams({filename:file.name}), {method:'POST', file}),
  upload: (file,trace) => api('drafts/import-word?' + new URLSearchParams({ filename: file.name }), { method: 'POST', file, trace }),
  saveToList: rememberDraft,
  updateList: () => refreshDraftList(),
});

function cacheJobs(jobs) {
  const updated = new Map(workspace.jobs.map((job) => [job.id, job]));
  for (const {receipt, ...job} of jobs) updated.set(job.id, job);
  workspace.jobs = [...updated.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function notify(message) {
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.add('visible');
  toastTimer = setTimeout(() => {
    toast.classList.remove('visible');
    toast.textContent = '';
  }, 4200);
}

function button(label, action, { glyph = '', variant = 'secondary', id = '', extra = '' } = {}) {
  return `<button type="button" class="btn ${variant}" data-action="${action}" ${id ? `data-id="${escape(id)}"` : ''} ${extra}>${glyph ? icon(glyph) : ''}${label}</button>`;
}

function actionLink(label, href, { glyph = '', variant = 'secondary', external = false } = {}) {
  return `<a class="btn ${variant}" href="${escape(href)}" ${external ? 'target="_blank" rel="noopener noreferrer"' : ''}>${glyph ? icon(glyph) : ''}${label}</a>`;
}

function platformMark(platform) {
  const id = escape(platform.id);
  if (platform.custom) {
    const favicon = new URL('/favicon.ico', platform.url).href;
    return `<span class="platform-mark custom-platform-mark" aria-hidden="true">${icon('globe')}<img data-site-icon src="${escape(favicon)}" alt="" referrerpolicy="no-referrer" width="32" height="32"></span>`;
  }
  return `<img class="platform-mark mark-${id}" src="/platform-icons/${id}.png" width="32" height="32" alt="">`;
}

document.addEventListener('error', event => {
  if (event.target.matches?.('[data-site-icon]')) event.target.hidden = true;
}, true);

function statusPill(status, label = queueStatuses[status]) {
  return `<span class="status status-${escape(status)}">${escape(label)}</span>`;
}

function updateQueueChip() {
  const day = route().page === 'overview' ? beijingDay(Date.now()) : null;
  const remaining = workspace.jobs.filter(job=>needsExecution(stateOf(job)) && (!day || queueTaskDay(job)===day)).length;
  document.querySelector('#queue-chip').textContent = (day ? '今日待执行 ' : '待执行 ') + remaining + ' 条';
}

function showBatchProgress(id, state) {
  const summary = workspace.execution;
  if (!summary) return;
  const batch = summary.batches.find(b => b.id === id);
  if (batch) { batch.state = state.state; batch.confirmed = state.confirmed; }
  summary.receipts = [...summary.receipts.filter(r => r.batch !== id), ...state.receipts];
  updateQueueChip();
}

function skillStatus(platform, interactive = true) {
  const id = escape(platform.id);
  const label = platform.skillAvailable ? 'Skill 已接入' : 'Skill 待接入';
  if (!interactive) return `<span data-platform-skill="${id}" data-label-only>${label}</span>`;
  if (!platform.skillAvailable) return `<span class="status status-pending" data-platform-skill="${id}">${label}</span>`;
  return `<button type="button" class="status status-published skill-entry" data-platform-skill="${id}" data-action="read-skill" data-id="${id}" aria-haspopup="dialog" aria-controls="modal" aria-label="${label}，查看${escape(platform.name)} Skill 内容">${label}</button>`;
}

function skillDirectorySummary(platforms) {
  const ready = platforms.filter(p => p.skillAvailable).length;
  return `${platforms.length} 个平台 · ${ready} 个已接入 · ${platforms.length - ready} 个待接入`;
}

function showSkillDirectory(platforms, focusId) {
  const entries = platforms.map(p => `<li><button type="button" data-action="read-skill" data-id="${escape(p.id)}" ${p.skillAvailable ? '' : 'disabled'}>
    ${platformMark(p)}<span class="skill-directory-label"><strong>${escape(p.name)}</strong>${skillStatus(p, false)}</span>
    ${icon('chevron')}</button></li>`).join('');
  const dialog = showDialog('平台 Skill 目录', `<span data-directory-summary role="status">${skillDirectorySummary(platforms)}</span>`,
    `<ul class="skill-directory" aria-label="平台列表">${entries}</ul>`, 'skill-dialog');
  const previous = focusId && dialog.querySelector(`.skill-directory button[data-id="${CSS.escape(focusId)}"]:enabled`);
  (previous || dialog.querySelector('[data-action="close"]')).focus();
}

function updateSkillChip() {
  const chip = document.querySelector('#skill-chip');
  const ready = workspace.platforms.filter(platform => platform.skillAvailable).length;
  const label = `Skill 目录 ${ready}/${workspace.platforms.length} 已接入`;
  const count = chip.querySelector('[role="status"]');
  if (count.textContent !== label) {
    count.textContent = label;
    chip.setAttribute('aria-label', label + '，查看全部平台');
  }
  chip.title = '查看全部平台的 Skill 目录';
  chip.hidden = false;
}

function updatePlatformSkills(platforms) {
  for (const { id, skillAvailable } of platforms) {
    const platform = byPlatform(id);
    if (!platform || platform.skillAvailable === skillAvailable) continue;
    platform.skillAvailable = skillAvailable;
    for (const badge of document.querySelectorAll(`[data-platform-skill="${CSS.escape(id)}"]`)) {
      const entry = badge.closest('.skill-directory button');
      if (entry) {
        if (!skillAvailable && entry === document.activeElement) modal.querySelector('[data-action="close"]').focus();
        entry.disabled = !skillAvailable;
      }
      badge.outerHTML = skillStatus(platform, !badge.hasAttribute('data-label-only'));
    }
    if (supportsBatch(id)) {
      const command = modal.querySelector('[data-action="copy-draft-command"]');
      if (command && byJob(command.dataset.id)?.platformId === id) command.hidden = !skillAvailable;
    }
  }
  const summary = modal.querySelector('[data-directory-summary]');
  if (summary) {
    const text = skillDirectorySummary(platforms);
    if (summary.textContent !== text) summary.textContent = text;
  }
  updateSkillChip();
}

async function syncPlatformCatalog() {
  const current = workspace;
  const catalog = await api('platforms?catalog=1', { signal: AbortSignal.timeout(5000) });
  if (current !== workspace) return;
  const ids = entries => (entries || []).map(p => p.id).join(',');
  const changed = ids(catalog.platforms) !== ids(workspace.platforms) || ids(catalog.removedPlatforms) !== ids(workspace.removedPlatforms)
    || JSON.stringify(catalog.bindings) !== JSON.stringify(workspace.bindings);
  if (!changed) { updatePlatformSkills(catalog.platforms); return; }
  Object.assign(workspace, catalog);
  const currentPage = route();
  if (currentPage.page === 'drafts' && currentPage.id) {
    updateSkillChip();
    document.querySelector('#binding-chip').textContent = '账号 ' + verifiedBindingCount() + '/' + workspace.platforms.length + ' 已绑定';
  } else render();
  const picker = modal.open && modal.querySelector('#queue-form .choice-grid');
  if (picker) {
    if (!workspace.platforms.length) { void queueDialog(); return; }
    const selected = new Set([...picker.querySelectorAll(':checked')].map(input => input.value));
    picker.innerHTML = platformChoices(selected);
    modal.querySelector('#select-all').checked = workspace.platforms.every(p => selected.has(p.id));
  }
  if (modal.open && modal.querySelector('.skill-directory')) showSkillDirectory(workspace.platforms, document.activeElement?.dataset.id);
}

async function refreshVisibleSkills() {
  if (!workspace || document.visibilityState !== 'visible' || readingSkills) return;
  readingSkills = true;
  try {
    await syncPlatformCatalog();
  } catch (error) {
    console.warn('暂时无法刷新 Skill 接入状态，将在下次同步时重试。', error);
  } finally {
    readingSkills = false;
  }
}

function bindingStatus(binding) {
  if (binding?.source === 'chrome') return '<span class="status status-published">已绑定</span>';
  return binding
    ? '<span class="status status-prepared">旧登记 · 待确认</span>'
    : '<span class="status status-pending">未绑定</span>';
}

const pendingCheck = (id) => browserBatch?.state === 'running' && browserBatch.platformIds.includes(id)
  && !browserBatch.completedIds.includes(id);

function currentAccountCheck(id) {
  const check = browserChecks.get(id);
  if (pendingCheck(id) || !isCurrentCheck(check) || check.status !== 'signed-in') return null;
  const idFromSettings = id === 'baijiahao' && check.reason === 'baijiahao-account-settings'
    && /^\d{5,30}$/.test(check.identity?.accountId ?? '');
  return check.identity?.accountName || idFromSettings ? check : null;
}

function accountToConfirm(id) {
  const check = currentAccountCheck(id);
  if (!check) return null;
  const binding = platformBinding(id);
  if (binding?.source === 'chrome' && (!check.identity.accountName || check.identity.accountName === binding.accountName)
      && (!check.identity.accountId || check.identity.accountId === binding.accountId)) return null;
  return check;
}

const accountActionLabel = (id) => accountToConfirm(id) ? '确认绑定' : '账号详情';

function browserStatus(platform) {
  if (platform.custom) return '<span class="status status-pending">核验待接入</span>';
  if (pendingCheck(platform.id)) return '<span class="status status-prepared">核验中</span>';
  const liveCheck = browserChecks.get(platform.id);
  const current = isCurrentCheck(liveCheck);
  const check = current ? liveCheck : browserHistory.get(platform.id);
  if (!check) return '<span class="status status-pending">未检查</span>';
  const labels = {
    'signed-in': ['published', !current || currentAccountCheck(platform.id) ? '已登录' : '已登录 · 待读取账号'],
    'signed-out': ['failed', '未登录'],
    unknown: ['prepared', '待核验'],
  };
  const [tone, label] = labels[check.status];
  const time = clockFormatter.format(new Date(check.checkedAt));
  return `<span class="status status-${current ? tone : 'pending'}">${current ? label : '上次' + label}</span>
    <time datetime="${escape(check.checkedAt)}">${current ? time + ' 核验' : shortDate(check.checkedAt) + ' ' + time}</time>`;
}

const checkReasons = {
  'permission-denied': '需要在 Chrome 中授权此渠道。',
  challenge: '页面要求安全验证，请在创作后台完成后重试。',
  'navigation-timeout': '后台打开超时，可单独重试。',
  'page-changed': '后台页面发生跳转，可单独重试。',
  'conflicting-session': '创作后台和账号中心的登录状态不一致，请在账号中心核对。',
  'script-permission': '扩展无法读取此页，请检查 Chrome 网站访问权限。',
  'script-error': '暂时无法读取后台页面。',
  'script-timeout': '读取超时，可单独重试。',
  loading: '后台仍在加载，可单独重试。',
  'insufficient-evidence': '页面暂未显示足够的登录信息。',
};

function browserAccount(platform) {
  if (pendingCheck(platform.id)) return '';
  const check = browserChecks.get(platform.id);
  if (!isCurrentCheck(check)) return '';
  const candidate = accountToConfirm(platform.id);
  if (candidate) {
    const { accountName, accountId } = candidate.identity;
    return `<dl class="platform-account browser-account"><div><dt>${accountName ? '当前账号' : '百家号 ID'}</dt><dd>${escape(accountName || accountId)}</dd></div></dl>`;
  }
  if (check.status !== 'unknown') return '';
  const hint = Object.hasOwn(checkReasons, check.reason) ? checkReasons[check.reason] : '此渠道暂未核验完成，可单独重试。';
  return `<p class="browser-check-detail">${hint}</p>`;
}

function browserHealthMessage(health) {
  if (browserBatch?.state === 'running') {
    const name = byPlatform(browserBatch.currentPlatformId)?.name;
    return `${name ? '正在核验' + name : '正在核验渠道'}（${browserBatch.completedIds.length}/${browserBatch.platformIds.length}）`;
  }
  if (!health && browserHistory.size) return '显示上次核验结果。连接 Chrome 扩展后可更新。';
  if (!health) return '未连接账号核验扩展。已安装时请到 Chrome 扩展程序页重新加载。';
  if (browserBatch?.state === 'interrupted') return '上次体检中断，已完成的结果仍可查看。';
  if (!browserChecks.size && browserHistory.size) return '显示上次核验结果。点「一键体检」可更新。';
  if (!browserChecks.size) return '使用你已经登录的 Chrome 检查创作后台。';
  const checks = [...browserChecks.values()];
  const signedIn = checks.filter(({ status }) => status === 'signed-in').length;
  const signedOut = checks.filter(({ status }) => status === 'signed-out').length;
  return `最近 15 分钟 · 已登录 ${signedIn} · 未登录 ${signedOut} · 待核验 ${checks.length - signedIn - signedOut}`;
}

function updateBrowserCheckView() {
  if (!workspace) return;
  for (const slot of document.querySelectorAll('[data-browser-status]')) {
    const platform = byPlatform(slot.dataset.browserStatus);
    if (platform) slot.innerHTML = browserStatus(platform);
  }
  for (const slot of main.querySelectorAll('[data-browser-account]')) {
    const platform = byPlatform(slot.dataset.browserAccount);
    if (platform) slot.innerHTML = browserAccount(platform);
  }
  for (const control of document.querySelectorAll('[data-action="bind-platform"]')) {
    control.textContent = accountActionLabel(control.dataset.id);
  }
  const feedback = main.querySelector('#browser-check-feedback');
  const message = browserCheckNotice || browserCheckState;
  if (feedback && feedback.textContent !== message) feedback.textContent = message;
  const running = browserBatch?.state === 'running';
  const progress = main.querySelector('#browser-health-progress');
  if (progress) {
    progress.hidden = !running;
    if (running) {
      progress.max = browserBatch.platformIds.length;
      progress.value = browserBatch.completedIds.length;
    }
  }
  for (const control of document.querySelectorAll('[data-action="browser-health"]')) {
    control.disabled = startingBrowserHealth || running;
  }
  updateBindingDialog();
}

function scheduleBrowserHealthPoll() {
  clearTimeout(browserPollTimer);
  if (document.visibilityState === 'visible' && (browserBatch?.state === 'running' || authorizationSince)) {
    browserPollTimer = setTimeout(() => void refreshBrowserChecks(), 1_400);
  }
}

async function refreshBrowserChecks() {
  if (readingBrowserChecks) {
    queuedBrowserRefresh = true;
    return;
  }
  readingBrowserChecks = true;
  const health = await readBrowserHealth();
  const enabled = new Set(workspace.platforms.filter(p => !p.custom).map(p => p.id));
  browserChecks = new Map((health?.checks ?? []).filter(check => enabled.has(check.platformId)).map(check => [check.platformId, check]));
  browserHistory = rememberBrowserChecks(browserHistory, [...browserChecks.values()]);
  if (health || browserBatch?.state !== 'running' || ++browserReadFailures >= 3) {
    browserBatch = health?.batch ?? null;
    browserReadFailures = 0;
  }
  if (authorizationSince && (Date.parse(browserBatch?.startedAt) >= authorizationSince || Date.now() - authorizationSince > 120_000)) {
    authorizationSince = 0;
    browserCheckNotice = '';
  }
  browserCheckState = browserHealthMessage(health);
  readingBrowserChecks = false;
  updateBrowserCheckView();
  if (queuedBrowserRefresh) {
    queuedBrowserRefresh = false;
    void refreshBrowserChecks();
  }
  scheduleBrowserHealthPoll();
}

async function runBrowserHealth(id) {
  if (busy || startingBrowserHealth || browserBatch?.state === 'running') return;
  const targets = workspace.platforms.filter(p => !p.custom).map(p => p.id);
  if (!targets.length || (id && !targets.includes(id))) return;
  const subset = !id && workspace.removedPlatforms?.some(p => !p.custom);
  const details = modal.open ? modal.querySelector('#binding-details') : null;
  const startedAt = Date.now();
  startingBrowserHealth = true;
  authorizationSince = 0;
  browserCheckNotice = '正在启动 Chrome 体检…';
  if (details) {
    details.dataset.requested = 'true';
    delete details.dataset.readError;
  } else if (modal.open) modal.close();
  updateBrowserCheckView();
  const response = await startBrowserHealth(id || (subset ? targets.join(',') : undefined));
  if (response?.ok && response.authorizationRequired) {
    authorizationSince = startedAt;
    browserCheckNotice = '请在 Chrome 的授权页允许访问所选后台，体检会自动开始。';
  } else if (response?.ok) {
    browserCheckNotice = '';
  } else {
    browserCheckNotice = '';
    const message = !response && subset && targets.length > 1 ? '请在 Chrome 扩展页重新加载「新亦源账号核验」，以按当前平台列表体检。' :
      response ? 'Chrome 暂时无法启动体检，请重试。' : '请在当前 Chrome 加载「新亦源账号核验」扩展后重试。';
    if (details) details.dataset.readError = message;
    notify(message);
  }
  await refreshBrowserChecks();
  startingBrowserHealth = false;
  updateBrowserCheckView();
}

function refreshVisibleBrowserChecks() {
  if (workspace && document.visibilityState === 'visible'
      && (route().page === 'platforms' || browserBatch?.state === 'running' || authorizationSince)) {
    void refreshBrowserChecks();
  }
}

function focusCheckedPlatform(platformId) {
  const card = document.getElementById('platform-card-' + platformId);
  if (!card) return;
  card.focus({ preventScroll: true });
  card.scrollIntoView({ block: 'nearest' });
}

function expireBrowserChecks() {
  const previous = browserChecks.size;
  for (const [id, check] of browserChecks) {
    if (!isCurrentCheck(check)) browserChecks.delete(id);
  }
  if (browserChecks.size < previous) {
    browserCheckState = '已保留上次核验结果。点「一键体检」可更新。';
    updateBrowserCheckView();
  }
}

function viewHead(title, description = '', actions = '') {
  return `<div class="view-head"><div><h1>${title}</h1>${description ? `<p>${description}</p>` : ''}</div>${actions ? `<div class="actions">${actions}</div>` : ''}</div>`;
}

function emptyState(glyph, title, description, action = '') {
  return `<div class="empty"><div class="empty-icon">${icon(glyph)}</div><strong>${title}</strong><p>${description}</p>${action}</div>`;
}

function featureCard(draft, drafts, jobs, daily) {
  const latestByPlatform = new Map();
  for (const job of jobs) {
    if (!latestByPlatform.has(job.platformId)) latestByPlatform.set(job.platformId, job);
  }
  const draftPublished = [...latestByPlatform.values()].filter(isPublished).length;
  const draftHref = draft ? '#drafts/' + draft.id : workspace.drafts.length ? '#drafts' : '#drafts/new';
  const draftTabs = drafts.map((item) => ({
    item, time: shortDate(item.updatedAt).replace(/^.*?\//, '') + ' ' + clockFormatter.format(new Date(item.updatedAt)),
  }));
  return `<section class="panel feature-panel" aria-labelledby="feature-heading">
    <div class="feature-stage">
      <a class="feature-cover" href="${escape(draftHref)}" aria-label="${draft ? '编辑所选稿件' : '打开稿件库'}">
        <span class="cover-tag">${draft ? 'GEO 稿件' : '稿件库'}</span>
        <span class="cover-title">${draft ? escape(draft.title) : '新亦源<br>GEO 稿件'}</span>
        <span class="cover-rule" aria-hidden="true"></span>
        <span class="cover-footer">${draft ? '新亦源 GEO' : '新亦源鞋服云仓'}</span>
      </a>
      ${draft ? `<span class="cover-status"><i class="mini-dot tone-${draftPublished ? 'published' : 'pending'}" aria-hidden="true"></i>${latestByPlatform.size ? '本稿今日 ' + draftPublished + '/' + latestByPlatform.size + ' 个渠道已发布' : '本稿今日尚未排期'}</span>` : ''}
    </div>
    <div class="feature-main">
      ${drafts.length > 1 ? `<div class="feature-switch" role="group" aria-label="切换工作台稿件">
        ${draftTabs.map(({ item, time }) => {
          const sameMinute = draftTabs.filter((tab) => tab.time === time).length > 1;
          const visibleLabel = sameMinute ? [...item.title].slice(0, 8).join('') : time;
          return `<button class="feature-tab" type="button" data-action="feature-draft" data-id="${escape(item.id)}" aria-pressed="${item.id === draft.id}" aria-label="${escape(item.title)}，${time}" title="${escape(item.title)}"><i class="mini-dot tone-${item.id === draft.id ? 'published' : 'pending'}" aria-hidden="true"></i>${escape(visibleLabel)}</button>`;
        }).join('')}
      </div>` : ''}
      <p class="feature-kicker">${draft ? '选中稿件' : 'GEO 发稿'}</p>
      <h2 id="feature-heading">${draft ? escape(draft.title) : '从稿件库开始'}</h2>
      ${draft?.summary ? `<p class="feature-subtitle">${escape(draft.summary)}</p>` : ''}
      <p class="feature-meta">${draft ? '更新于 ' + shortDate(draft.updatedAt) + (jobs.length ? '，今日渠道任务' : '') : '可从稿件库选稿或新建稿件'}</p>
      <div class="feature-platforms" aria-label="该稿件今天的渠道任务">
        ${workspace.platforms.map((platform) => {
          const job = latestByPlatform.get(platform.id);
          const label = platform.name + (job ? '，' + publicationLabels[stateOf(job)] : '，暂无任务');
          return `<button type="button" class="channel feature-channel" data-action="${job ? 'job' : 'platform'}" data-id="${escape(job?.id ?? platform.id)}" title="${escape(label)}" aria-label="${escape(label)}">${platformMark(platform)}<span class="feature-channel-name">${platform.id === 'website' ? '官网' : escape(platform.shortName)}</span>${job ? `<span class="feature-status tone-${escape(stateOf(job))}">${publicationLabels[stateOf(job)]}</span>` : ''}</button>`;
        }).join('')}
      </div>
      <div class="actions feature-actions">
        ${draft ? button('创建任务', 'queue-draft', { id: draft.id, variant: 'primary' }) + actionLink('新建稿件', '#drafts/new') +
          button('导入 Markdown', 'import', { variant: 'subtle' }) :
          actionLink(workspace.drafts.length ? '打开稿件库' : '新建稿件', draftHref, { glyph: 'plus', variant: 'primary' }) + button('导入 Markdown', 'import')}
      </div>
      <dl class="feature-stats" aria-label="今日全部渠道的发布队列">
        <div><dt>今日安排渠道</dt><dd>${daily.arrangedChannels}<small>个</small></dd></div>
        <div><dt>今日待发布</dt><dd>${daily.pendingArticles}<small>篇</small></dd></div>
        <div><dt>今日已发布</dt><dd>${daily.todayCounts.published}<small>篇</small></dd></div>
      </dl>
    </div>
  </section>`;
}

function boardSummary(chartData) {
  const {day, days, latestPublished, monthTotal, todayCounts: counts} = chartData;
  const articleTotal = countArticles(chartData.todayJobs);
  const monthDay = iso => Number(iso.slice(5,7)) + '月' + Number(iso.slice(8)) + '日';
  const activePlatforms = recordPlatforms().filter(p => chartData.channels.get(p.id).week > 0);
  const publishedLink = queueHref({mode:'history',status:'published',day});
  const thisWeek = days.reduce((sum, d) => sum + d.total, 0);
  return `<section class="panel board-summary" aria-labelledby="summary-title">
    <div class="board-section-head"><h2 id="summary-title">今日发布进度 <time datetime="${day}">${monthDay(day)}</time></h2>
      ${button('补录发布数量', 'record-manual', { glyph:'plus', variant:'subtle', extra:'aria-haspopup="dialog"' })}</div>
    ${readNotice()}
    <p class="summary-number" data-published-count><a href="${escape(publishedLink)}" aria-label="查看今日已发布的 ${counts.published} 篇记录">${counts.published}</a><small> 篇已发布 / 今日共 ${articleTotal} 篇</small></p>
    ${articleTotal ? `<progress class="feature-progress" aria-label="已发布篇数" value="${counts.published}" max="${articleTotal}"></progress>` : ''}
    <div class="publication-breakdown" aria-label="渠道任务状态明细">${Object.entries(counts).filter(([state,n])=>state!=='published' && n).map(([state,n])=>
      `<a href="${escape(queueHref({mode:needsExecution(state) ? 'work' : 'history',status:state,day}))}" class="summary-pill">${publicationLabels[state]} <strong>${n}</strong></a>`).join('')}</div>
    <div class="summary-pills">
      <span class="summary-pill tone-published">近 7 天 <strong>+${thisWeek}</strong></span>
      <span class="summary-pill tone-published">近 30 天 <strong>+${monthTotal}</strong></span>
    </div>
    <figure class="board-chart">
      <figcaption class="chart-head" id="daily-chart-caption">
        <strong class="chart-label-title">近 7 天每日发布</strong>
        ${latestPublished ? `<span class="chart-day">${latestPublished.key === day ? '今天' : latestPublished === days.at(-2) ? '昨天' : '最近发布'} <time datetime="${latestPublished.key}">${monthDay(latestPublished.key)}</time> · <b>${latestPublished.total} 篇</b></span>
          <ul class="chart-legend" aria-label="${monthDay(latestPublished.key)}各渠道发布量">
            ${activePlatforms.map(p => `<li class="chart-legend-item mark-${escape(p.id)}" title="${escape(p.name)}"><i class="chart-swatch" aria-hidden="true"></i>${platformMark(p)}<span>${escape(p.shortName)} ${latestPublished.counts.get(p.id) || 0} 篇</span></li>`).join('')}
          </ul>` : ''}
      </figcaption>
      <canvas class="daily-canvas" data-daily-chart role="img" aria-label="近 7 天按渠道统计的发布数量，共 ${thisWeek} 篇。今天 ${counts.published} 篇。" aria-describedby="daily-chart-caption"></canvas>
      ${thisWeek
        ? '<button class="chart-caption text-button" type="button" data-action="chart-data">查看近 7 天发稿明细</button>'
        : '<p class="chart-caption">近 7 天暂无发布记录</p>'}
    </figure>
  </section>`;
}

function boardActivity({ day, publishedJobs, todayCounts }) {
  const notes = publishedJobs.map(job => {
    const platform = byPlatform(job.platformId);
    return `<li class="board-note" data-id="${escape(job.id)}"><strong>${escape(job.title)}</strong>
      <span>${platformMark(platform)}${escape(platform.name)}${job.kind === 'manual' ? ' · 手动 ' + job.quantity + ' 篇' : ''} · ${queueRecordTime(job)}</span></li>`;
  }).join('');
  const history = queueHref({ mode: 'history', status: 'published', day });
  return `<section class="panel board-activity" aria-labelledby="activity-title">
    <div class="board-section-head"><h2 id="activity-title">今日已发布文章</h2>
      <div class="activity-controls"><span>${todayCounts.published} 篇</span>${notes ? '<button type="button" class="activity-motion" aria-controls="activity-feed" aria-label="暂停轮播" title="暂停轮播" hidden></button>' : ''}</div></div>
    ${notes ? '<div class="activity-scroll" id="activity-feed"><div class="activity-reel"><ul class="board-notes">'+notes+'</ul></div></div>' : '<p class="queue-quiet">今天还没有已发布的文章。</p>'}
    <a class="text-link activity-link" href="${escape(history)}">查看今日发布记录 ${icon('chevron')}</a>
  </section>`;
}

function overview(chartData) {
  const {day,todayJobs} = chartData;
  const draftIds = new Set(todayJobs.map(job=>job.draftId).filter(Boolean));
  const recentDrafts = workspace.drafts.filter(item=>draftIds.has(item.id) || beijingDay(item.updatedAt)===day).slice(0,3);
  const draft = recentDrafts.find(item=>item.id===featuredDraftId) ?? recentDrafts[0];
  const jobsForDraft = draft ? todayJobs.filter(job=>job.draftId===draft.id) : [];
  const jobsByChannel = Map.groupBy(todayJobs,job=>job.platformId);
  return `<h1 class="sr-only">发布工作台</h1>
    <div class="board-grid">
      ${featureCard(draft, recentDrafts, jobsForDraft, chartData)}
      ${boardSummary(chartData)}
      ${boardActivity(chartData)}
    </div>
    <section class="board-channels" aria-label="分发渠道">
      ${workspace.platforms.map(platform => {
        const jobs = jobsByChannel.get(platform.id) ?? [];
        const unpublished = countArticles(jobs.filter(job=>needsExecution(stateOf(job))));
        const { today, week } = chartData.channels.get(platform.id);
        return `<button type="button" class="panel channel-card mark-${escape(platform.id)}" data-action="platform" data-id="${escape(platform.id)}" aria-describedby="board-skill-${escape(platform.id)}" aria-label="${escape(platform.name)}，今日 ${jobs.length} 条任务，今日发布 ${today} 篇，近 7 天发布 ${week} 篇，今日待处理 ${unpublished} 篇">
          <span class="sr-only" id="board-skill-${escape(platform.id)}">${skillStatus(platform, false)}</span>
          <span class="channel-card-head">${platformMark(platform)}<strong>${escape(platform.shortName)}</strong></span>
          <strong class="channel-total">${today}<small>今日已发布</small></strong>
          <span class="channel-pills"><span class="tone-published">近 7 天 <b>+${week}</b></span></span>
          <canvas class="channel-spark" data-channel-chart="${escape(platform.id)}" title="近 7 天每日发布量" aria-hidden="true"></canvas>
          <span class="channel-details"><span><small>今日任务</small><strong>${jobs.length}</strong></span><span><small>待处理</small><strong>${unpublished}</strong></span></span>
        </button>`;
      }).join('')}
    </section>`;
}

const draftStatusNames = { unassigned:'未安排', ...publicationLabels };

function draftPublication(jobs = [], detail = false) {
  if (!jobs.length) return '<span class="draft-unassigned">未安排</span>';
  const seen = new Set();
  return jobs.map(job => {
    const state = stateOf(job);
    const key = job.platformId + ':' + state;
    if (!detail && seen.has(key)) return '';
    seen.add(key);
    const report = job.publication;
    const when = report?.at && reportTime(report.at);
    const source = report?.manual ? ' · 本人提交' : '';
    const platform = byPlatform(job.platformId)?.shortName || job.platformId;
    return `<span class="draft-result"><span class="status status-${escape(state)}">${escape(platform)} · ${escape(publicationLabels[state])}</span>${when ? ` <time datetime="${escape(report.at)}">${escape(when)}</time>` : ''}${detail ? escape(source) : ''}${detail && job.url && state==='published' ? ` <a class="text-link" href="${escape(job.url)}" target="_blank" rel="noopener noreferrer">查看文章</a>` : ''}</span>`;
  }).join('');
}

function draftsTable(drafts, total, groups) {
  if (!drafts.length) {
    return emptyState('document', total ? '未找到匹配稿件' : '稿件库还是空的',
      total ? '调整发布状态或搜索词可查看其他稿件。' : '新建稿件，或从本机导入 Word、Markdown 文件。',
      total ? '' : actionLink('新建第一篇稿件', '#drafts/new', { glyph: 'plus' }));
  }
  return `<div class="table-scroll" role="region" aria-label="稿件列表" tabindex="0">
    <table class="drafts-table" role="table"><thead><tr><th scope="col">稿件</th><th scope="col">渠道发布状态</th><th scope="col">更新时间</th><th scope="col">操作</th></tr></thead>
    <tbody>${drafts.map((draft) => `<tr>
      <td class="title-cell"><a href="#drafts/${escape(draft.id)}">${escape(draft.title)}</a>${draft.keywords ? `<small>${escape(draft.keywords)}</small>` : ''}</td>
      <td><div class="draft-results" data-draft-progress="${escape(draft.id)}">${draftPublication(groups.get(draft.id))}</div></td>
      <td><time datetime="${escape(draft.updatedAt)}">${shortDate(draft.updatedAt)}</time></td>
      <td><div class="draft-actions" role="group" aria-label="${escape(draft.title)}的操作">
        ${button('查看', 'view-draft', { id: draft.id, variant: 'subtle', extra: 'aria-haspopup="dialog"' })}
        ${actionLink('编辑', '#drafts/' + draft.id, { variant: 'subtle' })}
        ${button('删除', 'confirm-delete', { id: draft.id, variant: 'danger', extra: 'aria-haspopup="dialog"' })}
        ${button('创建任务', 'queue-draft', { id: draft.id, glyph: 'plus', variant: 'subtle' })}
      </div></td>
    </tr>`).join('')}</tbody></table></div>`;
}

function refreshDraftList(debounce = false) {
  clearTimeout(draftSearchTimer);
  draftListRequest?.abort();
  const rows = document.querySelector('#draft-rows');
  if (!rows) return;
  const query = search.trim();
  const matches = document.querySelector('#draft-matches');
  document.querySelector('[data-action="clear-draft-search"]').hidden = !search;
  const request = draftListRequest = new AbortController();
  rows.setAttribute('aria-busy', 'true');
  if (debounce) {
    matches.textContent = '正在查询 · ';
    rows.replaceChildren();
  }
  async function read() {
    if (!rows.isConnected || request.signal.aborted) return;
    try {
      const suffix = query ? '?' + new URLSearchParams({ q: query }) : '';
      const { drafts, total } = await api('drafts' + suffix, { signal: request.signal });
      if (request.signal.aborted || !rows.isConnected) return;
      if (query) {
        const known = new Map(workspace.drafts.map(draft => [draft.id, draft]));
        for (const draft of drafts) known.set(draft.id, draft);
        workspace.drafts = Array.from(known.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      } else {
        workspace.drafts = drafts;
      }
      document.querySelector('#draft-count').textContent = total;
      const groups=jobsByDraft(workspace.jobs);
      const visible=drafts.filter(draft=>{
        const jobs=groups.get(draft.id) || [];
        return draftState==='all' || (draftState==='unassigned' ? !jobs.length : jobs.some(job=>stateOf(job)===draftState));
      });
      if(workspace.pageSettings?.drafts.sort==='title')visible.sort((a,b)=>a.title.localeCompare(b.title,'zh-CN',{numeric:true}));
      matches.textContent = query || draftState!=='all' ? `找到 ${visible.length} 篇 · ` : '';
      rows.innerHTML = draftsTable(visible,total,groups);
    } catch (error) {
      if (request.signal.aborted || !rows.isConnected) return;
      matches.textContent = '';
      rows.innerHTML = emptyState('document', '稿件列表读取失败', escape(error.message),
        button('重新查询', 'retry-draft-search'));
    } finally {
      if (!request.signal.aborted) rows.removeAttribute('aria-busy');
    }
  }
  if (debounce) draftSearchTimer = setTimeout(read, 120);
  else void read();
}

function draftsView() {
  return `${viewHead('稿件库', '已安排的渠道全部发布成功后，稿件会自动移出。<a class="text-link" href="#queue?status=published">查看已发布记录</a>',
    button('批量导入 Word', 'import-word', { glyph: 'upload', extra: 'aria-haspopup="dialog" aria-controls="modal"' }) +
    button('导入 Markdown', 'import', { glyph: 'upload' }) + actionLink('新建稿件', '#drafts/new', { glyph: 'plus', variant: 'primary' }))}
    <div class="actions draft-tools">
      ${button('品牌事实台账', 'brand-facts', {extra:'aria-haspopup="dialog"'})}
      ${button('回收站', 'draft-trash', {extra:'aria-haspopup="dialog"'})}
    </div>
    <section class="panel list-panel" aria-label="稿件列表">
      <div class="list-toolbar draft-toolbar"><p role="status"><span id="draft-matches"></span>共 <strong id="draft-count">${workspace.drafts.length}</strong> 篇稿件</p>
        <div class="draft-query"><select id="draft-state" aria-label="按稿件发布状态筛选"><option value="all">全部发布状态</option>${Object.entries(draftStatusNames).map(([key,label])=>`<option value="${key}" ${draftState===key?'selected':''}>${label}</option>`).join('')}</select><div class="search-box">${icon('search')}<input id="draft-search" type="search" aria-label="搜索稿件" placeholder="搜索标题、摘要、关键词或正文" value="${escape(search)}"></div>
          ${button('清除搜索', 'clear-draft-search', { variant: 'subtle', extra: search ? '' : 'hidden' })}</div>
      </div>
      ${readNotice()}<div id="draft-rows" aria-busy="true"></div>
    </section>`;
}

function editorView(id) {
  const saved = id !== 'new' ? byDraft(id) : undefined;
  if (id !== 'new' && !saved && !editorBuffers.has(id)) return viewHead('找不到稿件', '这篇稿件可能已被移出稿件库。', actionLink('返回稿件库', '#drafts'));
  const draft = editorBuffers.get(id) ?? saved ?? importedDraft ?? {};
  const forQueue = id === 'new' && route().nextQueue;
  return `<a class="text-link back-link" href="#drafts">稿件库 /</a>
    ${viewHead(id === 'new' ? '新建稿件' : '编辑稿件', saved ? '上次保存于 ' + shortDate(saved.updatedAt) : id === 'new' ? '保存后即可为选定的渠道创建任务。' : '原版本已移出稿件库，可以保存本次修改。',
      saved ? button('创建任务', 'queue-draft', { id, glyph: 'plus' }) : '')}
    <form id="editor-form" class="panel editor" data-id="${escape(id)}" aria-label="稿件编辑">
      <div class="editor-fields">
        <label for="edit-title">标题 <span class="required">必填</span></label>
        <input id="edit-title" name="title" value="${escape(draft.title)}" maxlength="300" placeholder="输入稿件标题" required>
        <div class="field-pair">
          <div class="field"><label for="edit-summary">摘要</label><textarea id="edit-summary" name="summary" rows="2" maxlength="3000" placeholder="概括文章要点">${escape(draft.summary)}</textarea></div>
          <div class="field"><label for="edit-keywords">关键词</label><input id="edit-keywords" name="keywords" value="${escape(draft.keywords)}" maxlength="1000" placeholder="可用逗号分隔多个关键词"></div>
        </div>
      </div>
      <div class="editor-body">
        <div class="editor-toolbar">
          <label for="edit-body">正文</label>
          <div class="segmented" aria-label="正文视图">
            <button type="button" data-action="editor-write" aria-pressed="true">编辑</button>
            <button type="button" data-action="editor-preview" aria-pressed="false">预览</button>
          </div>
        </div>
        <textarea id="edit-body" name="body" rows="14" maxlength="250000" ${forQueue ? 'required' : ''} placeholder="在这里撰写 Markdown 正文…">${escape(draft.body)}</textarea>
        <div class="markdown" id="body-preview" hidden></div>
        <p class="editor-count"><span id="body-count">${(draft.body ?? '').length}</span> 字符</p>
      </div>
      <div class="form-error" role="alert" hidden></div>
      <div class="form-footer">
        ${saved ? button('删除稿件', 'confirm-delete', { id, variant: 'danger' }) : '<span></span>'}
        <div class="actions"><a class="btn secondary" href="${forQueue ? '#queue' : '#drafts'}">返回</a><button type="submit" class="btn primary">${icon('check')}${forQueue ? '保存并选渠道' : '保存稿件'}</button></div>
      </div>
    </form>`;
}

const draftListUrls = {
  baijiahao: 'https://baijiahao.baidu.com/builder/rc/content?collection=draft&currentPage=1&pageSize=10&search=',
  toutiao: 'https://mp.toutiao.com/profile_v4/manage/draft',
};
const supportsBatch = id => Object.hasOwn(draftListUrls, id);

function batchHref(channel, id) {
  const params = new URLSearchParams({ batch: id });
  const { page, id: currentId, queue } = route();
  const back = page === 'queue' && !currentId && queueHref(queue).split('?')[1];
  if (back) params.set('back', back);
  return '#queue/' + channel + '?' + params;
}

function batchRows(batches) {
  return batches.map(b => {
    const platform = byPlatform(b.platform);
    const link = batchHref(b.platform, b.id);
    const when = b.state === 'completed' ? '创建于 ' + shortDate(b.createdAt) :
      b.firstAt ? b.firstAt.replace('T', ' ') + ' 起' : '委托后开始';
    return `<article class="saved-batch"><div class="batch-identity">${platformMark(platform)}<div>
      <strong>${escape(platform.name)} · ${b.size} 篇</strong><small>首篇《${escape(b.firstTitle)}》</small></div></div>
      <div class="batch-when">${escape(when)}</div>
      <div>${runBadge(b.state)} <small>${b.confirmed} / ${b.size} 篇已发布</small>${b.state==='attention' && b.message ? `<small>${escape(b.message)}</small>` : ''}</div>
      <div class="batch-actions">${actionLink('查看排期', link, { variant: 'subtle' })}
      ${!platform.archived && ['saved','attention'].includes(b.state) ? button(b.state === 'attention' ? '让 Agent 重试' : '交给 Agent 发布', 'delegate-batch',
        { id: b.id, variant:'primary', extra:'data-channel="' + escape(b.platform) + '"' }) : ''}</div></article>`;
  }).join('');
}

async function observeQueue(root) {
  if (!root?.isConnected) return;
  try {
    const next = await api('queue/execution');
    if (!root.isConnected) return;
    if (JSON.stringify(workspace.execution) !== JSON.stringify(next)) {
      workspace.execution = next;
      refreshQueueList();
    }
    const active = next.batches.some(b => ['running','waiting','retrying'].includes(b.state));
    setTimeout(() => observeQueue(root), active ? 3500 : 15000);
  } catch {
    if (root.isConnected) setTimeout(() => observeQueue(root), 5000);
  }
}

async function delegateSavedBatch(control) {
  if (control.disabled) return;
  control.disabled = true;
  const { channel, id } = control.dataset;
  const path = channel + '/batches/' + encodeURIComponent(id);
  try {
    const binding=platformBinding(channel);
    await api(path + '/execution', {method:'POST',data:{action:'start',account:binding?.accountId || binding?.accountName || ''}});
    if (control.isConnected) go(batchHref(channel, id).slice(1));
  } catch (e) {
    if (control.isConnected) showDialog('委托未启动', '', `<p class="modal-info">${escape(e.message)}</p>
      <div class="form-footer">${actionLink('查看排期', batchHref(channel, id))}${button('关闭','close')}</div>`);
  } finally { control.disabled = false; }
}

function queueView(filters) {
  const historyView = filters.mode === 'history';
  const statuses = Object.entries(queueStatuses).filter(([state]) => needsExecution(state) !== historyView);
  const batchContent = '<span data-batch-count></span>';
  const batches = historyView
    ? `<details class="queue-archive-batches" id="queue-batches" ${filters.batchPage > 1 ? 'open' : ''} hidden><summary>已完成排期 ${batchContent}</summary><div data-batch-rows></div></details>`
    : `<section class="panel saved-batches" id="queue-batches" hidden><h2>进行中的排期 ${batchContent}</h2><div data-batch-rows></div></section>`;
  return `${viewHead('发布队列', '', workspace.platforms.filter(p => p.batchSize).map(p =>
    actionLink(p.name + ' ' + p.batchSize + ' 篇排期', '#queue/' + p.id)).join('') +
    button('手动发布任务', 'new-manual', { glyph:'plus', extra:'aria-haspopup="dialog"' }) + button('创建任务', 'queue-draft', { glyph: 'plus', variant: 'primary' }))}
    <nav class="queue-views" aria-label="队列视图">
      <a href="#queue" ${!historyView ? 'aria-current="page"' : ''}>${icon('task')}日常工作</a>
      <a href="#queue?view=history" ${historyView ? 'aria-current="page"' : ''}>${icon('clock')}历史记录</a>
    </nav>
    ${historyView ? '' : batches}
    <section class="panel list-panel queue-list" aria-labelledby="queue-list-title">
      <header class="queue-section-head"><h2 id="queue-list-title">${historyView ? '发布记录' : '待办任务'}</h2>
        <span id="queue-result-count" role="status">正在读取…</span></header>
      <div class="queue-query" id="queue-filters" ${historyView || filters.day || filters.q || filters.platform || filters.status !== 'all' || workspace.jobs.some(j => needsExecution(stateOf(j))) ? '' : 'hidden'}>
        <div class="search-box">${icon('search')}<input id="queue-search" type="search" aria-label="搜索发布任务" placeholder="搜索稿名、正文或备注" value="${escape(filters.q)}"></div>
        <select id="queue-platform-filter" aria-label="筛选渠道"><option value="">全部渠道</option>
          ${recordPlatforms().map(p => `<option value="${escape(p.id)}" ${p.id === filters.platform ? 'selected' : ''}>${escape(p.name)}${p.archived ? '（已移除）' : ''}</option>`).join('')}</select>
        <select id="queue-status-filter" aria-label="筛选任务状态"><option value="all">全部状态</option>
          ${statuses.map(([state, label]) => `<option value="${state}" ${state === filters.status ? 'selected' : ''}>${label}</option>`).join('')}</select>
        <label class="queue-day">${historyView ? '记录日期' : '任务日期'} <input type="date" id="queue-day" value="${escape(filters.day)}"></label>
        ${button('重置筛选', 'reset-queue-filters', { variant: 'subtle', extra: 'hidden' })}
      </div>
      ${readNotice()}
      ${historyView ? batches : ''}
      <div id="queue-rows" aria-busy="true"></div>
    </section>
    ${historyView ? '' : '<section class="panel queue-today" id="queue-today" aria-label="今日已发布"></section>'}`;
}

function queuePager({ page, pages }, field) {
  if (pages < 2) return '';
  const navButton = (label, next) => button(label, 'queue-page', { variant: 'secondary',
    extra: `data-field="${field}" data-page="${next}" ${next < 1 || next > pages ? 'disabled' : ''}` });
  return `<nav class="queue-pager" aria-label="${field === 'page' ? '任务' : '排期'}分页">
    ${navButton('上一页', page - 1)}<span>第 ${page} / ${pages} 页</span>${navButton('下一页', page + 1)}</nav>`;
}

function renderBatches(filters, batchIds) {
  const root = document.querySelector('#queue-batches');
  const archived = filters.mode === 'history';
  const matching = archived && (filters.q.trim() || filters.status !== 'all' || filters.day) ? new Set(batchIds) : null;
  const batches = (workspace.execution?.batches || []).filter(b => (b.state === 'completed') === archived &&
    (!archived || ((!filters.platform || b.platform === filters.platform) && (!matching || matching.has(b.id)))));
  const list = paginate(batches, filters.batchPage, workspace.pageSettings?.queue.batchesPerPage??5);
  root.hidden = !list.matched;
  root.querySelector('[data-batch-count]').textContent = list.matched + ' 批';
  setQueueContents(root.querySelector('[data-batch-rows]'), batchRows(list.items) + queuePager(list, 'batchPage'));
  return list.page;
}

function todayPublications({ day, byPlatform }) {
  const channels = recordPlatforms().filter(p => byPlatform[p.id]);
  const count = channels.reduce((total, p) => total + byPlatform[p.id], 0);
  const history = { mode: 'history', status: 'published', day };
  return `<header class="queue-section-head"><h2>今日已发布 <small>${count} 篇</small></h2>
    <time datetime="${escape(day)}">${escape(day)}</time></header>
    ${count ? `<div class="queue-channels">${channels.map(p =>
      `<a href="${escape(queueHref({ ...history, platform: p.id }))}" class="queue-channel" aria-label="查看${escape(p.name)}今日已发布的 ${byPlatform[p.id]} 篇稿件">
        ${platformMark(p)}<strong>${escape(p.name)}</strong><span>${byPlatform[p.id]} 篇</span>${icon('chevron')}</a>`).join('')}</div>` :
      '<p class="queue-quiet">今天还没有发布记录。</p>'}`;
}

function queueRecordTime(job) {
  const info = job.publication;
  const day = publicationDay(info);
  if (!day) return '日期未记录';
  const at = info.state === 'withdrawn' ? info.updatedAt : info.at;
  const label = at ? day + ' ' + receiptClock.format(new Date(at)) : day;
  return `<time datetime="${escape(at || day)}">${escape(label)}</time>`;
}

function queueTaskTime(job) {
  if (!needsExecution(stateOf(job))) return queueRecordTime(job);
  if (job.kind==='manual' || job.publication?.plannedDay) {
    const day = queueTaskDay(job);
    return `<time datetime="${escape(day)}">${escape(day)}</time>`;
  }
  const updated = job.publication?.updatedAt || job.updatedAt;
  return `<time datetime="${escape(updated)}">${escape(reportTime(updated))}</time>`;
}

function queueTable(jobs, historyView, filtered) {
  if (!jobs.length) {
    const message = filtered ? '没有符合筛选条件的任务。' : historyView ? '还没有发布记录。' : '当前没有待办任务。';
    return `<p class="queue-quiet">${message}</p>`;
  }
  return `<div class="table-scroll" role="region" aria-label="发布任务列表" tabindex="0">
    <table class="queue-table"><thead><tr><th scope="col">稿件</th><th scope="col">渠道</th><th scope="col">状态</th><th scope="col">${historyView ? '记录时间' : '任务时间'}</th><th scope="col">操作</th></tr></thead>
    <tbody>${jobs.map(job => `<tr>
      <td class="title-cell"><button class="text-button job-title" type="button" data-action="view-job" data-id="${escape(job.id)}">${escape(job.title)}</button>
        ${job.kind === 'manual' ? `<small>手动发布 · ${job.quantity} 篇${historyView ? '' : ' · 计划 ' + escape(job.day)}</small>` : ''}
        ${job.url && isPublished(job) ? `<small><a href="${escape(job.url)}" target="_blank" rel="noopener noreferrer">查看发布文章 ${icon('external')}</a></small>` : ''}</td>
      <td><span class="table-platform">${platformMark(byPlatform(job.platformId))}${escape(byPlatform(job.platformId).name)}</span></td>
      <td>${statusPill(stateOf(job), job.kind === 'manual' && job.status === 'pending' ? '待手动发布' : undefined)}</td>
      <td>${queueTaskTime(job)}</td>
      <td><div class="draft-actions" role="group" aria-label="${escape(byPlatform(job.platformId).name)}《${escape(job.title)}》的操作">
        ${job.kind === 'manual' && !historyView ? button('标记已发布', 'finish-manual', {id:job.id, variant:'subtle', extra:'data-revision="' + escape(job.revision) + '"'}) : ''}
        ${button('查看', 'view-job', { id: job.id, variant: 'subtle', extra: 'aria-haspopup="dialog"' })}
        ${historyView && job.kind !== 'manual' ? '' : button('编辑', 'job', { id: job.id, variant: 'subtle' }) + button('删除', 'delete-job', { id: job.id, variant: 'danger' })}
      </div></td>
    </tr>`).join('')}</tbody></table></div>`;
}

// Keep focus on links and paging controls when a background receipt refresh changes nothing.
const renderedQueueContent = new WeakMap();
function setQueueContents(element, html) {
  if (renderedQueueContent.get(element) === html) return;
  const control = element.contains(document.activeElement) && document.activeElement.closest('[data-action]');
  element.innerHTML = html;
  renderedQueueContent.set(element, html);
  if (control) {
    const next = [...element.querySelectorAll('[data-action]')].find(node => node.dataset.action === control.dataset.action &&
      node.dataset.id === control.dataset.id && node.dataset.field === control.dataset.field && node.textContent === control.textContent && !node.disabled);
    (next || element.querySelector('.queue-pager button:not(:disabled)'))?.focus({ preventScroll: true });
  }
}

function changeQueueFilters(changes, debounce = false) {
  const next = { ...route().queue, page: 1, batchPage: 1, ...changes };
  window.history.replaceState(window.history.state, '', queueHref(next));
  refreshQueueList(debounce);
}

function refreshQueueList(debounce = false) {
  clearTimeout(queueSearchTimer);
  queueRequest?.abort();
  const rows = document.querySelector('#queue-rows');
  if (!rows) return;
  const filters = route().queue;
  const { mode, day, q, platform, status, page } = filters;
  const filtered = Boolean(day || q || platform || status !== 'all');
  const request = queueRequest = new AbortController();
  const label = document.querySelector('#queue-result-count');
  const controls = document.querySelector('#queue-filters');
  rows.setAttribute('aria-busy', 'true');
  controls.querySelector('[data-action="reset-queue-filters"]').hidden = !filtered;
  if (debounce) label.textContent = '正在查询…';
  async function read() {
    if (!rows.isConnected || request.signal.aborted) return;
    try {
      const params = new URLSearchParams({ view: mode, day, q, platform, status, page });
      const result = await api('jobs?' + params, { signal: request.signal });
      if (!rows.isConnected || request.signal.aborted) return;
      if (result.jobs.some(j => !byPlatform(j.platformId))) {
        await syncPlatformCatalog();
        if (!rows.isConnected || request.signal.aborted) return;
      }
      const archived = mode === 'history';
      const batchPage = renderBatches(filters, result.batchIds);
      if (page !== result.page || filters.batchPage !== batchPage) {
        window.history.replaceState(window.history.state, '', queueHref({ ...filters, page: result.page, batchPage }));
      }
      label.textContent = result.matched + ' 条' + (result.matchedArticles > result.matched ? ' · 共 ' + result.matchedArticles + ' 篇' : '');
      controls.hidden = !archived && !filtered && !result.unfinished;
      document.querySelector('#queue-chip').textContent = '待执行 ' + result.unfinished + ' 条';
      if (!archived) {
        const summary = document.querySelector('#queue-today');
        summary.dataset.day = result.today.day;
        setQueueContents(summary, todayPublications(result.today));
      }
      setQueueContents(rows, queueTable(result.jobs, archived, filtered) + queuePager(result, 'page'));
    } catch (error) {
      if (!rows.isConnected || request.signal.aborted) return;
      label.textContent = '读取失败';
      setQueueContents(rows, emptyState('queue', '任务列表读取失败', escape(error.message), button('重新查询', 'retry-queue-search')));
    } finally {
      if (!request.signal.aborted) rows.removeAttribute('aria-busy');
    }
  }
  if (debounce) queueSearchTimer = setTimeout(read, 120);
  else void read();
}

function platformsView() {
  const preferred=workspace.pageSettings?.platforms.preferred;
  const cards=workspace.platforms.slice().sort((a,b)=>Number(b.id===preferred)-Number(a.id===preferred));
  const running = browserBatch?.state === 'running';
  return `${viewHead('平台与 Skill', '核验各渠道后台登录状态，确认发稿账号。',
    actionLink('通用 API 设置', '#platforms?settings=api') + button('Chrome 核验方式', 'binding-help', { glyph: 'globe' }) + button('新增平台', 'add-platform', { glyph: 'plus', variant: 'primary', extra: 'aria-haspopup="dialog"' }))}
    <section class="panel binding-overview" aria-labelledby="browser-check-title" ${workspace.platforms.some(p => !p.custom) ? '' : 'hidden'}>
      <div class="browser-health-info"><h2 id="browser-check-title">平台账号体检</h2>
        <p id="browser-check-feedback" role="status">${escape(browserCheckNotice || browserCheckState || '使用你已经登录的 Chrome 检查创作后台。')}</p>
        <progress id="browser-health-progress" aria-label="渠道核验进度" max="${running ? browserBatch.platformIds.length : 1}" value="${running ? browserBatch.completedIds.length : 0}" ${running ? '' : 'hidden'}></progress></div>
      <div class="actions"><span class="binding-total"><strong>${verifiedBindingCount()} / ${workspace.platforms.length}</strong> 已绑定</span>
        ${button('一键体检', 'browser-health', { glyph: 'check', variant: 'primary', extra: running || startingBrowserHealth ? 'disabled' : '' })}</div>
    </section>
    <section class="platform-cards" aria-label="分发渠道">
      ${cards.map((p) => {
        const binding = platformBinding(p.id);
        return `<article class="panel platform-card" id="platform-card-${escape(p.id)}" tabindex="-1">
        <div class="platform-card-head">${platformMark(p)}<h2>${escape(p.name)}</h2>${bindingStatus(binding)}</div>
        <div class="browser-status-row"><span>后台登录</span><span data-browser-status="${escape(p.id)}">${browserStatus(p)}</span></div>
        ${binding ? `<dl class="platform-account"><div><dt>${binding.source === 'chrome' ? '绑定账号' : '旧登记名'}</dt><dd>${escape(binding.accountName)}</dd></div></dl>` : ''}
        <div data-browser-account="${escape(p.id)}">${browserAccount(p)}</div>
        <div class="actions platform-card-actions">${p.custom ? button('创建任务', 'queue-platform', { id: p.id }) : button(accountActionLabel(p.id), 'bind-platform', { id: p.id })}
          ${button('渠道详情', 'platform', { id: p.id, variant: 'subtle' })}${p.url ? actionLink('创作后台', p.url, { external: true, glyph: 'external', variant: 'subtle' }) :
          actionLink('访问官网', p.publicUrl, { external: true, glyph: 'external', variant: 'subtle' })}</div>
        <div class="platform-skill platform-card-footer">${skillStatus(p)}
          ${button('移除平台', 'remove-platform', { id: p.id, variant: 'platform-remove', extra: `aria-label="移除${escape(p.name)}" aria-haspopup="dialog"` })}</div>
      </article>`;
      }).join('') || '<p class="panel platform-empty">还没有启用的平台。点「新增平台」添加或恢复渠道。</p>'}
    </section>`;
}

function renderLogs(){
  main.innerHTML='<div id="logs-view"></div>';
  logsView=mountLogs(main.firstElementChild,{api,escape,showDialog,defaultResult:workspace?.pageSettings?.logs.result});
}

function renderInsights(week) {
  main.innerHTML='<div></div>';
  insightsView=mountInsights(main.firstElementChild,{api,escape,initialWeek:week});
}

function renderMonitor() {
  main.innerHTML = '<div id="monitor-view"></div>';
  const current = route();
  monitorView = mountMonitor(main.firstElementChild, {api,escape,showDialog,notify,openQuestions:current.monitorQuestions,openReports:current.monitorReports});
}

function render() {
  const previousDay = overviewDate;
  const previousActivity = disconnectActivity?.();
  disconnectActivity = undefined;
  disconnectCharts?.();
  workloadView = undefined;
  mailView = undefined;
  logsView = undefined;
  insightsView?.dispose();
  insightsView=undefined;
  monitorView?.dispose();
  monitorView = undefined;
  disconnectCharts = undefined;
  overviewChartData = undefined;
  overviewDate = '';
  const current = route();
  main.classList.toggle('board-shell', Boolean(workspace && current.page === 'overview'));
  for (const link of document.querySelectorAll('[data-route]')) {
    if (link.dataset.route === current.page) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  document.title = routeNames[current.page] + ' | 新亦源 GEO 工作台';
  if (!workspace) {
    if (current.page === 'insights') {renderInsights(current.insightWeek); return;}
    if (current.page === 'monitor') {renderMonitor(); return;}
    if(current.page==='logs'){renderLogs();return;}
    main.innerHTML = viewHead('发布工作台', '集中编辑稿件、分发渠道并跟踪发布结果。') +
      (loadError ? `<div class="panel">${emptyState('queue', '加载失败', escape(loadError), button('重试', 'retry'))}</div>` : '<p class="startup" role="status">正在加载工作台…</p>');
    return;
  }
  const bindingChip = document.querySelector('#binding-chip');
  const queueChip = document.querySelector('#queue-chip');
  bindingChip.textContent = '账号 ' + verifiedBindingCount() + '/' + workspace.platforms.length + ' 已绑定';
  updateSkillChip();
  bindingChip.hidden = false;
  updateQueueChip();
  queueChip.hidden = false;
  if (current.page === 'insights') {
    renderInsights(current.insightWeek);
  } else if (current.page === 'monitor') {
    renderMonitor();
  } else if (current.page === 'drafts') {
    main.innerHTML = current.id ? editorView(current.id) : draftsView();
    if (!current.id) refreshDraftList();
  } else if (current.page === 'queue' && byPlatform(current.id)?.batchSize && (current.batch || !byPlatform(current.id).archived)) {
    const platform = byPlatform(current.id);
    const title = current.batch ? platform.name + '排期详情' : `${platform.name} ${platform.batchSize} 篇排期`;
    const description = current.batch ? '在这里委托发布，并逐篇查看平台返回的状态和时间。' :
      `首篇直接提交，后续 ${platform.batchSize - 1} 篇从${platform.name}允许的时段起连续设定时，默认间隔 20 分钟。`;
    const back = queueFilters(new URLSearchParams(current.queueBack || ''));
    main.innerHTML = viewHead(title, description, actionLink(back.mode === 'history' ? '返回历史记录' : '返回发布队列', queueHref(back))) +
      '<section id="batch-view" aria-label="' + escape(platform.name) + '排期"><p role="status">正在读取排期…</p></section>';
    void mountPlatformBatch(main.querySelector('#batch-view'), { platform, workspace, batchId: current.batch, api, escape, refresh, go, draftHasChanges, notify, showBatchProgress });
  } else if (current.page === 'queue') {
    main.innerHTML = queueView(current.queue);
    refreshQueueList();
    void observeQueue(main.querySelector('#queue-batches'));
    if (current.queueJob) {
      history.replaceState(history.state, '', queueHref(current.queue));
      void jobDialog(current.queueJob,'view-job');
    } else if (current.queueDraft) {
      history.replaceState(history.state, '', '#queue');
      void queueDialog(current.queueDraft);
    }
  } else if (current.page === 'workload') {
    main.innerHTML = '<div id="workload-view"></div>';
    workloadView = mountWorkload(main.firstElementChild, {api, escape, showDialog, modalButtons, notify, byPlatform, platformMark});
  } else if (current.page === 'mail') {
    main.innerHTML = '<div id="mail-view"></div>';
    mailView = mountMail(main.firstElementChild,{api,escape,showDialog,modalButtons,notify});
  } else if (current.page === 'logs') {
    renderLogs();
  } else if (current.page === 'platforms') main.innerHTML = platformsView();
  else {
    const now = new Date();
    overviewChartData = boardChartData(workspace.jobs, recordPlatforms(), now);
    overviewDate = overviewChartData.day;
    main.innerHTML = overview(overviewChartData);
    disconnectActivity = mountActivityScroll(main, previousDay === overviewDate ? previousActivity : undefined, workspace.pageSettings?.overview.scrollSpeed);
    disconnectCharts = drawBoardCharts(main, overviewChartData);
    const chartTable = modal.querySelector('#board-chart-data');
    if (modal.open && chartTable) chartTable.innerHTML = dailyChartTable();
  }
  const nextRoute = current.page + '/' + current.id;
  const enteringPlatforms = current.page === 'platforms' && nextRoute !== previousRoute;
  if (previousRoute && nextRoute !== previousRoute) {
    window.scrollTo(0, 0);
    main.focus({ preventScroll: true });
  }
  previousRoute = nextRoute;
  const requestedPlatform = current.bind || current.checked;
  if (current.page === 'platforms' && current.apiSettings) {
    history.replaceState(history.state, '', '#platforms');
    void showModelSettings({api, escape, showDialog, modalButtons, notify});
  } else if (current.page === 'platforms' && current.skill) {
    history.replaceState(history.state, '', '#platforms');
    void showSkills({ id: current.skill === 'all' ? undefined : current.skill, file: current.file || undefined });
  } else if (current.page === 'platforms' && (current.addPlatform || current.restore)) {
    history.replaceState(history.state, '', '#platforms');
    addPlatformDialog(current.restore);
  } else if (current.page === 'platforms' && requestedPlatform && byPlatform(requestedPlatform) && !byPlatform(requestedPlatform).archived) {
    history.replaceState(history.state, '', '#platforms');
    focusCheckedPlatform(requestedPlatform);
    if (current.bind || requestedPlatform === 'baijiahao') bindingDialog(requestedPlatform);
  }
  if (enteringPlatforms || (current.page === 'platforms' && (current.checked || current.bind))) void refreshBrowserChecks();
  else scheduleBrowserHealthPoll();
}

function showDialog(title, subtitle, content, className = '') {
  modal.className = className;
  modalContent.innerHTML = `<div class="modal-head"><div><h2 id="dialog-title">${title}</h2>${subtitle ? `<p>${subtitle}</p>` : ''}</div>
    <button type="button" class="icon-button" data-action="close" aria-label="关闭">${icon('close')}</button></div>${content}`;
  if (!modal.open) modal.showModal();
  modal.querySelector('[autofocus]')?.focus();
  return modalContent;
}

async function showSkills({ id, file, focusId } = {}) {
  const loading = showDialog('平台 Skill 目录', '', '<div class="modal-info" data-skill-loading><p role="status">正在读取平台列表…</p><button type="button" class="btn secondary" hidden>重新读取</button></div>', 'skill-dialog')
    .querySelector('[data-skill-loading]');
  let platforms;
  try {
    platforms = await api('platforms', { signal: AbortSignal.timeout(5000) });
  } catch {
    if (!loading.isConnected || !modal.open) return;
    loading.querySelector('p').textContent = '暂时无法读取平台列表。';
    const retry = loading.querySelector('button');
    retry.hidden = false;
    retry.onclick = () => void showSkills({ id, file, focusId });
    return;
  }
  if (!loading.isConnected || !modal.open) return;
  updatePlatformSkills(platforms);
  if (id) openSkillReader({ platforms, id, file, showDialog, api, escape });
  else showSkillDirectory(platforms, focusId);
}

function dailyChartTable() {
  const { days } = overviewChartData;
  const platforms = recordPlatforms();
  const columns = platforms.map((platform) => `<th scope="col">${escape(platform.shortName)}</th>`).join('');
  const rows = days.map((day) => `<tr><th scope="row">${day.total ? `<a href="${escape(queueHref({mode:'history',status:'published',day:day.key}))}">${escape(day.key)}</a>` : escape(day.key)}</th>
    ${platforms.map((platform) => `<td>${day.counts.get(platform.id) ?? 0}</td>`).join('')}<td>${day.total}</td></tr>`).join('');
  return `<thead><tr><th scope="col">日期</th>${columns}<th scope="col">合计</th></tr></thead><tbody>${rows}</tbody>`;
}

function chartDataDialog() {
  showDialog('近 7 天发稿明细', '自动发布按 Agent 完成提交的日期统计，含平台定时发布。手动发布按填写的实际发布日期统计，均为北京时间。',
    `<div class="table-scroll" role="region" tabindex="0" aria-label="按日和渠道统计的发布数量" autofocus>
      <table id="board-chart-data">${dailyChartTable()}</table>
    </div>`, 'modal-wide');
}

function modalButtons(label, { destructive = false } = {}) {
  return `<div class="form-error" role="alert" hidden></div><div class="form-footer">
    ${button('取消', 'close', { extra: destructive ? 'autofocus' : '' })}
    <button type="submit" class="btn ${destructive ? 'danger-fill' : 'primary'}">${label}</button>
  </div>`;
}

function manualJobDialog({ board = false, job, initialDay } = {}) {
  const title = board ? '补录发布数量' : job ? '编辑手动发布任务' : '新增手动发布任务';
  const today = beijingDay(Date.now());
  const filters = route().queue;
  const status = job?.status ?? (board || filters.mode === 'history' ? 'published' : 'pending');
  const published = status === 'published';
  const selected = job?.platformId || filters.platform;
  const platforms = [...workspace.platforms];
  const previous = job && byPlatform(job.platformId);
  if (previous?.archived) platforms.push(previous);
  if (!platforms.length) {
    showDialog(title, '请先添加一个发布平台。', `<div class="form-footer">${actionLink('新增平台', '#platforms?add=1', {variant:'primary'})}</div>`);
    return;
  }
  const options = platforms.map(p => `<option value="${escape(p.id)}" ${p.id === selected ? 'selected' : ''}>${escape(p.name)}${p.archived ? '（已移除）' : ''}</option>`).join('');
  const subtitle = initialDay ? '填写尚未登记的新增篇数，保存后发布队列和工作量会同步更新。' :
    board ? '填写你在平台自行发布的篇数。已有回执的稿件已自动计入。' : '手动完成后，按实际发布日期计入大屏。';
  const submitLabel = board ? '保存补录' : job ? '保存修改' : published ? '登记已发布' : '加入待办';
  const identity = job ? `data-id="${escape(job.id)}" data-revision="${escape(job.revision)}"` : `data-request-id="${crypto.randomUUID()}"`;
  showDialog(title, subtitle, `<form id="manual-job-form" class="modal-form" aria-labelledby="dialog-title" method="post"
    action="/api/jobs/${job ? escape(job.id) : 'manual'}" data-state="${status}" ${identity}>
    <div class="field"><label for="manual-platform">发布平台</label><select id="manual-platform" name="platformId" required autofocus>
      <option value="">请选择平台</option>${options}</select></div>
    ${board ? '<input type="hidden" hidden name="status" value="published">' : `<fieldset class="manual-state"><legend>发布状态</legend>
      <label><input type="radio" name="status" value="pending" ${published ? '' : 'checked'}>待手动发布</label>
      <label><input type="radio" name="status" value="published" ${published ? 'checked' : ''}>已发布</label></fieldset>`}
    <div class="field"><label for="manual-quantity">发布篇数</label>
      <input id="manual-quantity" name="quantity" type="number" inputmode="numeric" min="1" step="1" value="${job?.quantity ?? 1}" required></div>
    <div class="field"><label for="manual-day">${published ? '实际发布日期' : '计划发布日期'}</label>
      <input id="manual-day" name="day" type="date" value="${escape(job?.day ?? initialDay ?? today)}" ${published ? 'max="' + today + '"' : ''} required></div>
    <div class="field"><label for="manual-title">任务名称（选填）</label>
      <input id="manual-title" name="title" maxlength="300" value="${escape(job?.title ?? '')}" placeholder="文章标题或这批稿件的名称"></div>
    ${board && workspace.jobs.some(j => j.kind === 'manual' && !isPublished(j)) ? `<div class="field"><a class="text-link" href="${escape(queueHref({status:'pending',q:'手动发布'}))}">已有手动待办？去队列标记已发布</a></div>` : ''}
    ${job ? button('重新读取任务', 'job', { id:job.id, extra:'hidden data-job-reload' }) : ''}
    ${modalButtons(submitLabel)}</form>`);
}

function changeManualStatus(form, status) {
  const input = form.elements.day;
  form.dataset[form.dataset.state + 'Day'] = input.value;
  form.dataset.state = status;
  const published = status === 'published';
  const today = beijingDay(Date.now());
  input.value = form.dataset[status + 'Day'] || today;
  input.max = published ? today : '';
  form.querySelector('label[for="manual-day"]').textContent = published ? '实际发布日期' : '计划发布日期';
  if (!form.dataset.id) form.querySelector('[type="submit"]').textContent = published ? '登记已发布' : '加入待办';
}

async function finishManualJob(control) {
  if (control.disabled) return;
  control.disabled = true;
  try {
    const job = await api('jobs/' + control.dataset.id, {
      method:'PATCH', headers:{ 'If-Match':'"' + control.dataset.revision + '"' },
      data:{ status:'published', day:beijingDay(Date.now()) },
    });
    cacheJobs([job]);
    updateQueueChip();
    refreshQueueList();
    notify('已将' + byPlatform(job.platformId).name + '的 ' + job.quantity + ' 篇计入今日发布。');
  } catch (error) {
    notify(error.message);
    refreshQueueList();
  } finally { control.disabled = false; }
}

async function showDraftDetails(id) {
  const panel = showDialog('稿件详情', '', '<div class="draft-read-pane"><p role="status">正在读取稿件…</p></div>',
    'modal-wide draft-read-dialog').querySelector('.draft-read-pane');
  try {
    const draft = await api('drafts/' + encodeURIComponent(id));
    if (!panel.isConnected || !modal.open) return;
    rememberDraft(draft);
    panel.innerHTML = `<article>
      <header class="draft-read-head"><h3>${escape(draft.title)}</h3>
        ${actionLink('编辑稿件', '#drafts/' + draft.id)}</header>
      <p class="draft-read-date">更新于 <time datetime="${escape(draft.updatedAt)}">${shortDate(draft.updatedAt)} ${clockFormatter.format(new Date(draft.updatedAt))}</time></p>
      ${draft.summary || draft.keywords ? `<dl class="draft-read-meta">
        ${draft.summary ? `<div><dt>摘要</dt><dd>${escape(draft.summary)}</dd></div>` : ''}
        ${draft.keywords ? `<div><dt>关键词</dt><dd>${escape(draft.keywords)}</dd></div>` : ''}
      </dl>` : ''}
      <dl class="draft-read-meta"><div><dt>发布进度</dt><dd class="draft-results" data-detail-progress="${escape(id)}">${draftPublication(workspace.jobs.filter(j=>j.draftId===id),true)}</dd></div></dl>
      <section class="markdown draft-read-body" aria-label="稿件正文"></section></article>`;
    renderMarkdown(panel.querySelector('.draft-read-body'), draft.body.trim() ? draft.body : '暂无正文。');
  } catch (error) {
    if (!panel.isConnected || !modal.open) return;
    panel.innerHTML = emptyState('document', '稿件读取失败', escape(error.message), button('重新读取', 'view-draft', { id }));
  }
}

function confirmDraftDeletion(id) {
  const draft = byDraft(id);
  if (!draft) return;
  const excerpt = (draft.summary || draft.body).replace(/\s+/g, ' ').trim();
  const jobCount = workspace.jobs.filter(job => job.draftId === id).length;
  showDialog('将稿件移入回收站？', '移入后可在稿件库的回收站恢复《' + escape(draft.title) + '》。',
    `<div class="modal-info draft-delete-note">
      <p>更新于 ${shortDate(draft.updatedAt)} ${clockFormatter.format(new Date(draft.updatedAt))}</p>
      ${excerpt ? `<p>${escape(excerpt.slice(0, 80))}${excerpt.length > 80 ? '…' : ''}</p>` : ''}
      ${jobCount ? `<p>已创建的 ${jobCount} 条发布任务会保留原稿快照。</p>` : ''}
    </div><form id="delete-form" class="modal-form" data-id="${escape(id)}">
      ${modalButtons('移入回收站', { destructive: true })}</form>`);
}

function platformChoices(selected) {
  return workspace.platforms.map(p => `<label><input type="checkbox" name="platformIds" value="${escape(p.id)}" ${selected.has(p.id) ? 'checked' : ''}>${platformMark(p)}<span>${escape(p.name)}</span></label>`).join('');
}

async function queueDialog(draftId, platformId) {
  if (!workspace.platforms.length) {
    showDialog('创建发布任务', '请先添加一个分发平台。', `<div class="form-footer">${actionLink('新增平台', '#platforms?add=1', {variant: 'primary'})}</div>`);
    return;
  }
  const panel = showDialog('创建发布任务', '', '<div class="modal-info" data-queue-loading><p role="status">正在读取稿件…</p></div>').querySelector('[data-queue-loading]');
  try {
    const { drafts } = await api('drafts');
    if (!panel.isConnected || !modal.open) return;
    workspace.drafts = drafts;
  } catch (error) {
    if (!panel.isConnected || !modal.open) return;
    panel.innerHTML = emptyState('document', '稿件列表读取失败', escape(error.message), '<button type="button" class="btn secondary">重新读取</button>');
    panel.querySelector('button').onclick = () => void queueDialog(draftId, platformId);
    return;
  }
  const eligible = workspace.drafts.filter((draft) => draft.body.trim());
  if (!eligible.length) {
    const saved = draftId && byDraft(draftId);
    showDialog('创建发布任务', '请先准备一篇有正文的稿件，再选择分发渠道。',
      `<div class="form-footer">${actionLink('前往稿件库', '#drafts')}${actionLink(saved ? '编辑稿件' : '新建稿件', saved ? '#drafts/' + encodeURIComponent(draftId) : '#drafts/new?next=queue', { variant: 'primary' })}</div>`);
    return;
  }
  const options = eligible.map((draft) => `<option value="${escape(draft.id)}" ${draft.id === draftId ? 'selected' : ''}>${escape(draft.title)}</option>`).join('');
  showDialog('创建发布任务', '每个渠道都会保留创建时已保存的稿件版本。',
    `<form id="queue-form" class="modal-form" aria-labelledby="dialog-title">
      <div class="field"><label for="queue-draft">选择稿件</label><select id="queue-draft" name="draftId" required autofocus><option value="">请选择</option>${options}</select></div>
      <fieldset class="platform-picker"><legend>分发渠道</legend>
        <label class="select-all"><input type="checkbox" id="select-all">全选渠道</label>
        <div class="choice-grid">${platformChoices(new Set([platformId]))}</div>
      </fieldset>
      ${modalButtons('加入发布队列')}
    </form>`, 'modal-wide');
}

function addPlatformDialog(focusId) {
  const removed = workspace.removedPlatforms || [];
  const restore = removed.length ? `<section class="platform-restore"><h3>已移除的平台</h3>
    <ul>${removed.map(p => `<li>${platformMark(p)}<span>${escape(p.name)}</span>
      <button type="submit" form="platform-add-form" formnovalidate data-restore-id="${escape(p.id)}" aria-label="重新添加${escape(p.name)}" class="btn subtle">重新添加</button></li>`).join('')}</ul></section>` : '';
  const content = showDialog('新增平台', '', `<form id="platform-add-form" class="modal-form">
    <div class="field"><label for="platform-name">平台名称</label><input id="platform-name" name="name" maxlength="60" required autofocus></div>
    <div class="field"><label for="platform-url">创作后台地址</label><input id="platform-url" name="url" type="url" placeholder="https://" maxlength="2048" required></div>
    ${modalButtons('添加平台')}</form>${restore}`);
  if (focusId) content.querySelector('[data-restore-id="' + CSS.escape(focusId) + '"]')?.focus();
}

function removePlatformDialog(id) {
  const p = byPlatform(id);
  if (!p || p.archived) return;
  const count = workspace.jobs.filter(job => job.platformId === id).length;
  showDialog('移除「' + escape(p.name) + '」？', '', `<form id="platform-remove-form" class="modal-form" data-id="${escape(id)}">
    <p>移除后，新建任务将隐藏此渠道。${count ? `已有的 ${count} 条任务和发布记录会保留。` : ''}以后可以在「新增平台」中重新添加${platformBinding(id) ? '，恢复原账号绑定' : ''}。</p>
    ${modalButtons('移除平台', { destructive: true })}</form>`);
}

function platformDialog(id) {
  const p = byPlatform(id);
  if (!p || p.archived) return;
  const binding = platformBinding(id);
  const platformUrl = p.url ?? p.publicUrl;
  showDialog(escape(p.name), escape(p.description),
    `<div class="modal-info">
      <dl><div><dt>平台账号</dt><dd>${bindingStatus(binding)}${binding ? ' ' + escape(binding.accountName) : ''}</dd></div>
      <div><dt>后台登录</dt><dd data-browser-status="${escape(p.id)}">${browserStatus(p)}</dd></div>
      <div><dt>发稿流程</dt><dd>${skillStatus(p)}</dd></div><div><dt>渠道入口</dt><dd>${p.url ? '创作后台' : '官网后台待配置'}</dd></div></dl>
      ${p.custom ? `<p class="custom-skill-path">Skill 目录 <code>skills/${escape(p.skill)}/</code></p>` : button(accountActionLabel(id), 'bind-platform', { id })}
      ${p.batchSize ? actionLink(p.batchSize + ' 篇排期', '#queue/' + p.id) : ''}
    </div><div class="form-footer">
      ${platformUrl ? actionLink(p.url ? '打开创作后台' : '访问官网', platformUrl, { external: true, glyph: 'external' }) : ''}
      ${button('为此渠道建任务', 'queue-platform', { id, variant: 'primary', glyph: 'plus' })}
    </div>`);
}

function bindingDialog(id) {
  const platform = byPlatform(id);
  if (!platform || platform.archived || platform.custom) return;
  const binding = platformBinding(id);
  const baijiahao = id === 'baijiahao';
  const accountUrl = baijiahao ? 'https://baijiahao.baidu.com/builder/rc/settings/accountSet' : platform.url;
  const readyToConfirm = Boolean(accountToConfirm(id));
  const actions = `${button(baijiahao ? '读取百家号账号' : '核验此渠道', 'browser-health', { id,
    extra: browserBatch?.state === 'running' || startingBrowserHealth ? 'disabled' : readyToConfirm ? '' : 'autofocus' })}
      ${accountUrl ? actionLink(baijiahao ? '打开百家号个人中心' : '打开创作后台', accountUrl, { external: true, glyph: 'external', variant: 'subtle' }) : ''}
      ${binding ? button(binding.source === 'chrome' ? '解除绑定' : '移除旧登记', 'confirm-unbind', { id, variant: 'danger' }) : ''}`;
  showDialog('账号详情 / ' + escape(platform.name), '',
    `<div class="modal-info" id="binding-details" data-id="${escape(id)}"><dl>
      <div><dt>账号绑定</dt><dd>${bindingStatus(binding)}${binding ? ' ' + escape(binding.accountName) : ''}</dd></div>
      <div><dt>后台登录</dt><dd data-browser-status="${escape(id)}">${browserStatus(platform)}</dd></div>
    </dl><p id="binding-feedback" role="status"></p></div>
    <div class="modal-actions">${actions}</div><div id="binding-review"></div>`);
  updateBindingDialog();
  if (readyToConfirm) modal.querySelector('#binding-form button[type="submit"]')?.focus();
}

function updateBindingDialog() {
  const details = modal.open && modal.querySelector('#binding-details');
  if (!details || busy) return;
  const id = details.dataset.id;
  const reading = startingBrowserHealth || pendingCheck(id);
  const candidate = reading || authorizationSince ? null : accountToConfirm(id);
  const check = browserChecks.get(id);
  const fresh = isCurrentCheck(check);
  let message = '核验此渠道后，可在这里核对并绑定账号。';
  if (reading) message = '正在读取账号信息…';
  else if (authorizationSince) message = browserCheckNotice;
  else if (candidate) message = candidate.identity.accountName
    ? '请核对下方账号，再确认绑定。' : '请与百家号个人中心显示的 ID 核对，确认后将按此 ID 绑定。';
  else if (details.dataset.readError) message = details.dataset.readError;
  else if (currentAccountCheck(id)) message = '当前账号与已绑定的账号一致。';
  else if (fresh && check.status === 'signed-out') message = '请先在平台后台登录，再读取账号。';
  else if (fresh && check.status === 'unknown' && check.reason !== 'insufficient-evidence' && Object.hasOwn(checkReasons, check.reason)) {
    message = checkReasons[check.reason];
  }
  else if (id === 'baijiahao') message = details.dataset.requested
    ? '请打开百家号个人中心，看到「账号信息」后，在工具栏的「新亦源账号核验」中点「核验当前页面」。'
    : '点「读取百家号账号」，从个人中心获取名称或百家号 ID。';
  else if (fresh && check.status === 'unknown') message = '请打开创作后台的账号菜单后重新核验。';
  const feedback = details.querySelector('#binding-feedback');
  if (feedback.textContent !== message) feedback.textContent = message;

  const readButton = modal.querySelector('[data-action="browser-health"]');
  readButton.classList.toggle('primary', !candidate);
  readButton.classList.toggle('secondary', Boolean(candidate));
  const review = modal.querySelector('#binding-review');
  const previousForm = review.querySelector('form');
  if (previousForm?.dataset.checkedAt === candidate?.checkedAt) return;
  if (!candidate) {
    if (review.contains(document.activeElement) && !readButton.disabled) readButton.focus();
    review.replaceChildren();
    return;
  }
  const { accountName, accountId } = candidate.identity;
  review.innerHTML = `<form class="modal-form" id="binding-form" aria-labelledby="dialog-title" data-id="${escape(id)}" data-checked-at="${escape(candidate.checkedAt)}">
    <div class="modal-info"><dl>
      ${accountName ? `<div><dt>当前账号</dt><dd>${escape(accountName)}</dd></div>` : ''}
      ${accountId ? `<div><dt>${id === 'baijiahao' ? '百家号 ID' : '账号 ID'}</dt><dd>${escape(accountId)}</dd></div>` : ''}
    </dl></div>
    ${modalButtons(platformBinding(id)?.source === 'chrome' ? '确认更新绑定' : '确认绑定此账号')}
  </form>`;
}

function confirmUnbind(id) {
  const platform = byPlatform(id);
  const binding = platformBinding(id);
  if (!platform || !binding) return;
  const label = binding.source === 'chrome' ? '解除绑定' : '移除旧登记';
  showDialog(label + ' / ' + escape(platform.name), '账号名称为「' + escape(binding.accountName) + '」。',
    `<form id="unbind-form" class="modal-form" aria-labelledby="dialog-title" data-id="${escape(id)}">${modalButtons(label, { destructive: true })}</form>`);
}

function bindingHelp() {
  showDialog('Chrome 核验方式', '在你日常发稿的 Chrome 个人资料中操作。',
    `<div class="modal-info">
      <ol class="binding-steps">
        <li>在 Chrome 扩展程序页重新加载「新亦源账号核验」。首次安装时，在开发者模式加载 <code>/home/yj/data/Workbench/chrome-binding</code>。</li>
        <li>在工作台点「一键体检」。第一次在 Chrome 授权页确认后，扩展会依次检查已启用且支持核验的渠道。</li>
        <li>读到账号后，在渠道卡片点「确认绑定」。遇到掉线时，在创作后台登录，再从「账号详情」单独核验。</li>
      </ol>
      <p>账号信息收在菜单里时，可打开菜单，在 Chrome 扩展中选择「核验当前页面」。</p>
    </div><div class="form-footer"><span></span>${button('知道了', 'close', { variant: 'primary' })}</div>`);
}

function jobTools(job) {
  const { id } = job;
  const p = byPlatform(job.platformId);
  const showDraft = !p.archived && supportsBatch(p.id) && stateOf(job) === 'prepared';
  const platformUrl = showDraft ? draftListUrls[p.id] : p.url;
  return `<div class="modal-actions">
      ${p.id === 'bilibili' && p.skillAvailable && !p.archived && needsExecution(stateOf(job)) ? button('委托 B 站专栏子 Agent', 'bilibili-agent', { id, variant:'primary', extra:'aria-haspopup="dialog"' }) : ''}
      ${button('复制正文', 'copy-body', { id, variant: 'subtle' })}
      ${platformUrl ? actionLink(showDraft ? '查看' + p.name + '草稿' : '打开创作后台', platformUrl, { glyph: 'external', external: true, variant: 'subtle' }) : ''}
      <details><summary>更多工具</summary>${actionLink('导出任务 JSON', '/api/jobs/' + encodeURIComponent(id) + '/packet?download=1', { glyph: 'download', variant: 'subtle' })}
      ${button('删除任务', 'delete-job', { id, variant: 'danger', extra: 'aria-haspopup="dialog"' })}
      ${!p.archived && supportsBatch(p.id) && needsExecution(stateOf(job)) && !job.url ? button('复制存草稿命令', 'copy-draft-command', { id, variant: 'subtle', extra: p.skillAvailable ? '' : 'hidden' }) : ''}</details>
    </div>
    <div id="copy-result" class="modal-copy" role="status" hidden></div>`;
}

async function jobDialog(id, action = 'job') {
  const heading = { 'view-job': '任务详情', 'delete-job': '删除发布任务？', job: '编辑任务' }[action];
  const panel = showDialog(heading, '', '<div class="modal-info" data-job-loading><p role="status">正在读取任务…</p></div>').querySelector('[data-job-loading]');
  let job;
  try {
    job = await api('jobs/' + encodeURIComponent(id));
  } catch (error) {
    if (!panel.isConnected || !modal.open) return;
    panel.innerHTML = emptyState('queue', '任务读取失败', escape(error.message), button('重新读取', action, { id }));
    if (error.status === 404) refreshQueueList();
    return;
  }
  if (!panel.isConnected || !modal.open) return;
  const { snapshot, batchIds, revision, ...summary } = job;
  cacheJobs([job.kind === 'manual' ? {...summary, revision} : summary]);
  const channel = byPlatform(job.platformId);
  const subtitle = escape(channel.name) + ' · 《' + escape(job.title) + '》';
  const identity = `data-id="${escape(id)}" data-revision="${escape(revision)}"`;
  const reload = button('重新读取任务', action, { id, extra: 'hidden data-job-reload' });
  if (action === 'delete-job') {
    showDialog(heading, subtitle, `<div class="modal-info draft-delete-note">
      <p>${statusPill(stateOf(job))} ${job.kind === 'manual' && isPublished(job) ? '删除后，' + escape(job.day) + ' 的发布统计将减去 ' + job.quantity + ' 篇。' : '这条记录将从本地发布队列移除。稿件库和平台上的内容会保留。'}</p>
      ${batchIds.length ? `<p>这条任务属于 ${batchIds.length} 个已保存排期。删除后可回看原排期，继续执行需重新编排。</p>` : ''}
      </div><form id="delete-job-form" class="modal-form" ${identity}>${reload}${modalButtons('删除任务', { destructive: true })}</form>`);
    return;
  }
  if (job.kind === 'manual') {
    if (action === 'job') { manualJobDialog({ job }); return; }
    showDialog('手动发布任务详情', escape(job.title), `<div class="modal-info"><dl>
      <div><dt>发布平台</dt><dd>${escape(channel.name)}</dd></div>
      <div><dt>发布状态</dt><dd>${statusPill(job.status, job.status === 'pending' ? '待手动发布' : undefined)}</dd></div>
      <div><dt>发布篇数</dt><dd>${job.quantity} 篇</dd></div>
      <div><dt>${isPublished(job) ? '实际发布日期' : '计划发布日期'}</dt><dd>${escape(job.day)}</dd></div>
    </dl></div><div class="form-footer">${channel.url ? actionLink('打开创作后台', channel.url, { glyph:'external', external:true, variant:'subtle' }) : ''}
    ${button('编辑任务', 'job', {id, variant:'primary'})}</div>`);
    return;
  }
  if (action === 'view-job') {
    const workUrl = job.url || job.receipt?.url;
    const dialog = showDialog(heading, escape(channel.name), `<div class="draft-read-pane"><article>
      <header class="draft-read-head"><h3>${escape(job.title)}</h3>${button('编辑任务', 'job', { id })}</header>
      <p class="draft-read-date">${statusPill(stateOf(job))} ${job.publication?.receiptSource==='agent_submit' ? 'Agent 已提交 · ' : ''}更新于 <time datetime="${escape(job.publication?.updatedAt || job.updatedAt)}">${reportTime(job.publication?.updatedAt || job.updatedAt)}</time></p>
      <dl class="draft-read-meta job-read-meta">
        ${workUrl ? `<div><dt>作品链接</dt><dd><a class="text-link" href="${escape(workUrl)}" target="_blank" rel="noopener noreferrer">${escape(workUrl)}</a></dd></div>` : ''}
        ${job.platformId === 'bilibili' && job.receipt?.remoteId ? `<div><dt>B 站回执</dt><dd>${escape([job.receipt.platformStatus || job.receipt.detail, '稿件号 ' + job.receipt.remoteId].filter(Boolean).join(' · '))}</dd></div>` : ''}
        ${job.draftReceipt?.remoteId && needsExecution(stateOf(job)) ? `<div><dt>B 站草稿号</dt><dd>${escape(job.draftReceipt.remoteId)}</dd></div>` : ''}
        ${job.receipt?.state === 'scheduled' && job.receipt.platformAt ? `<div><dt>定时发布（北京时间）</dt><dd>${escape(job.receipt.platformAt.replace('T', ' '))}</dd></div>` : ''}
        ${job.note ? `<div><dt>处理备注</dt><dd>${escape(job.note)}</dd></div>` : ''}
        ${batchIds.length ? `<div><dt>关联排期</dt><dd>${batchIds.map(batch => `<a class="text-link" href="${escape(batchHref(job.platformId, batch))}">排期 ${escape(batch.slice(0, 8))}</a>`).join(' ')}</dd></div>` : ''}
        ${snapshot.summary ? `<div><dt>摘要</dt><dd>${escape(snapshot.summary)}</dd></div>` : ''}
        ${snapshot.keywords ? `<div><dt>关键词</dt><dd>${escape(snapshot.keywords)}</dd></div>` : ''}
      </dl><section class="markdown draft-read-body" aria-label="任务正文快照"></section></article></div>${jobTools(job)}`, 'modal-wide draft-read-dialog');
    renderMarkdown(dialog.querySelector('.draft-read-body'), snapshot.body);
    return;
  }
  showDialog(heading, subtitle, `${jobTools(job)}
    <form id="job-form" class="modal-form" ${identity} aria-labelledby="dialog-title">
      <p>渠道发布状态　${statusPill(stateOf(job))}</p>
      <div class="field"><label for="job-status">手动登记状态</label><select id="job-status" name="status" autofocus>
        ${Object.entries(statuses).map(([key, label]) => `<option value="${key}" ${job.status === key ? 'selected' : ''}>${label}</option>`).join('')}
      </select></div>
      <div class="field"><label for="job-url">发布链接</label><input type="url" id="job-url" name="url" value="${escape(job.url)}" maxlength="2048" placeholder="https://" ${job.status === 'published' ? 'required' : ''}></div>
      <div class="field"><label for="job-note">处理备注</label><textarea id="job-note" name="note" rows="3" maxlength="3000" placeholder="例如审核中、失败原因或下次处理事项">${escape(job.note)}</textarea></div>
      ${reload}${modalButtons('保存发布记录')}
    </form>`);
}

async function copyJobText(id, control) {
  const command = control.dataset.action === 'copy-draft-command';
  const result = modal.querySelector('#copy-result');
  const setResult = (message) => {
    result.textContent = message;
    result.hidden = false;
  };
  control.disabled = true;
  try {
    const text = command
      ? `npm --prefix /home/yj/data/Workbench run ${byJob(id).platformId}:draft -- ${id}`
      : (await api('jobs/' + id + '/packet')).article.body;
    try {
      await navigator.clipboard.writeText(text);
      setResult(command ? '已复制 OpenCode 命令，可在本机终端运行。' : '已复制任务快照中的 Markdown 正文。');
    } catch {
      setResult(command ? '复制下方命令后在本机终端运行。' : '可选中并复制下方正文。');
      const body = document.createElement('textarea');
      body.setAttribute('aria-label', command ? '存草稿命令' : '任务正文');
      body.readOnly = true;
      body.rows = 5;
      body.value = text;
      result.append(body);
      body.select();
    }
  } catch (error) {
    setResult(error.message);
  } finally {
    control.disabled = false;
  }
}

function agentDialog() {
  showDialog('Agent 发布说明', 'B 站专栏支持单篇委托，百家号和头条号支持批次委托。',
    `<div class="modal-info"><ol>
      <li>B 站专栏在单条任务详情点「委托 B 站专栏子 Agent」，选择草稿、排期或立即投稿。</li>
      <li>在发布队列选择渠道排期，排好稿件顺序和首篇时间。</li>
      <li>点「保存并交给 Agent 发布」，队列将启动当前渠道的 Agent。已保存的批次在「我的排期」点「交给 Agent 发布」。</li>
      <li>工作台会在本机调用 Agent。请保持本机服务和已绑定的 Chrome 运行，在排期详情查看每篇的审核或定时回执。</li>
      <li>任务包记录建任务时的稿件、渠道和 Skill，供备份或手工交接。Agent 会直接读取这些数据。</li>
    </ol></div>
    <div class="form-footer"><span></span>${actionLink('查看发布队列', '#queue', { variant: 'primary' })}</div>`);
}

function showPreview(enabled) {
  const body = document.querySelector('#edit-body');
  const preview = document.querySelector('#body-preview');
  body.hidden = enabled;
  preview.hidden = !enabled;
  document.querySelector('[data-action="editor-write"]').setAttribute('aria-pressed', !enabled);
  document.querySelector('[data-action="editor-preview"]').setAttribute('aria-pressed', enabled);
  if (!enabled) return;
  if (!body.value.trim()) {
    preview.textContent = '正文预览将在这里显示。';
    return;
  }
  renderMarkdown(preview, body.value);
}

async function load() {
  try {
    await refresh();
  } catch (error) {
    loadError = error.message;
  }
  render();
}

window.addEventListener('hashchange', ()=>{void refreshPublicationView();});
window.addEventListener('hashchange', () => {
  if (modal.open && !busy) modal.close();
  render();
  if (route().page === 'platforms') void refreshVisibleSkills();
});

window.addEventListener('focus', refreshVisibleBrowserChecks);
document.addEventListener('visibilitychange', refreshVisibleBrowserChecks);
window.addEventListener('focus', refreshPublicationView);
document.addEventListener('visibilitychange', refreshPublicationView);
window.addEventListener('focus', refreshVisibleSkills);
document.addEventListener('visibilitychange', refreshVisibleSkills);

document.querySelector('.skip-link').addEventListener('click', (event) => {
  event.preventDefault();
  main.focus();
});

document.addEventListener('click', (event) => {
  const target = event.target.closest('[data-action]');
  if (!target) {
    if (modal.open && !busy && event.target.closest('#modal a[href^="#"]')) modal.close();
    return;
  }
  const { action, id } = target.dataset;
  if (action === 'close' && !busy) modal.close();
  if (action === 'retry') void load();
  if (action === 'brand-facts') showBrandFacts({api,escape,showDialog});
  if (action === 'draft-trash') showDraftTrash({api,escape,showDialog,rememberDraft,refreshDraftList,notify});
  if (action === 'import-word') openWordImport();
  if (action === 'view-draft') void showDraftDetails(id);
  if (action === 'retry-draft-search') refreshDraftList();
  if (action === 'retry-queue-search') refreshQueueList();
  if (action === 'queue-page') {
    const { page, batchPage } = route().queue;
    changeQueueFilters({ page, batchPage, [target.dataset.field]: Number(target.dataset.page) });
  }
  if (action === 'reset-queue-filters') {
    document.querySelector('#queue-search').value = '';
    document.querySelector('#queue-platform-filter').value = '';
    document.querySelector('#queue-status-filter').value = 'all';
    const day = document.querySelector('#queue-day');
    if (day) day.value = '';
    document.querySelector('#queue-search').focus();
    changeQueueFilters({ q: '', platform: '', status: 'all', day: '' });
  }
  if (action === 'clear-draft-search') {
    const input = document.querySelector('#draft-search');
    search = input.value = '';
    input.focus();
    refreshDraftList();
  }
  if (action === 'import') {
    if ((!editorBuffers.has('new') && !importedDraft) || window.confirm('导入文件将替换尚未保存的新稿件。继续导入？')) {
      fileInput.click();
    }
  }
  if (action === 'agent') agentDialog();
  if (action === 'delegate-batch') void delegateSavedBatch(target);
  if (action === 'skill-directory') void showSkills({ focusId: target.dataset.returnId });
  if (action === 'read-skill') void showSkills({ id });
  if (action === 'chart-data') chartDataDialog();
  if (action === 'record-manual') manualJobDialog({ board:true, initialDay:target.dataset.day });
  if (action === 'new-manual') manualJobDialog();
  if (action === 'finish-manual') void finishManualJob(target);
  if (action === 'platform') platformDialog(id);
  if (action === 'add-platform') addPlatformDialog();
  if (action === 'remove-platform') removePlatformDialog(id);
  if (action === 'bind-platform') bindingDialog(id);
  if (action === 'confirm-unbind') confirmUnbind(id);
  if (action === 'binding-help') bindingHelp();
  if (action === 'browser-health') void runBrowserHealth(id);
  if (action === 'feature-draft') {
    featuredDraftId = id;
    render();
    main.querySelector('.feature-tab[aria-pressed="true"]')?.focus({ preventScroll: true });
  }
  if (action === 'queue-draft') {
    if (id && draftHasChanges(id)) {
      showDialog('稿件有未保存的修改', '保存稿件后再创建任务，队列将使用最新保存的版本。',
        `<div class="form-footer"><span></span>${actionLink('返回编辑', '#drafts/' + encodeURIComponent(id), { variant: 'primary' })}</div>`);
      return;
    }
    queueDialog(id);
  }
  if (action === 'queue-platform') queueDialog(undefined, id);
  if (['job', 'view-job', 'delete-job'].includes(action)) void jobDialog(id, action);
  if (action === 'bilibili-agent') {
    const job = byJob(id);
    const binding = platformBinding('bilibili');
    if (job?.platformId === 'bilibili') openBilibiliOperator(job, binding?.source === 'chrome' ? binding : null, {
      showDialog, escape, api, notify,
      refreshJob: async jobId => {
        cacheJobs([await api('jobs/' + encodeURIComponent(jobId))]);
        if (route().page === 'queue') refreshQueueList();
      },
    });
  }
  if (action === 'copy-body' || action === 'copy-draft-command') void copyJobText(id, target);
  if (action === 'editor-preview') showPreview(true);
  if (action === 'editor-write') showPreview(false);
  if (action === 'confirm-delete') confirmDraftDeletion(id);
});

modal.addEventListener('cancel', (event) => {
  if (busy) event.preventDefault();
});

document.addEventListener('input', (event) => {
  const { target } = event;
  if (target.id === 'draft-search') {
    search = target.value;
    refreshDraftList(true);
  }
  if (target.id === 'queue-search') {
    changeQueueFilters({ q: target.value }, true);
  }
  if (target.form?.id === 'editor-form') {
    editorBuffers.set(target.form.dataset.id, Object.fromEntries(new FormData(target.form)));
    if (target.id === 'edit-body') document.querySelector('#body-count').textContent = target.value.length;
  }
});

document.addEventListener('change', (event) => {
  const { target } = event;
  if (target.form?.id === 'manual-job-form' && target.name === 'status') changeManualStatus(target.form, target.value);
  if (target.id === 'job-status') document.querySelector('#job-url').required = target.value === 'published';
  if (target.id === 'queue-platform-filter') {
    changeQueueFilters({ platform: target.value });
  }
  if (target.id === 'queue-status-filter') changeQueueFilters({ status: target.value });
  if (target.id === 'queue-day') changeQueueFilters({ day: target.value });
  if (target.id !== 'select-all' && target.name !== 'platformIds') return;
  const all = modal.querySelector('#select-all');
  const channels = [...modal.querySelectorAll('input[name="platformIds"]')];
  if (target === all) channels.forEach((item) => { item.checked = all.checked; });
  const count = channels.filter((item) => item.checked).length;
  all.checked = count === channels.length;
  all.indeterminate = count > 0 && count < channels.length;
});

fileInput.addEventListener('change', async () => {
  const [file] = fileInput.files;
  fileInput.value = '';
  if (!file) return;
  try {
    if (file.size > 1_000_000) throw new Error('请导入 1 MB 以内的 Markdown 或纯文本文件。');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()).replace(/^\uFEFF/, '');
    if (text.length > 250_000 || text.includes('\0')) throw new Error('请导入 25 万字符以内的 UTF-8 文本。');
    const heading = /^\s*#\s+([^\r\n]+)\r?\n?/.exec(text);
    const title = (heading ? heading[1].trim().replace(/\s+#+$/, '') : file.name.replace(/\.[^.]+$/, '')).slice(0, 300);
    importedDraft = { title, body: heading ? text.slice(heading[0].length).replace(/^\s*\r?\n/, '') : text };
    editorBuffers.delete('new');
    go('drafts/new');
    notify('已导入文本，请检查并保存稿件。');
  } catch (error) {
    notify(error instanceof TypeError ? '文件无法按 UTF-8 读取。' : error.message);
  }
});

document.addEventListener('submit', async (event) => {
  const form = event.target;
  if (!['editor-form', 'queue-form', 'job-form', 'manual-job-form', 'delete-job-form', 'delete-form', 'binding-form', 'unbind-form', 'platform-add-form', 'platform-remove-form'].includes(form.id)) return;
  event.preventDefault();
  if (busy) return;
  const data = new FormData(form);
  const fields = Object.fromEntries(data);
  const errorBox = form.querySelector('.form-error');
  const submit = event.submitter || form.querySelector('button[type="submit"]');
  const id = form.dataset.id;
  busy = true;
  submit.disabled = true;
  errorBox.hidden = true;

  try {
    if (form.id === 'platform-add-form' || form.id === 'platform-remove-form') {
      const remove = form.id === 'platform-remove-form';
      const restore = submit.dataset.restoreId;
      const result = remove ? await api('platforms/' + id, { method: 'DELETE' }) :
        await api(restore ? 'platforms/' + restore + '/restore' : 'platforms', { method: 'POST', data: restore ? {} : fields });
      await refresh();
      modal.close();
      render();
      if (remove) main.querySelector('[data-action="add-platform"]')?.focus({ preventScroll: true });
      else document.getElementById('platform-card-' + result.id)?.focus();
      notify(remove ? '已移除平台。' : '已添加「' + result.name + '」。');
    } else if (form.id === 'editor-form') {
      if (id === 'new' && route().nextQueue && !fields.body.trim()) throw new Error('请填写稿件正文，再选择分发渠道。');
      const draft = await api(id === 'new' ? 'drafts' : 'drafts/' + id, {
        method: id === 'new' ? 'POST' : 'PUT', data: fields,
      });
      cacheDraft(draft);
      if (editorBuffers.has(id)) {
        const currentFields = editorBuffers.get(id);
        editorBuffers.delete(id);
        if (Object.keys(fields).some((key) => currentFields[key] !== fields[key])) {
          editorBuffers.set(draft.id, currentFields);
        }
      }
      if (id === 'new') importedDraft = undefined;
      const current = route();
      if (current.page === 'drafts' && current.id === id) {
        if (id === 'new' && current.nextQueue && !draftHasChanges(draft.id)) go('queue?draft=' + encodeURIComponent(draft.id));
        else go('drafts/' + draft.id);
      }
      else if (current.page === 'overview' || (current.page === 'drafts' && !current.id)) render();
      notify('稿件已保存。');
    } else if (form.id === 'queue-form') {
      const platformIds = data.getAll('platformIds');
      if (!platformIds.length) {
        form.querySelector('[name="platformIds"]').focus();
        throw new Error('请至少选择一个渠道。');
      }
      if (draftHasChanges(fields.draftId)) {
        throw new Error('所选稿件有未保存的修改。请先保存稿件，再创建任务。');
      }
      const result = await api('jobs', { method: 'POST', data: { draftId: fields.draftId, platformIds } });
      cacheJobs(result.jobs);
      modal.close();
      go('queue');
      notify(result.createdCount ? `已创建 ${result.createdCount} 条发布任务。` : '所选稿件版本已在队列中。');
    } else if (form.id === 'manual-job-form') {
      const job = await api(id ? 'jobs/' + id : 'jobs/manual', {
        method:id ? 'PATCH' : 'POST',
        data:{ ...fields, quantity:Number(fields.quantity), ...(!id && {requestId:form.dataset.requestId}) },
        ...(id && {headers:{'If-Match':'"' + form.dataset.revision + '"'}}),
      });
      cacheJobs([job]);
      modal.close();
      if (route().page === 'queue' && !id) {
        const filters = job.status === 'published' ? {mode:'history', platform:job.platformId, day:job.day} : {};
        go(queueHref(filters).slice(1));
      } else render();
      notify(job.status === 'published' ? byPlatform(job.platformId).name + '已登记发布 ' + job.quantity + ' 篇。' : '已保存手动发布待办。');
    } else if (form.id === 'job-form') {
      const job = await api('jobs/' + id, { method: 'PATCH', data: fields, headers: { 'If-Match': '"' + form.dataset.revision + '"' } });
      cacheJobs([job]);
      modal.close();
      render();
      notify('发布记录已更新。');
    } else if (form.id === 'delete-job-form') {
      await api('jobs/' + id, { method: 'DELETE', headers: { 'If-Match': '"' + form.dataset.revision + '"' } });
      workspace.jobs = workspace.jobs.filter(job => job.id !== id);
      modal.close();
      render();
      main.querySelector('#queue-search')?.focus({ preventScroll: true });
      notify('发布任务已从队列删除。');
    } else if (form.id === 'binding-form' || form.id === 'unbind-form') {
      const saving = form.id === 'binding-form';
      let binding;
      if (saving) {
        const check = accountToConfirm(id);
        if (!check || check.checkedAt !== form.dataset.checkedAt) throw new Error('核验结果已经更新或过期，请重新打开账号详情。');
        const response = await confirmBrowserAccount(id, check.checkedAt);
        if (response?.code === 'stale-check' || response?.code === 'identity-unavailable') {
          void refreshBrowserChecks();
          throw new Error('当前账号的核验结果已变化，请核对最新结果再绑定。');
        }
        if (response?.ok !== true || response.binding?.platformId !== id || response.binding.source !== 'chrome') {
          throw new Error('暂时无法确认绑定。请重新核验此渠道，再确认账号。');
        }
        binding = response.binding;
      } else {
        await api('bindings/' + encodeURIComponent(id), { method: 'DELETE' });
      }
      const others = (workspace.bindings ?? []).filter((item) => item.platformId !== id);
      workspace.bindings = saving ? [...others, binding] : others;
      modal.close();
      go('platforms');
      main.querySelector(`[data-action="bind-platform"][data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
      notify(saving ? '已绑定「' + binding.accountName + '」。' : '账号记录已移除。');
    } else {
      await api('drafts/' + id, { method: 'DELETE' });
      workspace.drafts = workspace.drafts.filter((draft) => draft.id !== id);
      editorBuffers.delete(id);
      modal.close();
      const current = route();
      if (current.page === 'drafts' && !current.id) {
        document.querySelector('#draft-search').focus({ preventScroll: true });
        refreshDraftList();
      } else if (current.page === 'drafts' && current.id === id) go('drafts');
      notify('稿件已移入回收站。');
    }
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
    const reload = form.querySelector('[data-job-reload]');
    if (reload && error.status === 412) reload.hidden = false;
    if (reload && (error.status === 404 || error.status === 412)) refreshQueueList();
  } finally {
    busy = false;
    submit.disabled = false;
  }
});

document.addEventListener('change',event=>{
  if(event.target.id==='draft-state'){draftState=event.target.value;refreshDraftList();}
});
updateClock();
setInterval(updateClock, 15_000);
setInterval(expireBrowserChecks, 15_000);
setInterval(refreshVisibleSkills, 15_000);
setInterval(refreshPublicationView, 5000);
void load();
