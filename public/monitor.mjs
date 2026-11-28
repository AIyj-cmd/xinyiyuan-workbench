import { mountQuestionHistory } from './monitor-question-history.mjs';
import { icon } from './icons.mjs';
import { mountMonitorOverview } from './monitor-weekly.mjs';
export { mountMonitorOverview };

const stateLabels = { queued:'未开始', running:'未结算', done:'已完成', failed:'未完成', cancelled:'已停止' };
const runSources = { manual:'手动', resident:'历史任务', schedule:'定时', scheduled:'定时', retry:'重试' };
const localTime = new Intl.DateTimeFormat('zh-CN', { timeZone:'Asia/Shanghai', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
const nfmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits:2 });
const num = value => Number.isFinite(value) ? nfmt.format(value) : '—';
const timestamp = value => typeof value === 'number' ? localTime.format(value) : '—';
const httpPath = (value, prefix) => typeof value === 'string' && value.startsWith(prefix) && !/[\s\\]/.test(value);

function sectionTitle(title, action = '') {
  return '<div class="monitor-section-head"><h2>' + title + '</h2>' + action + '</div>';
}

function monitorNavigation(reports) {
  return '<nav class="queue-views" aria-label="数据监测视图"><a href="#monitor" ' + (reports ? '' : 'aria-current="page"') + '>' + icon('search') + '采集档案</a>' +
    '<a href="#monitor?view=reports" ' + (reports ? 'aria-current="page"' : '') + '>' + icon('document') + '统计周报</a></nav>';
}

