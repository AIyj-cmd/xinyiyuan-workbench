import { mountQuestionHistory } from './monitor-question-history.mjs';
import { icon } from './icons.mjs';
import { mountMonitorOverview } from './monitor-weekly.mjs';
export { mountMonitorOverview };

const platformNames = { doubao:'豆包', yuanbao:'元宝', wenxin:'文心', deepseek:'DeepSeek', qianwen:'千问' };
const stateLabels = { queued:'等待采集', running:'采集中', done:'已完成', failed:'未完成', cancelled:'已停止' };
const runSources = { manual:'手动', resident:'主 Agent', schedule:'定时', scheduled:'定时', retry:'重试' };
const platformCollection = {
  doubao: '每个样本使用独立的豆包网页会话。回答稳定后检查正文，过滤界面提示、重复的问题和不足 500 字的答案。',
  yuanbao: '在元宝网页开启联网搜索。回答停止变化、发送键恢复为「发送」后再取正文，避免把思考中的片段算进样本。',
  wenxin: '通过文心网页提交问题，检查是否已进入搜索会话或出现「共参考」，再采集完整答案和可见的参考链接。',
  deepseek: '保存 DeepSeek 网页的完整答复，并从可见的来源面板提取链接。未取得链接的样本会注明来源数量未知。',
  qianwen: '在千问网页尝试开启联网搜索，等回答稳定后采集正文。Skill 默认等待正文连续 6 秒没有变化。'
};
const weekDays = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const localDay = new Intl.DateTimeFormat('sv-SE', { timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit' });
const localTime = new Intl.DateTimeFormat('zh-CN', { timeZone:'Asia/Shanghai', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
const nfmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits:2 });
const num = value => Number.isFinite(value) ? nfmt.format(value) : '—';
const timestamp = value => typeof value === 'number' ? localTime.format(value) : '—';
const sampleCount = rule => (rule?.questions?.length || 0) * (rule?.repeat || 0);
const httpPath = (value, prefix) => typeof value === 'string' && value.startsWith(prefix) && !/[\s\\]/.test(value);
const platformKey = key => Object.hasOwn(platformNames, key) ? key : 'other';

function sectionTitle(title, action = '') {
  return '<div class="monitor-section-head"><h2>' + title + '</h2>' + action + '</div>';
}

function monitorNavigation(reports) {
  return '<nav class="queue-views" aria-label="数据监测视图"><a href="#monitor" ' + (reports ? '' : 'aria-current="page"') + '>' + icon('search') + '采集管理</a>' +
    '<a href="#monitor?view=reports" ' + (reports ? 'aria-current="page"' : '') + '>' + icon('document') + '统计周报</a></nav>';
}

export function mountMonitor(host, {api, escape, showDialog, notify, openQuestions = false, openReports = false}) {
  host.classList.add('monitor-page');
  if (openReports) {
    host.innerHTML = '<div class="view-head"><div><h1>数据监测</h1></div></div>' + monitorNavigation(true) +
      '<div class="monitor-body"><section class="panel monitor-week"></section></div>';
    return mountMonitorOverview(host.querySelector('.monitor-week'), {api,escape}, {compact:false});
  }
  host.innerHTML = '<div class="view-head"><div><h1>数据监测</h1></div><div class="actions"><a class="text-link monitor-api" href="#platforms?settings=api">OpenAI 设置</a>' +
    '<button class="btn secondary" type="button" data-op="questions" aria-haspopup="dialog" disabled>' + icon('stack') + ' 监测题库</button>' +
    '<button class="btn secondary" type="button" data-op="schedule" disabled>' + icon('calendar') + ' 新增定时任务</button>' +
    '<button class="btn primary" type="button" data-op="collect" disabled>' + icon('search') + ' 立即采集</button></div></div>' +
    monitorNavigation(false) + '<div class="monitor-body">' +
    '<section class="panel monitor-pane">' + sectionTitle('采集 Agent', '<span class="monitor-counter" data-agent-count></span>') + '<div data-agents class="monitor-agents"></div></section>' +
    '<section class="panel monitor-pane">' + sectionTitle('定时采集', '<span class="monitor-counter">北京时间</span>') + '<div data-schedules></div></section>' +
    '<section class="panel monitor-pane">' + sectionTitle('采集记录', '<label class="monitor-select"><span class="sr-only">按平台筛选采集记录</span><select data-run-filter><option value="">全部平台</option></select></label>') + '<div data-runs></div></section>' +
    '</div><p role="status" class="monitor-message" data-status>正在读取监测设置…</p>';
  const abort = new AbortController();
  const status = host.querySelector('[data-status]');
  const by = (key) => state?.platforms.find(p => p.id === key);
  let state, closed = false, seq = 0, runsPage = 0, signature = '', loadTimer;
  const questionDrafts = new Map();
  const opButton = (op, id, text, css = 'text-button') => '<button class="' + css + '" type="button" data-op="' + op + '" data-id="' + escape(id) + '">' + text + '</button>';
  const listNames = ids => ids.map(id => by(id)?.name || id).join('、');
  const startCount = entries => entries.filter(p => p.ready).length;

  function renderAgents() {
    host.querySelector('[data-agent-count]').textContent = state.platforms.length + ' 个平台';
    host.querySelector('[data-agents]').innerHTML = state.platforms.map(p => {
      const rule = p.rule;
      const current = state.runs.find(row => row.platform === p.id && row.status === 'running') ||
        state.runs.find(row => row.platform === p.id && row.status === 'queued');
      const recent = state.runs.find(row => row.platform === p.id);
      const planned = state.schedules.some(s => s.enabled && s.platforms.includes(p.id));
      const tone = current?.status || (!p.ready || recent?.status === 'failed' ? 'failed' : planned ? 'queued' : 'idle');
      const badge = current ? stateLabels[current.status] : !p.ready ? 'Skill 未就绪' : tone === 'failed' ? '需处理' : planned ? '等候定时' : '待命';
      return '<article class="monitor-agent" data-platform="' + platformKey(p.id) + '"><div class="monitor-agent-head">' +
        '<h3><i class="monitor-platform-dot"></i>' + escape(p.name) + '</h3><span class="monitor-badge" data-state="' + tone + '">' + badge + '</span></div>' +
        '<p class="monitor-agent-target">' + escape(rule.target || '未设置监测对象') + '</p>' +
        '<p class="monitor-meta">' + num(rule.questions.length) + ' 个问题 · 每题 ' + num(rule.repeat) + ' 次</p>' +
        '<div class="monitor-agent-actions">' + opButton('rule', p.id, '调整规则') + opButton('skill', p.id, '查看 Skill') + '</div></article>';
    }).join('');
  }

  function renderSchedules() {
    const rows = state.schedules.map(s => {
      const cadence = s.frequency === 'weekly' ? '每' + (weekDays[s.weekday] || '周') : s.frequency === 'once' ? s.date : '每天';
      const ended = s.frequency === 'once' && !s.enabled && !s.nextAt && (Date.parse(s.date + 'T' + s.time + ':00+08:00') <= Date.now());
      return '<div class="monitor-schedule"><div><strong>' + escape(s.name) + '</strong><p>' + escape(cadence + ' ' + s.time) + ' · ' + escape(listNames(s.platforms)) + '</p></div>' +
        '<div class="monitor-schedule-next">' + (s.enabled && s.nextAt ? '下次 ' + timestamp(s.nextAt) : s.enabled ? '已启用' : ended ? '已结束' : '已暂停') + '</div>' +
        '<div class="actions">' + opButton('editSchedule', s.id, '编辑') + (ended ? '' : opButton('toggleSchedule', s.id, s.enabled ? '暂停' : '启用')) + opButton('deleteSchedule', s.id, '删除', 'text-button monitor-delete') + '</div></div>';
    });
    host.querySelector('[data-schedules]').innerHTML = rows.join('') || '<p class="monitor-empty">暂无定时采集任务。</p>';
  }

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
      const report=httpPath(path,'/api/monitor/runs/') ? '<a class="text-link" href="' + escape(path) + '" target="_blank" rel="noopener">' + (stats ? '统计报告' : 'Skill 原始报告') + '</a>' : '';
      const ops = [opButton('runDetail', r.id, '详情'), report, r.status === 'failed' ? opButton('retry', r.id, '重试') : ''].filter(Boolean).join('');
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
    for (const key of ['collect','schedule']) host.querySelector('[data-op="' + key + '"]').disabled = !startCount(next.platforms);
    host.querySelector('[data-op="questions"]').disabled = !next.questionBank;
    renderAgents(); renderSchedules(); renderRuns();
    if (op && id) host.querySelector('[data-op="' + CSS.escape(op) + '"][data-id="' + CSS.escape(id) + '"]')?.focus({preventScroll:true});
  }

  async function refresh() {
    const version = ++seq;
    try {
      const result = await api('monitor', { signal:abort.signal });
      if (closed || version !== seq) return;
      const key = JSON.stringify([result.platforms, result.schedules, result.runs, result.questionBank]);
      if (key !== signature) { signature = key; render(result); }
      status.textContent = '';
      if (openQuestions && state.questionBank) {
        openQuestions = false;
        history.replaceState(history.state, '', '#monitor');
        questionEditor();
      }
    } catch (error) { if (!closed && version === seq) status.textContent = error.message; }
  }
  function poll() {
    clearTimeout(loadTimer);
    if (!document.hidden && !closed) {
      void refresh();
      loadTimer = setTimeout(poll, 5000);
    }
  }
  function dialogForm(title, body, submitLabel, submit, destructive = false) {
    const root = showDialog(title, '', '<form class="modal-form monitor-form"><div class="monitor-form-body">' + body + '</div>' +
      '<p class="monitor-form-error" role="alert"></p><div class="form-footer"><button type="button" class="btn secondary" data-action="close">取消</button>' +
      '<button type="submit" class="btn ' + (destructive ? 'danger-fill' : 'primary') + '">' + submitLabel + '</button></div></form>', 'modal-wide');
    const form = root.querySelector('form');
    form.onsubmit = async event => {
      event.preventDefault(); event.stopPropagation();
      const button = form.querySelector('[type="submit"]');
      const error = form.querySelector('[role="alert"]');
      if (button.disabled) return;
      button.disabled = true; error.textContent = '';
      try {
        await submit(form);
        if (form.isConnected) form.closest('dialog').close();
        if (!closed) await refresh();
      } catch (err) { if (form.isConnected) error.textContent = err.message; }
      finally { button.disabled = false; }
    };
    return form;
  }
  function platformChecks(ids) {
    return '<fieldset class="monitor-platforms"><legend>采集平台</legend>' + state.platforms.map(p =>
      '<label><input type="checkbox" name="platforms" value="' + escape(p.id) + '" ' + (ids.includes(p.id) ? 'checked ' : '') + (!p.ready ? 'disabled' : '') +
      '><span>' + escape(p.name) + '</span><small>' + (p.ready ? num(sampleCount(p.rule)) + ' 个样本' : 'Skill 未就绪') + '</small></label>').join('') + '</fieldset>';
  }
  function selectedPlatforms(form) {
    const values = new FormData(form).getAll('platforms');
    if (!values.length) throw new Error('请至少选择一个采集平台。');
    return values;
  }
  function collect() {
    const ready = state.platforms.filter(p => p.ready);
    const form = dialogForm('立即采集', platformChecks(ready.map(p => p.id)) + '<p class="monitor-estimate" data-estimate></p>', '开始采集', async el => {
      await api('monitor/runs', {method:'POST', data:{platforms:selectedPlatforms(el)}});
      runsPage = 0; notify('采集任务已加入队列');
    });
    function updateEstimate() {
      const ids = new FormData(form).getAll('platforms');
      const total = ids.reduce((sum, id) => sum + sampleCount(by(id).rule), 0);
      form.querySelector('[data-estimate]').textContent = '已选择 ' + ids.length + ' 个平台，共计划采集 ' + num(total) + ' 个样本。';
    }
    form.onchange = updateEstimate; updateEstimate();
  }
  function schedule(existing = null) {
    const today = localDay.format(Date.now());
    const schedule = existing || {name:'GEO 定时采集', frequency:'weekly', weekday:1, time:'09:00', date:today, enabled:true,
      platforms:state.platforms.filter(p => p.ready).map(p => p.id)};
    const options = Object.entries({weekly:'每周',daily:'每天',once:'仅一次'}).map(([v,n]) => '<option value="' + v + '">' + n + '</option>').join('');
    const form = dialogForm(existing ? '编辑定时采集' : '新增定时采集',
      '<label class="field">任务名称<input name="name" required maxlength="120" autofocus value="' + escape(schedule.name) + '"></label>' + platformChecks(schedule.platforms) +
      '<div class="monitor-form-grid"><label class="field">执行频率<select name="frequency">' + options + '</select></label>' +
      '<label class="field" data-weekday>星期<select name="weekday">' + weekDays.slice(1).map((d,i) => '<option value="' + (i+1) + '">' + d + '</option>').join('') + '</select></label>' +
      '<label class="field" data-date>日期<input type="date" name="date" value="' + escape(schedule.date || today) + '"></label>' +
      '<label class="field">时间（北京时间）<input type="time" name="time" required value="' + escape(schedule.time) + '"></label></div>',
      '保存定时任务', async el => {
        const fields = el.elements;
        const freq = fields.frequency.value;
        const values = {name:fields.namedItem('name').value.trim(), platforms:selectedPlatforms(el), frequency:freq, time:fields.time.value,
          weekday:Number(fields.weekday.value), date:fields.date.value || today, enabled:schedule.enabled};
        const path = 'monitor/schedules' + (existing ? '/' + encodeURIComponent(existing.id) : '');
        await api(path, {method:existing ? 'PATCH' : 'POST', data:values}); notify('定时采集已保存');
      });
    form.elements.frequency.value = schedule.frequency;
    form.elements.weekday.value = String(schedule.weekday || 1);
    function frequencyChanged() {
      const freq = form.elements.frequency.value;
      form.querySelector('[data-weekday]').hidden = freq !== 'weekly';
      form.querySelector('[data-date]').hidden = freq !== 'once';
      form.elements.date.required = freq === 'once';
    }
    form.elements.frequency.onchange = frequencyChanged; frequencyChanged();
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
      '<details class="monitor-skill-expand" data-question-rewrites hidden><summary>登记改写关系</summary><div data-rewrite-options>' +
      '<label for="monitor-rewrite-target">新问题<select id="monitor-rewrite-target"></select></label>' +
      '<label for="monitor-rewrite-source">对应原题<select id="monitor-rewrite-source"></select></label><ul></ul></div></details>' +
      '<details class="monitor-skill-expand" data-question-history><summary>题单版本历史</summary><label for="monitor-history-scope">查看历史范围<select id="monitor-history-scope"></select></label>' +
      '<div data-version-rows></div><span class="monitor-meta" role="status"></span><button type="button" class="text-button" hidden>查看更早版本</button></details>' +
      '<details class="monitor-skill-expand monitor-question-conflict" hidden><summary>查看其他页面保存的题单</summary><ol></ol>' +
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
    const selectHistory = mountQuestionHistory(form.querySelector('[data-question-history]'),{api,escape,schedules:state.schedules});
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
        help.textContent = draft.follows ? '当前使用通用题单。取消勾选即可单独编辑。' : '每行一个问题，可直接粘贴多行。保存后用于' + by(id).name + '的后续采集。';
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

  function showSkill(platform) {
    const r = platform.rule;
    const kind = {company:'企业', person:'人物', product:'产品'}[r.entityType];
    const summary = [
      ['监测对象', r.target + (kind ? '（' + kind + '）' : '')],
      ['识别别名', r.aliases.length ? r.aliases.join('、') : '未设置'],
      ['样本间隔', r.minMinutes === r.maxMinutes ? num(r.minMinutes) + ' 分钟' : num(r.minMinutes) + '–' + num(r.maxMinutes) + ' 分钟'],
      ['浏览器配置', r.profile || '当前 Chrome 配置']
    ];
    const steps = [
      ['提问采样', 'OpenAI 调用本地 Skill，通过 Chrome 在' + platform.name + '网页逐题提问，每题采集 ' + num(r.repeat) + ' 次。'],
      ['读取回答', platformCollection[platform.id]],
      ['统计与报告', '全部样本通过检查后，按回答正文统计监测对象及别名的提及情况，生成可从采集记录打开的 HTML 报告。']
    ];
    const body = '<div class="skill-reader"><div class="skill-page monitor-skill" tabindex="0">' +
      '<div class="monitor-section-head"><h3>当前规则</h3><button type="button" class="btn secondary" data-edit-rule>调整规则</button></div>' +
      '<p class="monitor-skill-samples"><strong>' + num(sampleCount(r)) + ' 个样本</strong><span>' + num(r.questions.length) + ' 个问题 × 每题 ' + num(r.repeat) + ' 次</span></p>' +
      '<dl class="monitor-skill-values">' + summary.map(([label,value]) => '<div><dt>' + label + '</dt><dd>' + escape(value) + '</dd></div>').join('') + '</dl>' +
      '<details class="monitor-skill-expand"><summary>监测问题（' + num(r.questions.length) + ' 个）</summary><ol>' +
      r.questions.map(q => '<li>' + escape(q) + '</li>').join('') + '</ol><button type="button" class="text-button" data-edit-questions>打开监测题库</button></details>' +
      '<h3 class="monitor-steps-heading">采集步骤</h3><ol class="monitor-skill-steps">' +
      steps.map(([label,text]) => '<li><strong>' + label + '</strong><p>' + escape(text) + '</p></li>').join('') + '</ol>' +
      '<details class="monitor-skill-expand" data-skill-source><summary>本地 Skill 原文</summary><pre class="skill-source"></pre></details></div></div>';
    const root = showDialog(escape(platform.name) + ' · 采集 Skill', escape(platform.skill), body, 'skill-dialog');
    root.querySelector('[data-edit-rule]').onclick = () => ruleEditor(by(platform.id) || platform);
    root.querySelector('[data-edit-questions]').onclick = () => questionEditor(platform.id);
    const source = root.querySelector('[data-skill-source]');
    let reading = false, loaded = false;
    source.ontoggle = async () => {
      if (!source.open || reading || loaded) return;
      const output = source.querySelector('pre');
      output.textContent = '正在读取本地 SKILL.md…';
      reading = true;
      try {
        const doc = await api('monitor/skills/' + encodeURIComponent(platform.id), {signal:abort.signal});
        if (source.isConnected) { output.textContent = doc.content; loaded = true; }
      } catch (err) { if (source.isConnected) output.textContent = err.message; }
      finally { reading = false; }
    };
  }
  function ruleEditor(p) {
    const r = p.rule;
    const lines = text => text.split(/\r?\n/).map(q => q.trim()).filter(Boolean);
    const fieldNumber = (name, label, value, min, max, step = '1') => '<label class="field">' + label + '<input type="number" name="' + name +
      '" min="' + min + '" max="' + max + '" step="' + step + '" required value="' + escape(String(value)) + '"></label>';
    const form = dialogForm(escape(p.name) + ' · 采集规则',
      '<div class="monitor-form-grid"><label class="field">监测对象<input name="target" required value="' + escape(r.target) + '"></label>' +
      '<label class="field">对象类型<select name="entityType"><option value="company">企业</option><option value="product">产品</option><option value="person">人物</option></select></label></div>' +
      '<label class="field">别名（每行一个）<textarea rows="2" name="aliases">' + escape(r.aliases.join('\n')) + '</textarea></label>' +
      '<div class="monitor-form-grid">' + fieldNumber('repeat','每题采集次数',r.repeat,1,50) + '<label class="field">Chrome 配置名称<input name="profile" maxlength="100" placeholder="留空使用当前配置" value="' + escape(r.profile) + '"></label></div>' +
      '<fieldset class="monitor-interval"><legend>样本间隔（分钟）</legend><div class="monitor-form-grid">' +
      fieldNumber('minMinutes','最短间隔',r.minMinutes,0,1440,'any') + fieldNumber('maxMinutes','最长间隔',r.maxMinutes,0,1440,'any') + '</div></fieldset>' +
      '<p class="monitor-estimate" data-estimate></p>', '保存规则', async el => {
        const e = el.elements;
        const values = { target:e.target.value.trim(), entityType:e.entityType.value, profile:e.profile.value.trim(), aliases:lines(e.aliases.value),
          repeat:e.repeat.valueAsNumber, minMinutes:e.minMinutes.valueAsNumber, maxMinutes:e.maxMinutes.valueAsNumber };
        if (values.maxMinutes < values.minMinutes) throw new Error('最长间隔应大于或等于最短间隔。');
        await api('monitor/rules/' + encodeURIComponent(p.id), {method:'PUT', data:values}); notify(p.name + '采集规则已保存');
      });
    form.elements.entityType.value = r.entityType;
    function updateEstimate() {
      const count = by(p.id).rule.questions.length, repeat = Number(form.elements.repeat.value) || 0;
      form.querySelector('[data-estimate]').textContent = '题库共 ' + num(count) + ' 个问题，每次任务预计采集 ' + num(count * repeat) + ' 个样本。';
    }
    form.oninput = updateEstimate; updateEstimate();
  }
  function runDetail(row) {
    const details = [
      ['状态', stateLabels[row.status] || row.status], ['发起时间', timestamp(row.createdAt)], ['已采集', num(row.done) + ' / ' + num(row.total)],
      ['当前步骤', row.phase], ['开始时间', row.startedAt ? timestamp(row.startedAt) : ''], ['结束时间', row.finishedAt ? timestamp(row.finishedAt) : ''],
      ['未完成原因', row.error]
    ];
    const reports=[[row.statisticsPath,'统计报告','primary'],[row.reportPath,'Skill 原始报告','secondary']]
      .filter(([path])=>httpPath(path,'/api/monitor/runs/'))
      .map(([path,label,variant])=>'<a class="btn '+variant+'" target="_blank" rel="noopener" href="'+escape(path)+'">'+label+'</a>');
    showDialog(escape(by(row.platform)?.name || row.platform) + ' · 采集详情', '',
      '<dl class="monitor-details">' + details.filter(([,v]) => v).map(([k,v]) => '<div><dt>' + k + '</dt><dd>' + escape(v) + '</dd></div>').join('') +
      '</dl>' + (reports.length ? '<div class="modal-actions">'+reports.join('')+'</div>' : ''));
  }

  host.addEventListener('click', async event => {
    const b = event.target.closest('[data-op]');
    if (!b || !state || b.disabled) return;
    const id = b.dataset.id, op = b.dataset.op;
    const row = state.runs.find(r => r.id === id), task = state.schedules.find(s => s.id === id);
    if (op === 'questions') return questionEditor();
    if (op === 'collect') return collect();
    if (op === 'schedule') return schedule();
    if (op === 'rule' && by(id)) return ruleEditor(by(id));
    if (op === 'skill' && by(id)) return showSkill(by(id));
    if (op === 'runDetail' && row) return runDetail(row);
    if (op === 'editSchedule' && task) return schedule(task);
    if (op === 'deleteSchedule' && task) return dialogForm('删除定时采集？', '<p>删除后将停止「' + escape(task.name) + '」的后续采集。</p>', '删除任务', async () => {
      await api('monitor/schedules/' + encodeURIComponent(id), {method:'DELETE'}); notify('定时采集已删除');
    }, true);
    if (op === 'next' || op === 'prev') { runsPage += op === 'next' ? 1 : -1; renderRuns(); return; }
    if (op !== 'retry' && op !== 'toggleSchedule') return;
    b.disabled = true;
    try {
      if (op === 'retry' && row) {
        await api('monitor/runs/' + encodeURIComponent(id) + '/retry', {method:'POST', data:{}}); notify('重试任务已加入队列');
      } else if (op === 'toggleSchedule' && task) {
        await api('monitor/schedules/' + encodeURIComponent(id), {method:'PATCH', data:{enabled:!task.enabled}}); notify(task.enabled ? '定时采集已暂停' : '定时采集已启用');
      }
      if (!closed) await refresh();
    } catch (err) { if (!closed) notify(err.message); }
    finally { b.disabled = false; }
  }, {signal:abort.signal});
  host.querySelector('[data-run-filter]').onchange = () => {runsPage = 0; if (state) renderRuns();};
  document.addEventListener('visibilitychange', poll, {signal:abort.signal});
  poll();
  return { refresh, dispose() { closed = true; seq++; clearTimeout(loadTimer); abort.abort(); } };
}
