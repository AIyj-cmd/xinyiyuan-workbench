const format = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 2});
const count = value => Number.isFinite(value) ? format.format(value) : '—';
const hasRate = value => Number.isFinite(value) && value >= 0 && value <= 100;
const fraction = (hits, total) => count(hits) + ' / ' + count(total);
const shortDay = day => day.slice(5).replace('-', '/');

function rateCell(value) {
  if (!hasRate(value)) return '—';
  return '<b>' + count(value) + '%</b>' +
    '<svg class="im-bar" width="100%" height="5" aria-hidden="true" focusable="false">' +
    '<rect width="100%" height="5" rx="2.5"/><rect class="im-bar-fill" width="' + value + '%" height="5" rx="2.5"/></svg>';
}

function countCard(label, value, note) {
  return '<div class="iv-metric"><dt>' + label + '</dt><dd class="iv-big">' + count(value) +
    (Number.isFinite(value) ? '<span>条</span>' : '') + '</dd><dd class="iv-note">' + note + '</dd></div>';
}

function metrics(data) {
  const rate = hasRate(data.mentionRate) ? count(data.mentionRate) + '<span>%</span>' : '—';
  return '<dl class="iv-metrics" aria-label="月度监测指标"><div class="iv-metric iv-metric-lead">' +
    '<dt>自然选型提及率</dt><dd class="iv-big">' + rate + '</dd><dd class="iv-note">提及 ' +
    fraction(data.mentions, data.naturalSamples) + ' 条自然回答</dd></div>' +
    countCard('有效回答', data.totalSamples, '本月纳入统计的回答') +
    countCard('自然选型回答', data.naturalSamples, '问题中未点名新亦源') +
    countCard('品牌点名回答', data.brandSamples, '问题中点名新亦源') + '</dl>';
}

function weekRows(weeks, escape) {
  return weeks.map(week => {
    const label = escape(shortDay(week.start)) + '–' + escape(shortDay(week.end));
    const href = '#insights?week=' + encodeURIComponent(week.start);
    let weekLabel = label;
    if (week.batchCount > 1) {
      weekLabel += '<small>' + count(week.batchCount) + ' 批次合计</small>';
      if (week.available) weekLabel += '<a class="im-snapshot" href="' + href + '">查看周快照<span class="sr-only">（' + label + '）</span></a>';
    } else if (week.available) {
      weekLabel = '<a href="' + href + '">' + label + '<span class="sr-only"> 查看该周监测数据</span></a>';
    }
    return '<tr><th scope="row">' + weekLabel + '</th><td>' +
      rateCell(week.mentionRate) + '</td><td>' + fraction(week.mentions, week.naturalSamples) + '</td></tr>';
  }).join('');
}

function chart(title, firstColumn, body, caption, cssClass) {
  return '<section class="iv-card ' + cssClass + '"><h4>' + title + '</h4><table>' +
    '<caption class="sr-only">' + caption + '</caption><thead><tr><th scope="col">' + firstColumn + '</th>' +
    '<th scope="col">提及率</th><th scope="col">提及 / 自然回答</th></tr></thead><tbody>' +
    body + '</tbody></table></section>';
}

function monthlyCharts(data, escape) {
  const weekly = chart('各周自然提及率', '监测周', weekRows(data.weeks, escape), '本月各监测周的自然提及次数与回答数', 'im-weeks');
  const rows = data.platforms.map(platform => '<tr><th scope="row">' + escape(platform.name) + '</th><td>' +
    rateCell(platform.rate) + '</td><td>' + fraction(platform.hits, platform.total) + '</td></tr>').join('');
  const platforms = rows ? chart('各平台自然提及率', '平台', rows, '本月各平台的自然提及次数与回答数', 'im-platforms') :
    '<section class="iv-card"><h4>各平台自然提及率</h4><p>这些周次暂无平台分项数据。</p></section>';
  return '<section class="im-charts"><h3>月度数据图表</h3>' +
    metrics(data) + '<div class="iv-charts">' + weekly + platforms + '</div></section>';
}

export function renderInsightMonthly(data, {escape}) {
  const [year, month] = data.month.split('-');
  const original = '/api/monitor/monthly/report?month=' + encodeURIComponent(data.month);
  if (data.archiveUrl !== original) return '<p class="insight-message" role="status">暂无已归档月报。</p>';
  const weekCount = data.weeks.filter(week => week.available).length;
  const title = escape(year) + ' 年 ' + Number(month) + ' 月监测月报';
  const link = '<a class="btn secondary" target="_blank" rel="noopener" href="' + escape(original) +
    '">打开原始月报<span class="sr-only">（新窗口）</span> ↗</a>';
  const note = data.periodNote && (weekCount || data.unallocatedWeeks?.length)
    ? '<p class="im-note">' + escape(data.periodNote) + '</p>' : '';
  const coverage = '归档原文' + (data.archivePreview?.title ? ' · ' + escape(data.archivePreview.title) : '');
  const header = '<header class="im-header"><div><h2>' + title + '</h2><p>' + coverage + '</p></div>' + link + '</header>';
  const report = '<iframe class="im-original" src="' + escape(original + '&embed=1') + '" title="' + title +
    '归档全文" sandbox="allow-scripts allow-popups" referrerpolicy="no-referrer"></iframe>';
  return '<div class="im-month">' + header + (weekCount ? monthlyCharts(data, escape) : '') + note + report + '</div>';
}
