import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStore, wordImportVersion } from '../lib/store.mjs';
import { runGeoRelease } from '../ops/codex-geo-release.mjs';

const day = '2026-12-01';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const channels = ['baijiahao', 'toutiao'];
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGPUbdrHwMAAAAaeAW97EiwPAAAAAElFTkSuQmCC', 'base64');
const hash = sha(png);

function wordFile() {
  const word = '<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>仓库核对指南</w:t></w:r></w:p>' +
    '<w:p><w:r><w:drawing><a:blip r:embed="pic1"/></w:drawing></w:r></w:p>' +
    '<w:p><w:r><w:t>核对封签与货号。</w:t></w:r></w:p>';
  return execFileSync('python3', ['-I', '-c', `import base64, io, json, sys, zipfile
parts = json.load(sys.stdin)
data = io.BytesIO()
with zipfile.ZipFile(data, 'w') as target:
    for name, value in parts.items():
        target.writestr(name, base64.b64decode(value['base64']) if isinstance(value, dict) else value)
sys.stdout.buffer.write(data.getvalue())`], { input: JSON.stringify({
    'word/document.xml': `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${word}</w:body></w:document>`,
    'word/_rels/document.xml.rels': '<Relationships><Relationship Id="pic1" Target="media/photo.png" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"/></Relationships>',
    'word/media/photo.png': { base64: png.toString('base64') },
  }) });
}

async function fixture(t, releaseDay = day) {
  const now = Date.parse(`${releaseDay}T03:00:00Z`);
  const directory = await mkdtemp(join(tmpdir(), 'xyy-codex-geo-release-'));
  const reviews = join(directory, 'reviews');
  const words = join(directory, 'work');
  const manifestDir = join(reviews, 'days', releaseDay);
  const articleDir = join(words, releaseDay, 'GEO文章');
  await Promise.all([mkdir(manifestDir, {recursive: true}), mkdir(articleDir, {recursive: true})]);
  const store = openStore(':memory:', () => now);
  t.after(async () => { store.close(); await rm(directory, {recursive: true, force: true}); });
  const receipts = [], requested = [];
  const bindings = channels.map(platformId => store.bindVerifiedAccount(platformId, {
    accountId:platformId + '-fixture', accountName:'测试账号', checkedAt:new Date().toISOString(),
  }));
  const api = async (path, input) => {
    if (path === 'workspace') return {bindings, pageSettings:{queue:{intervalMinutes:20}}};
    if (path === 'publications') return {jobs:store.publicationJobs(receipts)};
    if (path === 'queue/execution') {
      const batches = channels.flatMap(platform => store.savedBatches(platform).map(batch => ({
        ...batch, platform, state:store.queueRun(batch.id)?.state || 'saved',
      })));
      return {batches, receipts};
    }
    const match = /^(baijiahao|toutiao)\/batches\/([^/]+)\/execution$/.exec(path);
    assert.ok(match, path);
    const [, platform, batch] = match;
    assert.deepEqual(input, {action:'start', executor:'codex', account:platform + '-fixture'});
    requested.push({platform, batch});
    store.startQueueRun({batch, platform, account:input.account, accountName:'测试账号', due:now});
    return {state:'waiting', confirmed:0};
  };
  const options = {day:releaseDay, now, api, reviews, words, open:()=>({...store, close(){}})};
  function complete(platform, batch) {
    for (const slot of store.batch(platform,batch).slots) {
      receipts.push({task:slot.taskId, batch, platform, position:slot.position,
        state:slot.action === 'scheduled' ? 'scheduled' : 'published',
        platformAt:`${releaseDay}T15:00`, confirmedAt:`${releaseDay}T03:30:00Z`, reservedAt:`${releaseDay}T03:00:00Z`});
    }
    assert.equal(store.transitionQueueRun(batch, 'waiting', 'completed'), true);
  }
  async function writeArticle(file, data = Buffer.from(file)) {
    await writeFile(join(articleDir, file), data);
    return {file, sha256:sha(data)};
  }
  const writeManifest = (baijiahao, toutiao) =>
    writeFile(join(manifestDir, 'releases.json'), JSON.stringify({day:releaseDay, baijiahao, toutiao}));
  const parseWord = (shadow, file, bytes) => {
    const title = file.slice(0, -5);
    const body = `![仓库实拍](/api/word-images/${hash})\n\n核对封签。`;
    return shadow.importWordDraft(sha(bytes), {title,body,filenameTitle:title}, {
      images:[{hash,mime:'image/png',bytes:png}], mediaVersion:wordImportVersion, imageCount:1, originalBody:body,
    });
  };
  return {options, store, receipts, requested, complete, writeArticle, writeManifest, articleDir, parseWord};
}

