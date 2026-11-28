const format = new Intl.NumberFormat('zh-CN', {maximumFractionDigits:2});
const number = value => Number.isFinite(value) ? format.format(value) : '—';
const percent = value => Number.isFinite(value) ? number(value) + '%' : '—';
const validRate = value => Number.isFinite(value) && value >= 0 && value <= 100;
const weekDay = value => value.slice(5).replace('-', '/');
const ratio = (count, total) => Number.isFinite(count) && Number.isFinite(total) ? number(count) + ' / ' + number(total) : '—';
const platforms = new Map([['doubao','豆包'],['yuanbao','元宝'],['wenxin','文心'],['deepseek','DeepSeek'],['qianwen','千问']]);

function summaryMetrics(week) {
  const change = week.change;
  const delta = change?.deltaPoints;
  const deltaValue = Number.isFinite(delta) ? (delta>0?'+':'')+number(delta) : '—';
  const count = week.totalSamples;
  const ring = validRate(week.mentionRate) ? '<svg class="iv-ring" viewBox="0 0 60 60" aria-hidden="true">'+
    '<circle cx="30" cy="30" r="24"/><circle cx="30" cy="30" r="24" class="iv-ring-value" pathLength="100" stroke-dasharray="'+
    week.mentionRate+' 100" transform="rotate(-90 30 30)"/></svg>' : '';
  const share = count>0 && Number.isFinite(week.naturalSamples) && Number.isFinite(week.brandSamples) &&
    week.naturalSamples+week.brandSamples===count ? week.naturalSamples/count*100 : null;
  const composition = validRate(share) ? '<svg class="iv-mini-composition" aria-hidden="true" height="4" width="100%">'+
    '<rect width="100%" height="4" fill="#cbdfec"/><rect width="'+share+'%" height="4" fill="#127b85"/></svg>' : '';
  return '<dl class="iv-metrics" aria-label="选定周监测指标">'+
    '<div class="iv-metric iv-metric-lead"><dt>自然选型提及率</dt><dd class="iv-big">'+number(week.mentionRate)+
    (validRate(week.mentionRate)?'<span>%</span>':'')+'</dd><dd class="iv-note">品牌提及 '+ratio(week.mentions,week.naturalSamples)+' 个自然回答</dd>'+ring+'</div>'+
    '<div class="iv-metric"><dt>同题环比</dt><dd class="iv-big '+(delta>0?'iv-positive':delta<0?'iv-negative':'')+'">'+deltaValue+
    (Number.isFinite(delta)?'<span>个百分点</span>':'')+'</dd><dd class="iv-note">'+(Number.isFinite(delta)?
      number(change.platformCount)+' 个可比平台 · '+number(change.matchedPairs)+' 组同题':'缺少可比的前周样本')+'</dd></div>'+
    '<div class="iv-metric"><dt>采集回答</dt><dd class="iv-big">'+number(count)+'<span>个</span></dd><dd class="iv-note">自然选型 '+number(week.naturalSamples)+
      ' · 品牌验证 '+number(week.brandSamples)+'</dd>'+composition+'</div>'+
    '<div class="iv-metric"><dt>监测问题</dt><dd class="iv-big">'+number(week.questionCount)+'<span>道</span></dd><dd class="iv-note">'+
      (week.questionCount==null?'题目明细不完整 · ':'')+number(week.platforms?.length)+' 个平台有记录</dd></div></dl>';
}

function fullyPaired(left, right) {
  const change = right.change;
  return change?.previousStart===left.start && Number.isFinite(change.deltaPoints) &&
    change.previous?.naturalSamples===left.naturalSamples && change.current?.naturalSamples===right.naturalSamples;
}

const hasWeeklyRate = w => w.available!==false && w.naturalSamples>0 && validRate(w.mentionRate);

