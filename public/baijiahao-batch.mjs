import { mountBatchExecution, pendingScheduleTime } from './queue-execution.mjs';
import { mountScheduleConflicts } from './schedule-conflicts.mjs';

const clock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function loadSelection(selectionKey) {
  try {
    return JSON.parse(localStorage.getItem(selectionKey)) || {};
  } catch {
    return {};
  }
}

function articleOptions(articles,escape) {
  return '<option value="">选择稿件</option>' + articles.map(article =>
    '<option value="' + escape(article.id) + '">' + escape(article.title) + '</option>').join('');
}

function timeLabel(slot, plan) {
  if (slot.scheduledAt) return clock.format(new Date(slot.scheduledAt));
  if (slot.action==='scheduled'||slot.position>1)return pendingScheduleTime(plan,slot);
  return plan.firstAt ? plan.firstAt.replaceAll('-', '/').replace('T', ' ') : '首篇发布时';
}

export async function mountPlatformBatch(
  root,
  { platform, workspace, batchId, api, escape, refresh, go, draftHasChanges, notify, showBatchProgress }
) {
  const channel = platform.id;
  const queue = 'queue/' + channel;
  const selectionKey = `xyy.${channel}.batch-selection.v1`;
  const articlesUrl = channel + '/batch-articles';
  const saved = batchId ? {} : loadSelection(selectionKey);
  const selector = '.batch-slot select';
  let sequence = 0;
  let saving = false;
  function showError(message) {
    const box = root.querySelector('[role=alert]');
    if (box) {
      box.hidden = !message;
      box.textContent = message;
    }
  }
  try {
    const address = batchId ? channel + '/batches/' + encodeURIComponent(batchId) : channel + '/preview';
    const search = !batchId && saved.firstAt ? '?' + new URLSearchParams({ firstAt: saved.firstAt }) : '';
    const [plan,initialArticles] = await Promise.all([api(address+search),batchId ? [] : api(articlesUrl)]);
    if (!root.isConnected) return;
    const removed = new Set(plan.removedTaskIds ?? []);
    const history = workspace[channel + 'Batches'] || [];
    let drafts = initialArticles;
    const options = articleOptions(drafts,escape);
    const rows = plan.slots
      .map(slot => {
        const article = batchId
          ? escape(slot.title) + (removed.has(slot.taskId) ? ' <small class="status status-failed">任务已删除</small>' : '')
          : '<select aria-label="第 ' +
            slot.position +
            ' 篇稿件">' +
            options +
            '</select>';
        return (
          '<tr class="batch-slot"><th scope="row">' +
          slot.position +
          '</th><td>' +
          article +
          '</td><td data-method>' +
          (slot.action === 'immediate' ? '首篇提交' : '平台定时') +
          '</td><td data-time>' +
          escape(timeLabel(slot,plan)) +
          '</td>' + (batchId ? '<td data-receipt>—</td>' : '') + '</tr>'
        );
      })
      .join('');
    const summaries = history
      .map(
        item =>
          '<option value="' +
          escape(item.id) +
          '"' +
          (item.id === batchId ? ' selected' : '') +
          '>' +
          escape(clock.format(new Date(item.createdAt))) +
          ' · ' +
          escape(item.id.slice(0, 8)) +
          '</option>'
      )
      .join('');
    root.innerHTML =
      '<form class="panel batch-plan">' +
      '<div class="batch-toolbar">' +
      (batchId
        ? '<h2>排期与执行进度</h2>'
        : '<div class="field"><label for="batch-first-at">首篇开始时间（北京时间，留空则委托后开始）</label>' +
          '<input id="batch-first-at" type="datetime-local" step="60" value="' +
          escape(plan.firstAt) +
          '"></div>') +
      (history.length
        ? '<div class="field"><label for="batch-history">查看排期</label><select id="batch-history"><option value="">新建排期</option>' +
          summaries +
          '</select></div>'
        : '') +
      '</div>' + (batchId ? '<div class="batch-execution" data-execution><strong role="status"></strong><progress class="feature-progress" aria-label="已发布篇数" value="0" max="' + plan.slots.length + '"></progress><p data-run-note></p>' +
        '<div class="batch-actions"><button class="btn primary" type="button" data-delegate hidden>交给 Agent 发布</button>' +
        '<button class="btn secondary" type="button" data-cancel-run hidden>撤回委托</button>' +
        '<a class="text-link" href="#platforms" data-bind-link hidden>去绑定账号</a></div></div>'
        : '<div class="batch-selection"><p class="batch-count" role="status"></p>' +
          '<button type="button" class="btn secondary" data-fill-articles>一键补充文章</button></div>') +
      '<section class="schedule-conflicts" data-schedule-conflicts aria-label="排期冲突预览"></section>' +
      '<p class="form-error" role="alert" hidden></p><div class="table-scroll" role="region" tabindex="0" aria-label="' + escape(platform.name) + '排期明细">' +
      '<table><thead><tr><th scope="col">篇次</th><th scope="col">稿件</th><th scope="col">发布方式</th><th scope="col">计划时间（北京时间）</th>' + (batchId ? '<th scope="col">发布回执</th>' : '') + '</tr></thead>' +
      '<tbody>' +
      rows +
      '</tbody></table></div><div class="form-footer">' +
      '<a class="btn secondary" href="#drafts">稿件库</a>' +
      (batchId
        ? '<details><summary>更多</summary><a class="text-link" href="/api/' + channel + '/batches/' + encodeURIComponent(batchId) + '?download=1">导出排期 JSON</a></details>'
        : '<div class="batch-actions"><button type="submit" value="save" class="btn secondary">仅保存排期</button>' +
          '<button type="submit" value="delegate" class="btn primary">保存并交给 Agent 发布</button></div>') +
      '</div></form>';
    const count = root.querySelector('.batch-count');
    const start = root.querySelector('#batch-first-at');
    mountScheduleConflicts(root.querySelector('[data-schedule-conflicts]'), { channel, batchId, api, escape, start });
    root
      .querySelector('#batch-history')
      ?.addEventListener('change', e =>
        go(queue + (e.target.value ? '?batch=' + encodeURIComponent(e.target.value) : ''))
      );
    if (batchId) {
      root.querySelector('form').addEventListener('submit', e => e.preventDefault());
      mountBatchExecution(root, { platform, plan, api, showBatchProgress, formatTime: date => clock.format(date) });
      return;
    }
    const fields = [...root.querySelectorAll(selector)];
    const fill = root.querySelector('[data-fill-articles]');
    const submits = [...root.querySelectorAll('[type=submit]')];
    const order = () => fields.map(s => s.value || null);
    function restore(ids) {
      const available = new Set(drafts.map(d => d.id));
      fields.forEach((field,i) => {
        const id=ids[i];
        field.value=available.delete(id) ? id : '';
      });
    }
    restore(Array.isArray(saved.ids) ? saved.ids : []);
    let filling=false;
    function sync(message='') {
      const ids = order();
      const chosen = new Set(ids.filter(Boolean));
      for (const field of fields) {
        for (const option of field.options)
          option.disabled = Boolean(option.value && option.value !== field.value && chosen.has(option.value));
      }
      count.textContent =
        '已选 ' + chosen.size + ' / ' + fields.length + ' 篇 · 稿件库可选 ' + drafts.length + ' 篇' +
        (message ? ' · '+message : '');
      fill.disabled = saving || filling || chosen.size === fields.length;
      for (const b of submits) b.disabled = saving || filling || chosen.size !== fields.length || !start.validity.valid;
      try {
        localStorage.setItem(selectionKey, JSON.stringify({ ids, firstAt: start.value }));
      } catch {
        /* Manual selection remains usable. */
      }
    }
    sync();
    fill.addEventListener('click',async () => {
      if (fill.disabled) return;
      filling=true;
      sync();
      showError('');
      let message='';
      try {
        const latest=await api(articlesUrl);
        if (!root.isConnected) return;
        const ids=order();
        drafts=latest;
        const options=articleOptions(drafts,escape);
        for (const field of fields) field.innerHTML=options;
        restore(ids);
        const chosen=new Set(order().filter(Boolean));
        const available=drafts.filter(d => d.canFill && !chosen.has(d.id) && !draftHasChanges(d.id));
        let filled=0;
        for (const field of fields) {
          if (!field.value && filled<available.length) field.value=available[filled++].id;
        }
        const missing=fields.filter(field=>!field.value).length;
        message=filled ? '已补入 '+filled+' 篇' : '暂无可补充的稿件';
        if (missing) message+='，还差 '+missing+' 篇';
      } catch (error) {
        if (root.isConnected) showError(error.message);
      } finally {
        filling=false;
        if (root.isConnected) sync(message);
      }
    });
    root.addEventListener('change', async e => {
      if (!e.target.matches(selector) && e.target !== start) return;
      sync();
      if (e.target !== start) return;
      const request = ++sequence;
      try {
        const preview = await api(channel + '/preview?' + new URLSearchParams({ firstAt: start.value }));
        if (!root.isConnected || request !== sequence) return;
        root.querySelectorAll('[data-time]').forEach((td, i) => {
          td.textContent = timeLabel(preview.slots[i],preview);
        });
        showError('');
      } catch (error) {
        if (request === sequence) showError(error.message);
      }
    });
    root.querySelector('form').addEventListener('submit', async e => {
      e.preventDefault();
      if (saving || submits[0].disabled) return;
      saving = true;
      sync();
      showError('');
      const draftIds = order();
      let batch;
      try {
        if (draftIds.some(draftHasChanges)) throw new Error('所选稿件有未保存的修改，请先到稿件库保存。');
        const binding=workspace.bindings?.find(item=>item.platformId===channel && item.source==='chrome');
        const delegate=e.submitter?.value==='delegate';
        const result=await api(channel + '/batches', {
          method: 'POST',
          data: {draftIds,firstAt:start.value || null,...(delegate && {delegateAccount:binding?.accountId || binding?.accountName || ''})},
        });
        batch=result.batch;
        try {
          localStorage.removeItem(selectionKey);
        } catch {
          /* Batch is already saved in the workbench. */
        }
        if (result.delegationError) throw new Error(result.delegationError);
      } catch (error) {
        if (batch) notify('排期已保存。' + error.message);
        else showError(error.message);
      } finally {
        saving = false;
        if (batch && root.isConnected) {
          try { await refresh(); } catch (error) { notify(error.message); }
          if (root.isConnected) go(queue + '?batch=' + encodeURIComponent(batch.id));
        } else if (root.isConnected) sync();
      }
    });
  } catch (error) {
    if (root.isConnected) {
      root.setAttribute('role', 'alert');
      root.textContent = error.message;
    }
  }
}
