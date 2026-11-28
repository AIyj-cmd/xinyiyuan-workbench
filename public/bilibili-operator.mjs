const actions = {
  draft: '存入 B 站草稿箱',
  plan: '预演排期',
  schedule: '提交定时发布',
  publish: '立即投稿',
};
const active = new Set();

export function openBilibiliOperator(job, binding, { showDialog, escape, api, notify, refreshJob }) {
  if (active.has(job.id)) {
    notify('B 站专栏子 Agent 正在处理这篇稿件。');
    return;
  }
  const expectedAccount = binding?.accountId || binding?.accountName;
  const panel = showDialog('委托 B 站专栏子 Agent', escape(job.title),
    `<form class="modal-form" aria-labelledby="dialog-title">
       <p>投稿账号　${escape(binding?.accountName || expectedAccount || '未绑定')}</p>
       <div class="field"><label for="bili-operation">操作</label>
         <select id="bili-operation" name="mode" autofocus>${Object.entries(actions).map(([mode,label]) =>
           `<option value="${mode}">${label}</option>`).join('')}</select></div>
       <div class="field" data-bili-time hidden><label for="bili-time">发布时间（北京时间）</label>
         <input id="bili-time" name="scheduledAt" type="datetime-local" step="60" disabled></div>
       <p role="status" data-bili-result></p><div class="form-error" role="alert" hidden></div>
       <div class="form-footer"><button type="button" class="btn secondary" data-action="close">关闭</button>
         <button type="submit" class="btn primary">存入 B 站草稿箱</button></div>
     </form>`);
  const form = panel.querySelector('form');
  const { mode, scheduledAt } = form.elements;
  const submit = form.querySelector('[type="submit"]');
  const result = form.querySelector('[data-bili-result]');
  const error = form.querySelector('[role="alert"]');
  function setOperation() {
    const timed = mode.value === 'plan' || mode.value === 'schedule';
    form.querySelector('[data-bili-time]').hidden = !timed;
    scheduledAt.disabled = !timed;
    scheduledAt.required = mode.value === 'schedule';
    submit.textContent = actions[mode.value];
    submit.disabled = !expectedAccount;
    result.textContent = '';
    error.hidden = true;
  }
  mode.addEventListener('change', setOperation);
  setOperation();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (active.has(job.id)) return;
    const request = {mode: mode.value, expectedAccount};
    if (!scheduledAt.disabled && scheduledAt.value) request.scheduledAt = scheduledAt.value;
    active.add(job.id);
    mode.disabled = scheduledAt.disabled = submit.disabled = true;
    error.hidden = true;
    result.textContent = 'B 站专栏子 Agent 正在处理…';
    try {
      const answer = await api('jobs/' + encodeURIComponent(job.id) + '/bilibili-agent', {method:'POST', data:request});
      const message = answer.detail || answer.message || '已收到子 Agent 回执。';
      result.textContent = message;
      const visible = form.isConnected && form.closest('dialog')?.open;
      if (!visible) notify(message);
      if (request.mode !== 'plan') void refreshJob(job.id).catch(() => notify('请重新打开任务查看最新回执。'));
      if (['submitted','published','scheduled'].includes(answer.status)) return;
    } catch (problem) {
      result.textContent = '';
      error.textContent = problem.message;
      error.hidden = false;
      if (!form.isConnected || !form.closest('dialog')?.open) notify(problem.message);
    } finally {
      active.delete(job.id);
    }
    mode.disabled = false;
    scheduledAt.disabled = !['schedule','plan'].includes(mode.value);
    submit.disabled = !expectedAccount;
  });
}
