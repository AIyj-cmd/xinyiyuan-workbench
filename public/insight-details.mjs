const platforms = [
  ['doubao','豆包'], ['yuanbao','元宝'], ['wenxin','文心'], ['deepseek','DeepSeek'], ['qianwen','千问'],
];
const kinds = {natural:'自然选型',brand:'品牌验证'};
const changes = {repeat:'原题复测',added:'新增题',rewrite:'改写题',firstSeen:'本周新见',unknown:'缺少前周对照'};
const number = new Intl.NumberFormat('zh-CN');
const percent = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:1});
const count = value => Number.isSafeInteger(value) && value >= 0;
const measured = (hits,total) => count(hits) && count(total) && total > 0 && hits <= total;
const percentage = (hits,total) => percent.format(hits * 100 / total) + '%';

function track(value,maximum,theme) {
  const width = measured(value,maximum) ? 100 * value / maximum : 0;
  return '<svg class="id-track id-track-'+theme+'" aria-hidden="true" viewBox="0 0 100 1" preserveAspectRatio="none">'+
    '<rect class="id-track-bg" width="100" height="1"/><rect width="'+width+'" height="1"/></svg>';
}

function scenariosSection(week,escape) {
  const rows = week.scenarios || [];
  const cards = rows.map(row => {
    const valid = measured(row.mentions,row.samples);
    const ratio = valid ? number.format(row.mentions)+' / '+number.format(row.samples)+' 个回答提及' : '缺少提及明细';
    return '<li><div class="id-scene-head"><strong>'+escape(row.name)+'</strong><span>'+
      (count(row.questionCount) ? number.format(row.questionCount)+' 题' : '')+'</span></div><p class="id-scene-rate">'+
      (valid ? percentage(row.mentions,row.samples) : '—')+'</p>'+track(row.mentions,row.samples,'teal')+'<small>'+ratio+'</small></li>';
  }).join('');
  return '<section class="id-panel" aria-label="自然选型场景"><h2>自然选型场景</h2>'+
    (cards ? '<p class="id-subtitle">按周报中的业务场景汇总已分类问题的品牌提及。</p><ul class="id-scenarios">'+cards+'</ul>' :
      '<p class="id-empty">本周未留存可汇总的场景分类。</p>')+'</section>';
}

function heatReading(cell) {
  if (!count(cell?.samples) || cell.samples === 0)
    return {tone:'missing',label:'—',detail:'缺少该题在此平台的回答样本记录。'};
  if (!measured(cell.mentions,cell.samples))
    return {tone:'uncounted',label:'已采',detail:'已记录 '+number.format(cell.samples)+' 个回答，提及数未统计。'};
  const label = percentage(cell.mentions,cell.samples);
  const tone = cell.mentions === 0 ? 'zero' : cell.mentions === cell.samples ? 'full' : cell.mentions*2 >= cell.samples ? 'high' : 'low';
  return {tone,label,detail:number.format(cell.samples)+' 个回答中有 '+number.format(cell.mentions)+' 个提及，提及率 '+label+'。'};
}

function legend() {
  return '<div class="id-heat-legend" aria-label="提及率图例"><span>提及率</span><span class="id-ramp" aria-hidden="true"><i></i><i></i><i></i><i></i></span>'+
    '<span>0–100%</span><span><i class="id-key id-key-uncounted"></i>已采，提及数未统计</span><span><i class="id-key id-key-missing"></i>缺少样本记录</span></div>';
}

function matrixSection(week,escape) {
  const questions = week.questions || [];
  return '<section class="id-panel id-matrix" aria-label="逐题提及热力图"><h2>逐题提及热力图</h2>'+
    (!questions.length ? '<p class="id-empty">本周没有逐题明细。</p>' :
      '<p class="id-subtitle">点选格子查看提及次数和回答数。品牌验证题按提及展示，事实准确性需查原答。</p>'+
      '<div class="id-tools"><label>题型<select data-id-kind><option value="">全部题型</option><option value="natural">自然选型</option><option value="brand">品牌验证</option></select></label>'+
      '<label>平台<select data-id-platform><option value="">全部平台</option>'+platforms.map(([id,name])=>'<option value="'+id+'">'+escape(name)+'</option>').join('')+
      '</select></label><p data-id-count role="status"></p></div>'+legend()+
      '<div class="id-matrix-wrap" tabindex="0" role="region" aria-label="可滚动的逐题平台数据"><table data-id-matrix></table></div>'+
      '<button type="button" class="id-more" data-id-all hidden></button>'+
      (week.questionDetailComplete === false ? '<p class="id-footnote">部分样本缺少逐题明细。</p>' : ''))+'</section>';
}

