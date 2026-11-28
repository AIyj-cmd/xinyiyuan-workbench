import { inspectLoginPage } from './login-detector.mjs';
import {
  healthTargets, isReusableHealthTab, permissionFor, permissionsFor, platformForCreatorTab,
  platformForLoginCheck, platformIds, sameLoginCheckPage,
  workbenchCheckUrl, workbenchOrigins,
} from './platform-link.mjs';

const supportedStatuses = new Set(['signed-in', 'signed-out', 'unknown']);
const supportedReasons = new Set([
  'account-controls', 'baijiahao-creator-home', 'baijiahao-account-settings', 'bilibili-creator-home',
  'bilibili-account-home', 'netease-creator-profile', 'sohu-creator-profile', 'toutiao-creator-profile', 'website-admin',
  'wechat-creator-profile', 'zhihu-creator-profile',
  'login-page', 'login-form', 'qr-login', 'challenge', 'loading', 'insufficient-evidence',
  'permission-denied', 'navigation-timeout', 'page-changed', 'conflicting-session',
  'script-permission', 'script-error', 'script-timeout', 'source-tab', 'worker-error',
]);
const resultLifetime = 15 * 60 * 1000;
const autoOpenWindow = 10_000;
const existingTabWindow = 4_500;
const temporaryPageWindow = 22_000;
const accountPageWindow = 10_000;
const websiteProfilePath = /^\/admin\/users\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const batchKey = 'login-health-run.v2';
const activeChecks = new Map();
const healthTabs = new Map();
let activeBatch;
const resultKey = (platformId) => `login-check:${platformId}`;
const failure = (code) => ({ ok: false, code });

function isWorkbenchPage(sender) {
  if (!workbenchOrigins.has(sender.origin)) return false;
  if (sender.frameId !== undefined && sender.frameId !== 0) return false;
  try {
    return new URL(sender.url).origin === sender.origin;
  } catch {
    return false;
  }
}

function cleanIdentity(platformId, check) {
  if (check?.status !== 'signed-in') return undefined;
  const validField = (value, limit) => {
    if (typeof value !== 'string' || /[\u0000-\u001F\u007F]/u.test(value)) return '';
    const cleaned = value.trim();
    return cleaned.length <= limit ? cleaned : '';
  };
  const accountName = validField(check.identity?.accountName, 100);
  const accountId = validField(check.identity?.accountId, 160);
  if (accountName) return accountId ? { accountName, accountId } : { accountName };
  if (platformId === 'baijiahao' && check.reason === 'baijiahao-account-settings' && /^\d{5,30}$/.test(accountId)) {
    return { accountId };
  }
}

function currentCheck(check) {
  const age = Date.now() - Date.parse(check?.checkedAt);
  return supportedStatuses.has(check?.status) && Number.isFinite(age) && age >= 0 && age < resultLifetime;
}

async function readStatus(version) {
  const records = await chrome.storage.session.get([...platformIds.map(resultKey), batchKey]);
  const checks = platformIds.flatMap((platformId) => {
    const check = records[resultKey(platformId)];
    if (!currentCheck(check)) return [];
    const entry = { platformId, status: check.status, checkedAt: check.checkedAt };
    if (version === 1) return [entry];
    const reason = supportedReasons.has(check.reason) ? check.reason : 'insufficient-evidence';
    const identity = cleanIdentity(platformId, check);
    return [identity ? { ...entry, reason, identity } : { ...entry, reason }];
  });
  if (version === 1) return { version, checks };
  const recorded = records[batchKey];
  const batch = recorded?.state === 'running' && !activeBatch
    ? { ...recorded, state: 'interrupted', currentPlatformId: null, finishedAt: new Date().toISOString() }
    : recorded ?? null;
  return { version, checks, batch };
}

function pendingRouteChanged(tab) {
  return Boolean(tab.pendingUrl && !sameLoginCheckPage(tab.url, tab.pendingUrl));
}

