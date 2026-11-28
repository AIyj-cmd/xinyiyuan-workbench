import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readDraft, RequestError, wordImportVersion } from './store.mjs';

const run = promisify(execFile);
const docxParser = fileURLToPath(new URL('./docx_text.py', import.meta.url));
const docParser = fileURLToPath(new URL('./word97-text.mjs', import.meta.url));
const oleSignature = Buffer.from('d0cf11e0a1b11ae1', 'hex');
export const maxWordBytes = 20 * 1024 * 1024;

function parse(command, args, bytes) {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, {
      timeout: 20_000, maxBuffer: 4 * 1024 * 1024, killSignal: 'SIGKILL', encoding: 'utf8',
    }, (error, stdout) => {
      if (error?.code === 'ENOENT') return reject(new RequestError(503, '本机需要安装 Python 3 才能读取 .docx 文件。'));
      if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(new RequestError(422, '正文过长，请拆分文章后重试。'));
      if (error) return reject(new RequestError(422, '文件读取失败，请用 Word 打开并另存为 .docx 后重试。'));
      try {
        const data = JSON.parse(stdout);
        if (data.error) throw new RequestError(422, data.error);
        resolve(data);
      } catch (cause) { reject(cause); }
    });
    child.stdin.on('error', error => { if (error.code !== 'EPIPE') reject(error); });
    child.stdin.end(bytes);
  });
}

async function convertLegacy(bytes, directory) {
  try {
    await Promise.all(['/usr/bin/bwrap', '/usr/bin/soffice'].map(file => access(file)));
  } catch { return null; }
  await writeFile(join(directory, 'input.doc'), bytes);
  await mkdir(join(directory, 'profile', 'user'), { recursive: true });
  await writeFile(join(directory, 'profile', 'user', 'registrymodifications.xcu'),
    '<oor:items xmlns:oor="http://openoffice.org/2001/registry"><item oor:path="/org.openoffice.Office.Common/Security/Scripting">' +
    '<prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item></oor:items>');
  try {
    await run('/usr/bin/bwrap', [
      '--unshare-net', '--unshare-pid', '--unshare-ipc', '--die-with-parent', '--new-session',
      '--ro-bind', '/usr', '/usr', '--ro-bind', '/etc', '/etc', '--ro-bind-try', '/lib', '/lib',
      '--ro-bind-try', '/lib64', '/lib64', '--symlink', 'usr/bin', '/bin', '--proc', '/proc', '--dev', '/dev',
      '--tmpfs', '/tmp', '--setenv', 'HOME', '/tmp', '--setenv', 'TMPDIR', '/tmp', '--setenv', 'SAL_USE_VCLPLUGIN', 'svp',
      '--bind', directory, '/work', '--chdir', '/work', '--', '/usr/bin/soffice',
      '-env:UserInstallation=file:///work/profile', '--headless', '--norestore', '--convert-to',
      'docx:Office Open XML Text', '--outdir', '/work', '/work/input.doc',
    ], { timeout: 35_000, maxBuffer: 64 * 1024, killSignal: 'SIGKILL' });
    const converted = join(directory, 'input.docx');
    if ((await stat(converted)).size > 2 * maxWordBytes) throw new Error('oversized');
    return await readFile(converted);
  } catch {
    throw new RequestError(422, '旧版 Word 的图文转换失败，请在 Word 中另存为 .docx 后重试。');
  }
}

function articleFromBlocks(blocks, filenameTitle) {
  // A picture can precede the title or share its paragraph. Only remove the title text.
  const firstText = blocks.findIndex(block => block.plain || block.legacyRows);
  const first = blocks[firstText];
  const useFirst = first && !first.legacyRows && (first.titleStyle || first.plain === filenameTitle) &&
    !/[\r\n]/.test(first.plain) && first.plain.length <= 300;
  const titleAt = useFirst ? firstText : -1;
  return {
    title: useFirst ? first.plain : filenameTitle,
    // An empty string marks a title taken from the document. Older imports have no provenance.
    filenameTitle: useFirst ? '' : filenameTitle,
    body: blocks.map((b, i) => i === titleAt ? b.pictures : b.content).filter(Boolean).join('\n\n'),
    unformattedBody: blocks.map((b, i) => i === titleAt ? b.pictures : (b.unformatted ?? b.content)).filter(Boolean).join('\n\n'),
    originalBody: blocks.map((b, i) => i === titleAt ? '' : b.plain).filter(Boolean).join('\n\n'),
  };
}

export function importWord(store, filename, bytes) {
  return readWord(store, filename, bytes, false);
}

