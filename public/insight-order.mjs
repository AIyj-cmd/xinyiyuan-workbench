export function renderInsightOrder(week,{escape}) {
  if (!week?.available) return '';
  const measured=week.mentionOrder?.platforms || [];
  const heading='<h2>同现时谁先被提及</h2>';
  if (!measured.length) return '<section class="insight-order-card">'+heading+
    '<p>本周数据未记录两家品牌在同一回答中首次出现的先后。</p></section>';

  const total=measured.reduce((count,p)=>count+p.both,0);
  const targetFirst=measured.reduce((count,p)=>count+p.targetFirst,0);
  const max=Math.max(1,...measured.map(p=>p.both));
  const byId=new Map(measured.map(p=>[p.id,p]));
  const round=week.mentionOrder?.source==='round';
  const rows=(round?measured:week.platforms).map(p=>{
    const item=byId.get(p.id);
    if (!item) return '<tr><th scope="row">'+escape(p.name)+'</th><td colspan="3">未记录</td></tr>';
    const targetWidth=100*item.targetFirst/max;
    const rivalWidth=100*item.competitorFirst/max;
    return '<tr><th scope="row">'+escape(p.name)+'</th><td><div class="insight-order-total">'+
      '<svg aria-hidden="true" focusable="false" viewBox="0 0 100 10" preserveAspectRatio="none">'+
      '<rect class="insight-order-target" width="'+targetWidth+'" height="10"/>'+
      '<rect class="insight-order-rival" x="'+targetWidth+'" width="'+rivalWidth+'" height="10"/></svg>'+
      '<span>'+item.both+'</span></div></td><td>'+item.targetFirst+'</td><td>'+item.competitorFirst+'</td></tr>';
  }).join('');
  return '<section class="insight-order-card">'+heading+
    '<p>'+(round?'本轮定时采集有顺序记录的 ':'原周报有顺序记录的 ')+measured.length+' 个平台，共 '+total+' 条自然选型回答同时提及新亦源和宝时。按两个品牌名称在正文中首次出现的位置计数。</p>'+
    '<table><caption class="insight-order-caption">各平台同时提及两家品牌的回答数及出现顺序</caption>'+
    '<thead><tr><th scope="col">平台</th><th scope="col">同现回答</th>'+
    '<th scope="col"><i class="insight-order-key insight-order-target" aria-hidden="true"></i>新亦源先</th>'+
    '<th scope="col"><i class="insight-order-key insight-order-rival" aria-hidden="true"></i>宝时先</th></tr></thead>'+
    '<tbody>'+rows+'</tbody><tfoot><tr><th scope="row">合计</th><td>'+total+'</td><td>'+targetFirst+'</td><td>'+(total-targetFirst)+'</td></tr></tfoot></table></section>';
}
