import { publicationLabels, publicationState } from './publication.mjs';

export const runLabels = {
  saved: '待委托', waiting: '等待开始', running: 'Agent 执行中', attention: '执行受阻', retrying:'Agent 自动重试', awaiting_results:'部分提交中断', completed: '发布完成',
};
const localMinute = value => value?.replace('T', ' ') || '';
const tones = { saved: 'pending', waiting: 'prepared', running: 'prepared', attention: 'failed', retrying:'prepared', awaiting_results:'prepared', completed: 'published' };

export function runBadge(state) {
  return `<span class="status status-${tones[state]}">${runLabels[state]}</span>`;
}

export function pendingScheduleTime(plan,slot) {
  if(slot.position===1)return '按上一批的发布时间接续定时';
  if(slot.position===2&&plan.slots[0].action!=='scheduled')return '平台允许的首个定时时段';
  return '上一条定时后约 '+(plan.intervalMinutes??20)+' 分钟';
}

export function mountBatchExecution(root, { platform, plan, api, formatTime, showBatchProgress }) {
  const address = platform.id + '/batches/' + plan.id;
  const panel = root.querySelector('[data-execution]');
  const statusText = panel.querySelector('[role=status]');
  const note = panel.querySelector('[data-run-note]');
  const action = panel.querySelector('[data-delegate]');
  const cancel = panel.querySelector('[data-cancel-run]');
  const error = root.querySelector('[role=alert]');
  const bind = panel.querySelector('[data-bind-link]');
  let state, busy = false, poll, generation = 0;
  function report(message) { error.hidden = !message; error.textContent = message; }
  function display(next) {
    const blocked = next.invalidPlan;
    state = next;
    showBatchProgress(plan.id, next);
    const total = next.total, confirmed = next.confirmed;
    const headline = runLabels[next.state] + ' · ' + confirmed + ' / ' + total + ' 篇已发布';
    if (statusText.textContent !== headline) statusText.textContent = headline;
    const progress = panel.querySelector('progress');
    progress.max = total; progress.value = confirmed;
    const hint = ({
      saved: '点击「交给 Agent 发布」即可启动。',
      waiting: next.agentPaused ? '发布 Agent 已暂停，恢复后将自动执行这批排期。' : '工作台将按排期启动 Agent，请保持本机服务和已绑定的 Chrome 运行。',
      running: 'Agent 完成每篇的最终提交后即记为已发布，并继续下一篇。',
      retrying: 'Agent 将于 ' + (next.due ? formatTime(new Date(next.due)) : '') + ' 自动续跑。' + (next.message || ''),
      awaiting_results: '其余稿件已处理。中断的篇次已保留操作记录。',
      completed: '本批 ' + confirmed + ' 篇已发布。' + (next.receipts.some(r=>r.state==='manual') ? '本人提交的稿件已计入本批。' : ''),
    }[next.state] || next.message || '');
    note.textContent = (next.accountName ? '发稿账号 · ' + next.accountName + '　' : '') + (blocked ? '此排期有已移除的任务或篇数已变，请重新编排。' : hint);
    bind.hidden = platform.archived ? next.state === 'completed' : !!next.bindingKey;
    if (platform.archived) { bind.href = '#platforms?restore=' + encodeURIComponent(platform.id); bind.textContent = '恢复平台'; }
    action.hidden = platform.archived || blocked || !next.bindingKey || !['saved','attention'].includes(next.state);
    action.disabled = busy;
    action.textContent = next.state === 'attention' ? '让 Agent 重试' : '交给 Agent 发布';
    cancel.hidden = !['waiting','retrying'].includes(next.state);
    cancel.disabled = busy;
    const results = new Map(next.receipts.map(r => [r.position, r]));
    const anchor = results.get(1)?.platformAt;
    const targets = new Map((next.targets || []).map(t=>[t.position,t.at]));
    const scheduled = next.receipts.filter(r=>r.state==='scheduled').at(-1);
    const clock = anchor && Date.parse(anchor + '+08:00');
    root.querySelectorAll('[data-receipt]').forEach((td, index) => {
      const r = results.get(index + 1);
      const latest = r?.observation;
      td.textContent = r ? [publicationLabels[publicationState(latest?.state || r.state)],r.state!=='scheduled' && localMinute(r.platformAt),r.receiptSource==='agent_submit' && 'Agent 已提交', r.adLabel].filter(Boolean).join(' · ') : '—';
      if (r?.state==='manual') td.parentElement.querySelector('[data-method]').textContent='本人提交';
      const slot=plan.slots[index];
      const isScheduled=slot.action==='scheduled'||(slot.action==null&&index>0);
      if (!isScheduled && r?.platformAt) td.parentElement.querySelector('[data-time]').textContent=localMinute(r.platformAt);
      if (plan.scheduleFrom === 'platform-window' && isScheduled) {
        const time = td.parentElement.querySelector('[data-time]');
        const assigned = targets.get(index+1) || (r?.platformAt && r.platformAt+'+08:00');
        if (assigned) time.textContent = formatTime(new Date(assigned));
        else if (scheduled) time.textContent = '预计 ' + formatTime(new Date(Date.parse(scheduled.platformAt+'+08:00') + (index+1-scheduled.position)*(plan.intervalMinutes ?? 20)*60000));
        else time.textContent = pendingScheduleTime(plan,slot);
      } else if (clock && index > 0) {
        // The first platform receipt fixes the actual 20-minute grid in Beijing time.
        td.parentElement.querySelector('[data-time]').textContent = formatTime(new Date(clock + plan.slots[index].offsetMinutes * 60_000));
      }
    });
  }
  async function read() {
    if (!root.isConnected || busy) return;
    const version = ++generation;
    try {
      const next = await api(address + '/execution');
      if (!root.isConnected || version !== generation) return;
      display(next);
      if (next.state !== 'completed') poll = setTimeout(read, ['running','waiting','retrying'].includes(next.state) ? 3500 : 15000);
    } catch (e) {
      if (!root.isConnected || version !== generation) return;
      report(e.message);
      poll = setTimeout(read, 5000);
    }
  }
  async function perform(which) {
    if (busy || !state) return;
    busy = true;
    ++generation;
    clearTimeout(poll);
    display(state);
    report('');
    try {
      const command = which==='cancel' ? 'cancel' : state.state==='attention' ? 'resume' : 'start';
      display(await api(address + '/execution', {method:'POST', data:{action:command, account:state.bindingKey}}));
    } catch (e) { if (root.isConnected) report(e.message); }
    finally { busy = false; if (root.isConnected) { display(state); void read(); } }
  }
  action.onclick = () => void perform('start');
  cancel.onclick = () => void perform('cancel');
  void read();
}