export function inspectWord(store, filename, bytes) {
  return readWord(store, filename, bytes, true);
}

async function readWord(store, filename, bytes, preview) {
  const name = (filename || '').split(/[/\\]/).pop().trim();
  const extension = extname(name).toLowerCase();
  if (!['.docx', '.doc'].includes(extension)) throw new RequestError(415, '请选择 .docx 或 Word 97–2003 .doc 文件。');
  const filenameTitle = name.slice(0, -extension.length).trim();
  if (!filenameTitle || filenameTitle.length > 300 || /[\x00-\x1f]/.test(name)) throw new RequestError(400, '请使用有效的文件名，文件名应在 300 字以内。');
  if (!bytes.length) throw new RequestError(422, '文件为空，请检查原文档。');
  const ole = bytes.subarray(0, 8).equals(oleSignature);
  const legacy = extension === '.doc';
  if (legacy && !ole) throw new RequestError(422, '文件格式与扩展名不符，请另存为 Word 97–2003 .doc 或 .docx。');
  if (!legacy && ole) throw new RequestError(422, '此文件可能受密码保护或实际为旧版 .doc，请在 Word 中另存为无密码的 .docx。');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const existing = store.completedWordDraft(hash);
  if (existing && !preview) return { created: false, draft: existing };

  const directory = await mkdtemp(join(tmpdir(), 'xyy-word-'));
  try {
    let oldArticle, warning;
    let source = bytes;
    if (legacy) {
      const { paragraphs } = await parse(process.execPath, ['--max-old-space-size=128', docParser], bytes);
      oldArticle = articleFromBlocks(paragraphs.map(text => ({ plain: text, content: text })), filenameTitle);
      source = await convertLegacy(bytes, directory);
      if (!source) warning = '本机缺少旧版 Word 配图转换组件，仅导入文字。要保留加粗和配图，请另存为 .docx。';
    }
    const parsed = source ? await parse('python3', ['-I', docxParser, directory, ...(preview ? ['--preview'] : [])], source) : { blocks: [], images: {}, imageCount: 0 };
    const { blocks, imageCount } = parsed;
    const converted = articleFromBlocks(blocks, filenameTitle);
    const priorBlocks = blocks.flatMap(block => block.legacyRows ?? [block.legacyContent === undefined ? block : {...block,content:block.legacyContent}]);
    const priorConverted = articleFromBlocks(priorBlocks, filenameTitle);
    const priorUsedConversion = source && (imageCount || priorConverted.body !== priorConverted.unformattedBody);
    const priorArticle = oldArticle && !priorUsedConversion ? oldArticle : priorConverted;
    const tableVersions = blocks.filter(block => block.legacyRows).map(block => ({
      legacy: block.legacyRows.map(row => row.content).join('\n\n'), markdown: block.content,
    }));
    const useConverted = source && (converted.body !== priorConverted.body || priorUsedConversion);
    const article = oldArticle && !useConverted ? oldArticle : converted;
    if (!article.body.trim()) {
      if (!blocks.length && !oldArticle?.originalBody) throw new RequestError(422, '文档没有可导入的正文文字或配图。');
      throw new RequestError(422, '文档只有标题，请补充正文后再导入。');
    }
    if (preview) {
      if (!existing) readDraft(article);
      const tables = blocks.filter(block => block.legacyRows);
      const warnings = warning ? [warning] : [];
      if (!imageCount && !warning) warnings.push('正文未检测到嵌入图片。');
      if (store.hasOtherDraftTitle(article.title, existing?.id)) warnings.push('稿件库中已有同名稿件。');
      const opening = article.originalBody.split(/\n/).find(line => line.trim());
      if (opening?.trim() === article.title) warnings.push('正文开头重复了稿件标题。');
      return {title: article.title, imageCount, tableCount: tables.length, thumbnail: parsed.thumbnail || '',
        tables: tables.slice(0, 3).map(block => block.legacyRows.slice(0, 3).map(row => row.plain.slice(0, 150))),
        warnings, existing: existing ? {id:existing.id, title:existing.title} : null};
    }
    const images = await Promise.all(Object.entries(parsed.images).map(async ([hash, mime]) => ({
      hash, mime, bytes: await readFile(join(directory, hash)),
    })));
    return store.importWordDraft(hash, article, {
      originalBody: oldArticle?.originalBody ?? priorArticle.originalBody,
      unformattedBody: oldArticle && !imageCount ? oldArticle.body : priorArticle.unformattedBody,
      legacyBody: priorArticle.body, tableVersions,
      images, imageCount, mediaVersion: warning ? 0 : wordImportVersion, warning,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
