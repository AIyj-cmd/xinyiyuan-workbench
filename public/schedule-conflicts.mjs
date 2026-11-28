const clock = time => time.replace('T', ' ');

function details(label, entries) {
  return entries.length ? '<details><summary>' + label + '</summary><ul>' + entries.join('') + '</ul></details>' : '';
}

function previewMarkup(data, escape, canApply) {
  if (!data.accountName) return '<p>绑定发稿账号后即可查看该账号的排期冲突。</p>';
  const days = data.days.length > 1 ? data.days[0] + ' 至 ' + data.days.at(-1) : data.days[0];
  const occupied = data.existing.map(slot =>
    '<li><time>' + escape(clock(slot.at)) + '</time> · ' + escape(slot.title || '第 ' + slot.position + ' 篇') +
    '（' + escape(slot.source) + '）</li>');
  const conflicts = data.matches.map(match => {
    const other = match.existing;
    return '<li>本批第 ' + match.position + ' 篇（' + escape(clock(match.at)) + '，' + escape(match.source) +
      '）与「' + escape(other.title || '第 ' + other.position + ' 篇') + '」（' + escape(clock(other.at)) + '，' +
      escape(other.source) + '）' + (match.difference ? '相隔 ' + match.difference + ' 分钟，建议至少 ' + match.gap + ' 分钟' : '时间重叠') + '。</li>';
  });
  const suggestion = data.nextFirstAt ? '<p class="schedule-suggestion">可用开始时间 <strong>' +
    escape(clock(data.nextFirstAt)) + '</strong>' +
    (canApply ? ' <button type="button" class="btn secondary" data-schedule-apply>采用建议时间</button>' : '') + '</p>' : '';
  return '<p>' + escape(data.accountName) + (data.assumedAccount ? '（历史排期未记录账号，按当前绑定预览）' : '') +
    ' · ' + escape(days) + '（北京时间）· 同账号其他排期 ' + occupied.length + ' 篇</p>' +
    details('查看已有排期（' + occupied.length + ' 篇）', occupied) +
    (conflicts.length ? details('查看冲突（' + conflicts.length + ' 处）', conflicts) : '<p>已知时段内无重叠或间隔过近的排期。</p>') +
    suggestion + (data.pastStart ? '<small>填写的时间已过，按现在开始核对。</small>' : '') +
    '<small>尚未取得平台时段时，按每篇相隔 ' + data.spacing + ' 分钟估算。</small>' +
    (data.unattributed ? '<small>另有 ' + data.unattributed + ' 批历史排期未记录账号，无法核对归属。</small>' : '') +
    (data.undated ? '<small>该账号另有 ' + data.undated + ' 批排期尚未确定开始时间。</small>' : '');
}

export function mountScheduleConflicts(host, { channel, batchId, api, escape, start }) {
  host.innerHTML = '<div class="schedule-heading"><h3>排期冲突预览</h3>' +
    '<button class="btn secondary" type="button" data-schedule-refresh>刷新</button></div>' +
    '<div data-schedule-result aria-live="polite"></div>';
  const result = host.querySelector('[data-schedule-result]');
  let sequence = 0;
  let suggestedStart;
  async function load() {
    const request = ++sequence;
    suggestedStart = null;
    if (start && !start.validity.valid) {
      result.textContent = '请填写完整的首篇开始时间。';
      return;
    }
    const query = new URLSearchParams(batchId ? { batch: batchId } : { firstAt: start.value });
    result.textContent = '正在核对已有排期…';
    try {
      const data = await api(channel + '/schedule-conflicts?' + query);
      if (request !== sequence || !host.isConnected) return;
      suggestedStart = data.nextFirstAt;
      result.innerHTML = previewMarkup(data, escape, Boolean(start && suggestedStart && start.value !== suggestedStart));
    } catch (error) {
      if (request === sequence && host.isConnected) result.textContent = '排期预览暂时不可用。' + error.message;
    }
  }
  host.addEventListener('click', event => {
    if (event.target.closest('[data-schedule-refresh]')) void load();
    if (event.target.closest('[data-schedule-apply]') && start && suggestedStart) {
      start.value = suggestedStart;
      start.focus();
      start.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  start?.addEventListener('change', load);
  void load();
}
