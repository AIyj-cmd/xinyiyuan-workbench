const labels = {waiting:'等待体检', reading:'正在体检', ready:'可导入', uploading:'正在导入',
  created:'已导入', restored:'已更新', existing:'已在库', failed:'读取失败', retry:'导入失败'};
const keyOf = title => title.normalize('NFKC').trim().toLocaleLowerCase();

export function createWordImporter({showDialog, inspect, upload, saveToList, updateList}) {
  let entries = [];
  let busy = false;
  let view;
  let onlyIssues = false;
  let trace;

  function selectable(entry) { return ['ready','retry'].includes(entry.state); }
  function hasIssues(entry) { return Boolean(entry.error || entry.info?.warnings.length || entry.duplicate || entry.warning); }
  function selected() { return entries.filter(entry => selectable(entry) && entry.checked); }

  function updateControls() {
    view.querySelector('[type=file]').disabled = busy;
    const commit = view.querySelector('[data-commit]');
    commit.disabled = busy || !selected().length;
    commit.textContent = '导入选中（' + selected().length + '）';
    view.querySelector('[data-filter]').checked = onlyIssues;
    view.querySelector('[data-controls]').hidden = !entries.length;
    const done = entries.filter(entry => ['created','restored','existing'].includes(entry.state)).length;
    const issues = entries.filter(hasIssues).length;
    view.querySelector('[role=status]').textContent = entries.length
      ? '共 ' + entries.length + ' 份 · 需留意 ' + issues + ' 份 · 已处理 ' + done + ' 份' : '';
  }

  function render() {
    if (!view?.isConnected) return;
    const list = view.querySelector('ul');
    list.replaceChildren();
    for (const entry of entries) {
      if (onlyIssues && !hasIssues(entry)) continue;
      const li = document.createElement('li');
      li.dataset.state = entry.state;
      const choice = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = Boolean(entry.checked);
      checkbox.disabled = busy || !selectable(entry);
      checkbox.onchange = () => { entry.checked = checkbox.checked; updateControls(); };
      choice.append(checkbox, ' ' + entry.file.name);
      const status = document.createElement('strong');
      status.textContent = labels[entry.state];
      li.append(choice, status);
      const info = entry.info;
      if (info) {
        const body = document.createElement('div');
        body.className = 'word-check-details';
        if (info.thumbnail) {
          const image = document.createElement('img');
          image.src = info.thumbnail;
          image.alt = '首张嵌入图片';
          body.append(image);
        }
        const title = document.createElement(entry.draftId || info.existing ? 'a' : 'b');
        if (title.tagName === 'A') {
          title.href = '#drafts/' + encodeURIComponent(entry.draftId || info.existing.id);
          title.className = 'text-link';
        }
        title.textContent = entry.savedTitle || info.existing?.title || info.title;
        const stats = document.createElement('p');
        stats.textContent = info.imageCount + ' 张图片 · ' + info.tableCount + ' 个表格';
        body.append(title,stats);
        for (const message of [...info.warnings,...(entry.duplicate ? ['本批还有同名稿件。'] : [])]) {
          const note = document.createElement('p');
          note.textContent = message;
          body.append(note);
        }
        if (entry.warning && !info.warnings.includes(entry.warning)) {
          const note = document.createElement('p');
          note.textContent = entry.warning;
          body.append(note);
        }
        if (info.tables.length) {
          const details = document.createElement('details');
          const summary = document.createElement('summary');
          summary.textContent = '查看表格摘录';
          details.append(summary);
          info.tables.forEach((rows,i) => {
            const preview = document.createElement('p');
            preview.textContent = '表 ' + (i+1) + '\n' + rows.join('\n');
            details.append(preview);
          });
          body.append(details);
        }
        li.append(body);
      }
      if (entry.error) {
        const error = document.createElement('small');
        error.textContent = entry.error;
        li.append(error);
      }
      list.append(li);
    }
    updateControls();
  }

  async function checkFiles(files) {
    if (busy || !files.length) return;
    busy = true;
    trace = crypto.randomUUID();
    onlyIssues = false;
    entries = files.map(file => ({file,state:'waiting',checked:false}));
    for (const entry of entries) {
      entry.state = 'reading';
      render();
      try {
        if (!/\.docx?$/i.test(entry.file.name)) throw new Error('请选择 .doc 或 .docx 文件。');
        if (entry.file.size > 20 * 1024 * 1024) throw new Error('文件超过 20 MB，请拆分或压缩后重试。');
        entry.info = await inspect(entry.file);
        entry.state = entry.info.existing ? 'existing' : 'ready';
      } catch (error) {
        entry.state = 'failed';
        entry.error = error.message;
      }
    }
    const titles = new Map();
    for (const {info} of entries) if (info) titles.set(keyOf(info.title), (titles.get(keyOf(info.title)) || 0) + 1);
    for (const entry of entries) {
      if (!entry.info) continue;
      entry.duplicate = titles.get(keyOf(entry.info.title)) > 1;
      entry.checked = selectable(entry) && !hasIssues(entry);
    }
    busy = false;
    render();
  }

  async function commit() {
    if (busy) return;
    busy = true;
    const batch = selected();
    for (const entry of batch) {
      entry.state = 'uploading';
      render();
      try {
        const result = await upload(entry.file,trace);
        saveToList(result.draft,result.created);
        entry.state = result.created ? 'created' : result.restored || result.formattingRestored ? 'restored' : 'existing';
        entry.draftId = result.draft.id;
        entry.savedTitle = result.draft.title;
        entry.warning = result.warning;
        entry.error = '';
        entry.checked = false;
      } catch (error) {
        entry.state = 'retry';
        entry.error = error.message;
      }
    }
    busy = false;
    render();
    updateList();
  }

  return function openWordImport() {
    const panel = showDialog('Word 导入体检','选择文件预览后，再确认要导入的稿件。',`
      <div class="modal-info word-import">
        <label class="btn secondary word-select">选择 Word 文件（可多选）
          <input type="file" multiple accept=".doc,.docx" aria-describedby="word-format">
        </label>
        <p id="word-format">支持 .docx 和 Word 97–2003 .doc，每份最大 20 MB。</p>
        <p role="status"></p>
        <div class="actions" data-controls hidden><label><input type="checkbox" data-filter> 只看需留意的文件</label>
          <button type="button" class="btn primary" data-commit>导入选中</button></div>
        <ul aria-label="逐份体检结果"></ul>
      </div>`, 'modal-wide');
    view = panel.querySelector('.word-import');
    const input = view.querySelector('[type=file]');
    input.onchange = () => {
      const files = Array.from(input.files);
      input.value = '';
      void checkFiles(files);
    };
    view.querySelector('[data-commit]').onclick = commit;
    view.querySelector('[data-filter]').onchange = event => { onlyIssues = event.target.checked; render(); };
    render();
  };
}
