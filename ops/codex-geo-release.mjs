import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { buildAgentPacket, publicationWordArticle } from '../lib/agent.mjs';
import { batchSizes } from '../lib/platforms.mjs';
import { isMain } from '../lib/publishing-cli.mjs';
import { dailyPublishingUsage } from '../lib/daily-publishing-usage.mjs';
import { openStore } from '../lib/store.mjs';
import { importWord, maxWordBytes } from '../lib/word-import.mjs';
import { articleQuantity, beijingDay, publicationDay } from '../public/publication.mjs';
import { readPacket as baijiahao } from '../skills/xyy-publish-baijiahao/scripts/save-draft.mjs';
import { readPacket as toutiao } from '../skills/xyy-publish-toutiao/scripts/save-draft.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const stateDir = resolve(process.env.WORKBENCH_DATA_DIR || join(root, '.data'));
const workflowDir = join(root, '.data', 'codex-geo');
const workRoot = join(homedir(), 'data', '工作');
const readers = { baijiahao, toutiao };
const platforms = Object.keys(readers);
const startsOn = '2026-11-26';
const fullVolumeStartsOn = '2026-12-01';
const inFlight = new Set(['waiting', 'retrying', 'running']);
const blocked = new Set(['attention', 'awaiting_results']);
const checksum = value => createHash('sha256').update(value).digest('hex');
const titleKey = title => String(title || '').normalize('NFKC').trim().toLowerCase();
const prefixFor = (day, channel) => `batch:codex-geo:${day}:${channel}:`;
const openLocalStore = () => openStore(join(stateDir, 'workbench.sqlite'));

async function requestApi(path, input) {
  const origin = 'http://127.0.0.1:' + Number(process.env.PORT || 4173);
  const response = await fetch(origin + '/api/' + path, {
    method: input ? 'POST' : 'GET',
    headers: input ? { 'Content-Type': 'application/json', Origin: origin } : undefined,
    body: input ? JSON.stringify(input) : undefined,
    signal: AbortSignal.timeout(12_000),
    redirect: 'error',
  });
  if (response.ok) return response.json();
  const detail = await response.json().catch(() => null);
  throw new Error(detail?.error || `工作台 ${path} 返回 HTTP ${response.status}。`);
}

function channelFiles(manifest, platform, dailyLimit, rejected) {
  const entries = manifest[platform];
  if (!Array.isArray(entries) || entries.length > dailyLimit) {
    rejected.push({reason: `每渠道清单须为至多 ${dailyLimit} 篇 Word 的数组。`});
    return [];
  }
  const seen = new Set();
  return entries.filter(entry => {
    const file = entry?.file;
    const hash = entry?.sha256;
    if (typeof file !== 'string' || file !== basename(file) || file.startsWith('.') ||
        /[\\\p{Cc}]/u.test(file) || !/\.docx$/i.test(file) ||
        !/^[a-f0-9]{64}$/.test(hash) || seen.has(hash)) {
      rejected.push({file: typeof file === 'string' ? basename(file) : undefined, reason: '清单条目重复，或 Word 文件名/指纹无效。'});
      return false;
    }
    seen.add(hash);
    return true;
  });
}

async function parseReviewedWord(folder, entry, platform, parseWord) {
  const path = join(folder, entry.file);
  const info = await lstat(path);
  if (!info.isFile() || !info.size || info.size > maxWordBytes || await realpath(path) !== path) {
    throw new Error('稿件须为当天目录中的原生 Word 文件，单份不超过 20 MB。');
  }
  const bytes = await readFile(path);
  if (checksum(bytes) !== entry.sha256) throw new Error('Word 与审定版本的指纹不符。');
  const { article, metadata } = await parseWord({
    completedWordDraft: () => null,
    importWordDraft: (_hash, article, metadata) => ({ article, metadata }),
  }, entry.file, bytes);
  const clean = publicationWordArticle(article, article.filenameTitle);
  const id = randomUUID();
  const packet = buildAgentPacket({ id, draftId: id, platformId: platform, snapshot: clean });
  const parsed = readers[platform](packet, id);
  const cover = parsed.blocks?.[0]?.image;
  if (!cover || !metadata.images.some(image => image.hash === cover) || !clean.body.trimStart().startsWith('![')) {
    throw new Error('原生 Word 正文缺少可发布的仓库实拍首图。');
  }
  return { ...entry, path, title: clean.title, body: clean.body, article, metadata };
}

function sameChannelBatches(store, day, platform, summaries) {
  const reported = new Map(summaries.filter(item => item.platform === platform).map(item => [item.id, item]));
  return store.db.prepare('SELECT value FROM resident_output_links WHERE key LIKE ? ORDER BY rowid')
    .all(prefixFor(day, platform) + '%').map(({value: id}) => {
      const state = reported.get(id);
      const run = store.queueRun(id);
      return {
        id,
        state: run?.state === 'completed' ? state?.state || 'attention' : run?.state || state?.state || 'saved',
        message: run?.message || state?.message,
      };
    });
}

