import { renderMarkdown } from './markdown.mjs';

const deletionTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false,
});

export function showDraftTrash({api,escape,showDialog,rememberDraft,refreshDraftList,notify}) {
  const panel = showDialog('稿件回收站','可按标题查找手动删除的稿件，预览原文或恢复到稿件库。',`
    <section class="modal-info draft-trash">
      <label>搜索标题<input type="search" data-search placeholder="输入稿件标题"></label>
      <p role="status"></p><div data-items></div>
      <div class="actions" data-pages></div><div data-preview></div>
    </section>`, 'modal-wide').querySelector('.draft-trash');
  const search = panel.querySelector('[data-search]');
  const status = panel.querySelector('[role=status]');
  const items = panel.querySelector('[data-items]');
  const pages = panel.querySelector('[data-pages]');
  const preview = panel.querySelector('[data-preview]');
  let listVersion = 0;
  let previewVersion = 0;
  let page = 1;
  let timer;
  let restoring = false;

  function button(label, action) {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'btn secondary';
    element.textContent = label;
    element.onclick = action;
    return element;
  }
  function showError(message) {
    status.textContent = message;
  }
  async function restore(draft) {
    if (restoring) return;
    restoring = true;
    panel.querySelectorAll('[data-restore]').forEach(el => { el.disabled = true; });
    try {
      const restored = await api('drafts/trash/'+encodeURIComponent(draft.id)+'/restore',{
        method:'POST', data:{deletedAt:draft.deletedAt},
      });
      rememberDraft(restored);
      refreshDraftList();
      notify('已将《'+restored.title+'》恢复到稿件库。');
      await load(page);
    } catch(error) { showError(error.message); }
    finally {
      restoring = false;
      panel.querySelectorAll('[data-restore]').forEach(el => { el.disabled = false; });
    }
  }
  function restoreButton(draft) {
    const el = button('恢复到稿件库',() => restore(draft));
    el.dataset.restore = '';
    el.disabled = restoring;
    return el;
  }
  async function showPreview(id) {
    const version = ++previewVersion;
    preview.textContent = '正在读取原稿…';
    try {
      const draft = await api('drafts/trash/'+encodeURIComponent(id));
      if (version !== previewVersion || !panel.isConnected) return;
      preview.innerHTML = '<h3 tabindex="-1">'+escape(draft.title)+'</h3>'+
        (draft.summary ? '<p>'+escape(draft.summary)+'</p>' : '')+
        (draft.keywords ? '<p>关键词　'+escape(draft.keywords)+'</p>' : '')+'<div class="markdown"></div>';
      renderMarkdown(preview.querySelector('.markdown'),draft.body || '');
      preview.append(restoreButton(draft));
      preview.querySelector('h3').focus();
    } catch(error) {
      if (version === previewVersion) preview.textContent = error.message;
    }
  }
  async function load(requestedPage) {
    const version = ++listVersion;
    ++previewVersion;
    items.replaceChildren();
    pages.replaceChildren();
    preview.replaceChildren();
    status.textContent = '正在读取回收站…';
    try {
      const result = await api('drafts/trash?'+new URLSearchParams({q:search.value.trim(),page:requestedPage}));
      if (!panel.isConnected || version !== listVersion) return;
      page = result.page;
      status.textContent = result.total ? '共 '+result.total+' 篇 · 第 '+page+' / '+result.pages+' 页'
        : search.value.trim() ? '没有找到这个标题。' : '回收站里还没有稿件。';
      for (const draft of result.drafts) {
        const row = document.createElement('article');
        const title = document.createElement('strong');
        title.textContent = draft.title;
        const time = document.createElement('small');
        time.textContent = '移入时间　'+deletionTime.format(new Date(draft.deletedAt));
        const actions = document.createElement('div');
        actions.className = 'actions';
        actions.append(button('预览原稿',() => showPreview(draft.id)),restoreButton(draft));
        row.append(title,time,actions);
        items.append(row);
      }
      if (page>1) pages.append(button('上一页',() => load(page-1)));
      if (page<result.pages) pages.append(button('下一页',() => load(page+1)));
    } catch(error) {
      if (version === listVersion) {
        showError(error.message);
        pages.append(button('重新读取',() => load(requestedPage)));
      }
    }
  }
  search.oninput = () => {
    ++listVersion;
    ++previewVersion;
    clearTimeout(timer);
    timer = setTimeout(() => load(1),150);
  };
  void load(1);
}
