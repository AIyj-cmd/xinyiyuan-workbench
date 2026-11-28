const endpoint = 'model-settings';
const title = '通用 API 设置';

export async function showModelSettings({api, escape, showDialog, modalButtons, notify}) {
  const loading = showDialog(title, '', '<p class="modal-info" role="status">正在读取设置…</p>').querySelector('[role="status"]');
  const dialog = loading.closest('dialog');
  let config;
  try {
    config = await api(endpoint);
  } catch (error) {
    if (loading.isConnected && dialog.open) loading.textContent = error.message;
    return;
  }
  if (!loading.isConnected || !dialog.open) return;

  const panel = showDialog(title, '', `<form class="modal-form model-dialog" method="post" aria-labelledby="dialog-title">
    <div class="model-settings-body">
      <fieldset class="model-option-group"><legend>通用文本模型</legend>
        <div class="model-fields">
          <label class="field">模型<select data-model-choice autofocus></select></label>
          <label class="field">推理强度<select name="textReasoningEffort"></select></label>
        </div>
        <label class="field" data-custom hidden>自定义模型 ID<input name="textModel" maxlength="256" spellcheck="false" autocapitalize="none"></label>
      </fieldset>
      <div class="model-catalog"><button type="button" class="text-button" data-read-models>读取网关全部模型</button>
        <span role="status" data-catalog-status></span></div>
      <details class="model-connection" ${config.hasKey ? '' : 'open'}><summary>网关、代理与密钥</summary>
        <label class="field">API 地址<input name="baseUrl" type="url" required value="${escape(config.baseUrl || '')}"></label>
        <label class="field">网络代理（可选）<input name="proxyUrl" type="url" placeholder="留空跟随 Chrome 的系统代理" value="${escape(config.proxyUrl || '')}"></label>
        <label class="field">API Key<input name="apiKey" type="password" autocomplete="new-password" placeholder="${config.hasKey ? '已保存，留空沿用当前密钥' : '输入 API Key'}"></label>
        ${config.hasKey ? '<label class="model-key-clear"><input type="checkbox" name="clearKey">清除已保存的通用密钥</label>' : ''}
        <div class="model-catalog"><button type="button" class="text-button" data-probe>测试网关连接</button>
          <span data-probe-status role="status"></span></div>
      </details>
    </div>${modalButtons('保存设置')}</form>`);
  const form = panel.querySelector('form');
  const {baseUrl, proxyUrl, apiKey, clearKey, textModel, textReasoningEffort} = form.elements;
  const choice = form.querySelector('[data-model-choice]');
  const custom = form.querySelector('[data-custom]');
  const read = form.querySelector('[data-read-models]');
  const status = form.querySelector('[data-catalog-status]');
  let catalog = {levels:['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'], models:[]};
  let revision = 0;

  function setEfforts(model, value, keepValue) {
    const supported = catalog.models.find(entry => entry.id === model)?.efforts;
    const levels = supported?.length ? supported : catalog.levels;
    const select = textReasoningEffort;
    select.replaceChildren(new Option('模型默认', ''), ...levels.map(level => new Option(level, level)));
    if (value && keepValue && !levels.includes(value)) select.add(new Option(value + '（当前设置）', value));
    select.value = keepValue || levels.includes(value) ? value : '';
  }

  function showChoices(model, effort, manual) {
    const ids = catalog.models.map(entry => entry.id).sort((a, b) => a.localeCompare(b, 'en', {numeric:true}));
    choice.replaceChildren(...ids.map(id => new Option(id, id)));
    if (model && !ids.includes(model)) choice.add(new Option(model + '（当前设置）', model));
    choice.add(new Option('手动输入模型 ID…', ''));
    choice.value = manual ? '' : model;
    textModel.value = model;
    custom.hidden = Boolean(choice.value);
    textModel.required = !custom.hidden;
    setEfforts(model, effort, true);
  }

  showChoices(config.textModel, config.textReasoningEffort || '', false);
  choice.onchange = () => {
    custom.hidden = Boolean(choice.value);
    textModel.required = !custom.hidden;
    if (custom.hidden) textModel.value = choice.value;
    else textModel.focus();
    setEfforts(textModel.value, textReasoningEffort.value, false);
  };
  textModel.onchange = () => setEfforts(textModel.value.trim(), textReasoningEffort.value, false);

  async function loadModels(remote) {
    const ticket = ++revision;
    read.disabled = remote;
    status.textContent = remote ? '正在读取网关…' : '';
    try {
      const next = await api(endpoint + '/models' + (remote ? '?refresh=1' : ''));
      if (ticket !== revision || !form.isConnected || !dialog.open) return;
      catalog = next;
      showChoices(choice.value || textModel.value, textReasoningEffort.value, !choice.value);
      status.textContent = remote
        ? (next.models.length ? `网关返回 ${next.models.length} 个模型，请按用途选择。推理档位以对应模型支持为准。` : '该网关返回的模型目录为空，可手动输入模型 ID。')
        : '当前显示本机模型与已保存选项';
    } catch (error) {
      if (ticket === revision) status.textContent = error.message;
    } finally {
      if (ticket === revision) read.disabled = false;
    }
  }

  read.onclick = () => {
    if (baseUrl.value !== (config.baseUrl || '') || proxyUrl.value !== (config.proxyUrl || '') || apiKey.value || clearKey?.checked) {
      status.textContent = '请先保存网关或密钥的更改，再读取模型。';
      return;
    }
    void loadModels(true);
  };
  void loadModels(false).then(() => {
    if (revision === 1 && form.isConnected && dialog.open && config.hasKey) read.click();
  });

  const probe = form.querySelector('[data-probe]');
  const probeStatus = form.querySelector('[data-probe-status]');
  probe.onclick = async () => {
    if (!baseUrl.reportValidity() || !proxyUrl.reportValidity()) return;
    const addresses = {baseUrl:baseUrl.value, proxyUrl:proxyUrl.value};
    probe.disabled = true;
    probeStatus.textContent = '正在连接…';
    try {
      const info = await api(endpoint + '/test', {method:'POST', data:addresses});
      if (baseUrl.value !== addresses.baseUrl || proxyUrl.value !== addresses.proxyUrl) return;
      const message = info.status === 401 ? '网关已连通，本次测试未使用密钥' :
        info.status >= 200 && info.status < 300 ? '网关已连通' : '请检查网关地址或访问权限';
      probeStatus.textContent = `${info.route} · ${message}（HTTP ${info.status}）`;
    } catch (error) {
      probeStatus.textContent = error.message;
    } finally {
      probe.disabled = false;
    }
  };
  baseUrl.oninput = proxyUrl.oninput = () => { probeStatus.textContent = ''; };

  form.onsubmit = async event => {
    event.preventDefault();
    const submit = form.querySelector('[type=submit]');
    if (submit.disabled) return;
    const errorBox = form.querySelector('.form-error');
    submit.disabled = true;
    errorBox.hidden = true;
    try {
      const data = Object.fromEntries(new FormData(form));
      data.clearKey = Boolean(clearKey?.checked);
      await api(endpoint, {method:'PUT', data});
      apiKey.value = '';
      if (form.isConnected && dialog.open) dialog.close();
      notify('通用 API 设置已保存');
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
    } finally {
      submit.disabled = false;
    }
  };
}
