import { beijingDay } from './publication.mjs';
import { queueHref } from './queue-list.mjs';
import { checkRecordFilters, recordFilters, workloadDay as dateKey } from './workload-records.mjs';
import { itemOptions, managerPanel } from './workload-manager.mjs';

const validMonth = value => /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(value);
const monthTitle = month => Number(month.slice(0,4)) + ' 年 ' + Number(month.slice(5)) + ' 月';
const weekLabel = week => week.start === week.end ? week.end + ' 日' : week.start + '–' + week.end + ' 日';
const sum = values => values.reduce((total,value) => total + (typeof value === 'number' ? value : 0),0);

function adjacentMonth(month, offset) {
  const date = new Date(month + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0,7);
}

function displayCell(value) {
  if (typeof value === 'number') return String(value);
  const label = value === '/' ? '休息' : '未登记';
  return `<span class="wl-empty" title="${label}"><span aria-hidden="true">${value === '/' ? '/' : '—'}</span><span class="sr-only">${label}</span></span>`;
}

function dailyTotal(values) {
  if (values.some(value => typeof value === 'number')) return sum(values);
  return values.length && values.every(value => value === '/') ? '/' : null;
}

export function mountWorkload(root, {api, escape, showDialog, modalButtons, notify, byPlatform, platformMark}) {
  const params = new URLSearchParams(location.hash.split('?')[1]);
  const today = () => beijingDay(Date.now());
  const month = validMonth(params.get('month')) ? params.get('month') : today().slice(0,7);
  const href = (value, week) => '#workload?' + new URLSearchParams({month:value, ...(week && {week})});
  let weekKey = params.get('week');
  let managing = params.get('view') === 'records';
  let filters = recordFilters(params), listPage = 1;
  function rememberView() {
    const options = new URLSearchParams({month});
    if (weekKey) options.set('week',weekKey);
    if (managing) {
      options.set('view','records');
      for (const [key,value] of Object.entries(filters)) if (value) options.set(key,value);
    }
    history.replaceState(history.state,'','#workload?'+options);
  }
  let data, signature, reading = false, writes = 0, revision = 0;
  const previous = adjacentMonth(month,-1), next = adjacentMonth(month,1);
  root.innerHTML = `<div class="view-head workload-head"><div><h1>我的工作量统计</h1></div>
    <div class="actions wl-head-actions"><a class="btn secondary" href="/api/workload/${month}/export.xlsx" download>导出 Excel</a>
    <nav class="wl-month" aria-label="统计月份">
      ${validMonth(previous) ? `<a href="${href(previous)}" aria-label="上个月">‹</a>` : ''}
      <label class="sr-only" for="wl-month">统计月份</label><input type="month" id="wl-month" min="1000-01" max="9999-12" value="${month}" required>
      ${validMonth(next) ? `<a href="${href(next)}" aria-label="下个月">›</a>` : ''}
      ${month !== today().slice(0,7) ? '<a href="#workload" class="wl-current">本月</a>' : ''}
    </nav></div></div>
    <div class="wl-error" role="status" hidden></div>
    <div class="wl-results"><p class="startup" role="status">正在读取工作量…</p></div>`;
  const result = root.querySelector('.wl-results');
  const errorBox = root.querySelector('.wl-error');
  const button = (label, key, variant='subtle') => `<button type="button" id="wl-${key}" data-wl="${key}" class="btn ${variant}" aria-haspopup="dialog">${label}</button>`;
  const showError = message => { errorBox.textContent = message; errorBox.hidden = !message; };

  function summaries() {
    const {target,total,other} = data;
    const liveDay = today();
    const suggestedDay = liveDay.startsWith(month) ? liveDay : dateKey(month,data.length);
    const goal = target ? `<span>月目标 <strong>${target}</strong> 篇 · 达成 ${Number((100*total/target).toFixed(1))}%</span>
      <span>${total >= target ? total === target ? '已达标' : '超出 ' + (total-target) + ' 篇' : '还差 ' + (target-total) + ' 篇'}</span>` : '本月尚未设置目标';
    return `<div class="wl-summary">
      <section class="panel wl-card"><header><h2>本月文章</h2><div class="actions">
        ${button(target ? '调整月目标' : '设置月目标','target')}
        ${suggestedDay <= liveDay ? `<button class="btn secondary" type="button" data-action="record-manual" data-day="${suggestedDay}" aria-haspopup="dialog">补录文章</button>` : ''}</div></header>
        <p class="wl-number" data-wl-total>${total}<small>篇</small></p>
        <div class="wl-goal">${goal}</div>${target ? `<progress class="feature-progress" max="${target}" value="${Math.min(total,target)}" aria-label="月度文章目标" aria-valuetext="已完成 ${total} 篇，目标 ${target} 篇"></progress>` : ''}
      </section>
      <section class="panel wl-card"><header><h2>其他工作</h2>${button('登记数量','other')}</header>
        <dl class="wl-extras">${other.map(row => `<div><dt>${escape(row.name)}</dt><dd class="wl-number" data-wl-extra="${row.id}">${row.total}<small>${escape(row.unit)}</small></dd></div>`).join('')}</dl>
      </section></div>`;
  }

  function reportControl(key, title, detail, done) {
    return `<label class="wl-report"><input type="checkbox" id="wl-report-${key}" data-report="${key}" ${done ? 'checked' : ''}>
      <span><strong>${title}</strong>${detail ? `<small>${detail}</small>` : ''}</span><span class="wl-report-state">${done ? '已完成' : '未登记'}</span></label>`;
  }

  function reports() {
    return `<section class="panel wl-reports"><header><h2>GEO 报告</h2><span>已完成 ${data.weeks.filter(w=>w.done).length + Number(data.monthlyReport)} 份</span></header>
      ${data.weeks.map((w,i) => reportControl(w.key,'第 ' + (i+1) + ' 周周报',weekLabel(w),w.done)).join('')}
      ${reportControl('month','GEO 月报',monthTitle(month),data.monthlyReport)}
    </section>`;
  }

  function recordTools() {
    return `<div class="actions wl-record-tools"><button type="button" class="btn subtle" id="wl-view" data-wl="switch">
      ${managing ? '返回统计表' : '管理记录'}</button>${button('新增记录','add','primary')}</div>`;
  }

  function detailTable() {
    const week = data.weeks.find(w => w.key === weekKey);
    const start = week?.start ?? 1, end = week?.end ?? data.length;
    const days = Array.from({length:end-start+1},(_,i)=>start+i);
    const slice = values => values.slice(start-1,end);
    const totals = Array.from({length:data.length},(_,i)=>dailyTotal(data.articles.map(row=>row.values[i])));
    function cell(value,day,item) {
      const queued=item?.queueCounts?.[day-1];
      if (!queued || typeof value!=='number' || value<=0) return displayCell(value);
      const date=dateKey(month,day);
      const url=queueHref({mode:'history',status:'published',platform:item.id,day:date});
      const label=escape(`${item.name} ${date} 工作量 ${value} 篇，查看当天队列的 ${queued} 篇发布记录`);
      return `<a class="wl-queue-count" id="wl-pubs-${escape(item.id)}-${day}" href="${escape(url)}" aria-label="${label}" title="${label}">${value}</a>`;
    }
    const row = (label, values, total, style='',item) => `<tr class="${style}"><th scope="row">${label}</th>
      ${days.map(day=>`<td>${cell(values[day-1],day,item)}</td>`).join('')}${week ? `<td class="wl-subtotal">${sum(slice(values))}</td>` : ''}<td class="wl-month-total">${total}</td></tr>`;
    const channel = item => {
      const p = byPlatform(item.id);
      return `<span class="wl-channel">${p ? platformMark(p) : ''}${escape(item.name)}</span>`;
    };
    const weekdays = '日一二三四五六';
    return `<section class="panel wl-detail"><header><h2 id="wl-detail-title">每日工作量</h2><div class="actions wl-detail-tools">
      ${recordTools()}
      <label class="sr-only" for="wl-week">查看日期范围</label><select id="wl-week">
        <option value="all" ${week ? '' : 'selected'}>全月明细</option>
        ${data.weeks.map((w,i)=>`<option value="${w.key}" ${week?.key===w.key ? 'selected' : ''}>第 ${i+1} 周 · ${weekLabel(w)}</option>`).join('')}
      </select></div></header>
      <div class="wl-table-scroll" id="wl-table-scroll" role="region" aria-labelledby="wl-detail-title" tabindex="0">
      <table><caption class="sr-only">${monthTitle(month)}${week ? weekLabel(week) : '全月'}，平台文章篇数及其他工作数量</caption>
      <thead><tr><th scope="col">工作项</th>${days.map(day=>{
        const key=dateKey(month,day);
        return `<th scope="col" ${key===today() ? 'class="wl-today"' : ''}><time datetime="${key}">${day} 日</time><small>周${weekdays[new Date(key+'T00:00:00Z').getUTCDay()]}</small></th>`;
      }).join('')}${week ? '<th scope="col" class="wl-subtotal">周合计</th>' : ''}<th scope="col" class="wl-month-total">月合计</th></tr></thead>
      <tbody>${data.articles.map(item=>row(channel(item),item.values,item.total,'',item)).join('')}
      ${row('文章合计（篇）',totals,data.total,'wl-total')}</tbody>
      <tbody>${data.other.map(item=>row(escape(item.name)+'（'+escape(item.unit)+'）',item.values,item.total)).join('')}</tbody></table></div>
      <p class="wl-legend">发布队列自动填入对应平台，点击带下划线的篇数可查看当天记录。0 表示已登记零项，— 表示未登记，/ 表示休息。</p>
      </section>`;
  }

  function paint(nextData, force=false) {
    if (!root.isConnected) return;
    const fresh = JSON.stringify(nextData);
    if (!force && fresh === signature) return;
    data = nextData; signature = fresh;
    if (weekKey !== 'all' && !data.weeks.some(w=>w.key===weekKey)) {
      weekKey = month === today().slice(0,7) ? data.weeks.find(w=>w.end>=Number(today().slice(8)))?.key : 'all';
    }
    const focus = result.contains(document.activeElement) ? document.activeElement.id : null;
    const prevTable = result.querySelector('.wl-table-scroll');
    const left = prevTable?.scrollLeft || 0, top = prevTable?.scrollTop || 0;
    const filterForm = !force && result.querySelector('#wl-filter-form');
    const unsaved = filterForm ? new FormData(filterForm) : null;
    const detail = managing ? managerPanel(data,filters,listPage,escape,recordTools()) : detailTable();
    result.innerHTML = summaries() + '<div class="wl-detail-grid">' + detail + reports() + '</div>';
    const table = result.querySelector('.wl-table-scroll');
    if (table) { table.scrollLeft = left; table.scrollTop = top; }
    if (unsaved) for (const [key,value] of unsaved) result.querySelector('#wl-filter-form').elements[key].value=value;
    if (focus) document.getElementById(focus)?.focus({preventScroll:true});
  }

  async function refresh() {
    if (reading || writes || !root.isConnected) return;
    reading = true;
    const ticket = revision;
    try {
      const nextData = await api('workload/'+month,{signal:AbortSignal.timeout(8000)});
      if (ticket === revision && root.isConnected) { showError(''); paint(nextData); }
    } catch (error) {
      if (ticket === revision && root.isConnected) showError('工作量暂时无法读取，将自动重试。'+error.message);
    } finally { reading=false; }
  }

  async function save(path, payload, method='PUT') {
    const ticket = ++revision;
    writes++;
    try {
      const nextData = await api('workload/'+month+'/'+path,{method,data:payload});
      if (ticket === revision && root.isConnected) { showError(''); paint(nextData); }
    } finally {
      writes--;
      if (!writes && root.isConnected) void refresh();
    }
  }

  function editDialog(opener, title, subtitle, fields, submitLabel, onSave, {destructive=false,message='工作量记录已保存。'}={}) {
    const form = showDialog(title,subtitle,`<form class="modal-form" aria-labelledby="dialog-title" method="post">
      ${fields}${modalButtons(submitLabel,{destructive})}</form>`).querySelector('form');
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      const submit = form.querySelector('button[type="submit"]'), errorBox = form.querySelector('.form-error');
      if (submit.disabled) return;
      submit.disabled = true; errorBox.hidden = true;
      try {
        await onSave(form);
        if (form.isConnected) {
          form.closest('dialog').close();
          const focus = document.getElementById('wl-'+opener) || root.querySelector('#wl-record-title');
          focus?.focus({preventScroll:true});
        }
        notify(message);
      } catch (error) {
        errorBox.textContent=error.message; errorBox.hidden=false;
      } finally { submit.disabled=false; }
    });
    return form;
  }

  function editTarget() {
    const previous = data.target;
    editDialog('target','设置月度文章目标',monthTitle(month),`<div class="field"><label for="wl-target-value">目标篇数</label>
      <input id="wl-target-value" name="count" type="number" inputmode="numeric" min="1" step="1" value="${previous ?? ''}" placeholder="留空表示未设置" autofocus></div>`,
    '保存目标',form=>save('target',{previous,value:form.elements.count.value === '' ? null : form.elements.count.valueAsNumber}));
  }

  function editOther() {
    const initial = data;
    const week = data.weeks.find(w=>w.key===weekKey);
    const current = today();
    const inWeek = !week || (Number(current.slice(8))>=week.start && Number(current.slice(8))<=week.end);
    const selected = current.startsWith(month) && inWeek ? current : dateKey(month,week?.start || 1);
    const forms = initial.other.map(item=>`<div class="field"><label for="wl-other-${item.id}">${escape(item.name)}（${escape(item.unit)}）</label>
      <input id="wl-other-${item.id}" name="${item.id}" type="number" inputmode="numeric" min="0" step="1"></div>`).join('');
    const baseValue = (item,form) => item.values[Number(form.elements.day.value.slice(8))-1];
    const form = editDialog('other','登记其他工作','填写所选日期的合计数量。',`<div class="field"><label for="wl-day">工作日期</label>
      <input id="wl-day" name="day" type="date" min="${month}-01" max="${dateKey(month,initial.length)}" value="${selected}" required autofocus></div>${forms}`,
    '保存数量',async form=>{
      const changes = [];
      for (const item of initial.other) {
        const el = form.elements[item.id], previous = baseValue(item,form);
        const value = el.value === '' ? null : el.valueAsNumber;
        if (value === null && previous === '/') continue;
        if (value !== previous) changes.push({id:item.id,previous,value});
      }
      if (changes.length) await save('other/'+form.elements.day.value,{changes});
    });
    const fill = () => {
      for (const item of initial.other) {
        const el = form.elements[item.id], value=baseValue(item,form);
        el.value = typeof value === 'number' ? value : '';
        el.placeholder = value === '/' ? '/（休息）' : '未登记';
      }
    };
    form.elements.day.addEventListener('change',fill);
    fill();
  }

  function recordDialog(action, trigger) {
    const snapshot=data;
    const items=[...snapshot.articles,...snapshot.other];
    const name=id=>items.find(item=>item.id===id)?.name || '';
    const value=(day,id)=>items.find(item=>item.id===id)?.values[Number(day.slice(8))-1] ?? null;
    const adding=action==='add';
    const chosenDay=today().startsWith(month) ? today() : dateKey(month,1);
    const defaultDay=filters.from && chosenDay<filters.from ? filters.from : filters.to && chosenDay>filters.to ? filters.to : chosenDay;
    const day=trigger.dataset.day || defaultDay, channel=trigger.dataset.channel || filters.channel || items[0]?.id;
    const previous=value(day,channel);
    const origin=trigger.id.slice(3);
    if (action==='delete') {
      editDialog(origin,'删除工作量记录？',escape(day+' · '+name(channel)),`<p class="wl-dialog-note">将从工作量统计中移除本条记录（${previous==='/' ? '休息' : previous+' '+(snapshot.other.find(r=>r.id===channel)?.unit ?? '篇')}）。发布队列保留原始记录。</p>`,
        '删除记录',()=>save('records',{day,channel,previous},'DELETE'),{destructive:true,message:'已删除工作量记录。'});
      return;
    }
    const limits=adding ? ` min="${month}-01" max="${dateKey(month,data.length)}"` : ' min="1000-01-01" max="9999-12-31"';
    const fields=`<div class="field"><label for="wl-record-day">工作日期</label><input type="date" id="wl-record-day" name="day" value="${escape(day)}"${limits} required autofocus></div>
      <div class="field"><label for="wl-record-channel">工作项</label><select name="channel" id="wl-record-channel" required>${itemOptions(snapshot,channel,escape)}</select></div>
      <div class="field"><label for="wl-record-number">${adding?'本次新增数量':'记录数量'}</label><input type="text" id="wl-record-number" name="quantity" required pattern="([0-9]+|/)" title="填写非负整数，休息填 /" value="${adding?'':previous}" aria-describedby="wl-record-note"></div>
      <p class="wl-dialog-note" id="wl-record-note"></p>`;
    const form=editDialog(origin,adding?'新增工作量记录':'编辑工作量记录','',fields,adding?'新增记录':'保存修改', async form=>{
      const toDay=form.elements.day.value, toChannel=form.elements.channel.value;
      const text=form.elements.quantity.value, quantity=text==='/' ? '/' : Number(text);
      const payload=adding ? {day:toDay,channel:toChannel,previous:value(toDay,toChannel),quantity} : {day,channel,previous,toDay,toChannel,quantity};
      await save('records',payload,adding?'POST':'PATCH');
      if (!adding && toDay.slice(0,7)!==month && root.isConnected) {
        location.hash='#workload?'+new URLSearchParams({month:toDay.slice(0,7),view:'records',channel:toChannel,from:toDay,to:toDay});
      }
    });
    function note() {
      const dest=form.elements.day.value, item=form.elements.channel.value;
      const unit=snapshot.other.find(r=>r.id===item)?.unit ?? '篇';
      const current=dest.startsWith(month+'-') ? value(dest,item) : null;
      const merge=adding || dest!==day || item!==channel;
      const explanation=merge ? (typeof current==='number' ? '当天已有 '+current+' '+unit+'，保存时合并。' : '同日同项的数量会合并。') : '填写当天该工作项的合计数量。';
      form.querySelector('#wl-record-note').textContent=explanation+' 数量可填 0，休息填 /。';
    }
    form.elements.day.addEventListener('change',note);
    form.elements.channel.addEventListener('change',note);
    note();
  }

  root.addEventListener('submit',event=>{
    if (event.target.id!=='wl-filter-form') return;
    event.preventDefault();
    const form=event.target;
    const query=recordFilters(new FormData(form));
    const message=checkRecordFilters(data,query);
    if (message) { form.elements.to.setCustomValidity(message); form.elements.to.reportValidity(); return; }
    filters=query; listPage=1; rememberView(); paint(data,true);
    root.querySelector('#wl-filter-channel')?.focus({preventScroll:true});
  });
  root.addEventListener('input',event=>{
    if (event.target.form?.id==='wl-filter-form') event.target.form.elements.to.setCustomValidity('');
  });

  root.addEventListener('click',event=>{
    const turn = event.target.closest('[data-wl-page]');
    if (turn) { listPage=Number(turn.dataset.wlPage); paint(data,true); root.querySelector('#wl-record-title')?.focus({preventScroll:true}); return; }
    const trigger = event.target.closest('[data-wl]');
    const action = trigger?.dataset.wl;
    if (action==='switch') { managing=!managing; rememberView(); paint(data,true); root.querySelector('#wl-view')?.focus({preventScroll:true}); }
    if (action==='clear') { filters=recordFilters(new URLSearchParams()); listPage=1; rememberView(); paint(data,true); root.querySelector('#wl-filter-channel')?.focus(); }
    if (['add','edit','delete'].includes(action)) recordDialog(action,trigger);
    if (action==='target') editTarget();
    if (action==='other') editOther();
  });
  root.addEventListener('change',async event=>{
    const el = event.target;
    if (el.id === 'wl-month' && validMonth(el.value) && el.value !== month) location.hash=href(el.value);
    if (el.id === 'wl-week') {
      weekKey=el.value; rememberView();
      paint(data,true); result.querySelector('.wl-table-scroll').scrollLeft=0;
    }
    if (el.dataset.report) {
      const done = el.checked;
      el.disabled=true;
      try { await save('reports/'+el.dataset.report,{done}); }
      catch (error) { el.checked=!done; notify(error.message); }
      finally { el.disabled=false; }
    }
  });
  void refresh();
  return {refresh};
}
