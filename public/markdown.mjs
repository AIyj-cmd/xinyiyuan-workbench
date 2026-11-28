// Draft previews allow external links. The Skill reader can also resolve local documentation.
export function renderMarkdown(container, source, localDocument) {
  if (!window.markdownit) {
    container.textContent = source;
    return;
  }
  const parser = window.markdownit({ html: false });
  const wordImage = /^\/api\/word-images\/[a-f0-9]{64}(?:\?w=([1-9]\d{0,4})&h=([1-9]\d{0,4}))?$/;
  parser.validateLink = url => /^(https?:\/\/|mailto:)/i.test(url) || (!localDocument && wordImage.test(url)) || Boolean(localDocument?.(url));
  const renderImage = parser.renderer.rules.image;
  parser.renderer.rules.image = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    const match = !localDocument && wordImage.exec(token.attrGet('src'));
    if (!match) return `<span class="image-placeholder">[图片：${parser.utils.escapeHtml(token.content || '无说明')}]</span>`;
    if (match[1]) {
      token.attrSet('width', match[1]);
      token.attrSet('height', match[2]);
    }
    token.attrSet('class', 'word-image');
    token.attrSet('decoding', 'async');
    return renderImage(tokens, index, options, env, renderer);
  };
  parser.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    const reference = localDocument?.(token.attrGet('href'));
    if (reference) {
      token.attrSet('href', reference.href);
      token.attrSet('data-skill-file', reference.file);
    } else {
      token.attrSet('target', '_blank');
      token.attrSet('rel', 'noopener noreferrer');
    }
    return renderer.renderToken(tokens, index, options);
  };
  for (const type of ['th_open', 'td_open']) {
    parser.renderer.rules[type] = (tokens, index, options, env, renderer) => {
      const token = tokens[index];
      const style = token.attrIndex('style');
      if (style >= 0) {
        const alignment = token.attrs[style][1].match(/^text-align:(left|center|right)$/)?.[1];
        token.attrs.splice(style, 1);
        if (alignment) token.attrSet('class', 'align-' + alignment);
      }
      return renderer.renderToken(tokens, index, options);
    };
  }
  container.innerHTML = parser.render(source);
}
