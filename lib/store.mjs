import { createBrandFacts } from './brand-facts.mjs';
import { scheduleAccountHash } from './schedule-conflicts.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RequestError } from './request-error.mjs';
import { createMonitorStore } from './monitor-store.mjs';
import { createActivityLog } from './activity-log.mjs';
import { createWorkloadStore } from './workload.mjs';
import { getPlatform, platforms } from './platforms.mjs';
import { batchPlatforms, batchPreview, currentBatchPlan, validateDraftOrder } from './baijiahao-plan.mjs';
import { publicationLabels, publicationStatus } from './publication-status.mjs';
import { articleQuantity, beijingDay, needsExecution, publicationDay, queueTaskDay } from '../public/publication.mjs';
import { paginate } from '../public/queue-list.mjs';
import { publicationWordArticle } from './agent.mjs';

export const wordImportVersion = 3; // v1 pictures, v2 inline formatting, v3 native Word tables.

const statuses = new Set(['pending', 'prepared', 'published', 'failed']);
const statusNames = { pending: '待处理', prepared: '待发布', published: '已发布', failed: '需处理' };
const receiptNames = publicationLabels;
const bindingCheckLifetime = 15 * 60 * 1_000;

export { RequestError };

function requireObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new RequestError(400, '请求内容必须为 JSON 对象。');
  }
}

function field(value, label, maxLength, trim = true) {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new RequestError(400, `${label}应为 ${maxLength.toLocaleString('en-US')} 字符以内的文本。`);
  }
  return trim ? value.trim() : value;
}

export function readDraft(input) {
  requireObject(input);
  const title = field(input.title, '标题', 300);
  if (!title) throw new RequestError(400, '请输入稿件标题。');
  return {
    title,
    body: field(input.body, '正文', 250_000, false),
    summary: field(input.summary, '摘要', 3_000),
    keywords: field(input.keywords, '关键词', 1_000),
  };
}

function readJobPatch(input, job) {
  requireObject(input);
  const { status = job.status, url = job.url, note = job.note } = input;
  if (!statuses.has(status)) throw new RequestError(400, '请选择有效的任务状态。');
  const cleanUrl = field(url, '发布链接', 2_048);
  if (cleanUrl) {
    try {
      const parsed = new URL(cleanUrl);
      if (!/^https?:\/\//i.test(cleanUrl) || parsed.username || parsed.password) throw new Error();
    } catch {
      throw new RequestError(400, '请输入有效的 HTTP 或 HTTPS 文章链接。');
    }
  }
  if (status === 'published' && !cleanUrl) {
    throw new RequestError(400, '记录已发布状态时，请填写文章链接。');
  }
  return { status, url: cleanUrl, note: field(note, '备注', 3_000) };
}

function readManualJob(input) {
  const { platformId, quantity, status, day } = input;
  if (typeof platformId !== 'string' || !platformId) throw new RequestError(400, '请选择发布平台。');
  if (!Number.isSafeInteger(quantity) || quantity < 1) throw new RequestError(400, '篇数须为大于零的整数。');
  if (!['pending','published'].includes(status)) throw new RequestError(400, '请选择待手动发布或已发布。');
  const date = new Date(typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day) ? day + 'T00:00:00Z' : NaN);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) throw new RequestError(400, '请选择有效的日期。');
  if (status === 'published' && day > beijingDay(Date.now())) throw new RequestError(400, '实际发布日期请选择今天或更早的日期。');
  return { platformId, quantity, status, day, title:field(input.title, '任务名称', 300) || '手动发布' };
}

function withJobSnapshot(row) {
  if (!row) return undefined;
  return { ...row, snapshot: JSON.parse(row.snapshot) };
}

function jobSummary({ snapshot, ...data }) {
  return { ...data, title: snapshot.title };
}

const publicJob = row => jobSummary(withJobSnapshot(row));

function articleFields({ title, body, summary, keywords }) {
  return { title, body, summary, keywords };
}

const fingerprintOf = snapshot => createHash('sha256').update(snapshot).digest('hex');
const titleOrder = new Intl.Collator('zh-CN', {numeric:true,sensitivity:'base'});
const numberedTitle = /^\s*[0-9０-９]/u;
function compareBatchDrafts(a,b) {
  const aNumbered=numberedTitle.test(a.title), bNumbered=numberedTitle.test(b.title);
  if (aNumbered !== bNumbered) return aNumbered ? -1 : 1;
  return titleOrder.compare(a.title,b.title) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

function readAccountName(input) {
  requireObject(input);
  const rawName = input.accountName;
  const accountName = field(typeof rawName === 'string' ? rawName.trim() : rawName, '账号名称', 100, false);
  if (!accountName) throw new RequestError(400, '请输入账号名称。');
  return accountName;
}

function readCreatorUrl(input) {
  const value = field(input, '创作后台地址', 2048);
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password) throw new Error();
    return url.href;
  } catch {
    throw new RequestError(400, '请输入完整的 http 或 https 创作后台地址。');
  }
}

function platformDetails(row) {
  if (!row) return null;
  const builtin = getPlatform(row.id);
  return { ...(builtin || { shortName: row.name, description: '', publicUrl: null, skill: 'xyy-publish-' + row.id }),
    id: row.id, name: row.name, url: row.url, custom: !builtin, archived: !row.enabled };
}

function publicBinding({ accountId, checkedAt, ...binding }) {
  return {
    ...binding,
    ...(accountId ? { accountId } : {}),
    ...(checkedAt ? { checkedAt } : {}),
  };
}

function migrateAccountBindings(database) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const columns = new Set(database.prepare('PRAGMA table_info(account_bindings)').all().map(({ name }) => name));
    if (!columns.has('source')) {
      database.exec("ALTER TABLE account_bindings ADD COLUMN source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'chrome'))");
    }
    if (!columns.has('account_id')) database.exec('ALTER TABLE account_bindings ADD COLUMN account_id TEXT');
    if (!columns.has('checked_at')) database.exec('ALTER TABLE account_bindings ADD COLUMN checked_at TEXT');
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