function trendChart(week, history, escape) {
  const periods = history.filter(row=>/^\d{4}-\d{2}-\d{2}$/.test(row.start));
  if (!periods.length) return '';
  const x = i => ((i+.5)*100/periods.length).toFixed(3);
  const strokes = periods.slice(1).map((right,i)=>{
    const left=periods[i];
    if (!hasWeeklyRate(left) || !hasWeeklyRate(right) || Date.parse(right.start)-Date.parse(left.start)!==7*86_400_000) return '';
    const path='M'+x(i)+' '+(100-left.mentionRate).toFixed(3)+' L'+x(i+1)+' '+(100-right.mentionRate).toFixed(3);
    const paired=fullyPaired(left,right);
    const area=paired?'<path class="iv-area" d="'+path+' V100 H'+x(i)+' Z"/>':'';
    return area+'<path class="iv-line'+(paired?'':' iv-line-partial')+'" d="'+path+'" vector-effect="non-scaling-stroke"/>';
  }).join('');
  const guides = [0,25,50,75,100].map(level=>'<line x1="0" x2="100" y1="'+level+'" y2="'+level+'" vector-effect="non-scaling-stroke"/>').join('');
  const buttons = periods.map(w=>{
    const has = hasWeeklyRate(w);
    const active = w.start===week.start;
    return '<button type="button" class="iv-week" data-insight-week="'+w.start+'" aria-pressed="'+active+'"'+
      (w.available===false?' disabled':'')+' aria-label="查看 '+w.start+' 当周，'+(has?'提及率 '+percent(w.mentionRate)+'，'+ratio(w.mentions,w.naturalSamples)+' 个自然回答':'暂无自然样本')+'">'+
      '<svg class="iv-plot-point" aria-hidden="true" width="100%" height="100%">'+(has?'<svg x="50%" y="'+(100-w.mentionRate)+'%" overflow="visible" width="1" height="1">'+
      (active?'<circle class="iv-point-halo" r="9"/>':'')+'<circle class="iv-point" r="'+(active?'4.5':'3.8')+'"/></svg>':'')+'</svg>'+
      '<span class="iv-date">'+weekDay(w.start)+'</span><span class="iv-point-value">'+(has?percent(w.mentionRate):'—')+'</span></button>';
  }).join('');
  const rows = periods.map(w=>'<tr><th scope="row">'+w.start+'</th><td>'+percent(w.mentionRate)+'</td><td>'+ratio(w.mentions,w.naturalSamples)+'</td></tr>').join('');
  const target = escape(week.target || '新亦源');
  return '<section class="iv-card iv-trend"><header class="iv-heading"><div><h2>自然提及率趋势</h2><p>每周自然选型回答中主动提到'+target+'的比例</p></div>'+
    '<span class="iv-series-label"><i></i>'+target+'</span></header>'+
    '<figure><div class="iv-chart-body"><div class="iv-axis" aria-hidden="true">'+[100,75,50,25,0].map(level=>'<span>'+level+'%</span>').join('')+
    '</div><div class="iv-chart-scroll"><div class="iv-timeline"><svg aria-hidden="true" class="iv-plot-lines" viewBox="0 0 100 100" preserveAspectRatio="none">'+strokes+
    '<g class="iv-guides">'+guides+'</g></svg>'+buttons+'</div></div></div>'+
    '<figcaption>实线表示两周样本全部可按同题对比，虚线表示样本未完全配对。点击日期可切换周次。</figcaption></figure>'+
    '<details class="iv-data"><summary>查看每周提及次数与分母</summary><table><thead><tr><th scope="col">周起始日</th><th scope="col">提及率</th>'+
    '<th scope="col">提及 / 自然回答</th></tr></thead><tbody>'+rows+'</tbody></table></details></section>';
}

function barCell(hits,total,series) {
  if (!Number.isFinite(hits) || !Number.isFinite(total) || total<=0 || hits<0 || hits>total)
    return '<td><span class="iv-missing">—</span></td>';
  const rate = hits/total*100;
  return '<td><span class="iv-bar-label"><b>'+percent(rate)+'</b><small>'+ratio(hits,total)+'</small></span>'+
    '<svg class="iv-bar iv-bar-'+series+'" width="100%" height="5" aria-hidden="true"><rect width="100%" height="5" rx="2.5"/>'+
    '<rect class="iv-bar-fill" width="'+rate+'%" height="5" rx="2.5"/></svg></td>';
}

function platformChart(week, escape) {
  const rows = new Map((week.platforms || []).map(p=>[p.id,p]));
  const names = new Map([...platforms,...[...rows].map(([id,p])=>[id,p.name])]);
  const rival = week.competitor?.name;
  const company = escape(week.target || '新亦源');
  const body = [...names].map(([id,name])=>{
    const row = rows.get(id);
    return '<tr><th scope="row">'+escape(name)+'<small>'+escape(row?.method || (row?'采集方式未记录':'本周无样本'))+'</small></th>'+
      barCell(row?.hits,row?.total,'brand')+(rival?barCell(row?.competitorHits,row?.competitorTotal,'rival'):'')+'</tr>';
  }).join('');
  return '<section class="iv-card iv-platform"><header class="iv-heading"><div><h2>平台提及率对比</h2><p>各平台的提及次数 / 对应自然回答数</p></div></header>'+
    '<table><thead><tr><th scope="col">平台</th><th scope="col"><i class="iv-key iv-key-brand"></i>'+company+'</th>'+
    (rival?'<th scope="col"><i class="iv-key iv-key-rival"></i>'+escape(rival)+'</th>':'')+
    '</tr></thead><tbody>'+body+'</tbody></table></section>';
}

export function renderInsightOverview(week, history, {escape}) {
  return summaryMetrics(week)+'<div class="iv-charts">'+trendChart(week,history,escape)+platformChart(week,escape)+'</div>';
}
