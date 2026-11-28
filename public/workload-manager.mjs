import { checkRecordFilters, workloadDay, workloadRecords } from './workload-records.mjs';

const perPage=12;

export function itemOptions(data,selected,escape,all=false) {
  return (all ? '<option value="">全部工作项</option>' : '') +
    [[data.articles,'平台文章'],[data.other,'其他工作']].map(([items,group])=>
      '<optgroup label="'+group+'">'+items.map(item=>`<option value="${escape(item.id)}" ${selected===item.id ? 'selected' : ''}>${escape(item.name)}</option>`).join('')+'</optgroup>').join('');
}

export function managerPanel(data,filters,number,escape,tools) {
  const error=checkRecordFilters(data,filters);
  const rows=error ? [] : workloadRecords(data,filters);
  const pages=Math.max(1,Math.ceil(rows.length/perPage));
  const page=Math.min(number,pages);
  const visible=rows.slice((page-1)*perPage,page*perPage);
  const rangeAttrs=`min="${data.month}-01" max="${workloadDay(data.month,data.length)}"`;
  const query=new URLSearchParams({scope:'records',...filters});
  const count=unit=>rows.reduce((n,r)=>n+(r.unit===unit && typeof r.quantity==='number' ? r.quantity : 0),0);
  return `<section class="panel wl-detail wl-manager"><header><h2 id="wl-record-title" tabindex="-1">工作量记录</h2>${tools}</header>
    <search aria-label="查询工作量"><form id="wl-filter-form" method="get" action="#workload" aria-labelledby="wl-record-title" class="wl-filters">
      <div class="wl-filter-field"><label for="wl-filter-channel">工作项</label><select name="channel" id="wl-filter-channel">${itemOptions(data,filters.channel,escape,true)}</select></div>
      <div class="wl-filter-field"><label for="wl-filter-from">起始日期</label><input name="from" id="wl-filter-from" type="date" ${rangeAttrs} value="${escape(filters.from)}"></div>
      <div class="wl-filter-field"><label for="wl-filter-to">结束日期</label><input name="to" id="wl-filter-to" type="date" ${rangeAttrs} value="${escape(filters.to)}"></div>
      <div class="actions"><button type="submit" class="btn secondary">查询</button><button type="button" data-wl="clear" class="text-button">重置</button></div>
    </form></search>
    <div class="wl-list-caption"><p role="status">${rows.length} 条记录 · 发布 ${count('篇')} 篇 · 其他工作 ${count('条')} 条</p>
      ${error ? '' : `<a class="text-button" href="/api/workload/${data.month}/export.xlsx?${escape(query.toString())}" download>导出筛选结果</a>`}</div>
    ${visible.length ? `<table class="wl-list"><caption class="sr-only">已登记的工作量记录</caption><thead><tr>
      <th scope="col">日期</th><th scope="col">工作项</th><th scope="col">数量</th><th scope="col">操作</th></tr></thead><tbody>
      ${visible.map(r=>`<tr><td><time datetime="${r.day}">${r.day}</time></td><th scope="row">${escape(r.name)}</th><td>${r.quantity==='/' ? '<span title="休息"><span aria-hidden="true">/</span><span class="sr-only">休息</span></span>' : r.quantity+' '+r.unit}</td>
        <td class="wl-row-actions"><button class="text-button" type="button" id="wl-edit-${r.day}-${escape(r.channel)}" data-wl="edit" data-day="${r.day}" data-channel="${escape(r.channel)}" aria-haspopup="dialog">编辑</button>
        <button class="text-button wl-delete" type="button" id="wl-delete-${r.day}-${escape(r.channel)}" data-wl="delete" data-day="${r.day}" data-channel="${escape(r.channel)}" aria-haspopup="dialog">删除</button></td></tr>`).join('')}
      </tbody></table>` : `<p class="wl-list-empty">${escape(error || '没有符合条件的记录。')}</p>`}
    ${pages>1 ? `<nav class="queue-pager" aria-label="工作量记录分页"><button type="button" id="wl-prev" class="btn subtle" data-wl-page="${page-1}" ${page===1?'disabled':''}>上一页</button>
      <span>第 ${page} / ${pages} 页</span><button type="button" id="wl-next" class="btn subtle" data-wl-page="${page+1}" ${page===pages?'disabled':''}>下一页</button></nav>` : ''}
  </section>`;
}