export function openStore(databasePath, nowClock=Date.now) {
  if (databasePath !== ':memory:') mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  const database = new DatabaseSync(databasePath);
  let transactionDepth = 0;
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS drafts (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      summary TEXT NOT NULL,
      keywords TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS word_imports (
      file_hash TEXT PRIMARY KEY,
      draft_id TEXT NOT NULL REFERENCES drafts(id),
      media_version INTEGER NOT NULL DEFAULT 0,
      filename_title TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS replaced_word_sources (
      draft_id TEXT PRIMARY KEY REFERENCES drafts(id),
      filename_title TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS word_images (
      hash TEXT PRIMARY KEY,
      mime TEXT NOT NULL,
      bytes BLOB NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      draft_id TEXT NOT NULL REFERENCES drafts(id),
      platform_id TEXT NOT NULL,
      snapshot TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'prepared', 'published', 'failed')),
      url TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (draft_id, platform_id, fingerprint)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS account_bindings (
      platform_id TEXT PRIMARY KEY,
      account_name TEXT NOT NULL,
      bound_at TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'chrome')),
      account_id TEXT,
      checked_at TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS platform_catalog (
      id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, url TEXT NOT NULL UNIQUE,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS manual_jobs (
      id TEXT PRIMARY KEY, platform_id TEXT NOT NULL REFERENCES platform_catalog(id),
      title TEXT NOT NULL, quantity INTEGER NOT NULL CHECK (quantity > 0),
      status TEXT NOT NULL CHECK (status IN ('pending','published')), day TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      creation_hash TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    CREATE TABLE IF NOT EXISTS queue_runs (
      batch TEXT PRIMARY KEY, platform TEXT NOT NULL, account TEXT NOT NULL, account_name TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('waiting','running','attention','completed')),
      due INTEGER NOT NULL, owner INTEGER, message TEXT NOT NULL DEFAULT ''
    ) STRICT;
  `);
  migrateAccountBindings(database);
  const insertPlatform = database.prepare('INSERT INTO platform_catalog(id, name, url) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING');
  transaction(() => {
    if (!database.prepare('PRAGMA table_info(queue_runs)').all().some(c=>c.name==='retry_count')) {
      database.exec('ALTER TABLE queue_runs ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0');
    }
    for (const p of platforms) insertPlatform.run(p.id, p.name, p.url);
  });
  const listPlatforms = database.prepare('SELECT * FROM platform_catalog WHERE enabled = ? ORDER BY rowid');
  const findPlatform = database.prepare('SELECT * FROM platform_catalog WHERE id = ?');
  const similarPlatforms = database.prepare('SELECT * FROM platform_catalog WHERE name = ? OR url = ?');
  const enablePlatform = database.prepare('UPDATE platform_catalog SET enabled = ? WHERE id = ?');
  function requireActivePlatform(id) {
    const row = findPlatform.get(id);
    if (!row) throw new RequestError(404, '找不到这个平台。');
    if (!row.enabled) throw new RequestError(409, `「${row.name}」已移除，可在「新增平台」中恢复。`);
    return row;
  }
  transaction(() => {
    const columns = new Set(database.prepare('PRAGMA table_info(word_imports)').all().map(col => col.name));
    if (!columns.has('media_version')) {
      database.exec('ALTER TABLE word_imports ADD COLUMN media_version INTEGER NOT NULL DEFAULT 0');
    }
    if (!database.prepare('PRAGMA table_info(jobs)').all().some(col=>col.name==='published_at')) {
      database.exec('ALTER TABLE jobs ADD COLUMN published_at TEXT');
    }
    if (!database.prepare('PRAGMA table_info(drafts)').all().some(col=>col.name==='removed_on_publication')) {
      database.exec('ALTER TABLE drafts ADD COLUMN removed_on_publication INTEGER NOT NULL DEFAULT 0');
    }
    if (!database.prepare('PRAGMA table_info(drafts)').all().some(col=>col.name==='restored_job_set')) {
      database.exec('ALTER TABLE drafts ADD COLUMN restored_job_set TEXT');
    }
    if (!columns.has('filename_title')) database.exec('ALTER TABLE word_imports ADD COLUMN filename_title TEXT');
  });

  const draftColumns = 'id, title, body, summary, keywords, created_at AS createdAt, updated_at AS updatedAt';
  const jobFields = `id, draft_id AS draftId, platform_id AS platformId,
                      status, url, note, created_at AS createdAt, updated_at AS updatedAt, published_at AS publishedAt`;
  const jobColumns = jobFields + ', snapshot';
  const listDrafts = database.prepare(`
    SELECT ${draftColumns} FROM drafts WHERE deleted_at IS NULL ORDER BY updated_at DESC, rowid DESC
  `);
  const getDraft = database.prepare(`SELECT ${draftColumns} FROM drafts WHERE id = ? AND deleted_at IS NULL`);
  const activeDraftIds = database.prepare('SELECT id FROM drafts WHERE deleted_at IS NULL ORDER BY id');
  const insertDraft = database.prepare(`
    INSERT INTO drafts (id, title, body, summary, keywords, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const findWordDraft = database.prepare(`
    SELECT ${draftColumns}, media_version AS mediaVersion, filename_title AS sourceTitle FROM drafts JOIN word_imports ON word_imports.draft_id = drafts.id
    WHERE file_hash = ? AND deleted_at IS NULL
  `);
  const linkWordDraft = database.prepare(`
    INSERT INTO word_imports (file_hash, draft_id, media_version, filename_title) VALUES (?, ?, ?, ?)
    ON CONFLICT(file_hash) DO UPDATE SET draft_id = excluded.draft_id, media_version = excluded.media_version,
      filename_title = excluded.filename_title
  `);
  // The hash points to the latest import. A restored older draft still needs its own title provenance.
  const preserveWordSource = database.prepare(`INSERT OR IGNORE INTO replaced_word_sources(draft_id,filename_title)
    SELECT draft_id,filename_title FROM word_imports WHERE file_hash=? AND draft_id<>?`);
  const wordSource = database.prepare(`SELECT filename_title AS filenameTitle FROM word_imports WHERE draft_id = $id
    UNION ALL SELECT filename_title FROM replaced_word_sources WHERE draft_id = $id LIMIT 1`);
  const insertImage = database.prepare('INSERT INTO word_images (hash, mime, bytes) VALUES (?, ?, ?) ON CONFLICT(hash) DO NOTHING');
  const getImage = database.prepare('SELECT mime, bytes FROM word_images WHERE hash = ?');
  const imageExists = database.prepare('SELECT 1 FROM word_images WHERE hash=?');
  const restoreWordBody = database.prepare('UPDATE drafts SET body = ? WHERE id = ? AND deleted_at IS NULL');
  const updateDraft = database.prepare(`
    UPDATE drafts SET title = $title, body = $body, summary = $summary, keywords = $keywords,
      updated_at = $now, deleted_at = NULL, removed_on_publication = 0
    WHERE id = $id AND (deleted_at IS NULL OR (removed_on_publication = 1 AND
      (title, body, summary, keywords) != ($title, $body, $summary, $keywords)))
  `);
  const deleteDraft = database.prepare('UPDATE drafts SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL');
  const retireDraft = database.prepare('UPDATE drafts SET deleted_at = ?, removed_on_publication = 1 WHERE id = ? AND deleted_at IS NULL AND restored_job_set IS NOT ?');
  const activeVersions = `SELECT ${jobFields}, fingerprint FROM jobs WHERE draft_id IN
    (SELECT id FROM drafts WHERE deleted_at IS NULL)`;
  const allActiveVersions = database.prepare(activeVersions);
  const channelVersions = database.prepare(activeVersions + ' AND platform_id = ?');
  const versionsForDraft = database.prepare(activeVersions + ' AND draft_id = ?');
  const listJobs = database.prepare(`SELECT ${jobColumns} FROM jobs ORDER BY created_at DESC, rowid DESC`);
  const listJobSummaries = database.prepare(`SELECT ${jobFields}, json_extract(snapshot, '$.title') AS title
    FROM jobs ORDER BY created_at DESC, rowid DESC`);
  const getJob = database.prepare(`SELECT ${jobColumns} FROM jobs WHERE id = ?`);
  const taskFingerprint = database.prepare('SELECT fingerprint FROM jobs WHERE id=?');
  const getJobByFingerprint = database.prepare(`
    SELECT ${jobColumns} FROM jobs WHERE draft_id = ? AND platform_id = ? AND fingerprint = ?
  `);
  const insertJob = database.prepare(`
    INSERT INTO jobs (id, draft_id, platform_id, snapshot, fingerprint, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
    ON CONFLICT (draft_id, platform_id, fingerprint) DO NOTHING
  `);
  const updateJob = database.prepare(`UPDATE jobs SET status=?, url=?, note=?, updated_at=?, published_at=? WHERE id=?`);
  const removeJob = database.prepare('DELETE FROM jobs WHERE id = ?');
  const manualColumns = `id, 'manual' AS kind, platform_id AS platformId, title, quantity, status, day,
    created_at AS createdAt, updated_at AS updatedAt, 'manual-' || version AS revision`;
  const listManual = database.prepare(`SELECT ${manualColumns} FROM manual_jobs ORDER BY created_at DESC, rowid DESC`);
  const getManual = database.prepare(`SELECT ${manualColumns} FROM manual_jobs WHERE id = ?`);
  const manualCreation = database.prepare('SELECT creation_hash AS hash FROM manual_jobs WHERE id = ?');
  const insertManual = database.prepare(`INSERT INTO manual_jobs
    (id, platform_id, title, quantity, status, day, created_at, updated_at, creation_hash)
    VALUES ($id, $platformId, $title, $quantity, $status, $day, $now, $now, $hash)`);
  const updateManual = database.prepare(`UPDATE manual_jobs SET platform_id=$platformId, title=$title, quantity=$quantity,
    status=$status, day=$day, updated_at=$now, version=version+1 WHERE id=$id`);
  const removeManual = database.prepare('DELETE FROM manual_jobs WHERE id = ?');
  const bindingColumns = `platform_id AS platformId, account_name AS accountName,
                          bound_at AS boundAt, source, account_id AS accountId, checked_at AS checkedAt`;
  const listBindings = database.prepare(`SELECT ${bindingColumns} FROM account_bindings ORDER BY platform_id`);
  const upsertBinding = database.prepare(`
    INSERT INTO account_bindings (platform_id, account_name, bound_at, source, account_id, checked_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (platform_id) DO UPDATE SET
      account_name = excluded.account_name,
      bound_at = CASE WHEN account_bindings.source = excluded.source AND (
        account_bindings.account_id = excluded.account_id OR
        (account_bindings.account_id IS NULL AND excluded.account_id IS NULL
          AND account_bindings.account_name = excluded.account_name)
      ) THEN account_bindings.bound_at ELSE excluded.bound_at END,
      source = excluded.source,
      account_id = excluded.account_id,
      checked_at = excluded.checked_at
    WHERE account_bindings.source = 'manual'
       OR (excluded.source = 'chrome' AND excluded.checked_at >= account_bindings.checked_at)
    RETURNING ${bindingColumns}
  `);
  const removeBinding = database.prepare('DELETE FROM account_bindings WHERE platform_id = ?');
  const batchTables = new Map(batchPlatforms.map(platformId => {
    const table = platformId + '_batches';
    database.exec(`CREATE TABLE IF NOT EXISTS ${table} (
      id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL UNIQUE, plan TEXT NOT NULL, created_at TEXT NOT NULL
    ) STRICT`);
    return [platformId, {
      members: database.prepare(`SELECT json_extract(s.value,'$.taskId') AS task,
        COALESCE(json_extract(s.value,'$.scheduledAt'),json_extract(b.plan,'$.firstAt')) AS plannedAt
        FROM ${table} b,json_each(b.plan,'$.slots') s ORDER BY b.created_at,b.rowid`),
      list: database.prepare(`SELECT id, created_at AS createdAt, json_extract(plan,'$.firstAt') AS firstAt,
        json_array_length(plan,'$.slots') AS size, json_extract(plan,'$.slots[0].title') AS firstTitle
        FROM ${table} ORDER BY created_at DESC, rowid DESC`),
      byId: database.prepare(`SELECT plan FROM ${table} WHERE id = ?`),
      byFingerprint: database.prepare(`SELECT plan FROM ${table} WHERE fingerprint = ?`),
      byTask: database.prepare(`SELECT id FROM ${table} WHERE EXISTS (
        SELECT 1 FROM json_each(plan, '$.slots') AS slot WHERE json_extract(slot.value, '$.taskId') = ?
      ) ORDER BY id`),
      updatePlan: database.prepare(`UPDATE ${table} SET plan = ? WHERE id = ?`),
      insert: database.prepare(`INSERT INTO ${table} (id, fingerprint, plan, created_at) VALUES (?, ?, ?, ?)`),
    }];
  }));
  function publicationLookup(receipts) {
    const reports = new Map(receipts.map(r=>[r.task,r]));
    const planned = new Map([...batchTables.values()].flatMap(table=>table.members.all().map(row=>[row.task,row.plannedAt])));
    return job => {
      const status = publicationStatus(job,reports.get(job.id),planned.has(job.id));
      if (status.state === 'planned' && planned.get(job.id)) status.plannedDay = beijingDay(planned.get(job.id));
      return status;
    };
  }

  function* queueRows(withSnapshot = false) {
    yield* (withSnapshot ? listJobs : listJobSummaries).iterate();
    yield* listManual.iterate();
  }
  const newestFirst = (a, b) => b.createdAt.localeCompare(a.createdAt);

  function publicationJobs(receipts) {
    const statusOf = publicationLookup(receipts);
    return [...queueRows()].sort(newestFirst).map(job=>({...job,publication:statusOf(job)}));
  }

  // Restoring a manually deleted draft after its jobs finished must survive the next queue refresh.
  const jobSetKey = jobs => fingerprintOf(jobs.map(job => job.id).sort().join(','));

  // Only the editable source is retired. Task snapshots and their receipt journals have independent lifetimes.
  function retirePublishedSources(receipts, draftId) {
    const versions = draftId ? versionsForDraft.all(draftId) : allActiveVersions.all();
    const reports = new Map(receipts.map(receipt=>[receipt.task,receipt]));
    for (const [id, tasks] of Map.groupBy(versions, job=>job.draftId)) {
      if (!tasks.every(job=>publicationStatus(job,reports.get(job.id)).state==='published')) continue;
      const draft = getDraft.get(id);
      const current = fingerprintOf(JSON.stringify(articleFields(draft)));
      if (tasks.some(job=>job.fingerprint===current)) retireDraft.run(new Date(nowClock()).toISOString(),id,jobSetKey(tasks));
    }
  }

  function batchTable(platformId) {
    const table = batchTables.get(platformId);
    if (!table) throw new RequestError(404, '此渠道尚未接入批量排期。');
    return table;
  }

  function transaction(action) {
    // A resident delegation includes batch creation and queue start in the same quota decision.
    const nested = transactionDepth > 0 || database.isTransaction;
    database.exec(nested ? 'SAVEPOINT workbench_operation' : 'BEGIN IMMEDIATE');
    transactionDepth++;
    try {
      const result = action();
      database.exec(nested ? 'RELEASE workbench_operation' : 'COMMIT');
      return result;
    } catch (error) {
      database.exec(nested ? 'ROLLBACK TO workbench_operation; RELEASE workbench_operation' : 'ROLLBACK');
      throw error;
    } finally {
      transactionDepth--;
    }
  }

  function articleFromWord(draft,word) {
    if(draft.title!==word.sourceTitle||draft.body!==word.sourceBody)throw new RequestError(409,'稿件在 Word 交付期间有更新，请用当前修订继续。');
    for(const image of word.images)insertImage.run(image.hash,image.mime,image.bytes);
    return {...articleFields(draft),title:word.title,body:word.body,wordPath:word.path,wordSha256:word.sha256};
  }
  function jobsFromDraft(draftId, platformIds, word) {
    for (const id of new Set(platformIds)) requireActivePlatform(id);
    const draft = getDraft.get(draftId);
    if (!draft) throw new RequestError(404, '找不到这篇稿件。');
    const article = articleFields(draft);
    if (!article.body.trim()) throw new RequestError(400, '创建发布任务前，请填写稿件正文。');
    // A previously frozen task for the same source version must still be reused.
    const sourceSnapshot = JSON.stringify(article);
    const fingerprint = fingerprintOf(sourceSnapshot);
    const source = platformIds.some(id => batchPlatforms.includes(id)) ? wordSource.get({id:draftId}) : null;
    const now = new Date().toISOString();
    let createdCount = 0;
    const jobs = [];
    for (const platformId of new Set(platformIds)) {
      let output = batchPlatforms.includes(platformId) && source ? publicationWordArticle(article, source.filenameTitle) : article;
      if(word)output=articleFromWord(draft,word);
      if (!output.body.trim()) throw new RequestError(400, '这份 Word 去除重复标题后没有正文，请补充文字或配图。');
      const snapshot = output === article ? sourceSnapshot : JSON.stringify(output);
      const inserted = insertJob.run(randomUUID(), draftId, platformId, snapshot, fingerprint, now, now);
      createdCount += Number(inserted.changes);
      jobs.push(publicJob(getJobByFingerprint.get(draftId, platformId, fingerprint)));
    }
    return { jobs, createdCount };
  }

  function createDraft(input) {
    const { title, body, summary, keywords } = readDraft(input);
    const id = randomUUID();
    const now = new Date().toISOString();
    insertDraft.run(id, title, body, summary, keywords, now, now);
    return getDraft.get(id);
  }

  function jobDetails(id, ifMatch) {
    const job = withJobSnapshot(getJob.get(id)) ?? getManual.get(id);
    if (!job) throw new RequestError(404, '找不到这条发布任务，可能已被删除。');
    const batches = job.kind === 'manual' ? null : batchTables.get(job.platformId);
    const batchIds = batches ? batches.byTask.all(id).map(row => row.id) : [];
    const revision = job.revision || createHash('sha256').update(JSON.stringify([job.id, job.status, job.url, job.note, job.updatedAt, batchIds])).digest('hex');
    if (ifMatch && ifMatch !== '*' && !ifMatch.split(',').some(tag => tag.trim() === '"' + revision + '"')) {
      throw new RequestError(412, '任务或关联排期已更新，请重新读取后核对。');
    }
    return { ...job, title: job.title ?? job.snapshot.title, batchIds, revision };
  }

  const workload=createWorkloadStore(database,transaction);
  const logs=createActivityLog(database,transaction,nowClock);
  database.exec(`CREATE TABLE IF NOT EXISTS resident_output_links(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;`);
  const residentLinks={
    get:key=>database.prepare('SELECT value FROM resident_output_links WHERE key=?').get(key)?.value,
    put:(key,value)=>database.prepare('INSERT OR IGNORE INTO resident_output_links VALUES(?,?)').run(key,value),
    wordOrigin:hash=>database.prepare('SELECT draft_id AS id FROM word_imports WHERE file_hash=?').get(hash),
  };
  return {
    residentLinks,
    brandFacts:createBrandFacts(database,transaction,nowClock),
    db:database,queueTransaction: transaction,workload,logs,monitor:createMonitorStore(database,transaction),
    platform: id => platformDetails(findPlatform.get(id)),
    platforms: (archived = false) => listPlatforms.all(archived ? 0 : 1).map(platformDetails),
    requireActivePlatform,
    addPlatform(input) {
      requireObject(input);
      const name = field(input.name, '平台名称', 60);
      if (!name) throw new RequestError(400, '请填写平台名称。');
      const url = readCreatorUrl(input.url);
      return transaction(() => {
        const matches = similarPlatforms.all(name, url);
        if (matches.length) {
          const existing = matches[0];
          if (matches.length === 1 && !existing.enabled && existing.url === url && existing.name === name) {
            enablePlatform.run(1, existing.id);
            return platformDetails(findPlatform.get(existing.id));
          }
          throw new RequestError(409, existing.enabled ? `名称或后台地址已用于「${existing.name}」。` : `「${existing.name}」已移除，可从列表恢复。`);
        }
        const host = new URL(url).hostname.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 64);
        const base = 'custom-' + host;
        const id = findPlatform.get(base) ? base + '-' + randomUUID() : base;
        insertPlatform.run(id, name, url);
        return platformDetails(findPlatform.get(id));
      });
    },
    setPlatformEnabled(id, enabled) {
      return transaction(() => {
        const row = findPlatform.get(id);
        if (!row) throw new RequestError(404, '找不到这个平台。');
        if (!enabled && database.prepare("SELECT 1 FROM queue_runs WHERE platform = ? AND state IN ('waiting','running') LIMIT 1").get(id)) {
          throw new RequestError(409, '此平台有已委托的排期。可在发布队列撤回等待中的委托，或等正在执行的批次完成后移除。');
        }
        enablePlatform.run(enabled ? 1 : 0, id);
        return platformDetails(findPlatform.get(id));
      });
    },
    verifiedBinding(platform) {
      if (!findPlatform.get(platform)?.enabled) return;
      return listBindings.all().find(row => row.platformId === platform && row.source === 'chrome');
    },
    queueRuns() { return database.prepare('SELECT * FROM queue_runs ORDER BY due, rowid').all(); },
    queueRun(batch) { return database.prepare('SELECT * FROM queue_runs WHERE batch=?').get(batch); },
    startQueueRun({ batch, platform, account, accountName, due }) {
      database.prepare(`INSERT INTO queue_runs(batch,platform,account,account_name,state,due) VALUES(?,?,?,?,'waiting',?)
        ON CONFLICT(batch) DO UPDATE SET state='waiting',due=excluded.due,owner=NULL,message='',retry_count=0
        WHERE queue_runs.state='attention' AND queue_runs.account=excluded.account`).run(batch, platform, account, accountName, due);
    },
    transitionQueueRun(batch, from, to, message = '', owner = null) {
      return database.prepare(`UPDATE queue_runs SET state=?,message=?,owner=? WHERE batch=? AND state=?
        AND (? != 'running' OR NOT EXISTS (SELECT 1 FROM queue_runs other WHERE other.platform=queue_runs.platform AND other.state='running'))`)
        .run(to, message, owner, batch, from, to).changes === 1;
    },
    retryQueueRun(batch, from, due, attempt, message) {
      return database.prepare("UPDATE queue_runs SET state='waiting',due=?,retry_count=?,message=?,owner=NULL WHERE batch=? AND state=?")
        .run(due,attempt,message,batch,from).changes === 1;
    },
    cancelWaitingRun(batch) {
      // command() runs this and the removal in the same queue transaction.
      const removed=database.prepare("DELETE FROM queue_runs WHERE batch=? AND state='waiting'").run(batch).changes===1;
      if(removed && database.prepare("SELECT 1 FROM resident_output_links WHERE key LIKE 'batch:%' AND value=? LIMIT 1").get(batch))
        residentLinks.put('withdrawn-batch:'+batch,'withdrawn');
      return removed;
    },
    publicationJobs, publicationLookup,
    activeDraftIds() { return activeDraftIds.all().map(row=>row.id); },
    retirePublishedDrafts(receipts) { return transaction(()=>retirePublishedSources(receipts)); },
    platformCatalog() {
      const active = this.platforms();
      const ids = new Set(active.map(p => p.id));
      return { platforms: active, removedPlatforms: this.platforms(true),
        bindings: listBindings.all().filter(b => ids.has(b.platformId)).map(publicBinding) };
    },
    workspace(receipts = []) {
      return {
        drafts: listDrafts.all(), jobs: publicationJobs(receipts), ...this.platformCatalog(),
        baijiahaoBatches: batchTable('baijiahao').list.all(), toutiaoBatches: batchTable('toutiao').list.all(),
      };
    },

    bindAccount(platformId, input) {
      requireActivePlatform(platformId);
      if (!getPlatform(platformId)) throw new RequestError(409, '此平台尚未接入账号核验。');
      const accountName = readAccountName(input);
      const binding = upsertBinding.get(platformId, accountName, new Date().toISOString(), 'manual', null, null);
      if (!binding) throw new RequestError(409, '这个平台已有 Chrome 核验的账号，请在 Chrome 中重新核验后改绑。');
      return publicBinding(binding);
    },

    bindVerifiedAccount(platformId, input) {
      requireActivePlatform(platformId);
      if (!getPlatform(platformId)) throw new RequestError(409, '此平台尚未接入账号核验。');
      const accountName = readAccountName(input);
      const accountId = field(input.accountId ?? undefined, '账号 ID', 160) || null;
      const checkedAt = input.checkedAt;
      const now = new Date();
      const checked = new Date(typeof checkedAt === 'string' ? checkedAt : NaN);
      const age = now - checked;
      if (!Number.isFinite(age) || age < 0 || age >= bindingCheckLifetime || checked.toISOString() !== checkedAt) {
        throw new RequestError(400, '请在 Chrome 中重新核验此平台账号。');
      }
      const binding = upsertBinding.get(platformId, accountName, now.toISOString(), 'chrome', accountId, checkedAt);
      if (!binding) throw new RequestError(409, '此账号已有更新的核验结果，请重新核验。');
      return publicBinding(binding);
    },

    unbindAccount(platformId) {
      requireActivePlatform(platformId);
      removeBinding.run(platformId);
    },

    createDraft,

    drafts(query = '') {
      const term = query.trim().toLocaleLowerCase();
      const all = listDrafts.all();
      const drafts = term ? all.filter(draft => [draft.title, draft.keywords, draft.summary, draft.body]
        .some(value => value.toLocaleLowerCase().includes(term))) : all;
      return { drafts, total: all.length };
    },

    draft(id) {
      const draft = getDraft.get(id);
      if (!draft) throw new RequestError(404, '找不到这篇稿件，可能已被删除。');
      return draft;
    },

    hasOtherDraftTitle(title, exceptId) {
      return Boolean(database.prepare('SELECT 1 FROM drafts WHERE deleted_at IS NULL AND title=? COLLATE NOCASE AND id IS NOT ? LIMIT 1').get(title, exceptId ?? null));
    },

    trashedDrafts(query, page) {
      const size = 25;
      const condition = "deleted_at IS NOT NULL AND removed_on_publication=0 AND instr(lower(title), lower(?))>0";
      const total = database.prepare('SELECT count(*) AS n FROM drafts WHERE '+condition).get(query).n;
      const pages = Math.max(1, Math.ceil(total / size));
      const current = Math.max(1, Math.min(pages, Number.isSafeInteger(page) ? page : 1));
      const drafts = database.prepare('SELECT id,title,deleted_at AS deletedAt FROM drafts WHERE '+condition+
        ' ORDER BY deleted_at DESC,rowid DESC LIMIT ? OFFSET ?').all(query,size,(current-1)*size);
      return {drafts, total, page:current, pages};
    },

    trashedDraft(id) {
      const draft = database.prepare(`SELECT ${draftColumns},deleted_at AS deletedAt FROM drafts
        WHERE id=? AND deleted_at IS NOT NULL AND removed_on_publication=0`).get(id);
      if (!draft) throw new RequestError(404, '回收站中没有这篇稿件。');
      return draft;
    },

    restoreDraft(id, deletedAt, receipts) {
      if (typeof deletedAt !== 'string' || !deletedAt) throw new RequestError(400, '请先读取回收站中的稿件。');
      return transaction(() => {
        const active = getDraft.get(id);
        if (active) return active;
        const draft = this.trashedDraft(id);
        if (draft.deletedAt !== deletedAt) throw new RequestError(409, '删除记录已变化，请重新查看后恢复。');
        const jobs = database.prepare(`SELECT ${jobFields} FROM jobs WHERE draft_id=?`).all(id);
        const reports = new Map(receipts.map(r => [r.task,r]));
        const finished = jobs.length && jobs.every(job => publicationStatus(job,reports.get(job.id)).state === 'published');
        database.prepare('UPDATE drafts SET deleted_at=NULL, restored_job_set=? WHERE id=?')
          .run(finished ? jobSetKey(jobs) : null,id);
        return getDraft.get(id);
      });
    },

    completedWordDraft(hash) {
      const existing = findWordDraft.get(hash);
      return existing?.mediaVersion >= wordImportVersion ? getDraft.get(existing.id) : undefined;
    },

    wordImage(hash) {
      const image = getImage.get(hash);
      if (!image) throw new RequestError(404, '找不到这张稿件配图。');
      return image;
    },
    hasWordImage(hash) {return Boolean(imageExists.get(hash));},

    importWordDraft(hash, article, { originalBody, unformattedBody = article.body, legacyBody, images, imageCount, mediaVersion, warning }) {
      return transaction(() => {
        const existing = findWordDraft.get(hash);
        if (existing && (existing.mediaVersion >= wordImportVersion || existing.mediaVersion > mediaVersion)) {
          return { created: false, draft: getDraft.get(existing.id), ...(warning && { warning }) };
        }
        const needsImages = existing && existing.mediaVersion < 1 && imageCount > 0;
        const tableUpgrade=existing?.mediaVersion===2 && legacyBody!==undefined && legacyBody!==article.body;
        const needsFormat = existing && mediaVersion >= wordImportVersion && (existing.mediaVersion<2 ? article.body!==unformattedBody : tableUpgrade);
        const update = (needsImages || needsFormat) && existing.body !== article.body;
        const untouched=tableUpgrade ? existing.body===legacyBody : existing?.body===unformattedBody || (existing?.mediaVersion<1 && existing.body===originalBody);
        if (update && !untouched) {
          throw new RequestError(409, '这篇稿件入库后已改过正文，无法自动对齐原稿格式或配图。现有稿件已保留。');
        }
        const draft = existing ?? createDraft(article);
        for (const image of images) insertImage.run(image.hash, image.mime, image.bytes);
        const restored = Boolean(update && needsImages && existing.body !== unformattedBody);
        const formattingRestored = Boolean(update && needsFormat);
        if (update) restoreWordBody.run(field(article.body, '正文', 250_000, false), existing.id);
        const filenameTitle = existing && existing.title !== article.title ? null : existing?.sourceTitle ?? article.filenameTitle ?? null;
        preserveWordSource.run(hash,draft.id);
        linkWordDraft.run(hash, draft.id, mediaVersion, filenameTitle);
        const message = warning || (formattingRestored ? '已从原 Word 恢复正文格式。' : '');
        return { created: !existing, restored, formattingRestored, imageCount,
          ...(message && { warning: message }), draft: getDraft.get(draft.id) };
      });
    },

    updateDraft(id, input) {
      // An already-open editor can save a changed version after automatic retirement. An explicitly deleted draft requires restoration first.
      const result = updateDraft.run({ ...readDraft(input), id, now:new Date().toISOString() });
      if (!result.changes) throw new RequestError(404, '找不到这篇稿件。');
      return getDraft.get(id);
    },

    deleteDraft(id) {
      const result = deleteDraft.run(new Date().toISOString(), id);
      if (!result.changes) throw new RequestError(404, '找不到这篇稿件。');
    },

    createJobs(input) {
      requireObject(input);
      const { draftId, platformIds } = input;
      if (typeof draftId !== 'string' || !draftId) throw new RequestError(400, '请选择一篇稿件。');
      if (!Array.isArray(platformIds) || !platformIds.length || platformIds.some(id => typeof id !== 'string' || !findPlatform.get(id))) {
        throw new RequestError(400, '请选择工作台内的发布平台。');
      }

      return transaction(() => jobsFromDraft(draftId, platformIds));
    },

    createManualJob(input) {
      requireObject(input);
      const values = readManualJob(input);
      const id = input.requestId ?? randomUUID();
      if (typeof id !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(id)) throw new RequestError(400, '无效的登记编号。');
      const hash = fingerprintOf(JSON.stringify(values));
      return transaction(() => {
        const existing = manualCreation.get(id);
        if (existing?.hash === hash) return { job:getManual.get(id), created:false };
        if (existing || getJob.get(id)) throw new RequestError(409, '此登记编号已使用，请重新打开表单。');
        requireActivePlatform(values.platformId);
        insertManual.run({ ...values, id, now:new Date().toISOString(), hash });
        return { job:getManual.get(id), created:true };
      });
    },

    jobs({ q = '', platform = '', status = 'all', receipts = [], view = '', day = '', page = 1 } = {}) {
      if (platform && !findPlatform.get(platform)) throw new RequestError(400, '请选择工作台内的渠道。');
      if (view && !['work','history'].includes(view)) throw new RequestError(400, '请选择有效的队列视图。');
      if (day && (!view || !/^\d{4}-\d{2}-\d{2}$/.test(day))) throw new RequestError(400, '请选择有效的记录日期。');
      // Older clients can still query by the Agent's receipt type.
      const receiptFilter = ['scheduled','submitted','manual'].includes(status);
      if (status !== 'all' && !receiptFilter && !statuses.has(status) && !Object.hasOwn(receiptNames, status)) throw new RequestError(400, '请选择有效的任务状态。');
      const term = q.trim().toLocaleLowerCase();
      const counts = { all: 0, pending: 0, prepared: 0, published: 0, failed: 0 };
      const jobs = [];
      const catalog = term ? new Map([...this.platforms(), ...this.platforms(true)].map(p => [p.id, p])) : null;
      const byTask = new Map(receipts.map(r => [r.task, r]));
      const statusOf = publicationLookup(receipts);
      const today = { day: beijingDay(Date.now()), byPlatform: {} };
      const batchIds = new Set();
      let total = 0;
      let unfinished = 0;
      let matchedArticles = 0;
      for (const row of queueRows(Boolean(term))) {
        total++;
        const receipt = byTask.get(row.id);
        const publication = statusOf(row);
        const effective = publication.state;
        const open = needsExecution(effective);
        if (open) unfinished++;
        if (view === 'work' && effective === 'published' && publicationDay(publication) === today.day) {
          today.byPlatform[row.platformId] = (today.byPlatform[row.platformId] || 0) + articleQuantity(row);
        }
        if ((view === 'work' && !open) || (view === 'history' && open)) continue;
        if (platform && row.platformId !== platform) continue;
        if (day && queueTaskDay(row,publication) !== day) continue;
        let summary = row;
        if (term) {
          const manual = row.kind === 'manual';
          const job = manual ? row : withJobSnapshot(row);
          const channel = catalog.get(job.platformId);
          const fields = [job.id, job.platformId, channel.name, channel.shortName, channel.description, statusNames[job.status],
            receiptNames[effective], job.note, job.url, ...(manual ? [job.title, '手动发布', job.day] : Object.values(job.snapshot))];
          if (!fields.some(value => value?.toLocaleLowerCase().includes(term))) continue;
          summary = manual ? job : jobSummary(job);
        }
        counts.all++;
        counts[effective] = (counts[effective] || 0) + 1;
        if (status === 'all' || status === effective || (receiptFilter && receipt?.state===status)) {
          jobs.push({...summary,publication,...(receipt && {receipt})});
          matchedArticles += articleQuantity(row);
          if (view === 'history' && receipt?.batch) batchIds.add(receipt.batch);
        }
      }
      if (!view) return { jobs:jobs.sort(newestFirst), total, counts, unfinished };
      if (view === 'history') {
        const recordTime = p => Date.parse(p.state === 'withdrawn' || p.source === 'manual' ? p.updatedAt : p.at) || 0;
        jobs.sort((a, b) => (publicationDay(b.publication) || '').localeCompare(publicationDay(a.publication) || '')
          || recordTime(b.publication) - recordTime(a.publication));
      } else {
        const priority = { failed: 0, awaiting_receipt: 1 };
        jobs.sort((a, b) => (priority[a.publication.state] ?? 2) - (priority[b.publication.state] ?? 2) || newestFirst(a,b));
      }
      const { items, ...paging } = paginate(jobs, page, 10);
      return { jobs: items, ...paging, matchedArticles, total, counts, unfinished, ...(view === 'work' ? { today } : { batchIds: [...batchIds] }) };
    },

    job: jobDetails,
    queuedJobMatchesDraft(id,draft) {
      return taskFingerprint.get(id)?.fingerprint===fingerprintOf(JSON.stringify(articleFields(draft)));
    },
    // Receipt and run admission belong to the caller's queue transaction.
    // Keep the original task ID and source fingerprint when preparing an existing local task for the publisher.
    prepareQueuedWord(id,word) {
      return transaction(()=>{
        const job=withJobSnapshot(getJob.get(id)),draft=job&&getDraft.get(job.draftId);
        if(!draft||!['pending','prepared'].includes(job.status)||job.url||!this.queuedJobMatchesDraft(id,draft))
          throw new RequestError(409,'待交付的队列快照与当前可发库稿不一致。');
        const article=articleFromWord(draft,word);
        if(!article.body.trim())throw new RequestError(400,'交付的 Word 没有正文。');
        if(JSON.stringify(job.snapshot)!==JSON.stringify(article))database.prepare('UPDATE jobs SET snapshot=?,updated_at=? WHERE id=?')
          .run(JSON.stringify(article),new Date(nowClock()).toISOString(),id);
        return publicJob(getJob.get(id));
      });
    },
    savedBatches(platformId) { return batchTable(platformId).list.all(); },
    batchArticles(platformId,receipts = []) {
      requireActivePlatform(platformId);
      const used = new Set(batchTable(platformId).members.all().map(row=>row.task));
      for (const receipt of receipts) used.add(receipt.task);
      const usedVersions=new Map();
      for (const job of channelVersions.all(platformId)) {
        if (!used.has(job.id) && job.status!=='published' && !job.url) continue;
        if (!usedVersions.has(job.draftId)) usedVersions.set(job.draftId,new Set());
        usedVersions.get(job.draftId).add(job.fingerprint);
      }
      return listDrafts.all().filter(draft=>draft.body.trim()).sort(compareBatchDrafts).map(draft=>{
        const versions=usedVersions.get(draft.id);
        const canFill=!versions || !versions.has(fingerprintOf(JSON.stringify(articleFields(draft))));
        return {id:draft.id,title:draft.title,canFill};
      });
    },
    residentPublicationArticle(id) {
      const draft=this.draft(id),source=wordSource.get({id});
      return source?publicationWordArticle(draft,source.filenameTitle):draft;
    },

    createBaijiahaoBatch(input) { return this.createBatch('baijiahao', input); },
    baijiahaoBatch(id) { return this.batch('baijiahao', id); },

    createBatch(platformId, input, residentKey, wordArticles) {
      const table = batchTable(platformId);
      requireObject(input);
      const source = residentKey ? 'resident' : undefined;
      validateDraftOrder(input.draftIds, platformId, source);
      return transaction(() => {
        const linked=residentKey && residentLinks.get(residentKey);
        if(linked)return {batch:this.batch(platformId,linked),created:false};
        const jobs = input.draftIds.map(id => jobsFromDraft(id, [platformId],wordArticles?.get(id)).jobs[0]);
        const slots = jobs.map(({ id, draftId, title }) => ({ taskId: id, draftId, title }));
        const preview = batchPreview(input.firstAt, slots, platformId, {source,
          ...(residentKey && {intervalMinutes:input.intervalMinutes,scheduleAfter:input.scheduleAfter})});
        const fingerprint = createHash('sha256').update(JSON.stringify([preview.firstAt, jobs.map(j => j.id)])).digest('hex');
        const existing = table.byFingerprint.get(fingerprint);
        if (existing) {
          if(residentKey)throw new RequestError(409,'这组稿件已有其他排期。');
          return { batch: currentBatchPlan(JSON.parse(existing.plan)), created: false };
        }
        if (jobs.some(job => job.status === 'published' || job.url)) throw new RequestError(409, `所选版本已有${getPlatform(platformId).name}发布记录，请更换该稿件。`);
        const batch = { ...preview, id: randomUUID(), createdAt: new Date().toISOString() };
        const accountHash = scheduleAccountHash(this.verifiedBinding(platformId));
        if (accountHash) batch.scheduleAccountHash = accountHash;
        table.insert.run(batch.id, fingerprint, JSON.stringify(batch), batch.createdAt);
        if(residentKey)residentLinks.put(residentKey,batch.id);
        return { batch, created: true };
      });
    },

    batch(platformId, id) {
      const result = batchTable(platformId).byId.get(id);
      if (!result) throw new RequestError(404, `找不到这批${getPlatform(platformId).name}排期。`);
      return currentBatchPlan(JSON.parse(result.plan));
    },

    updateJob(id, input, ifMatch, receipts = []) {
      return transaction(() => {
        const job = jobDetails(id, ifMatch);
        if (job.kind === 'manual') {
          requireObject(input);
          const completing = job.status === 'pending' && input.status === 'published';
          const values = readManualJob({ ...job, day:completing ? beijingDay(Date.now()) : job.day, ...input });
          if (values.platformId !== job.platformId) requireActivePlatform(values.platformId);
          updateManual.run({ ...values, id, now:new Date().toISOString() });
          return getManual.get(id);
        }
        const { status, url, note } = readJobPatch(input, job);
        const now = new Date().toISOString();
        const publishedAt = status === 'published' ? (job.status === 'published' ? job.publishedAt : now) : null;
        updateJob.run(status, url, note, now, publishedAt, id);
        retirePublishedSources(receipts,job.draftId);
        return publicJob(getJob.get(id));
      });
    },

    deleteJob(id, ifMatch, receipts = []) {
      return transaction(() => {
        const job = jobDetails(id, ifMatch);
        if (job.platformId==='bilibili' && job.kind!=='manual') {
          const running = database.prepare("SELECT 1 FROM sqlite_schema WHERE name='bilibili_editor_leases'").get() &&
            database.prepare('SELECT 1 FROM bilibili_editor_leases WHERE task=?').get(id);
          if (running || receipts.some(r=>r.task===id && r.state==='awaiting_receipt'))
            throw new RequestError(409,'这篇 B 站稿件正在处理或等待投稿回执，请在原任务核对后再移除。');
        }
        if (job.kind === 'manual') {
          removeManual.run(id);
          return;
        }
        const batches = batchTables.get(job.platformId);
        for (const batchId of job.batchIds) {
          const plan = JSON.parse(batches.byId.get(batchId).plan);
          plan.removedTaskIds = [...(plan.removedTaskIds ?? []), id];
          batches.updatePlan.run(JSON.stringify(plan), batchId);
        }
        removeJob.run(id);
        retirePublishedSources(receipts,job.draftId);
      });
    },

    jobForPacket(id) {
      const job = withJobSnapshot(getJob.get(id));
      if (!job) throw new RequestError(404, '找不到这条发布任务。');
      return job;
    },

    close() {
      database.close();
    },
  };
}
