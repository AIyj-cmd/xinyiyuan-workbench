const num=value=>new Intl.NumberFormat('zh-CN').format(value);
const segments=[['targetOnly','仅新亦源'],['rivalOnly','仅宝时'],['both','双方同现'],['neither','均未提及']];

function safeLink(href,base) {
  if(typeof href!=='string'||!href)return '';
  if(/^https?:\/\//i.test(href)){
    try { const parsed=new URL(href);return parsed.username||parsed.password?'':parsed.href; } catch { return ''; }
  }
  if(!/^\/api\/monitor\/weekly\/files\/\d{4}-\d\d-\d\d\/[a-f\d]{32}\/$/.test(base||''))return '';
  const match=/^([^\\/#?%:]+\.html)(#q\d{1,3})?$/i.exec(href);
  return match?base+encodeURIComponent(match[1])+(match[2]||''):'';
}
function link(text,url,escape) {
  return url?'<a href="'+escape(url)+'" target="_blank" rel="noopener noreferrer">'+escape(text)+'</a>':escape(text);
}
function cellHtml(parts,base,escape) {
  return (parts||[]).map(p=>{
    if(typeof p==='string')return escape(p);
    if(p.detail)return '<details class="es-cell-detail"><summary>'+escape(p.summary||'题号')+'</summary>'+cellHtml(p.detail,base,escape)+'</details>';
    return link(p.label,safeLink(p.href,base),escape);
  }).join('');
}
function table(data,name,{escape,base},subset=data.rows) {
  return '<div class="es-scroll" tabindex="0" role="region" aria-label="'+escape(name)+'"><table><caption>'+escape(name)+'</caption><thead><tr>'+
    data.headers.map((h,i)=>'<th scope="col">'+escape(h||('第 '+(i+1)+' 列'))+'</th>').join('')+'</tr></thead><tbody>'+
    subset.map(r=>'<tr>'+r.map((c,i)=>i?'<td>'+cellHtml(c,base,escape)+'</td>':'<th scope="row">'+cellHtml(c,base,escape)+'</th>').join('')+'</tr>').join('')+
    '</tbody></table></div>';
}
function competitionChart(rows,escape) {
  if(!rows?.length)return '';
  const sums=Object.fromEntries(segments.map(([key])=>[key,rows.reduce((n,r)=>n+r[key],0)]));
  const total=rows.reduce((n,r)=>n+r.total,0);
  return '<section class="es-chart"><h3>两家品牌的回答分布</h3><p class="es-note">原报 '+rows.length+' 个平台 · '+num(total)+' 条自然选型回答</p>'+
    '<div class="es-legend">'+segments.map(([key,label])=>'<span><i class="es-'+key+'"></i>'+label+' '+num(sums[key])+'</span>').join('')+'</div>'+
    '<div class="es-stack-list">'+rows.map(r=>{
      let x=0;
      const bars=segments.map(([key])=>{
        const width=100*r[key]/r.total;
        const node='<rect x="'+x+'" width="'+width+'" height="10" class="es-'+key+'"></rect>';
        x+=width;return node;
      }).join('');
      const description=segments.map(([key,label])=>label+' '+r[key]+' 条').join('，');
      return '<div class="es-stack-row"><span>'+escape(r.name)+'</span><svg viewBox="0 0 100 10" preserveAspectRatio="none" role="img" aria-label="'+escape(description)+'"><title>'+escape(description)+'</title>'+bars+'</svg><span>'+r.total+' 条</span></div>';
    }).join('')+'</div></section>';
}
function vendorChart(ranks,escape) {
  if(!ranks?.length)return '';
  const shortlist=ranks.slice(0,6);
  return '<section class="es-chart"><h3>厂商自然曝光排行</h3><p class="es-note">原报 '+ranks.length+' 家厂商 · 按提及回答占比排序，展示前 '+shortlist.length+' 家</p>'+
    '<ol class="es-ranks">'+shortlist.map(r=>{
      const pct=100*r.hits/r.total;
      return '<li><span>'+escape(r.name)+'</span><svg viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="8" fill="#eef2f4"/><rect width="'+pct+'" height="8" fill="#227b86"/></svg>'+
        '<strong>'+num(r.hits)+' / '+num(r.total)+'</strong></li>';
    }).join('')+'</ol></section>';
}

function sections(extra) {
  const comp=extra.competition||{},sources=extra.sources||{};
  const list=[
    ['review','本轮周末复盘',[[extra.review,'本轮研究结论']]],
    ['brands','品牌事实核对与公开依据',[[extra.brandChecks,'逐平台核对结果'],[extra.benchmarks,'原报采用的公开依据']]],
    ['matrix','逐题竞品结果与场景对比',[[extra.matrix,'逐题原报判读'],[extra.scenarios,'场景内两品牌的提及次数与比例']]],
    ['competition','竞品覆盖与分平台前后周读数',[[comp.summary,'本周各平台覆盖'],[comp.codes,'单品牌与漏提的对应题目'],
      [comp.comparison?.table,comp.comparison?.title||'原报列出的各平台历史快照']]],
    ['vendors','全部厂商曝光与题号',[[extra.vendors?.table,'各厂商在各平台的提及题数及分母']]],
    ['sources','检索、引用与信源明细',[[sources.stats,'原报来源与引用口径'],...(sources.catalogs||[]).map(c=>[c.domains,c.name+' · 主要域名及覆盖题数'])]],
    ['actions','原报优化重点',[[extra.actions,'优化优先级、执行内容及对应题目']]],
    ['collection','采集条件与原文入口',[[extra.collection,'样本、模型、时间及题外前提'],[extra.files,'平台报告和原答']]],
  ];
  return list.map(([id,title,blocks])=>({id,title,blocks:blocks.filter(([t])=>t?.rows?.length)}))
    .filter(s=>s.blocks.length||(s.id==='sources'&&sources.catalogs?.some(c=>c.items.length)));
}
function sectionCount(section,extra) {
  switch(section.id) {
    case 'brands': return (extra.brandChecks?.rows.length||0)+' 条核对';
    case 'matrix': return (extra.matrix?.rows.length||0)+' 道题';
    case 'vendors': return (extra.vendors?.table?.rows.length||0)+' 家厂商';
    case 'sources': return (extra.sources?.catalogs?.length||0)+' 个平台目录';
    case 'actions': return (extra.actions?.rows.length||0)+' 项';
    case 'collection': return (extra.collection?.rows.length||0)+' 个平台';
    default: return '';
  }
}
export function renderEvidenceStats(extra,{escape}) {
  if(!extra)return '';
  const list=sections(extra);
  if(!list.length)return '';
  return '<section class="es-panel"><header><h2>周报专项数据</h2><p class="es-note">采用所选周原报告记录的样本、表头和核对结论。</p></header><div class="es-chart-grid">'+
    competitionChart(extra.competition?.breakdown,escape)+vendorChart(extra.vendors?.ranks,escape)+'</div>'+
    list.map(s=>'<details class="es-fold" data-es-section="'+s.id+'"><summary>'+escape(s.title)+' <small>'+escape(sectionCount(s,extra))+'</small></summary><div class="es-fold-body"></div></details>').join('')+'</section>';
}
const pageSize=25;
function pager(host,page,total,choose) {
  const pages=Math.ceil(total/pageSize);
  if(pages<2){host.replaceChildren();return;}
  host.innerHTML='<button type="button" class="btn secondary" data-es-prev>上一页</button><span role="status">第 '+page+' / '+pages+' 页</span><button type="button" class="btn secondary" data-es-next>下一页</button>';
  const prev=host.querySelector('[data-es-prev]'),next=host.querySelector('[data-es-next]');
  prev.disabled=page===1;next.disabled=page>=pages;
  prev.onclick=()=>choose(page-1);next.onclick=()=>choose(page+1);
}
function mountCatalog(host,catalogs,escape,base) {
  const directories=catalogs.filter(c=>c.items.length);
  if(!directories.length)return;
  const platforms=directories.map((c,i)=>'<option value="'+i+'">'+escape(c.name)+'</option>').join('');
  host.innerHTML='<h3>去重来源 URL 明细</h3><div class="es-filters"><label>来源平台<select>'+platforms+'</select></label>'+
    '<label>检索来源<input type="search" placeholder="标题、域名、网址或 Q 题号"></label></div><p class="es-note" role="status"></p><div data-es-results></div><div class="es-pager"></div>';
  const select=host.querySelector('select'),query=host.querySelector('input'),status=host.querySelector('[role=status]');
  const results=host.querySelector('[data-es-results]'),nav=host.querySelector('.es-pager');
  function paint(page=1) {
    const catalog=directories[Number(select.value)];
    const needle=query.value.trim().toLowerCase();
    const rows=catalog.items.filter(r=>!needle||[r.title,r.domain,r.url,r.questions].some(v=>String(v||'').toLowerCase().includes(needle)));
    status.textContent=catalog.name+' · 找到 '+num(rows.length)+' 条，共 '+num(catalog.items.length)+' 条平台内去重记录';
    const includeCited=catalog.items.some(r=>r.cited!==null);
    if(includeCited)status.textContent+='。关联题号可打开原答；正文引用题数按这条来源汇总。';
    results.innerHTML=rows.length?'<div class="es-scroll" tabindex="0" role="region" aria-label="来源明细"><table><caption>去重来源 URL 明细</caption><thead><tr><th scope="col">来源标题 / 域名</th><th scope="col">记录次数</th><th scope="col">关联题号</th>'+
      (includeCited?'<th scope="col">正文引用题数</th>':'')+'</tr></thead><tbody>'+
      rows.slice((page-1)*pageSize,page*pageSize).map(row=>'<tr><th scope="row">'+link(row.title||row.url,safeLink(row.url),escape)+'<small>'+escape(row.domain)+'</small></th>'+
        '<td>'+escape(row.count??'—')+'</td><td>'+(row.questionRefs?cellHtml(row.questionRefs,base,escape):escape(row.questions||'—'))+'</td>'+(includeCited?'<td>'+escape(row.cited??'—')+'</td>':'')+'</tr>').join('')+'</tbody></table></div>':'';
    pager(nav,page,rows.length,paint);
  }
  select.onchange=()=>paint();query.oninput=()=>paint();paint();
}
function mountVendors(host,data,ctx) {
  host.innerHTML='<label class="es-vendor-search">查找厂商<input type="search" placeholder="输入厂商名称"></label><div data-es-results></div><div class="es-pager"></div>';
  const input=host.querySelector('input'),output=host.querySelector('[data-es-results]'),nav=host.querySelector('.es-pager');
  function paint(page=1) {
    const name=input.value.trim().toLowerCase();
    const rows=data.rows.filter(r=>r[0].join('').toLowerCase().includes(name));
    output.innerHTML=rows.length?table(data,'各厂商在各平台的提及题数及分母',ctx,rows.slice((page-1)*pageSize,page*pageSize)):'<p role="status">没有匹配的厂商。</p>';
    pager(nav,page,rows.length,paint);
  }
  input.oninput=()=>paint();paint();
}
export function mountEvidenceStats(host,extra,{escape}) {
  host.innerHTML=renderEvidenceStats(extra,{escape});
  if(!extra)return;
  const ctx={escape,base:extra.assetBase};
  for(const module of sections(extra)) {
    const fold=host.querySelector('[data-es-section="'+module.id+'"]');
    fold.addEventListener('toggle',()=>{
      const body=fold.querySelector('.es-fold-body');
      if(!fold.open || body.childNodes.length)return;
      if(module.id==='vendors'){
        mountVendors(body,module.blocks[0][0],ctx);
        return;
      }
      for(const [data,title] of module.blocks) {
        const block=body.ownerDocument.createElement('div');
        block.innerHTML=table(data,title,ctx);
        body.append(block);
      }
      if(module.id==='sources'){
        const catalog=body.ownerDocument.createElement('div');
        catalog.className='es-catalog';
        body.append(catalog);mountCatalog(catalog,extra.sources.catalogs,escape,ctx.base);
      }
    });
  }
}
