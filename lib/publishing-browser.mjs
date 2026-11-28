import { Page } from '@jackwener/opencli/browser/page';
import { setTimeout as delay } from 'node:timers/promises';
import { inspectLoginPage } from '../chrome-binding/login-detector.mjs';

export const makePage = (session, contextId) => new Page(session, 600, contextId, 'background');

export async function until(read, message, timeout = 22000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await delay(400);
  } while (Date.now() < deadline);
  throw new Error(message);
}

export async function matchAccount(page, binding, { url, platformId, name }) {
  try { await page.goto(url, { waitUntil: 'none' }); }
  catch (error) {
    // Chrome can cancel the first navigation while attaching a new background tab.
    if (error.message !== 'Navigation rejected.') throw error;
    await page.goto(url, { waitUntil: 'none' });
  }
  const result = await until(async () => {
    const observed = await page.evaluate(inspectLoginPage, new URL(url).origin, platformId);
    if (observed.status === 'signed-out' || observed.reason === 'challenge') return { match: false };
    if (observed.status !== 'signed-in' || !observed.identity) return false;
    const { accountId, accountName } = observed.identity;
    return { match: binding.accountId ? accountId === binding.accountId : accountName === binding.accountName };
  }, `${name}后台未显示可核验的账号，请在 Chrome 中打开账号页面。`);
  return result.match;
}

// The editor and its preview may use different numbers of blank lines between paragraphs.
export const readable = value => value.replaceAll('\u00a0', ' ').replaceAll('\u200b', '').split(/\r?\n/).map(line => line.trim()).filter(Boolean).join('\n');
