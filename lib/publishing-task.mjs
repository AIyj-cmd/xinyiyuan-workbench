import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import MarkdownIt from 'markdown-it';
import { formattedArticle } from './publishing-format.mjs';
import { recordDraftOutcome } from './publishing-log.mjs';
import { assertPublishingChildEnabled } from './publishing-child-gate.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const markdown = new MarkdownIt({ html: true });
const run = promisify(execFile);

export function createDraftRunner({ platformId, name, maxTitleLength, prefix, browser }) {
  const skill = 'xyy-publish-' + platformId;
  const { checkAccount, findDraft, makePage, openBlankEditor, verifyPreview, writeDraft } = browser;

  function readPacket(packet, id) {
    if (!uuid.test(id) || packet?.taskId !== id || !uuid.test(packet.draftId) ||
        packet.kind !== 'xinyiyuan-publication-task' || packet.version !== 1 ||
        packet.platform?.id !== platformId || packet.skill?.id !== skill ||
        packet.handoff?.mode !== 'prepare' || packet.handoff.requiresHumanPublish !== true) {
      throw new Error(`任务包须是工作台生成的${name} prepare 任务。`);
    }
    const { title, body } = packet.article ?? {};
    if (typeof title !== 'string' || /[\r\n]/.test(title) || title !== title.trim() ||
        [...title].length < 2 || [...title].length > maxTitleLength || typeof body !== 'string' || !body.trim()) {
      throw new Error(`${name}图文需要 2 至 ${maxTitleLength} 字的单行标题和正文。`);
    }
    const tokens = markdown.parse(body, {});
    const plain = tokens.every(token => ['paragraph_open','paragraph_close','inline'].includes(token.type) &&
      (!token.children || token.children.every(child => ['text','softbreak','hardbreak'].includes(child.type))));
    if (!plain || body.includes('\\') || /&#\d+;/.test(body)) {
      return (browser.readIllustratedArticle ?? formattedArticle)(title, body, tokens);
    }
    return { title, body: body.replace(/\r\n?/g, '\n').trim() };
  }

  async function api(path, patch) {
    const port = Number(process.env.PORT || 4173);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('工作台端口无效。');
    const opts = patch ? { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) } : {};
    const response = await fetch('http://127.0.0.1:' + port + '/api/' + path, { ...opts, redirect: 'error', signal: AbortSignal.timeout(7000) });
    if (!response.ok) throw new Error('工作台请求失败（HTTP ' + response.status + '）。');
    return response.json();
  }

  function current(workspace, id) {
    const job = workspace.jobs.find(j => j.id === id);
    if (!job || job.platformId !== platformId || job.status === 'published' || job.url) throw new Error('任务不存在、已有发布记录或属于其他渠道。');
    const binding = workspace.bindings.find(b => b.platformId === platformId && b.source === 'chrome');
    if (!binding || (!binding.accountId && !binding.accountName)) throw new Error(`请在工作台核验并确认绑定${name}。`);
    return { job, binding };
  }

  async function profileIds(requested) {
    const cli = resolve(root, 'node_modules/.bin/opencli');
    const { stdout } = await run(cli, ['profile', 'list'], { timeout: 15000 });
    const profiles = stdout.split('\n').flatMap(line => {
      const match = /^\s+([\w-]+)(.*?) — connected\b/.exec(line);
      return match ? [{ id: match[1], aliases: match[2].trim().split(/\s+/).filter(v => v && v !== 'default') }] : [];
    });
    const ids = profiles.filter(p => !requested || p.id === requested || p.aliases.includes(requested)).map(p => p.id);
    if (!ids.length) throw new Error('未找到已连接的 Chrome 配置。请打开带有 OpenCLI Browser Bridge 的 Chrome。');
    return ids;
  }

  async function release(page) {
    if (page?.getActivePage()) await page.closeWindow().catch(() => {});
  }

  async function selectProfile(profiles, session, binding) {
    for (const id of profiles) {
      const page = makePage(session + '-account', id);
      try {
        if (await checkAccount(page, binding)) return id;
      } catch (err) {
        if (profiles.length === 1) throw err;
      } finally {
        await release(page);
      }
    }
    throw new Error(`已连接的 Chrome 配置中未核验到工作台绑定的${name}。`);
  }

  async function verifiedProfile(binding, session, requestedProfile) {
    if (process.env.WORKBENCH_QUEUE_TOKEN && createHash('sha256').update(binding.accountId || binding.accountName).digest('hex') !== process.env.WORKBENCH_QUEUE_ACCOUNT)
      throw new Error('当前绑定账号与队列委托的账号不一致。');
    return selectProfile(await profileIds(requestedProfile), session, binding);
  }

  async function saveTask(id, requestedProfile) {
    assertPublishingChildEnabled(platformId+'-draft');
    if (!uuid.test(id) || (requestedProfile && !/^[\w-]{1,64}$/.test(requestedProfile))) throw new Error('请提供有效的任务 UUID 和 Chrome 配置标识。');
    const [{ job, binding }, packet] = await Promise.all([api('workspace').then(w => current(w, id)), api('jobs/' + id + '/packet')]);
    const article = readPacket(packet, id);
    const save = (readyArticle, files) => saveArticle(id, requestedProfile, job, binding, readyArticle, files);
    return browser.withWordImages ? browser.withWordImages(article, save) : save(article);
  }

  async function saveArticle(id, requestedProfile, job, binding, article, files) {
    const session = prefix + '-' + randomUUID();
    const profile = await verifiedProfile(binding, session, requestedProfile);
    const accountKey = b => b.accountId || b.accountName;
    const journalDir = resolve(process.env.WORKBENCH_DATA_DIR || resolve(root, '.data'), platformId + '-drafts');
    const key = createHash('sha256').update(JSON.stringify([accountKey(binding), article.title])).digest('hex');
    const journal = resolve(journalDir, key + '.json');
    const list = makePage(session + '-list', profile);
    const editor = makePage(session + '-editor', profile);
    const preview = makePage(session + '-preview', profile);
    let writing = false;
    let verified = false;
    try {
      let link = await findDraft(list, article.title);
      const existing = Boolean(link);
      if (!link) {
        if (job.status === 'prepared') throw new Error('此任务已有待发布记录，请在平台核对此前的稿件。');
        await openBlankEditor(editor);
        const account = makePage(session + '-recheck', profile);
        try {
          const latest = current(await api('workspace'), id);
          if (accountKey(latest.binding) !== accountKey(binding) || !(await checkAccount(account, binding))) {
            throw new Error(`${name}绑定或当前登录账号已变化，请重新核验。`);
          }
        } finally { await release(account); }
        await mkdir(journalDir, { recursive: true, mode: 0o700 });
        try {
          const intent = { taskId: id, editorSession: session + '-editor', startedAt: new Date().toISOString() };
          await writeFile(journal, JSON.stringify(intent) + '\n', { flag: 'wx', mode: 0o600 });
        } catch (err) {
          if (err.code === 'EEXIST') throw new Error('此标题已有写入记录，草稿箱尚未找到同名稿件。请检查原编辑页，避免重复建稿。');
          throw err;
        }
        writing = true;
        await writeDraft(editor, article, files);
        for (let attempt = 0; attempt < 5 && !link; attempt++) {
          await delay(1200 + attempt * 600);
          link = await findDraft(list, article.title);
        }
        if (!link) throw new Error('草稿箱中尚未找到准确标题。请检查原编辑页或稍后重跑同一任务。');
      }
      await verifyPreview(preview, link, article);
      if (article.blocks && browser.verifyDraftCover) {
        const latest = current(await api('workspace'), id);
        if (accountKey(latest.binding) !== accountKey(binding)) throw new Error('工作台绑定已变化，请重新核验账号。');
        writing = true;
        await browser.verifyDraftCover(list, editor, article, link);
      }
      verified = true;
      const latest = current(await api('workspace'), id);
      if (accountKey(latest.binding) !== accountKey(binding)) throw new Error('草稿已核验，但工作台绑定已变化，任务尚未回填。');
      const receipt = name + (article.blocks && browser.verifyDraftCover ? '草稿箱已核对标题、正文配图和首图单图封面。' : '草稿箱已核对标题和正文。');
      if (latest.job.status !== 'prepared' || !latest.job.note?.includes(receipt)) {
        const note = [latest.job.note, receipt].filter(Boolean).join('\n');
        await api('jobs/' + id, { status: 'prepared', note });
      }
      const message = article.blocks ? receipt + '工作台已登记为待发布。' : name + '草稿箱标题和正文一致，工作台已登记为待发布。';
      return { status: 'verified_draft', taskId: id, reused: existing, message };
    } finally {
      await Promise.all([release(list), release(preview), (!writing || verified) ? release(editor) : undefined]);
    }
  }

  return { readPacket, verifiedProfile, saveTask:(id,profile)=>
    recordDraftOutcome(platformId,id,()=>saveTask(id,profile)) };
}
