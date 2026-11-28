const extensionId = 'bklkgdbkhaiejfemgkakoogipjlpmhle';
const lifetime = 15 * 60 * 1_000;
const historyKey = 'workbench.browser-check-history.v1';
const statuses = new Set(['signed-in', 'signed-out', 'unknown']);
const batchStates = new Set(['running', 'complete', 'interrupted']);

function checkTime(check) {
  if (typeof check?.platformId !== 'string' || !statuses.has(check.status) || typeof check.checkedAt !== 'string') return NaN;
  return Date.parse(check.checkedAt);
}

export function isCurrentCheck(check, now = Date.now()) {
  const checkedAt = checkTime(check);
  return Number.isFinite(checkedAt) && checkedAt <= now && now - checkedAt < lifetime;
}

function latestObservations(checks) {
  const latest = new Map();
  const now = Date.now();
  for (const check of checks) {
    const timestamp = checkTime(check);
    if (!Number.isFinite(timestamp) || timestamp > now) continue;
    if (checkTime(latest.get(check.platformId)) >= timestamp) continue;
    const { platformId, status, checkedAt } = check;
    latest.set(platformId, { platformId, status, checkedAt });
  }
  return latest;
}

export function readBrowserCheckHistory() {
  try {
    const checks = JSON.parse(globalThis.localStorage.getItem(historyKey));
    return latestObservations(Array.isArray(checks) ? checks : []);
  } catch {
    return new Map();
  }
}

export function rememberBrowserChecks(history, checks) {
  const stored = readBrowserCheckHistory();
  const latest = latestObservations([...stored.values(), ...history.values(), ...checks]);
  const entries = [...latest.values()];
  const changed = latest.size !== stored.size || entries.some((check) => stored.get(check.platformId)?.checkedAt !== check.checkedAt);
  if (changed) {
    try {
      globalThis.localStorage.setItem(historyKey, JSON.stringify(entries));
    } catch {
      // In-page history is still available when browser storage is blocked.
    }
  }
  return latest;
}

function sendToExtension(message, timeout = 3_000) {
  const runtime = globalThis.chrome?.runtime;
  if (typeof runtime?.sendMessage !== 'function') return Promise.resolve(null);
  return new Promise((resolve) => {
    const finish = (value) => {
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeout);
    try {
      runtime.sendMessage(extensionId, message, (response) => finish(runtime.lastError ? null : response));
    } catch {
      finish(null);
    }
  });
}

export async function readBrowserHealth() {
  const response = await sendToExtension({ type: 'workbench.login-status.v2' });
  if (response?.version !== 2 || !Array.isArray(response.checks)) return null;
  const batch = response.batch;
  const currentBatch = batchStates.has(batch?.state) && Array.isArray(batch.platformIds)
    && batch.platformIds.length && Array.isArray(batch.completedIds);
  return {
    checks: response.checks.filter((check) => isCurrentCheck(check)),
    batch: currentBatch ? batch : null,
  };
}

export function startBrowserHealth(platformId) {
  return sendToExtension({ type: 'workbench.open-health.v2', ...(platformId ? { platformId } : {}) }, 8_000);
}

export function confirmBrowserAccount(platformId, checkedAt) {
  return sendToExtension({ type: 'workbench.confirm-account.v2', platformId, checkedAt }, 12_000);
}
