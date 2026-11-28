import { articleQuantity, beijingDay, countArticles, isPublished, needsExecution, publicationCounts, publicationDay, queueTaskDay, stateOf } from './publication.mjs';

const monthDays = 30;
const weekDays = 7;

const dayMs = 86400000;

export function boardChartData(jobs, platforms, now = new Date()) {
  const month = Array.from({ length: monthDays }, (_, index) => {
    const key=beijingDay(now.getTime()-(monthDays-1-index)*dayMs);
    return {key,label:key.slice(5).replace('-','/'),total:0,counts:new Map()};
  });
  const days = month.slice(-weekDays);
  const byDate = new Map(month.map((day) => [day.key, day]));
  const olderCounts = new Map(platforms.map((platform) => [platform.id, 0]));

  for (const job of jobs) {
    if (!olderCounts.has(job.platformId)) continue;
    if (!isPublished(job)) continue;
    const key = publicationDay(job.publication);
    if (!key) continue;
    const quantity = articleQuantity(job);
    if (key < month[0].key) {
      olderCounts.set(job.platformId, olderCounts.get(job.platformId) + quantity);
      continue;
    }
    const day = byDate.get(key);
    if (!day) continue;
    day.total += quantity;
    day.counts.set(job.platformId, (day.counts.get(job.platformId) ?? 0) + quantity);
  }

  const channels = new Map();
  for (const [id, older] of olderCounts) {
    const daily = days.map(({ counts }) => counts.get(id) ?? 0);
    let running = older;
    const cumulative = month.map(day => {
      running += day.counts.get(id) ?? 0;
      return running;
    });
    channels.set(id, {
      daily,
      today: daily.at(-1),
      week: daily.reduce((sum, count) => sum + count, 0),
      cumulative,
    });
  }
  const day = days.at(-1).key;
  const todayJobs = jobs.filter(job => queueTaskDay(job) === day);
  const pendingJobs = todayJobs.filter(job => needsExecution(stateOf(job)));
  const recordTime = job => Date.parse(job.publication.at || job.publication.updatedAt) || 0;
  const publishedJobs = todayJobs.filter(isPublished).sort((a, b) => recordTime(b) - recordTime(a));
  const arrangedChannels = new Set([...pendingJobs, ...publishedJobs].map(job => job.platformId)).size;
  const latestPublished = days.findLast(item => item.total > 0);
  const monthTotal = month.reduce((sum, item) => sum + item.total, 0);
  return {
    day, todayJobs, publishedJobs, arrangedChannels, pendingArticles: countArticles(pendingJobs),
    todayCounts: publicationCounts(todayJobs), days, channels, latestPublished, monthTotal,
  };
}

function resolveTheme(view, root, ids) {
  const styles = view.getComputedStyle(root);
  const token = (name) => styles.getPropertyValue(name).trim();
  const blue = token('--color-accent') || '#0071e3';
  return {
    text: token('--color-muted') || '#6e6e73',
    line: token('--color-border') || 'rgba(0, 0, 0, .07)',
    fontFamily: styles.fontFamily || 'system-ui, sans-serif',
    colors: new Map([...ids].map((id) => {
      const color = token(`--${id}`);
      return [id, /^#[\da-f]{6}$/i.test(color) ? color : blue];
    })),
  };
}

function opacity(color, alpha) {
  return `${color}${Math.round(alpha * 255).toString(16).padStart(2, '0')}`;
}

function resizeCanvas(view, canvas) {
  const { width, height } = canvas.getBoundingClientRect();
  if (width <= 0 || height <= 0) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const scale = view.devicePixelRatio || 1;
  const pixelWidth = Math.max(1, Math.round(width * scale));
  const pixelHeight = Math.max(1, Math.round(height * scale));
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  ctx.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, width, height };
}

function axisStep(max) {
  const half = Math.max(1, max / 2);
  const scale = 10 ** Math.floor(Math.log10(half));
  return [1, 1.5, 2, 3, 4, 5, 7.5, 10].find((step) => step * scale >= half) * scale;
}