function mountMatrix(section,week,escape,openEvidence,liveAvailable) {
  if (!week.questions?.length) return;
  const kind = section.querySelector('[data-id-kind]');
  const platform = section.querySelector('[data-id-platform]');
  const table = section.querySelector('table');
  const more = section.querySelector('[data-id-all]');
  const shown = section.querySelector('[data-id-count]');
  const previewSize = 8;
  let all = false;
  let active;
  function paint() {
    active = null;
    const rows = week.questions.map((question,index)=>({question,index})).filter(({question})=>!kind.value || kind.value===question.kind);
    const columns = platforms.filter(([id]) => !platform.value || platform.value===id);
    const visible = all ? rows : rows.slice(0,previewSize);
    shown.textContent = '显示 '+visible.length+' / '+rows.length+' 题';
    more.hidden = rows.length <= previewSize;
    more.textContent = all ? '收起题目' : '展开全部 '+rows.length+' 题';
    more.setAttribute('aria-expanded',String(all));
    const rowHtml = visible.map(({question,index}) => {
      const cells = columns.map(([id,name]) => {
        const cell = question.platforms?.find(item=>item.id===id);
        const {label,tone,detail} = heatReading(cell);
        return '<td><button type="button" data-id-cell="'+index+'" data-platform="'+id+'" class="id-heat id-heat-'+tone+
          '" aria-expanded="false" aria-label="'+escape(question.question+'，'+name+'。'+detail)+'"><span class="id-mobile-platform" aria-hidden="true">'+escape(name)+
          '</span><b>'+label+'</b></button></td>';
      }).join('');
      return '<tr><th scope="row"><span class="id-q-kind">'+escape(kinds[question.kind] || '其他')+'</span>'+
        escape(question.question)+'</th>'+cells+'</tr>';
    }).join('');
    table.classList.toggle('id-single-platform',columns.length===1);
    table.innerHTML = '<thead><tr><th scope="col">采集问题</th>'+columns.map(([,name])=>'<th scope="col">'+escape(name)+'</th>').join('')+
      '</tr></thead><tbody>'+rowHtml+'</tbody>';
    if (!visible.length) shown.textContent = '当前题型没有逐题记录。';
  }
  kind.onchange = platform.onchange = () => {all=false;paint();};
  more.onclick = () => {all=!all;paint();};
  table.onclick = event => {
    const button = event.target.closest('[data-id-cell]');
    if (!button) return;
    const same = active===button;
    active?.setAttribute('aria-expanded','false');
    table.querySelector('.id-reading-row')?.remove();
    active = null;
    if (same) return;
    const question = week.questions[Number(button.dataset.idCell)];
    const id = button.dataset.platform;
    const name = platforms.find(([key])=>key===id)[1];
    const cell = question.platforms?.find(item=>item.id===id);
    const {detail} = heatReading(cell);
    const change = cell?.questionChange;
    const changeText = changes[change?.type] || '';
    const origin = change?.type==='rewrite' && Array.isArray(change.from) && change.from.length ? '，前周原题「'+change.from.join('」「')+'」' : '';
    const tr=table.ownerDocument.createElement('tr');
    tr.className='id-reading-row';
    const td=tr.insertCell();
    td.colSpan=table.rows[0].cells.length;
    td.innerHTML='<div class="id-reading" role="status"><strong>'+escape(name+' · '+(kinds[question.kind] || '其他'))+
      '</strong><p>'+escape(question.question)+'</p><p>'+escape(detail)+'</p>'+
      (changeText?'<small>'+escape(changeText+origin)+'</small>':'')+'</div>';
    if(cell?.samples>0 && openEvidence) {
      const links=document.createElement('div');links.className='ix-sample-links';
      for(const [key,label,available] of [['answers','查看平台归档原答',week.reportUrl],['live','查看工作台实采原答',liveAvailable]]){
        if(!available)continue;
        const link=document.createElement('button');link.type='button';link.className='btn secondary';link.textContent=label;
        link.onclick=()=>openEvidence(key,id,question.question);
        links.append(link);
      }
      if(links.children.length)td.firstElementChild.append(links);
    }
    button.closest('tr').after(tr);
    button.setAttribute('aria-expanded','true');
    active = button;
  };
  paint();
}