async function inspectTab(tab, platform, timeoutMs = 6_000) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(failure('script-timeout')), timeoutMs);
  });
  const read = (async () => {
    try {
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: inspectLoginPage,
        args: [new URL(tab.url).origin, platform.id],
        injectImmediately: true,
      });
      const evidence = injection?.result;
      if (evidence?.reason === 'page-changed') return failure('page-changed');
      if (!supportedStatuses.has(evidence?.status)) return failure('script-error');
      const reason = supportedReasons.has(evidence.reason) ? evidence.reason : 'insufficient-evidence';
      const identity = cleanIdentity(platform.id, evidence);
      const identityPath = platform.id === 'website' && evidence.status === 'signed-in' && !identity
        && typeof evidence.identityPath === 'string' && websiteProfilePath.test(evidence.identityPath)
        ? evidence.identityPath : undefined;
      const check = { status: evidence.status, reason, ...(identity ? { identity } : {}) };
      return { ok: true, check, identityPath };
    } catch (error) {
      const denied = /host permission|cannot access|not allowed|activeTab/i.test(error?.message ?? '');
      return failure(denied ? 'script-permission' : 'script-error');
    }
  })();

  try {
    return await Promise.race([read, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function captureCheck(tab, platform, timeoutMs) {
  if (pendingRouteChanged(tab)) return failure('page-changed');
  const evidence = await inspectTab(tab, platform, timeoutMs);
  if (!evidence.ok) return evidence;

  let latestTab;
  try {
    latestTab = await chrome.tabs.get(tab.id);
  } catch {
    return failure('page-changed');
  }
  if (platformForLoginCheck(latestTab.url)?.id !== platform.id
      || !sameLoginCheckPage(tab.url, latestTab.url) || pendingRouteChanged(latestTab)) {
    return failure('page-changed');
  }
  return { ...evidence, check: { ...evidence.check, checkedAt: new Date().toISOString() }, latestTab };
}

async function checkActivePage(tabId, requestedOpenBefore) {
  const readBy = Date.now() + autoOpenWindow;
  const openBy = Math.min(readBy, requestedOpenBefore);
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return failure('source-tab');
  }
  if (Date.now() >= readBy) return failure('worker-timeout');
  const platform = platformForLoginCheck(tab.url);
  if (!tab.active || !platform) return failure('source-tab');

  const outcome = await captureCheck(tab, platform);
  if (!outcome.ok) return outcome;

  const { check, latestTab } = outcome;
  try {
    await chrome.storage.session.set({ [resultKey(platform.id)]: check });
  } catch {
    return failure('storage-error');
  }

  let openedWorkbench = false;
  if (Date.now() < openBy) {
    try {
      await chrome.tabs.create({
        url: workbenchCheckUrl(platform),
        windowId: latestTab.windowId,
        active: latestTab.active,
      });
      openedWorkbench = true;
    } catch {
      // The recorded result remains available through the workbench page.
    }
  }
  return { ok: true, status: check.status, openedWorkbench };
}

function unknownCheck(reason) {
  return { status: 'unknown', reason, checkedAt: new Date().toISOString() };
}

async function probeHealthTab(tabId, target, deadline, findingIdentity) {
  let partial = { check: unknownCheck('navigation-timeout') };
  let settleBy = deadline;
  while (Date.now() < Math.min(deadline, settleBy)) {
    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      return { check: unknownCheck('source-tab') };
    }
    // Activation affects tab cleanup, not the validity of read-only checks.
    const ownership = healthTabs.get(tabId);
    if (tab.active && ownership) ownership.activated = true;
    if (isReusableHealthTab(target, tab.url) && !pendingRouteChanged(tab)) {
      const remaining = Math.min(deadline, settleBy) - Date.now();
      if (remaining <= 0) break;
      const outcome = await captureCheck(tab, target, Math.min(remaining, 4_000));
      if (outcome.ok) {
        const { check } = outcome;
        if (check.identity?.accountName || check.reason === 'challenge') return outcome;
        if (check.status === 'signed-in') {
          if (!findingIdentity && (target.identityUrl || outcome.identityPath)) return outcome;
          if (partial.check.status !== 'signed-in') {
            settleBy = findingIdentity && target.id === 'baijiahao' ? deadline : Date.now() + 3_500;
          }
          if (check.identity?.accountId) settleBy = Math.min(settleBy, Date.now() + 3_500);
          partial = outcome;
        } else if (check.status === 'signed-out') {
          if (partial.check.status !== 'signed-out') settleBy = Date.now() + 1_000;
          partial = outcome;
        } else if (partial.check.status === 'unknown') {
          partial = outcome;
        }
      } else if (outcome.code === 'script-permission' && tab.status === 'complete') {
        return partial.check.status === 'unknown' && !partial.ok ? { check: unknownCheck(outcome.code) } : partial;
      } else if (partial.check.status === 'unknown' && !partial.ok) {
        partial = { check: unknownCheck(outcome.code) };
      }
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  return partial;
}

function checkPriority(outcome) {
  const check = outcome?.check;
  if (check?.identity?.accountName) return 6;
  if (check?.status === 'signed-in') return check.identity?.accountId ? 5 : 4;
  if (check?.status === 'signed-out') return 3;
  if (check?.reason === 'challenge') return 2;
  return check ? 1 : 0;
}

function betterOutcome(first, second) {
  const earlier = checkPriority(first);
  const later = checkPriority(second);
  return later > earlier || (later === earlier && second?.ok && !first?.ok) ? second : first;
}

async function checkExistingPages(target, windowId) {
  const tabs = await chrome.tabs.query({ url: permissionsFor(target) });
  const rank = tab => {
    const preferredRoute = sameLoginCheckPage(tab.url, target.identityUrl)
      || sameLoginCheckPage(tab.url, target.url);
    return Number(Boolean(platformForCreatorTab(tab.url))) * 8 + Number(preferredRoute) * 4
      + Number(tab.windowId === windowId) * 2 + Number(tab.status === 'complete');
  };
  const candidates = tabs
    .filter(tab => Number.isInteger(tab.id) && !tab.discarded && !tab.frozen
      && isReusableHealthTab(target, tab.url) && !healthTabs.has(tab.id))
    .sort((left, right) => rank(right) - rank(left) || (right.lastAccessed ?? 0) - (left.lastAccessed ?? 0))
    .slice(0, 5);
  const deadline = Date.now() + existingTabWindow;
  let best;
  for (const candidate of candidates) {
    if (Date.now() >= deadline) break;
    try {
      const tab = await chrome.tabs.get(candidate.id);
      if (tab.discarded || tab.frozen || !isReusableHealthTab(target, tab.url) || pendingRouteChanged(tab)) continue;
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const outcome = await captureCheck(tab, target, Math.min(remaining, 1_500));
      if (!outcome.ok || !isReusableHealthTab(target, outcome.latestTab.url)) continue;
      best = betterOutcome(best, outcome);
      if (best.check.identity) break;
    } catch {
      // An existing tab can close or navigate while Chrome lists candidates.
    }
  }
  return best;
}

async function checkTemporaryPage(target, windowId, url, timeout, findingIdentity = false) {
  const tab = await chrome.tabs.create({ url, windowId, active: false });
  const ownership = { activated: tab.active === true };
  healthTabs.set(tab.id, ownership);
  try {
    return await probeHealthTab(tab.id, target, Date.now() + timeout, findingIdentity);
  } finally {
    try {
      const current = await chrome.tabs.get(tab.id);
      if (!current.active && !ownership.activated) await chrome.tabs.remove(tab.id);
    } catch {
      // The user may already have closed the tab.
    } finally {
      healthTabs.delete(tab.id);
    }
  }
}

async function checkHealthTarget(target, windowId) {
  if (!await chrome.permissions.contains({ origins: [permissionFor(target)] })) {
    return unknownCheck('permission-denied');
  }
  let best;
  try {
    const baijiahao = target.id === 'baijiahao';
    const firstUrl = baijiahao ? target.identityUrl : target.url;
    let checkedSettings = false;
    best = await checkExistingPages(target, windowId).catch(() => undefined);
    if (best?.check.status !== 'signed-in') {
      // The official Baijiahao settings page exposes the name without waiting for the dashboard.
      const freshPage = await checkTemporaryPage(target, windowId, firstUrl, temporaryPageWindow, baijiahao);
      best = betterOutcome(best, freshPage);
      checkedSettings = baijiahao;
      if (baijiahao && best.check.status === 'unknown' && best.check.reason !== 'challenge'
          && !sameLoginCheckPage(freshPage.latestTab?.url, target.url)) {
        const home = await checkTemporaryPage(target, windowId, target.url, accountPageWindow, true);
        best = betterOutcome(best, home);
      }
    }
    const check = best.check;
    const identityUrl = target.identityUrl ?? (best.identityPath && new URL(best.identityPath, target.url).href);
    if (checkedSettings || check.status !== 'signed-in' || check.identity?.accountName || !identityUrl) return check;
    if (!baijiahao && sameLoginCheckPage(best.latestTab?.url, identityUrl)) return check;
    if (!await chrome.permissions.contains({ origins: [permissionFor({ url: identityUrl })] })) return check;
    // Open settings separately to leave existing tabs on their current pages.
    const details = await checkTemporaryPage(target, windowId, identityUrl,
      baijiahao ? temporaryPageWindow : accountPageWindow, true);
    if (check.status === 'signed-in' && details.check.status === 'signed-out') {
      return new URL(identityUrl).origin === new URL(target.url).origin
        ? details.check : unknownCheck('conflicting-session');
    }
    if (baijiahao && (details.check.identity || details.check.reason === 'challenge')) return details.check;
    return betterOutcome(best, details).check;
  } catch {
    return best?.check ?? unknownCheck('worker-error');
  }
}

function startHealth(targets, windowId) {
  if (activeBatch) return activeBatch.ready;
  const batch = {
    state: 'running', platformIds: targets.map(target => target.id), completedIds: [],
    currentPlatformId: null, startedAt: new Date().toISOString(),
  };
  const ready = chrome.storage.session.set({ [batchKey]: batch }).then(() => ({ ok: true }));
  activeBatch = { ready, batch };
  void (async () => {
    try {
      await ready;
      for (const target of targets) {
        batch.currentPlatformId = target.id;
        await chrome.storage.session.set({ [batchKey]: batch });
        const targetStartedAt = Date.now();
        let check = await checkHealthTarget(target, windowId);
        const key = resultKey(target.id);
        if (check.reason === 'page-changed') {
          const latest = (await chrome.storage.session.get(key))[key];
          if (currentCheck(latest) && Date.parse(latest.checkedAt) >= targetStartedAt) check = latest;
        }
        batch.completedIds.push(target.id);
        await chrome.storage.session.set({ [batchKey]: batch, [key]: check });
      }
      await chrome.storage.session.set({
        [batchKey]: { ...batch, state: 'complete', currentPlatformId: null, finishedAt: new Date().toISOString() },
      });
    } catch {
      try {
        await chrome.storage.session.set({
          [batchKey]: { ...batch, state: 'interrupted', currentPlatformId: null, finishedAt: new Date().toISOString() },
        });
      } catch {
        // Session storage may be unavailable.
      }
    } finally {
      activeBatch = undefined;
    }
  })();
  return ready;
}

async function openHealth(origin, targets, windowId) {
  if (activeBatch) return activeBatch.ready;
  const available = await chrome.permissions.contains({ origins: targets.flatMap(permissionsFor) });
  if (activeBatch) return activeBatch.ready;
  if (available) return startHealth(targets, windowId);

  const page = new URL(chrome.runtime.getURL('health.html'));
  page.searchParams.set('origin', origin);
  page.searchParams.set('platformId', targets.map(target => target.id).join(','));
  await chrome.tabs.create({ url: page.href, windowId, active: true });
  return { ok: true, authorizationRequired: true };
}

async function confirmAccount(origin, platformId, checkedAt) {
  const key = resultKey(platformId);
  const check = (await chrome.storage.session.get(key))[key];
  const batch = activeBatch?.batch;
  if (batch?.platformIds.includes(platformId) && !batch.completedIds.includes(platformId)) return failure('stale-check');
  if (!currentCheck(check) || check.checkedAt !== checkedAt || check.status !== 'signed-in') {
    return failure('stale-check');
  }
  const identity = cleanIdentity(platformId, check);
  if (!identity) return failure('identity-unavailable');

  // Bind the verified public identifier when the Baijiahao settings page omits the display name.
  const accountName = identity.accountName ?? `百家号 ID ${identity.accountId}`;
  const response = await fetch(`${origin}/api/bindings/${platformId}/verified`, {
    method: 'PUT',
    mode: 'cors',
    credentials: 'omit',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...identity, accountName, checkedAt }),
    signal: AbortSignal.timeout(7_000),
  });
  if (response.status === 409) return failure('stale-check');
  if (!response.ok) return failure('save-error');
  const binding = await response.json();
  return { ok: true, binding };
}

function respond(promise, sendResponse, fallback = failure('worker-error')) {
  void promise.then(sendResponse, () => sendResponse(fallback));
  return true;
}

chrome.tabs.onActivated.addListener(({ tabId }) => {
  const ownership = healthTabs.get(tabId);
  if (ownership) ownership.activated = true;
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || (sender.frameId !== undefined && sender.frameId !== 0)) return false;
  if (message?.type === 'workbench.start-health.v2' && Object.keys(message).length === 1
      && sender.url?.startsWith(chrome.runtime.getURL('health.html') + '?')) {
    const url = new URL(sender.url);
    const targets = healthTargets(url.searchParams.get('platformId') ?? undefined);
    if (!workbenchOrigins.has(url.searchParams.get('origin')) || !targets.length) return false;
    return respond(startHealth(targets, sender.tab?.windowId), sendResponse);
  }
  if (sender.url !== chrome.runtime.getURL('popup.html')) return false;
  if (message?.type !== 'workbench.check-active-page.v1' || Object.keys(message).length !== 3) return false;
  if (!Number.isInteger(message.tabId) || message.tabId < 0) return false;
  if (!Number.isSafeInteger(message.openBefore) || message.openBefore <= 0) return false;

  const { tabId } = message;
  const check = activeChecks.get(tabId) ?? checkActivePage(tabId, message.openBefore).finally(() => {
    activeChecks.delete(tabId);
  });
  activeChecks.set(tabId, check);
  return respond(check, sendResponse);
});

chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object' || !isWorkbenchPage(sender)) return false;
  const fieldCount = Object.keys(message).length;
  if (message.type === 'workbench.login-status.v1' && fieldCount === 1) {
    return respond(readStatus(1), sendResponse, null);
  }
  if (message.type === 'workbench.login-status.v2' && fieldCount === 1) {
    return respond(readStatus(2), sendResponse, null);
  }
  if (message.type === 'workbench.open-health.v2'
      && (fieldCount === 1 || (fieldCount === 2 && typeof message.platformId === 'string'))) {
    const targets = healthTargets(message.platformId);
    if (!targets.length) return false;
    return respond(openHealth(sender.origin, targets, sender.tab?.windowId), sendResponse);
  }
  if (message.type === 'workbench.confirm-account.v2' && fieldCount === 3
      && platformIds.includes(message.platformId) && typeof message.checkedAt === 'string') {
    return respond(confirmAccount(sender.origin, message.platformId, message.checkedAt), sendResponse, failure('save-error'));
  }
  return false;
});