function drawDailyChart({ ctx, width, height }, days, theme) {
  if (width < 72 || height < 48) return;
  const peak = Math.max(0, ...days.map((day) => day.total));
  const tick = Math.ceil(axisStep(peak));
  const limit = tick * 2;
  ctx.font = `11px ${theme.fontFamily}`;
  const last = days.length - 1;
  const labelWidth = Math.max(...days.map(d => ctx.measureText(d.label).width));
  const left = Math.max(29, ctx.measureText(`+${limit}`).width + 10);
  const right = width - labelWidth / 2 - 2;
  const band = (right - left) / days.length;
  if (band <= 0) return;
  const x = index => left + (index + .5) * band;
  const staggerDates = band < labelWidth + 6;
  const bottom = height - (staggerDates ? 37 : 23);
  const top = Math.min(16, bottom / 2);
  const barWidth = Math.min(18, Math.max(2, band - 3));
  const y = (count) => bottom - count / limit * (bottom - top);

  ctx.strokeStyle = theme.line;
  ctx.fillStyle = theme.text;
  ctx.lineWidth = 1;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const value of [0, tick, limit]) {
    const position = Math.round(y(value)) + .5;
    ctx.beginPath();
    ctx.moveTo(left, position);
    ctx.lineTo(right, position);
    ctx.stroke();
    ctx.fillText(value === 0 ? '0' : `+${value}`, left - 5, position);
  }

  for (const [index, day] of days.entries()) {
    const center = x(index);
    let cumulative = 0;
    for (const [id, color] of theme.colors) {
      const count = day.counts.get(id);
      if (!count) continue;

      const base = y(cumulative);
      cumulative += count;
      const cap = y(cumulative);
      const segmentHeight = base - cap;
      const gap = cumulative < day.total ? Math.min(1.5, segmentHeight / 3) : 0;
      const fill = ctx.createLinearGradient(0, cap, 0, base);
      fill.addColorStop(0, color);
      fill.addColorStop(1, opacity(color, .55));
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.roundRect(center - barWidth / 2, cap, barWidth, segmentHeight - gap, Math.min(2, barWidth / 2));
      ctx.fill();
    }
  }

  ctx.fillStyle = theme.text;
  ctx.strokeStyle = theme.line;
  ctx.textAlign = 'center';
  for (const [index, day] of days.entries()) {
    const center = x(index);
    ctx.beginPath();
    ctx.moveTo(center, bottom);
    ctx.lineTo(center, bottom + 4);
    ctx.stroke();
    ctx.fillText(day.label, center, bottom + 13 + (staggerDates && index % 2 ? 14 : 0));
    if (peak || index === last) {
      ctx.fillText(String(day.total), center, Math.max(7, y(day.total) - 9), Math.max(1, band - 3));
    }
  }
}

function drawChannelChart({ ctx, width, height }, series, color, line) {
  if (width < 8 || height < 10) return;
  const high = Math.max(0,...series);
  const left = 1;
  const right = width - 1;
  const top = 3;
  const bottom = height - 3;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (high === 0) {
    ctx.strokeStyle = line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(left, bottom + .5);
    ctx.lineTo(right, bottom + .5);
    ctx.stroke();
    return;
  }

  const points = series.map((count, index) => [
    left + index / (series.length - 1) * (right - left),
    bottom - count / high * (bottom - top),
  ]);
  const area = ctx.createLinearGradient(0, top, 0, height);
  area.addColorStop(0, opacity(color, .22));
  area.addColorStop(1, opacity(color, 0));

  const trend = new Path2D();
  trend.moveTo(...points[0]);
  for (const point of points.slice(1)) trend.lineTo(...point);
  const shade = new Path2D(trend);
  shade.lineTo(right, height);
  shade.lineTo(left, height);
  shade.closePath();

  ctx.fillStyle = area;
  ctx.fill(shade);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.stroke(trend);
}

export function drawBoardCharts(root, data) {
  const view = root.ownerDocument.defaultView;
  const canvases = [...root.querySelectorAll('canvas[data-daily-chart], canvas[data-channel-chart]')];
  if (!view || canvases.length === 0) return () => {};

  const theme = resolveTheme(view, root, data.channels.keys());
  const paint = (canvas) => {
    const size = resizeCanvas(view, canvas);
    if (!size) return;
    if ('dailyChart' in canvas.dataset) {
      drawDailyChart(size, data.days, theme);
      return;
    }
    const id = canvas.dataset.channelChart;
    const channel = data.channels.get(id);
    if (channel) drawChannelChart(size, channel.daily, theme.colors.get(id), theme.line);
  };
  const paintAll = () => canvases.forEach(paint);
  paintAll();

  const observer = view.ResizeObserver && new view.ResizeObserver((entries) => {
    for (const { target } of entries) paint(target);
  });
  if (observer) canvases.forEach((canvas) => observer.observe(canvas));
  view.addEventListener('resize', paintAll);
  return () => {
    observer?.disconnect();
    view.removeEventListener('resize', paintAll);
  };
}