function sourcePlatformChart(week,escape) {
  const src=week.sources || {};
  const rows=platforms.map(([id,name])=>({name,value:week.platforms?.find(p=>p.id===id)?.sourceLinks}))
    .sort((a,b)=>(b.value??-1)-(a.value??-1));
  const hasValues=rows.some(row=>count(row.value));
  const totalsMatch=count(src.links) && src.links===rows.reduce((acc,row)=>acc+(count(row.value)?row.value:0),0);
  const max=totalsMatch ? src.links : Math.max(0,...rows.flatMap(row=>count(row.value)?[row.value]:[]));
  const coverage={complete:'本周所采范围均有来源记录数',partial:'本周仅部分样本留存来源',unavailable:'本周未留存来源统计'}[src.coverage];
  return '<section class="id-panel id-source-platform" aria-label="各平台可见来源"><h2>各平台可见来源</h2>'+
    '<p class="id-subtitle">可见来源记录次数'+(count(src.links)?'合计 '+number.format(src.links)+' 次':'')+'。'+(coverage?escape(coverage)+'。':'')+'</p>'+
    (hasValues ? '<ul class="id-platform-sources">'+rows.map(({name,value})=>{
      const portion = totalsMatch && measured(value,max) ? percentage(value,max) : '';
      return '<li><div><strong>'+escape(name)+'</strong><span>'+(count(value)?'<b>'+number.format(value)+'</b> 次':'未统计')+
        (portion?' · '+portion:'')+'</span></div>'+(count(value)?track(value,max,'blue'):'<div class="id-track-unknown" aria-hidden="true"></div>')+'</li>';
    }).join('')+'</ul><p class="id-footnote">同一来源可能出现在多个回答中。'+(totalsMatch&&src.links>0?'占比按本周已留存记录计算。':'')+'</p>' :
      '<p class="id-empty">缺少分平台来源记录数。</p>')+'</section>';
}

function mountDomains(section,week,escape) {
  const src=week.sources || {};
  const rows=(src.domains || []).filter(row=>row.domain && count(row.count)).slice().sort((a,b)=>b.count-a.count || a.domain.localeCompare(b.domain));
  section.innerHTML='<h2>来源域名排行</h2>'+
    (rows.length?'<p class="id-subtitle">'+number.format(rows.length)+' 个有明细的域名，按留存次数排序。</p>'+
      '<label class="id-domain-search">查找域名<input type="search" placeholder="输入域名" autocomplete="off"></label><ol class="id-domain-bars"></ol>'+
      '<p role="status" class="id-domain-count"></p><button type="button" class="id-more" hidden>显示更多域名</button>':
      '<p class="id-empty">'+(src.coverage && src.coverage!=='unavailable' && src.links===0?'已留存的来源记录为 0 条。':'本周未留存可分域名展示的明细。')+'</p>');
  if (!rows.length) return;
  const search=section.querySelector('input'),list=section.querySelector('ol'),status=section.querySelector('[role=status]'),more=section.querySelector('button');
  let limit=6;
  function draw() {
    const needle=search.value.trim().toLowerCase();
    const matches=rows.filter(row=>row.domain.toLowerCase().includes(needle));
    const visible=matches.slice(0,limit),max=rows[0].count;
    list.innerHTML=visible.map(row=>'<li><div><span>'+escape(row.domain)+'</span><strong>'+number.format(row.count)+' 次</strong></div>'+
      track(row.count,max,'teal')+'</li>').join('');
    status.textContent=matches.length?'已显示 '+number.format(visible.length)+' / '+number.format(matches.length)+' 个域名':'没有匹配的域名。';
    more.hidden=visible.length>=matches.length;
  }
  search.oninput=()=>{limit=6;draw();};
  more.onclick=()=>{limit+=12;draw();};
  draw();
}

export function mountInsightDetails(host,week,{escape,openEvidence,liveAvailable}) {
  host.innerHTML = '<div class="id-layout">'+scenariosSection(week,escape)+matrixSection(week,escape)+
    '<div class="id-sources">'+sourcePlatformChart(week,escape)+'<section class="id-panel id-domains" aria-label="来源域名排行"></section></div></div>';
  mountMatrix(host.querySelector('.id-matrix'),week,escape,openEvidence,liveAvailable);
  mountDomains(host.querySelector('.id-domains'),week,escape);
}