test('十一月 25 日及跨北京时间日期的调用在接触清单或工作台前返回', async () => {
  const api = () => assert.fail('不应访问 API');
  const date = '2026-11-25';
  const previous = Date.parse('2026-11-25T15:59:59Z');
  assert.deepEqual(await runGeoRelease({day:date,now:previous,api}), {day:date,state:'preparing',channels:{}});
  await assert.rejects(runGeoRelease({day:date,now:previous+1000,api}), /北京时间当天/);
});

for (const releaseDay of ['2026-11-26', '2026-11-30']) {
  test(releaseDay + ' 两渠道各可发三篇，其他渠道已有 13 篇不占两渠道额度', async t => {
    const f = await fixture(t, releaseDay);
    const options = {...f.options,parseWord:f.parseWord};
    f.store.db.prepare(`INSERT INTO manual_jobs(id,platform_id,title,quantity,status,day,created_at,updated_at,creation_hash)
      VALUES('other-fixture','sohu','线下录入',13,'published',?,?,?,'other-fixture')`).run(releaseDay,releaseDay,releaseDay);
    const entries = await Promise.all(Array.from({length:4}, (_,i) => f.writeArticle(`月底稿件${i + 1}.docx`)));
    await f.writeManifest(entries, entries.slice(0,3));
    const first = await runGeoRelease(options);
    assert.equal(first.channels.baijiahao.state,'attention');
    assert.match(first.channels.baijiahao.rejected[0].reason,/至多 3 篇/);
    assert.equal(first.channels.toutiao.reserved,3);
    assert.equal(first.channels.toutiao.remaining,0);
    f.complete('toutiao',f.requested[0].batch);

    await f.writeManifest(entries.slice(0,3), entries.slice(0,3));
    const second = await runGeoRelease(options);
    assert.equal(second.channels.baijiahao.limit,3);
    assert.equal(second.channels.baijiahao.reserved,3);
    assert.equal(second.channels.toutiao.completed,3);
    f.complete('baijiahao',f.requested[1].batch);
    const finished = await runGeoRelease(options);
    assert.equal(finished.state,'full');
    assert.equal(finished.channels.baijiahao.completed + finished.channels.toutiao.completed,6);
    assert.equal(f.requested.length,2);
  });
}