export function mountMonitor(host, {api, escape, showDialog, openQuestions = false, openReports = false}) {
  host.classList.add('monitor-page');
  if (openReports) {
    host.innerHTML = '<div class="view-head"><div><h1>数据监测</h1></div></div>' + monitorNavigation(true) +
      '<div class="monitor-body"><section class="panel monitor-week"></section></div>';
    return mountMonitorOverview(host.querySelector('.monitor-week'), {api,escape}, {compact:false});
  }
  host.innerHTML = '<div class="view-head"><div><h1>数据监测</h1></div><div class="actions">' +
    '<button class="btn secondary" type="button" data-op="questions" aria-haspopup="dialog" disabled>' + icon('stack') + ' 监测题库</button></div></div>' +
    monitorNavigation(false) + '<div class="monitor-body">' +
    '<section class="panel monitor-pane">' + sectionTitle('采集记录', '<label class="monitor-select"><span class="sr-only">按平台筛选采集记录</span><select data-run-filter><option value="">全部平台</option></select></label>') + '<div data-runs></div></section>' +
    '</div><p role="status" class="monitor-message" data-status>正在读取采集记录…</p>';
  const abort = new AbortController();
  const status = host.querySelector('[data-status]');
  const by = (key) => state?.platforms.find(p => p.id === key);
  let state, closed = false, seq = 0, runsPage = 0, signature = '';
  const questionDrafts = new Map();
  const opButton = (op, id, text, css = 'text-button') => '<button class="' + css + '" type="button" data-op="' + op + '" data-id="' + escape(id) + '">' + text + '</button>';
  function renderRuns() {
    const filter = host.querySelector('[data-run-filter]').value;
    const runs = state.runs.filter(row => !filter || row.platform === filter);
    const pageSize = 8;
    const pages = Math.max(1, Math.ceil(runs.length / pageSize));
    runsPage = Math.min(runsPage, pages - 1);
    const recent = runs.slice(runsPage * pageSize, (runsPage + 1) * pageSize);
    const table = host.querySelector('[data-runs]');
    if (!runs.length) { table.innerHTML = '<p class="monitor-empty">暂无' + (by(filter) ? escape(by(filter).name) : '') + '采集记录。</p>'; return; }
    const rows = recent.map(r => {
      const stats=httpPath(r.statisticsPath,'/api/monitor/runs/');
      const path=stats ? r.statisticsPath : r.reportPath;
      const report=httpPath(path,'/api/monitor/runs/') ? '<a class="text-link" href="' + escape(path) + '" target="_blank" rel="noopener">' + (stats ? '统计报告' : '采集原始报告') + '</a>' : '';
      const ops = opButton('runDetail', r.id, '详情') + report;
      return '<tr><th scope="row">' + escape(by(r.platform)?.name || r.platform) + '</th>' +
        '<td data-label="发起时间">' + timestamp(r.createdAt) + '</td>' +
        '<td data-label="来源">' + (runSources[r.source] || '—') + '</td>' +
        '<td data-label="状态"><span class="monitor-badge" data-state="' + escape(r.status) + '">' + escape(stateLabels[r.status] || r.status) + '</span></td>' +
        '<td data-label="有效样本">' + num(r.done) + ' / ' + num(r.total) + '</td><td class="monitor-run-ops">' + ops + '</td></tr>';
    }).join('');
    table.innerHTML = '<div class="monitor-table" role="region" tabindex="0" aria-label="采集记录"><table><thead><tr>' +
      ['平台','发起时间','来源','状态','有效样本','操作'].map(label => '<th scope="col">' + label + '</th>').join('') +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>' + (pages > 1 ? '<div class="monitor-pages">' +
        '<button type="button" class="btn secondary" data-op="prev" ' + (runsPage === 0 ? 'disabled' : '') + '>上一页</button>' +
        '<small>' + (runsPage + 1) + ' / ' + pages + '</small><button type="button" class="btn secondary" data-op="next" ' +
        (runsPage >= pages - 1 ? 'disabled' : '') + '>下一页</button></div>' : '');
  }

  function render(next) {
    const oldFocus = host.contains(document.activeElement) ? document.activeElement.dataset : null;
    const op = oldFocus?.op, id = oldFocus?.id;
    const selector = host.querySelector('[data-run-filter]'), filter = selector.value;
    state = next;
    selector.innerHTML = '<option value="">全部平台</option>' + state.platforms.map(p => '<option value="' + escape(p.id) + '">' + escape(p.name) + '</option>').join('');
    selector.value = filter;
    host.querySelector('[data-op="questions"]').disabled = !next.questionBank;
    renderRuns();
    if (op && id) host.querySelector('[data-op="' + CSS.escape(op) + '"][data-id="' + CSS.escape(id) + '"]')?.focus({preventScroll:true});
  }

  async function refresh() {
    const version = ++seq;
    try {
      const result = await api('monitor', { signal:abort.signal });
      if (closed || version !== seq) return;
      const key = JSON.stringify(result);
      if (key !== signature) { signature = key; render(result); }
      status.textContent = '';
      if (openQuestions && state.questionBank) {
        openQuestions = false;
        history.replaceState(history.state, '', '#monitor');
        questionEditor();
      }
    } catch (error) { if (!closed && version === seq) status.textContent = error.message; }
  }
  function questionEditor(initialScope = 'shared') {
    let bank = state.questionBank;
    const customText = new Map();
    const options = [{id:'shared', name:'通用题单'}, ...state.platforms.map(p => ({id:p.id, name:p.name}))];
    const root = showDialog('监测题库', '通用题单可供五个平台共用，也可以为单个平台设置专用问题。',
      '<form class="modal-form monitor-form monitor-question-form" aria-labelledby="dialog-title"><div class="monitor-form-body">' +
      '<div class="monitor-question-settings"><div class="field"><label for="monitor-question-scope">选择题单</label>' +
      '<select name="scope" id="monitor-question-scope" autofocus>' + options.map(({id,name}) => '<option value="' + escape(id) + '">' + escape(name) + '</option>').join('') +
      '</select></div><label class="monitor-question-follow" hidden><input type="checkbox" name="follow"> 跟随通用题单</label></div>' +
      '<div class="field"><div class="monitor-section-head"><label for="monitor-question-lines">监测问题</label><span class="monitor-counter" data-question-count></span></div>' +
      '<textarea name="questions" id="monitor-question-lines" rows="9" aria-describedby="monitor-question-help monitor-question-error"></textarea>' +
      '<p id="monitor-question-help" class="monitor-meta"></p></div>' +
      '<details class="monitor-question-section" data-question-rewrites hidden><summary>登记改写关系</summary><div data-rewrite-options>' +
      '<label for="monitor-rewrite-target">新问题<select id="monitor-rewrite-target"></select></label>' +
      '<label for="monitor-rewrite-source">对应原题<select id="monitor-rewrite-source"></select></label><ul></ul></div></details>' +
      '<details class="monitor-question-section" data-question-history><summary>题单版本历史</summary>' +
      '<div data-version-rows></div><span class="monitor-meta" role="status"></span><button type="button" class="text-button" hidden>查看更早版本</button></details>' +
      '<details class="monitor-question-section monitor-question-conflict" hidden><summary>查看其他页面保存的题单</summary><ol></ol>' +
      '<button type="button" class="text-button" data-use-latest>使用已保存的题单</button></details></div>' +
      '<p class="monitor-form-error" id="monitor-question-error" role="alert"></p><div class="form-footer">' +
      '<span class="monitor-meta" role="status" data-question-status></span><button type="submit" class="btn primary">保存题单</button></div></form>', 'modal-wide');
    const form = root.querySelector('form');
    const {scope, follow, questions} = form.elements;
    const followLabel = follow.closest('label');
    const help = form.querySelector('#monitor-question-help');
    const error = form.querySelector('[role="alert"]');
    const conflict = form.querySelector('.monitor-question-conflict');
    const result = form.querySelector('[data-question-status]');
    const save = form.querySelector('[type="submit"]');
    const selectHistory = mountQuestionHistory(form.querySelector('[data-question-history]'),{api,escape});
    const relations = form.querySelector('[data-question-rewrites]');
    const rewriteTarget = relations.querySelector('#monitor-rewrite-target');
    const rewriteSource = relations.querySelector('#monitor-rewrite-source');
    function showRewriteChoices() {
      const draft=questionDrafts.get(scope.value);
      const choices=draft?.rewrites??new Map();
      rewriteSource.value=choices.get(rewriteTarget.value)??'';
      const selected=new Set(choices.values());
      for(const option of rewriteSource.options)option.disabled=!!option.value && selected.has(option.value) && !option.selected;
      relations.querySelector('ul').innerHTML=Array.from(choices,([to,from])=>'<li>'+escape(from)+' → '+escape(to)+'</li>').join('');
    }
    rewriteTarget.onchange=showRewriteChoices;
    rewriteSource.onchange=()=>{
      const draft=questionDrafts.get(scope.value);
      if(!draft)return;
      draft.rewrites??=new Map();
      if(rewriteSource.value)draft.rewrites.set(rewriteTarget.value,rewriteSource.value);
      else draft.rewrites.delete(rewriteTarget.value);
      showRewriteChoices();
    };
    const splitQuestions = text => [...new Set(text.split(/\r?\n/).map(line => line.trim()).filter(Boolean))];
    function savedDraft(id) {
      const previous = id === 'shared' ? bank.shared : bank.overrides[id] ?? null;
      return {text:(previous ?? bank.shared).join('\n'), follows:previous === null, previous,previousEffective:previous??bank.shared};
    }
    function updateCount() {
      form.querySelector('[data-question-count]').textContent = num(splitQuestions(questions.value).length) + ' 个问题';
    }
    function remember() {
      const id = scope.value, saved = savedDraft(id);
      const base = questionDrafts.get(id) || saved;
      const draft = {...base, text:follow.checked ? base.text : questions.value, follows:follow.checked};
      if (draft.follows === saved.follows && (draft.follows || draft.text === saved.text)) questionDrafts.delete(id);
      else questionDrafts.set(id, draft);
      for (const [i, item] of options.entries()) scope.options[i].textContent = item.name + (questionDrafts.has(item.id) ? ' · 未保存' : '');
      result.textContent = questionDrafts.has(id) ? '当前题单有未保存的修改' : '';
      error.textContent = '';
      questions.removeAttribute('aria-invalid');
      conflict.hidden = !questionDrafts.get(id)?.conflict;
      const old=base.previousEffective, next=splitQuestions(questions.value);
      const added=next.filter(q=>!old.includes(q)), removed=old.filter(q=>!next.includes(q));
      relations.hidden=follow.checked||!added.length||!removed.length||next.length>100;
      if(!relations.hidden){
        const selected=rewriteTarget.value;
        const optionsFor=items=>items.map(q=>'<option value="'+escape(q)+'">'+escape(q)+'</option>').join('');
        rewriteTarget.innerHTML=optionsFor(added);
        if(added.includes(selected))rewriteTarget.value=selected;
        rewriteSource.innerHTML='<option value="">作为新增题</option>'+optionsFor(removed);
        if(draft.rewrites)for(const [to,from] of draft.rewrites)if(!added.includes(to)||!removed.includes(from))draft.rewrites.delete(to);
        showRewriteChoices();
      }
      updateCount();
    }
    function showScope() {
      const id = scope.value;
      const draft = questionDrafts.get(id) || savedDraft(id);
      selectHistory(id);
      followLabel.hidden = id === 'shared';
      follow.checked = draft.follows;
      questions.readOnly = draft.follows;
      questions.value = draft.follows ? bank.shared.join('\n') : draft.text;
      if (id === 'shared') {
        const followers = state.platforms.filter(p => !Object.hasOwn(bank.overrides, p.id)).map(p => p.name);
        help.textContent = '每行一个问题。' + (followers.length ? followers.join('、') + '共用这份题单。' : '目前各平台均已启用专用题单。');
      } else {
        help.textContent = draft.follows ? '当前使用通用题单。取消勾选即可单独编辑。' : '每行一个问题，可直接粘贴多行。保存为' + by(id).name + '专用题单。';
      }
      remember();
      if (!conflict.hidden) {
        const latestQuestions = questionDrafts.get(id).conflict;
        conflict.querySelector('ol').replaceChildren(...latestQuestions.map(value => {
          const li = document.createElement('li');
          li.textContent = value;
          return li;
        }));
      }
    }
    scope.value = initialScope;
    scope.onchange = showScope;
    follow.onchange = () => {
      const id = scope.value;
      if (follow.checked) customText.set(id, questions.value);
      questionDrafts.set(id, {...(questionDrafts.get(id) || savedDraft(id)), text:customText.get(id) ?? questions.value, follows:follow.checked});
      showScope();
    };
    conflict.querySelector('button').onclick = () => {
      questionDrafts.delete(scope.value);
      customText.delete(scope.value);
      showScope();
      result.textContent = '已使用最新保存的题单';
      questions.focus();
    };
    questions.oninput = remember;
    form.onsubmit = async event => {
      event.preventDefault();
      event.stopPropagation();
      if (save.disabled) return;
      const id = scope.value, items = splitQuestions(questions.value);
      if (!follow.checked && (!items.length || items.length > 100 || items.some(q => q.length > 1000))) {
        error.textContent = '请填写 1–100 个问题，每个问题最多 1000 字。';
        questions.setAttribute('aria-invalid', 'true');
        questions.focus();
        return;
      }
      if (!questionDrafts.has(id)) { result.textContent = '当前题单已保存'; return; }
      save.disabled = scope.disabled = follow.disabled = questions.disabled = true;
      error.textContent = '';
      try {
        const rewrites=relations.hidden?[]:Array.from(questionDrafts.get(id).rewrites??[],([to,from])=>({from,to}));
        bank = await api('monitor/questions', {method:'PUT', data:{scope:id, questions:follow.checked ? null : items, previous:questionDrafts.get(id).previous,previousEffective:questionDrafts.get(id).previousEffective,rewrites}});
        questionDrafts.delete(id);
        customText.delete(id);
        if (form.isConnected) {
          showScope();
          result.textContent = (id === 'shared' ? '通用题单' : by(id).name + '题单') + '已保存';
        }
        if (!closed) await refresh();
      } catch (err) {
        if (err.status === 409 && form.isConnected) {
          try {
            bank = await api('monitor/questions');
            const latest = savedDraft(id);
            questionDrafts.set(id, {...questionDrafts.get(id), previous:latest.previous,previousEffective:latest.previousEffective, conflict:latest.previous ?? bank.shared});
            showScope();
            error.textContent = conflict.hidden ? '当前内容与最新题单一致。' : '此题单已在其他页面更新。你的输入已保留，可对照最新题单再保存。';
          } catch (readError) { error.textContent = '此题单已在其他页面更新。' + readError.message; }
        } else if (form.isConnected) error.textContent = err.message;
      }
      finally { save.disabled = scope.disabled = follow.disabled = questions.disabled = false; }
    };
    showScope();
  }

  function runDetail(row) {
    const details = [
      ['状态', stateLabels[row.status] || row.status], ['发起时间', timestamp(row.createdAt)], ['已采集', num(row.done) + ' / ' + num(row.total)],
      ['最后记录的步骤', row.phase], ['开始时间', row.startedAt ? timestamp(row.startedAt) : ''], ['结束时间', row.finishedAt ? timestamp(row.finishedAt) : ''],
      ['未完成原因', row.error]
    ];
    const reports=[[row.statisticsPath,'统计报告','primary'],[row.reportPath,'采集原始报告','secondary']]
      .filter(([path])=>httpPath(path,'/api/monitor/runs/'))
      .map(([path,label,variant])=>'<a class="btn '+variant+'" target="_blank" rel="noopener" href="'+escape(path)+'">'+label+'</a>');
    showDialog(escape(by(row.platform)?.name || row.platform) + ' · 采集详情', '',
      '<dl class="monitor-details">' + details.filter(([,v]) => v).map(([k,v]) => '<div><dt>' + k + '</dt><dd>' + escape(v) + '</dd></div>').join('') +
      '</dl>' + (reports.length ? '<div class="modal-actions">'+reports.join('')+'</div>' : ''));
  }

  host.addEventListener('click', event => {
    const b = event.target.closest('[data-op]');
    if (!b || !state || b.disabled) return;
    const id = b.dataset.id, op = b.dataset.op;
    const row = state.runs.find(r => r.id === id);
    if (op === 'questions') return questionEditor();
    if (op === 'runDetail' && row) return runDetail(row);
    if (op === 'next' || op === 'prev') { runsPage += op === 'next' ? 1 : -1; renderRuns(); return; }
  }, {signal:abort.signal});
  host.querySelector('[data-run-filter]').onchange = () => {runsPage = 0; if (state) renderRuns();};
  void refresh();
  return { refresh, dispose() { closed = true; seq++; abort.abort(); } };
}
