import { healthTargets, permissionsFor, workbenchOrigins } from './platform-link.mjs';

const params = new URLSearchParams(location.search);
const origin = params.get('origin');
const targets = healthTargets(params.get('platformId') ?? undefined);
const entries = document.querySelector('#health-targets');
const status = document.querySelector('#health-status');
const actionError = document.querySelector('#action-error');
const authorize = document.querySelector('#authorize-health');
const workbench = document.querySelector('#workbench-link');

if (!workbenchOrigins.has(origin) || !targets.length) {
  actionError.textContent = '请从工作台的「发布平台」页面发起检查。';
} else {
  for (const target of targets) {
    const entry = document.createElement('li');
    entry.textContent = target.name;
    entries.append(entry);
  }
  entries.hidden = false;
  authorize.hidden = false;
  workbench.href = `${origin}/#platforms`;
  workbench.hidden = false;

  authorize.addEventListener('click', async () => {
    actionError.textContent = '';
    status.textContent = '正在等待 Chrome 授权…';
    authorize.disabled = true;
    try {
      const granted = await chrome.permissions.request({ origins: targets.flatMap(permissionsFor) });
      if (!granted) {
        status.textContent = '本次体检尚未开始。可重新授权，或返回工作台单独检查已授权的渠道。';
        authorize.disabled = false;
        return;
      }
      const started = await chrome.runtime.sendMessage({ type: 'workbench.start-health.v2' });
      if (!started?.ok) throw new Error('无法开始检查');
      status.textContent = '检查已开始，请返回工作台查看进度。';
      authorize.hidden = true;
    } catch {
      status.textContent = '';
      actionError.textContent = '启动检查失败，请重试。';
      authorize.disabled = false;
    }
  });
}