function ownsExistingWord(store, platform, word, seenTitles) {
  if (seenTitles.has(titleKey(word.title))) return true;
  return Boolean(store.db.prepare(`SELECT 1 FROM jobs j
    WHERE j.platform_id=? AND (json_extract(j.snapshot,'$.wordSha256')=? OR j.draft_id=(
      SELECT draft_id FROM word_imports WHERE file_hash=?)) LIMIT 1`).get(platform, word.sha256, word.sha256));
}

function channelUsage(store, platform, jobs, receipts, now, dailyLimit) {
  const { byChannel } = dailyPublishingUsage(store, jobs, receipts, now);
  const { completed=0, reserved=0 } = byChannel.get(platform) || {};
  return { limit: dailyLimit, completed, reserved, remaining: Math.max(0, dailyLimit - completed - reserved) };
}

function dueBatch(batches, platform, now) {
  return batches.find(batch => batch.platform === platform && inFlight.has(batch.state) &&
    !(batch.state === 'waiting' && batch.firstAt && Date.parse(batch.firstAt + '+08:00') > now));
}

function pendingBatch(store, platform, queue, batch, now, dailyLimit) {
  const usage = channelUsage(store, platform, store.publicationJobs(queue.receipts), queue.receipts, now, dailyLimit);
  return { ...usage, state:batch.state, batch:batch.id, confirmed:batch.confirmed, message:batch.message };
}

function freezeBatch(store, platform, words, binding, day, intervalMinutes, queue, now, dailyLimit, rejected) {
  return store.queueTransaction(() => {
    const verified = store.verifiedBinding(platform);
    if ((verified?.accountId || verified?.accountName) !== binding) {
      throw new Error('已核验的发稿账号发生变化，请重新读入工作台账号。');
    }
    const owned = sameChannelBatches(store, day, platform, queue.batches);
    const jobs = store.publicationJobs(queue.receipts);
    const usage = channelUsage(store, platform, jobs, queue.receipts, now, dailyLimit);
    const { remaining } = usage;
    const result = { ...usage, reviewed: words.length, batches: owned.map(row => row.id), rejected };
    if (owned.some(row => store.residentLinks.get('codex-bound:' + row.id) !== checksum(binding))) {
      return { ...result, state: 'attention', message: '当天已有批次使用其他账号，已保留原排期。' };
    }
    const prior = owned.find(row => row.state !== 'completed');
    if (prior && (inFlight.has(prior.state) || blocked.has(prior.state))) {
      return { ...result, state: prior.state, message: prior.message };
    }
    if (!remaining) return { ...result, state: 'full' };
    if (prior) {
      if (store.residentLinks.get('withdrawn-batch:' + prior.id)) {
        return { ...result, state: 'attention', message: '此批发布委托已撤回。'};
      }
      const plan = store.batch(platform, prior.id);
      const allowed = new Set(words.map(word => word.sha256));
      if (plan.removedTaskIds?.length || plan.slots.length > remaining ||
          !plan.slots.every(slot => allowed.has(store.jobForPacket(slot.taskId).snapshot.wordSha256))) {
        return { ...result, state: 'attention', message: '已保存批次与当前审定清单或日余额不符。'};
      }
      return { ...result, state: 'prepared', batch: prior.id, size: plan.slots.length };
    }
    const knownTitles = new Set(jobs.filter(job => job.platformId === platform)
      .map(job => titleKey(job.title)));
    // Even after its queue task is removed, a receipt is tied to the original saved title.
    const receivedTasks = new Set(queue.receipts.map(receipt => receipt.task));
    for (const plan of store.savedBatches(platform)) {
      for (const slot of store.batch(platform, plan.id).slots) {
        if (receivedTasks.has(slot.taskId)) knownTitles.add(titleKey(slot.title));
      }
    }
    const draftIds = [];
    const wordArticles = new Map();
    for (const word of words) {
      if (draftIds.length >= Math.min(batchSizes[platform], remaining)) break;
      if (ownsExistingWord(store, platform, word, knownTitles)) {
        rejected.push({file: word.file, reason: '该渠道已有同标题或同一份 Word 的任务，沿用既有排期。'});
        continue;
      }
      let draft;
      try { ({draft} = store.importWordDraft(word.sha256, word.article, word.metadata)); }
      catch (error) {
        rejected.push({file: word.file, reason: error.message});
        continue;
      }
      if (!draft || draft.title !== word.article.title || draft.body !== word.article.body) {
        rejected.push({file: word.file, reason: '稿件库版本与审定 Word 不符。'});
        continue;
      }
      draftIds.push(draft.id);
      wordArticles.set(draft.id, {
        title: word.title, body: word.body, images: word.metadata.images,
        path: word.path, sha256: word.sha256, sourceTitle: draft.title, sourceBody: draft.body,
      });
      knownTitles.add(titleKey(word.title));
    }
    if (!draftIds.length) return { ...result, state: rejected.length ? 'attention' : 'idle' };
    const key = prefixFor(day, platform) + checksum(JSON.stringify([...wordArticles.values()].map(word => word.sha256)));
    const {batch} = store.createBatch(platform, {
      draftIds, intervalMinutes, scheduleAfter: owned.map(row => row.id),
    }, key, wordArticles);
    store.residentLinks.put('codex-bound:' + batch.id, checksum(binding));
    return { ...result, batches: [...result.batches, batch.id], state: 'prepared', batch: batch.id, size: batch.slots.length };
  });
}