test('真 Word 保留首图和冻结指纹，每个清单条目单独处理', async t => {
  const f = await fixture(t);
  const good = await f.writeArticle('原稿.docx', wordFile());
  const modified = await f.writeArticle('改过的稿.docx', Buffer.from('modified'));
  await symlink(join(f.articleDir, good.file), join(f.articleDir, '软链接.docx'));
  await f.writeManifest([good,{...modified,sha256:'d'.repeat(64)}, {file:'../稿.docx',sha256:'e'.repeat(64)},
    {file:'软链接.docx',sha256:'f'.repeat(64)}], [good]);
  const dry = await runGeoRelease({...f.options, dryRun:true,open:()=>assert.fail('预演不可写库')});
  assert.equal(dry.channels.baijiahao.eligible, 1);
  assert.equal(dry.channels.baijiahao.rejected.length, 3);
  assert.equal(dry.channels.toutiao.eligible, 1);
  assert.equal(f.requested.length,0);
  const sent = await runGeoRelease(f.options);
  assert.equal(sent.state, 'queued');
  for (const {platform,batch} of f.requested) {
    const job = f.store.jobForPacket(f.store.batch(platform,batch).slots[0].taskId);
    assert.equal(job.snapshot.wordSha256, good.sha256);
    assert.equal(job.snapshot.title,'仓库核对指南');
    assert.match(job.snapshot.body,/^!\[正文配图/);
  }
});

test('每天每渠道最多 15 篇，头条 10 + 5 且续排五篇均为定时', async t => {
  const f = await fixture(t);
  const options = {...f.options,parseWord:f.parseWord};
  const entries = await Promise.all(Array.from({length:15}, (_,i) => f.writeArticle(`标题测试${i + 1}.docx`)));
  await f.writeManifest(entries, entries);
  const first = await runGeoRelease(options);
  assert.equal(first.channels.baijiahao.reserved,15);
  assert.equal(first.channels.toutiao.reserved,10);
  assert.equal(f.requested.length,2);
  await runGeoRelease(options);
  assert.equal(f.requested.length,2);
  const [baijiahao,toutiao] = f.requested;
  f.complete(baijiahao.platform,baijiahao.batch);
  f.complete(toutiao.platform,toutiao.batch);
  const second = await runGeoRelease(options);
  assert.equal(second.channels.baijiahao.state,'full');
  assert.equal(second.channels.toutiao.completed,10);
  assert.equal(second.channels.toutiao.reserved,5);
  assert.equal(f.requested.length,3);
  const continuation = f.store.batch('toutiao',f.requested[2].batch);
  assert.deepEqual(continuation.scheduleAfter,[toutiao.batch]);
  assert.equal(continuation.slots.length,5);
  assert.ok(continuation.slots.every(slot=>slot.action==='scheduled'));
  assert.deepEqual(continuation.slots.map(slot=>slot.offsetMinutes),[0,20,40,60,80]);
  f.complete('toutiao',continuation.id);
  const done = await runGeoRelease(options);
  assert.equal(done.state,'full');
  assert.equal(done.channels.baijiahao.completed,15);
  assert.equal(done.channels.toutiao.completed,15);
  assert.equal(f.requested.length,3);
});

test('人工发布消耗本渠道额度，一边的不明回执不阻塞另一边', async t => {
  const f = await fixture(t);
  const options = {...f.options, parseWord:f.parseWord};
  f.store.db.prepare(`INSERT INTO manual_jobs(id,platform_id,title,quantity,status,day,created_at,updated_at,creation_hash)
    VALUES('manual-fixture','baijiahao','线下录入',14,'published',?,?,?,'manual-fixture')`).run(day,day,day);
  const [first,second] = await Promise.all([f.writeArticle('第一个标题.docx'), f.writeArticle('第二个标题.docx')]);
  await f.writeManifest([first],[first]);
  await runGeoRelease(options);
  const [baijiahao,toutiao] = f.requested;
  f.store.transitionQueueRun(baijiahao.batch,'waiting','attention','平台结果未返回');
  f.complete('toutiao',toutiao.batch);
  await f.writeManifest([first,second],[first,second]);
  const next = await runGeoRelease(options);
  assert.equal(next.channels.baijiahao.state,'attention');
  assert.equal(next.channels.baijiahao.completed,14);
  assert.equal(next.channels.toutiao.size,1);
  assert.equal(f.requested.length,3);
});

test('未来等待批允许当天发稿，已到期的批仍先运行', async t => {
  const f = await fixture(t);
  const options = {...f.options,parseWord:f.parseWord};
  function manualBatch(platform, firstAt) {
    const key = platform + ':' + firstAt;
    const article = f.store.createDraft({title:key + ' 预先安排',body:'核对封签。'});
    const batch = f.store.createBatch(platform,{draftIds:[article.id],firstAt},'fixture:' + key).batch;
    f.store.startQueueRun({batch:batch.id,platform,account:'测试账号',accountName:'测试账号',
      due:Math.max(f.options.now,Date.parse(firstAt + '+08:00'))});
    return batch;
  }
  const future = manualBatch('baijiahao','2026-12-02T11:00');
  const laterToday = manualBatch('baijiahao','2026-12-01T16:00');
  const due = manualBatch('toutiao','2026-12-01T11:00');
  const fresh = await f.writeArticle('当天通过文章.docx');
  await f.writeManifest([fresh],[fresh]);
  const result = await runGeoRelease(options);
  assert.equal(result.channels.baijiahao.size,1);
  assert.equal(result.channels.baijiahao.reserved,2);
  assert.equal(result.channels.baijiahao.remaining,13);
  assert.equal(f.store.queueRun(future.id).state,'waiting');
  assert.equal(f.store.queueRun(laterToday.id).state,'waiting');
  assert.equal(result.channels.toutiao.batch,due.id);
  assert.equal(result.channels.toutiao.state,'waiting');
  assert.equal(f.requested.length,1);
  assert.equal(f.requested[0].platform,'baijiahao');
});
