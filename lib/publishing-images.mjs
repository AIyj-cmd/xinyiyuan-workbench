import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formattedArticle } from './publishing-format.mjs';

const localImage = /^\/api\/word-images\/([0-9a-f]{64})(?:\?w=\d+&h=\d+)?$/;
const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

export function readIllustratedArticle(title, body, tokens) {
  return formattedArticle(title, body, tokens, url => localImage.exec(url)?.[1]);
}

export async function withUploadImages(article, work) {
  if (!article.blocks) return work(article, {});
  const port = Number(process.env.PORT || 4173);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('工作台端口无效。');
  const dir = await mkdtemp(join(tmpdir(), 'xyy-word-upload-'));
  const paths = {};
  try {
    for (const { image } of article.blocks.filter(b => typeof b !== 'string')) {
      if (paths[image]) continue;
      if (!/^[a-f0-9]{64}$/.test(image)) throw new Error('任务配图标识无效。');
      const response = await fetch('http://127.0.0.1:' + port + '/api/word-images/' + image, {
        redirect: 'error', signal: AbortSignal.timeout(15000),
      });
      const ext = extensions[response.headers.get('content-type')];
      if (!response.ok || !ext) throw new Error('工作台找不到任务配图，请核对 Word 原稿。');
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!article.directRelease && createHash('sha256').update(bytes).digest('hex') !== image) throw new Error('配图内容与任务快照不一致。');

      paths[image] = join(dir, image + '.' + ext);
      await writeFile(paths[image], bytes, { flag: 'wx', mode: 0o600 });

    }
    return await work(article, paths);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

