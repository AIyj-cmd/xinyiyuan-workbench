import MarkdownIt from 'markdown-it';
import { getPlatform } from './platforms.mjs';

// Word image markers can share a paragraph with its heading. Keep their original URLs and alt text.
const wordImage = /!\[(?:\\[^\r\n]|[^\]\\\r\n])*\]\(\/api\/word-images\/[a-f0-9]{64}(?:\?w=\d+&h=\d+)?\)/g;
const numberedFilename = /^[0-9０-９]{1,3}[ \t]*[-－–—_.．、][ \t]*(\S.*)$/u;

const wordMarkdown = new MarkdownIt({ html: false });

function wordHeading(line) {
  const tokens = wordMarkdown.parseInline(line, {})[0]?.children ?? [];
  if (!tokens.every(t => ['text', 'strong_open', 'strong_close'].includes(t.type))) return line;
  return tokens.filter(t => t.type === 'text').map(t => t.content).join('').trim();
}

export function publicationWordArticle(article, filenameTitle) {
  const blocks = article.body.split(/(\r?\n(?:[ \t]*\r?\n)*)/);
  const index = blocks.findIndex((block, i) => i % 2 === 0 && block.replace(wordImage, '').trim());
  const first = index < 0 ? '' : wordHeading(blocks[index].replace(wordImage, '').trim());
  const candidate = numberedFilename.exec(article.title)?.[1];
  // Older imports have no title provenance. Their first paragraph must corroborate the serial.
  const fromFilename = filenameTitle === article.title;
  const confirmedByHeading = (fromFilename || filenameTitle === null) && candidate === first;
  const filenameSerial = fromFilename && candidate && !/^\p{Nd}/u.test(candidate);
  const title = candidate && (confirmedByHeading || filenameSerial) ? candidate : article.title;
  if (!first || (first !== title && first !== article.title)) return { ...article, title };

  const images = blocks[index].match(wordImage);
  if (images) blocks[index] = images.join(' ');
  else if (index + 1 < blocks.length) blocks.splice(index, 2);
  else blocks.splice(Math.max(0, index - 1));
  return { ...article, title, body: blocks.join('') };
}

export function buildAgentPacket(job, platform = getPlatform(job.platformId)) {
  if (!platform) throw new RangeError('未知渠道');

  const { title, body, summary, keywords } = job.snapshot;

  return {
    version: 1,
    kind: 'xinyiyuan-publication-task',
    taskId: job.id,
    draftId: job.draftId,
    createdAt: job.createdAt,
    platform: {
      id: platform.id,
      name: platform.name,
      url: platform.url,
      publicUrl: platform.publicUrl,
    },
    skill: {
      id: platform.skill,
      path: `skills/${platform.skill}/SKILL.md`,
    },
    article: { title, body, summary, keywords },
    ...(job.snapshot.wordPath&&{sourceDocument:{format:"docx",filename:job.snapshot.wordPath.split("/").pop(),sha256:job.snapshot.wordSha256}}),
    handoff: {
      mode: 'prepare',
      requiresHumanPublish: true,
    },
  };
}
