import { publicationLabels, publicationState } from './publication.mjs';

export const runLabels = {
  saved: '已保存', attention: '需处理', awaiting_results:'待回执', completed: '发布完成',
};
const localMinute = value => value?.replace('T', ' ') || '';
const tones = { saved: 'pending', attention: 'failed', awaiting_results:'prepared', completed: 'published' };

export function runBadge(state) {
  return `<span class="status status-${tones[state] || 'pending'}">${runLabels[state] || '历史记录'}</span>`;
}

export function pendingScheduleTime(plan,slot) {
  if(slot.position===1)return '按上一批的发布时间接续定时';
  if(slot.position===2&&plan.slots[0].action!=='scheduled')return '平台允许的首个定时时段';
  return '上一条定时后约 '+(plan.intervalMinutes??20)+' 分钟';
}

export async function mountBatchReceipts(root, { platform, plan, api, formatTime, showBatchProgress }) {
  try {
    const next = await api(platform.id + '/batches/' + encodeURIComponent(plan.id) + '/receipts');
    if (!root.isConnected) return;
    showBatchProgress(plan.id, next);
    const panel = root.querySelector('[data-receipts]');
    panel.querySelector('[role=status]').textContent = (runLabels[next.state] || '历史记录') +
      ' · ' + next.confirmed + ' / ' + next.total + ' 篇已发布';
    const progress = panel.querySelector('progress');
    progress.max = next.total;
    progress.value = next.confirmed;
    const results = new Map(next.receipts.map(r => [r.position, r]));
    const anchor = results.get(1)?.platformAt;
    const targets = new Map((next.targets || []).map(t=>[t.position,t.at]));
    const scheduled = next.receipts.filter(r=>r.state==='scheduled').at(-1);
    const clock = anchor && Date.parse(anchor + '+08:00');
    root.querySelectorAll('[data-receipt]').forEach((td, index) => {
      const r = results.get(index + 1);
      const latest = r?.observation;
      td.textContent = r ? [publicationLabels[publicationState(latest?.state || r.state)],r.state!=='scheduled' && localMinute(r.platformAt),r.adLabel].filter(Boolean).join(' · ') : '—';
      if (r?.state==='manual') td.parentElement.querySelector('[data-method]').textContent='本人提交';
      const slot=plan.slots[index];
      if (plan.scheduleFrom === 'firstAt') return;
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
  } catch (error) {
    if (!root.isConnected) return;
    const alert = root.querySelector('[role=alert]');
    alert.hidden = false;
    alert.textContent = error.message;
  }
}
