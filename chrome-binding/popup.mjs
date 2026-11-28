import { platformForCreatorTab, platformForLoginCheck, workbenchBindingUrl } from './platform-link.mjs';

const tabStatus = document.querySelector('#tab-status');
const checkAction = document.querySelector('#check-action');
const bindAction = document.querySelector('#bind-action');
const platformsAction = document.querySelector('#platforms-action');
const actionError = document.querySelector('#action-error');
const controls = [checkAction, bindAction, platformsAction];
const statusLabels = new Map([
  ['signed-in', '已登录'],
  ['signed-out', '未登录'],
  ['unknown', '待核验'],
]);
const checkErrors = new Map([
  ['source-tab', '请回到支持的平台创作后台，再从该标签页打开扩展。'],
  ['page-changed', '核验期间页面发生跳转。请等页面稳定后重新核验。'],
  ['script-permission', 'Chrome 暂未授权读取此页。请从创作后台的标签页重新点击工具栏扩展。'],
  ['script-error', '读取页面失败。请刷新创作后台后重新核验。'],
  ['script-timeout', '页面读取超时。请等创作后台加载完成后重试。'],
  ['storage-error', '已读取页面，但 Chrome 未能保存结果，请重新核验。'],
  ['worker-timeout', '等待核验结果超时。可以前往工作台刷新结果。'],
]);

let busy = false;

async function within(pending, milliseconds, errorCode) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(errorCode)), milliseconds);
  });
  try {
    return await Promise.race([pending, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function activeTab() {
  const [tab] = await within(chrome.tabs.query({ active: true, currentWindow: true }), 2_000, 'source-tab');
  return tab;
}

async function identifyTab() {
  try {
    const tab = await activeTab();
    const platform = platformForLoginCheck(tab?.url);
    if (platform) {
      tabStatus.textContent = `已识别${platform.name}页面。点击核验后读取此页面可见的登录信息。`;
      checkAction.hidden = false;
      bindAction.hidden = !platformForCreatorTab(tab.url);
    } else {
      tabStatus.textContent = '请打开平台创作后台，再使用此处的页面核验。';
    }
  } catch {
    tabStatus.textContent = '暂时无法读取当前标签页，可打开工作台查看已有结果。';
  }
}

async function performAction(action, fallbackMessage) {
  if (busy) return;
  busy = true;
  const previousStatus = tabStatus.textContent;
  actionError.textContent = '';
  controls.forEach((button) => { button.disabled = true; });

  try {
    await action();
  } catch (error) {
    if (tabStatus.textContent !== previousStatus) tabStatus.textContent = previousStatus;
    actionError.textContent = typeof fallbackMessage === 'function' ? fallbackMessage(error) : fallbackMessage;
  } finally {
    busy = false;
    checkAction.textContent = '核验当前页面';
    controls.forEach((button) => { button.disabled = false; });
  }
}

async function checkPage() {
  const openBefore = Date.now() + 10_000;
  checkAction.textContent = '正在核验…';
  const tab = await activeTab();
  const platform = platformForLoginCheck(tab?.url);
  if (!platform || !Number.isInteger(tab.id)) throw new Error('source-tab');
  tabStatus.textContent = `正在核验${platform.name}当前页面…`;

  const response = await within(
    chrome.runtime.sendMessage({ type: 'workbench.check-active-page.v1', tabId: tab.id, openBefore }),
    12_000,
    'worker-timeout',
  );
  if (response?.ok !== true || !statusLabels.has(response.status)) {
    throw new Error(response?.code ?? 'worker-error');
  }

  const result = `${platform.name}：${statusLabels.get(response.status)}。`;
  tabStatus.textContent = response.status === 'unknown'
    ? result + '页面暂时没有清晰的登录信号。可以打开账号菜单后重新核验。'
    : result + '本次核验结果已保存。';
  if (!response.openedWorkbench) {
    actionError.textContent = '结果已保存，但工作台页面未自动打开。可点击下方的「查看工作台状态」。';
  }
}

async function openWorkbench(register) {
  let platform = null;
  if (register) {
    const tab = await activeTab();
    platform = platformForCreatorTab(tab?.url);
    if (!platform) throw new Error('Unsupported tab');
  }
  await chrome.tabs.create({ url: workbenchBindingUrl(platform) });
  window.close();
}

checkAction.addEventListener('click', () => {
  void performAction(checkPage, error => checkErrors.get(error?.message) ?? '无法联系核验扩展。请在扩展程序页重新加载后再试。');
});
bindAction.addEventListener('click', () => {
  void performAction(() => openWorkbench(true), '渠道页面未打开，请重新打开扩展后重试。');
});
platformsAction.addEventListener('click', () => {
  void performAction(() => openWorkbench(false), '工作台页面未打开，请重试。');
});
void identifyTab();
