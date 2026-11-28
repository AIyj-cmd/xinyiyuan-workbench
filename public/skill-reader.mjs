import { renderMarkdown } from './markdown.mjs';

function linkedDocument(href, platformId, file) {
  if (!href || /^(?:[a-z][a-z\d+.-]*:|[\/\\#?])/i.test(href)) return null;
  const base = new URL('/skills/' + platformId + '/', location.origin);
  try {
    const url = new URL(href, new URL(file.split('/').map(encodeURIComponent).join('/'), base));
    if (!url.href.startsWith(base.href) || url.search || url.hash) return null;
    const target = decodeURIComponent(url.href.slice(base.href.length));
    if (target !== 'SKILL.md' && !(target.startsWith('references/') && target.endsWith('.md'))) return null;
    return { file: target, href: '#platforms?' + new URLSearchParams({ skill: platformId, file: target }) };
  } catch {
    return null;
  }
}

export function openSkillReader({ platforms, id, file = 'SKILL.md', showDialog, api, escape }) {
  const available = platforms.filter(p => p.skillAvailable);
  let platform = platforms.find(p => p.id === id);
  const directoryButton = `<button type="button" class="text-button" data-action="skill-directory" data-return-id="${escape(id)}">返回平台目录</button>`;
  if (!platform?.skillAvailable) {
    showDialog(platform ? escape(platform.name) + ' Skill' : '渠道 Skill', '',
      `<div class="modal-info"><p>${platform ? '这个渠道的 Skill 待接入。' : '找不到这个渠道。'}</p>${directoryButton}</div>`);
    return;
  }
  const picker = available.length > 1 ? `<label>渠道 <select data-channel>
    ${available.map(p => `<option value="${escape(p.id)}" ${p.id === platform.id ? 'selected' : ''}>${escape(p.name)}</option>`).join('')}
    </select></label>` : '';
  const dialog = showDialog(escape(platform.name) + ' Skill', '', `
    <section class="skill-reader">
      <div class="skill-tools">
        <div class="skill-location">${directoryButton}${picker}<code data-path></code></div>
        <div class="segmented" role="group" aria-label="阅读格式">
          <button type="button" data-mode="read" aria-pressed="true">阅读</button>
          <button type="button" data-mode="raw" aria-pressed="false">Markdown 原文</button>
        </div>
      </div>
      <button type="button" class="text-button skill-return" data-main hidden>返回 Skill 正文</button>
      <div class="skill-page" role="region" aria-label="Skill 文档" tabindex="0" autofocus>
        <p data-message role="status"></p>
        <button type="button" class="btn secondary" data-retry hidden>重新读取</button>
        <article class="markdown skill-prose" hidden></article>
        <pre class="skill-source" hidden></pre>
      </div>
    </section>`, 'skill-dialog');
  const reader = dialog.querySelector('.skill-reader');
  const page = reader.querySelector('.skill-page');
  const article = page.querySelector('article');
  const raw = page.querySelector('pre');
  const message = page.querySelector('[data-message]');
  const retry = page.querySelector('[data-retry]');
  const back = reader.querySelector('[data-main]');
  const modes = reader.querySelectorAll('[data-mode]');
  let mode = 'read';
  let loaded = false;
  let request = 0;

  function display() {
    article.hidden = !loaded || mode !== 'read';
    raw.hidden = !loaded || mode !== 'raw';
    for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    page.scrollTop = 0;
  }

  async function read(nextFile) {
    const current = ++request;
    file = nextFile;
    reader.querySelector('[data-path]').textContent = file;
    back.hidden = file === 'SKILL.md';
    message.textContent = '正在读取文档…';
    retry.hidden = true;
    loaded = false;
    display();
    try {
      const query = new URLSearchParams({ file });
      const doc = await api('platforms/' + encodeURIComponent(platform.id) + '/skill?' + query,
        { signal: AbortSignal.timeout(8000) });
      if (current !== request || !reader.isConnected || !reader.closest('dialog').open) return;
      renderMarkdown(article, doc.content.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, ''),
        href => linkedDocument(href, platform.id, file));
      raw.textContent = doc.content;
      message.textContent = '';
      loaded = true;
      display();
    } catch (error) {
      if (current !== request || !reader.isConnected) return;
      message.textContent = error.name === 'TimeoutError' ? '读取文档超时。' : error.message;
      retry.hidden = false;
    }
  }

  reader.querySelector('[data-channel]')?.addEventListener('change', event => {
    platform = available.find(p => p.id === event.target.value);
    reader.querySelector('[data-action="skill-directory"]').dataset.returnId = platform.id;
    dialog.querySelector('#dialog-title').textContent = platform.name + ' Skill';
    void read('SKILL.md');
  });
  reader.addEventListener('click', event => {
    const link = event.target.closest('[data-skill-file]');
    if (link) {
      event.stopPropagation();
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      page.focus();
      void read(link.dataset.skillFile);
    } else if (event.target === back || event.target === retry) {
      page.focus();
      void read(event.target === back ? 'SKILL.md' : file);
    } else if (event.target.dataset.mode) {
      mode = event.target.dataset.mode;
      display();
    }
  });
  void read(file);
}