export async function runGeoRelease({
  day, dryRun=false, now=Date.now(), api=requestApi, reviews=workflowDir, words=workRoot,
  open=openLocalStore, parseWord=importWord,
}) {
  const currentDay = beijingDay(now);
  if (day !== currentDay) throw new Error('只处理北京时间当天的发布清单。');
  if (day < startsOn) return { day, state: 'preparing', channels: {} };
  const dailyLimit = day < fullVolumeStartsOn ? 3 : 15;
  if (day !== beijingDay(Date.now()) && (api === requestApi || (!dryRun && open === openLocalStore))) {
    throw new Error('模拟日期需要隔离的工作台接口和测试数据。');
  }
  const selection = join(reviews, 'days', day, 'releases.json');
  let manifest;
  try { manifest = JSON.parse(await readFile(selection, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return { day, state: 'no_manifest', channels: {} };
    throw error;
  }
  if (manifest?.day !== day) throw new Error('发布清单的日期不符。');
  const [workspace, publications, queue] = await Promise.all([
    api('workspace'), api('publications'), api('queue/execution'),
  ]);
  if (!Array.isArray(publications.jobs) || !Array.isArray(queue.batches) || !Array.isArray(queue.receipts)) {
    throw new Error('工作台未返回可核对的队列和回执。');
  }

  const folder = resolve(words, day, 'GEO文章');
  const channels = {};
  const intervalMinutes = workspace.pageSettings?.queue?.intervalMinutes ?? 20;
  const store = dryRun ? null : open();
  try {
    for (const platform of platforms) {
      const binding = workspace.bindings.find(row => row.platformId === platform && row.source === 'chrome');
      const account = binding?.accountId || binding?.accountName;
      const rejected = [];
      try {
        if (!account) {
          channels[platform] = { state: 'attention', message: '请确认该渠道已核验的绑定账号。' };
          continue;
        }
        const entries = channelFiles(manifest, platform, dailyLimit, rejected);
        const batch = !dryRun && dueBatch(queue.batches, platform, now);
        if (batch) {
          channels[platform] = { ...pendingBatch(store, platform, queue, batch, now, dailyLimit), rejected };
          continue;
        }
        const ready = [];
        for (const entry of entries) {
          try { ready.push(await parseReviewedWord(folder, entry, platform, parseWord)); }
          catch (error) { rejected.push({ file: entry.file, reason: error.message }); }
        }
        if (dryRun) {
          const posted = publications.jobs.filter(job => job.platformId === platform && publicationDay(job.publication) === day &&
            job.publication.state === 'published');
          const completed = posted.reduce((sum, job) => sum + articleQuantity(job), 0);
          channels[platform] = { state: 'dry_run', limit: dailyLimit, eligible: ready.length, completed, rejected };
          continue;
        }
        const latest = await api('queue/execution');
        const active = dueBatch(latest.batches, platform, now);
        if (active) {
          channels[platform] = { ...pendingBatch(store, platform, latest, active, now, dailyLimit), rejected };
          continue;
        }
        const result = freezeBatch(store, platform, ready, account, day, intervalMinutes, latest, now, dailyLimit, rejected);
        channels[platform] = result;
        if (result.state !== 'prepared') continue;
        if (store.residentLinks.get('codex-bound:' + result.batch) !== checksum(account)) {
          throw new Error('批次保存后绑定账号发生变化。');
        }
        const command = await api(`${platform}/batches/${result.batch}/execution`,
          { action: 'start', account, executor: 'codex' });
        if (!inFlight.has(command.state) && command.state !== 'completed') {
          throw new Error(command.message || '工作台尚未确认批次委托。');
        }
        const accepted = Number.isInteger(command.confirmed) ? Math.max(0, Math.min(result.size, command.confirmed)) : 0;
        channels[platform] = {
          ...result, state: command.state, confirmed: accepted,
          completed: result.completed + accepted, reserved: result.reserved + result.size - accepted,
          remaining: Math.max(0, result.remaining - result.size),
        };
      } catch (error) {
        channels[platform] = { ...channels[platform], state: 'attention', message: error.message, rejected };
      }
    }
  } finally { store?.close(); }
  const values = Object.values(channels);
  const state = dryRun ? 'dry_run' : values.some(row => inFlight.has(row.state)) ? 'queued' :
    values.some(row => blocked.has(row.state)) ? 'attention' : values.every(row => row.state === 'full') ? 'full' : 'idle';
  return { day, state, channels };
}

if (isMain(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { day: {type: 'string'}, 'dry-run': {type:'boolean'} } });
    console.log(JSON.stringify(await runGeoRelease({day: values.day, dryRun: values['dry-run']})));
  } catch (error) {
    console.log(JSON.stringify({state: 'error', message: error.message, channels: {}}));
    process.exitCode = 1;
  }
}
