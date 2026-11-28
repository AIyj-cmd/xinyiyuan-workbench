import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createWorkbenchServer } from '../server.mjs';
import { openStore } from '../lib/store.mjs';
import { importWord } from '../lib/word-import.mjs';
import { buildAgentPacket } from '../lib/agent.mjs';
import { readPacket as readToutiaoPacket } from '../skills/xyy-publish-toutiao/scripts/save-draft.mjs';
import { readPacket as readBaijiahaoPacket } from '../skills/xyy-publish-baijiahao/scripts/save-draft.mjs';

const wordNamespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const paragraph = text => '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>';

function wordFile(blocks, styles = '', attachments = {}) {
  const parts = {
    'word/document.xml': `<w:document xmlns:w="${wordNamespace}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
      xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:v="urn:schemas-microsoft-com:vml"
      xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:body>${blocks}</w:body></w:document>`,
    'word/styles.xml': `<w:styles xmlns:w="${wordNamespace}">${styles}</w:styles>`,
    ...attachments,
  };
  return execFileSync('python3', ['-I', '-c', [
    'import base64, io, json, sys, zipfile',
    'stream = io.BytesIO()',
    'with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED) as archive:',
    '    for name, part in json.load(sys.stdin).items(): archive.writestr(name, base64.b64decode(part["base64"]) if isinstance(part, dict) else part)',
    'sys.stdout.buffer.write(stream.getvalue())',
  ].join('\n')], { input: JSON.stringify(parts) });
}

async function apiForTest(t) {
  const server = createWorkbenchServer({ databasePath: ':memory:' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const api = 'http://127.0.0.1:' + server.address().port + '/api/';
  return {
    api,
    upload: (filename, body) => fetch(api + 'drafts/import-word?' + new URLSearchParams({ filename }), {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body,
    }),
    workspace: async () => (await fetch(api + 'workspace')).json(),
  };
}

test('Word 正文、中文标题样式和表格文字导入后可编辑，重试不会覆盖或重复建稿', async t => {
  const { api, upload, workspace } = await apiForTest(t);
  const file = wordFile(
    '<w:p><w:pPr><w:pStyle w:val="a27"/></w:pPr><w:r><w:t>鞋服核对</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>款号</w:t><w:br/><w:t>与颜色</w:t></w:r></w:p>' +
    '<w:tbl><w:tr><w:tc>' + paragraph('A01') + '</w:tc><w:tc>' + paragraph('三件') + '</w:tc></w:tr></w:tbl>',
    '<w:style w:styleId="a27"><w:name w:val="标题 1"/></w:style>',
  );
  const parallel = await Promise.all([upload('渠道甲.docx', file), upload('渠道乙.DOCX', file)]);
  assert.deepEqual(parallel.map(r => r.status).sort(), [200, 201]);
  const { draft } = await parallel.find(r => r.status === 201).json();
  assert.equal(draft.title, '鞋服核对');
  assert.equal(draft.body, '款号\n与颜色\n\n| A01 | 三件 |\n| --- | --- |');
  const url = api + 'drafts/' + draft.id;
  const edit = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...draft, title: '修改后的标题' }) });
  assert.equal(edit.status, 200);
  const again = await (await upload('渠道甲.docx', file)).json();
  assert.equal(again.created, false);
  assert.equal(again.draft.title, '修改后的标题');
  assert.equal(again.draft.id, draft.id);

  const changed = await (await upload('渠道甲.docx', wordFile(paragraph('保留这句话。')))).json();
  assert.equal(changed.created, true);
  assert.equal(changed.draft.title, '渠道甲');
  assert.equal(changed.draft.body, '保留这句话。');
  assert.equal((await fetch(url, { method: 'DELETE' })).status, 204);
  const restored = await (await upload('渠道乙.docx', file)).json();
  assert.equal(restored.created, true);
  assert.notEqual(restored.draft.id, draft.id);
  const w = await workspace();
  assert.equal(w.drafts.length, 2);
  assert.equal(w.jobs.length, 0);
});

test('逐份反馈损坏或空白内容，Word 97–2003 稿保留原文字和末尾的图片', async t => {
  const { upload, workspace } = await apiForTest(t);
  for (const [name, bytes, status, message] of [
    ['坏文件.docx', Buffer.from('bad'), 422, '文件损坏'],
    ['空文件.docx', Buffer.alloc(0), 422, '文件为空'],
    ['只有图.docx', wordFile('<w:p><w:r><w:drawing/></w:r></w:p>'), 422, '正文文字'],
    ['不是旧版.doc', Buffer.from('plain text'), 422, '格式与扩展名不符'],
    ['其他.txt', Buffer.from('x'), 415, '.docx'],
  ]) {
    const response = await upload(name, bytes);
    assert.equal(response.status, status);
    assert.ok((await response.json()).error.includes(message));
  }
  const legacy = await readFile(new URL('./fixtures/word97-chinese.doc', import.meta.url));
  const response = await upload('鞋服入库核对指南.DOC', legacy);
  assert.equal(response.status, 201);
  const { draft, imageCount, warning } = await response.json();
  assert.equal(draft.title, '鞋服入库核对指南');
  const plain = '先核对款号、颜色和尺码。\n\n抽检步骤\n\n第一箱逐件比对，记录差异。\n\n款号 ｜ 到货量\n\nXYY-18 ｜ 二十件';
  if (warning) {
    assert.match(warning, /旧版 Word 配图转换组件/);
    assert.equal(draft.body, plain);
  } else {
    assert.equal(imageCount, 1);
    const formatted = plain.replace('抽检步骤', '**抽检步骤**').replace('款号 ｜ 到货量\n\nXYY-18 ｜ 二十件','| 款号 | 到货量 |\n| --- | --- |\n| XYY-18 | 二十件 |');
    assert.equal(draft.body.slice(0, draft.body.lastIndexOf('\n\n')), formatted);
    assert.match(draft.body.slice(formatted.length), /^\n\n!\[正文配图 1\]\(\/api\/word-images\/[a-f0-9]{64}\?w=\d+&h=\d+\)$/);
  }
  assert.equal((await workspace()).drafts.length, 1);
});

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGPUbdrHwMAAAAaeAW97EiwPAAAAAElFTkSuQmCC';
const sha = data => createHash('sha256').update(data).digest('hex');
const relationship = (target, mode = '') => `<Relationships><Relationship Id="pic1" Target="${target}" ${mode}
  Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"/></Relationships>`;
const attachment = {
  'word/_rels/document.xml.rels': relationship('media/picture.png'), 'word/media/picture.png': { base64: png },
};
const picture = '<w:drawing><a:blip r:embed="pic1"/></w:drawing>';
const imageKey = sha(Buffer.from(png, 'base64'));
const imageUrl = '/api/word-images/' + imageKey + '?w=2&h=1';

test('导入按出现顺序保留行内、表格和标题配图，重复引用一张原图且草稿快照仍可读取', async t => {
  const { api, upload } = await apiForTest(t);
  const blocks = '<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>带图文章</w:t>' + picture + '</w:r></w:p>' +
    '<w:p><w:r><w:t>前</w:t>' + picture + '<w:t>后</w:t></w:r></w:p>' +
    '<w:tbl><w:tr><w:tc>' + paragraph('款号') + '</w:tc><w:tc><w:p><mc:AlternateContent>' +
    '<mc:Choice>' + picture + '</mc:Choice><mc:Fallback><w:pict><v:imagedata r:id="pic1"/></w:pict></mc:Fallback>' +
    '</mc:AlternateContent></w:p></w:tc></w:tr></w:tbl>';
  const bytes = wordFile(blocks, '', attachment);
  const { draft, imageCount } = await (await upload('原稿.docx', bytes)).json();
  assert.equal(draft.title, '带图文章');
  assert.equal(imageCount, 3);
  const marker = n => '![正文配图 ' + n + '](' + imageUrl + ')';
  assert.equal(draft.body, marker(1) + '\n\n前' + marker(2) + '后\n\n| 款号 | ' + marker(3) + ' |\n| --- | --- |');
  assert.equal((await (await upload('重复.docx', bytes)).json()).draft.id, draft.id);
  const [job] = (await (await fetch(api + 'jobs', { method: 'POST', headers: {'Content-Type':'application/json'},
    body: JSON.stringify({ draftId: draft.id, platformIds: ['baijiahao'] }) })).json()).jobs;
  assert.equal((await fetch(api + 'drafts/' + draft.id, {method:'DELETE'})).status, 204);
  assert.equal((await (await fetch(api + 'jobs/' + job.id)).json()).snapshot.body, draft.body);
  const served = await fetch(new URL(imageUrl, api));
  assert.equal(served.headers.get('Content-Type'), 'image/png');
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), Buffer.from(png, 'base64'));
  assert.equal((await fetch(api + 'word-images/' + 'a'.repeat(64))).status, 404);
});

test('外链、缺少或损坏的配图会明确报错，整篇不入库', async t => {
  const { upload, workspace } = await apiForTest(t);
  for (const [rels, media, message] of [
    [relationship('https://example.org/remote.jpg', 'TargetMode="External"'), {}, '外链'],
    [relationship('media/missing.png'), {}, '找不到'],
    [relationship('media/bad.png'), {'word/media/bad.png': 'broken'}, '损坏'],
  ]) {
    const bytes = wordFile(paragraph('有正文') + '<w:p>' + picture + '</w:p>', '', {'word/_rels/document.xml.rels':rels, ...media});
    const res = await upload('问题稿.docx', bytes);
    assert.equal(res.status, 422);
    assert.match((await res.json()).error, new RegExp(message));
  }
  assert.equal((await workspace()).drafts.length, 0);
});

test('旧入库记录只补缺图，保留手工修改和原 ID，重试不会还原手工删掉的图', async t => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const bytes = wordFile(paragraph('第一段') + '<w:p>' + picture + '</w:p>' + paragraph('第二段'), '', attachment);
  const plain = '第一段\n\n第二段';
  const { draft } = store.importWordDraft(sha(bytes), { title: '原稿', body: plain },
    { originalBody: plain, images: [], imageCount: 0, mediaVersion: 0 });
  store.updateDraft(draft.id, { ...draft, title:'编辑过的标题', summary:'已有摘要', body:'改过正文' });
  await assert.rejects(importWord(store, '原稿.docx', bytes), e => e.status === 409);
  assert.equal(store.draft(draft.id).body, '改过正文');
  assert.throws(() => store.wordImage(imageKey), e => e.status === 404);
  const prior = store.updateDraft(draft.id, { ...store.draft(draft.id), body: plain });
  const restored = await importWord(store, '原稿.docx', bytes);
  assert.equal(restored.restored, true);
  assert.deepEqual({ ...restored.draft }, { ...prior, body: '第一段\n\n![正文配图 1](' + imageUrl + ')\n\n第二段' });
  store.updateDraft(draft.id, { ...prior, body: plain });
  assert.equal((await importWord(store, '原稿.docx', bytes)).draft.body, plain);
});

test('百家号和头条号 Word 任务快照和交接包只显示一次标题，保留原图和其他渠道原文', async t => {
  const { api, upload } = await apiForTest(t);
  const title = '2026年开学季发货怎么安排';
  const filename = '40-' + title;
  const file = wordFile(paragraph(title) + '<w:p>' + picture + '</w:p>' + paragraph('第一段正文。') + paragraph(title), '', attachment);
  const { draft } = await (await upload(filename + '.docx', file)).json();
  const body = '![正文配图 1](' + imageUrl + ')\n\n第一段正文。\n\n' + title;
  const create = async () => (await fetch(api + 'jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ draftId: draft.id, platformIds: ['baijiahao', 'toutiao', 'sohu'] }) })).json();
  const { jobs } = await create();
  for (const job of jobs) {
    const packet = await (await fetch(api + 'jobs/' + job.id + '/packet')).json();
    const normalized = ['baijiahao','toutiao'].includes(job.platformId);
    assert.equal(job.title, normalized ? title : filename);
    assert.equal(packet.article.title, job.title);
    assert.equal(packet.article.body, normalized ? body : title + '\n\n' + body);
    assert.deepEqual((await (await fetch(api + 'jobs/' + job.id)).json()).snapshot, packet.article);
  }
  assert.equal((await create()).createdCount, 0);
  assert.deepEqual(await (await fetch(api + 'drafts/' + draft.id)).json(), draft);
});

test('旧 Word 与文件名回退的依据、数字标题和同段图片在百家号排期中保持正确', t => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const image = '![带\\]括号](' + imageUrl + ')';
  function imported(title, body, filenameTitle) {
    return store.importWordDraft(sha(JSON.stringify([title, body, filenameTitle])), { title, body, filenameTitle },
      { originalBody: body, images: [], imageCount: 0, mediaVersion: 1 }).draft;
  }
  const first = imported('０４－开学季', image + '\r\n\r\n开学季' + image + '\r\n\r\n原文');
  const plain = imported('07-新仓', '新仓原有的第一段。', '07-新仓');
  const scenarios = [
    [first, '开学季', image + '\r\n\r\n' + image + '\r\n\r\n原文'],
    [plain, '新仓', '新仓原有的第一段。'],
    [imported('08-软换行标题', '软换行标题\r\n首段\r\n下一行'), '软换行标题', '首段\r\n下一行'],
    [imported('3-5天到货', '第一段', '3-5天到货'), '3-5天到货', '第一段'],
    [imported('2026-11月的安排', '2026-11月的安排\n\n正文'), '2026-11月的安排', '正文'],
    [imported('40-开学季', '开学季的首段并非重复标题。'), '40-开学季', '开学季的首段并非重复标题。'],
    [imported('12-库存', '库存\n\n正文', ''), '12-库存', '库存\n\n正文'],
    [store.createDraft({ title: '40-人工标题', body: '人工标题\n\n正文' }), '40-人工标题', '人工标题\n\n正文'],
  ];
  for (const [draft, title, body] of scenarios) {
    const { jobs: [job] } = store.createJobs({ draftId: draft.id, platformIds: ['baijiahao'] });
    const packet = buildAgentPacket(store.jobForPacket(job.id));
    assert.equal(packet.article.title, title);
    assert.equal(packet.article.body, body);
    if (draft.id === plain.id) assert.deepEqual(readBaijiahaoPacket(packet, job.id), { title, body });
  }
  const missingBody = imported('09-仅有标题', '仅有标题', '09-仅有标题');
  assert.throws(() => store.createJobs({ draftId: missingBody.id, platformIds: ['toutiao', 'baijiahao'] }), /没有正文/);
  assert.ok(store.workspace().jobs.every(job => job.draftId !== missingBody.id));
  const other = Array.from({length: 14}, (_, i) => store.createDraft({title: '测试稿件' + i, body: '正文'}).id);
  const { batch } = store.createBaijiahaoBatch({draftIds: [first.id, ...other]});
  assert.equal(batch.slots[0].title, '开学季');
  assert.equal(buildAgentPacket(store.jobForPacket(batch.slots[0].taskId)).article.title, batch.slots[0].title);
});

test('Word 的段落样式、字符样式、直接取消加粗和中文标点保留到预览及任务', async t => {
  const { upload, api } = await apiForTest(t);
  const style = (id, kind, props) => '<w:style w:styleId="'+id+'" w:type="'+kind+'">'+props+'</w:style>';
  const styles = style('段落基础','paragraph','<w:rPr><w:b/></w:rPr>') +
    style('继承段落','paragraph','<w:basedOn w:val="段落基础"/>') +
    style('继承重点','character','<w:rPr><w:b/></w:rPr>') +
    style('项目重点','character','<w:basedOn w:val="继承重点"/>');
  const run = (text,props='') => '<w:r><w:rPr>'+props+'</w:rPr><w:t xml:space="preserve">'+text+'</w:t></w:r>';
  const block = '<w:p><w:pPr><w:pStyle w:val="继承段落"/></w:pPr>' + run('逐件核对') +
    run('普通文字','<w:b w:val="0"/>') + '</w:p>' +
    '<w:p>' +run('顺序')+run('“先','<w:rStyle w:val="项目重点"/>')+run('检”：','<w:b/>')+run('后发')+'</w:p>' +
    '<w:p>' +run('字面**号')+'</w:p>' + '<w:p>'+picture+'</w:p>';
  const file = wordFile('<w:p>'+run('标题检查','<w:b/>')+'</w:p>'+block, styles, attachment);
  const {draft} = await (await upload('40-标题检查.docx',file)).json();
  const {default: MarkdownIt} = await import('markdown-it');
  const html = new MarkdownIt({html:false}).render(draft.body);
  assert.match(html, /<p><strong>逐件核对<\/strong>普通文字<\/p>/);
  assert.match(html, /<p>顺序<strong>“先检”：<\/strong>后发<\/p>/);
  assert.match(html, /<p>字面\*\*号<\/p>/);
  const result = await fetch(api+'jobs',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({draftId:draft.id,platformIds:['baijiahao']})});
  const [job] = (await result.json()).jobs;
  const packet = await (await fetch(api+'jobs/'+job.id+'/packet')).json();
  const parsed = readBaijiahaoPacket(packet,job.id);
  assert.equal(parsed.title,'标题检查');
  assert.deepEqual(parsed.blocks,['逐件核对普通文字','顺序“先检”：后发','字面**号',{image:imageKey}]);
  assert.deepEqual(parsed.bold, {0:[[0,4]],1:[[2,7]]});
});

test('旧图文稿补回加粗时保留人工字段、图文位置和任务快照，二次导入保留人工去粗', async t => {
  const store = openStore(':memory:'); t.after(()=>store.close());
  const body = '原题\n\n![正文配图 1]('+imageUrl+')\n\n小标题';
  const file = wordFile(paragraph('原题')+'<w:p>'+picture+'</w:p>'+
    '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>小标题</w:t></w:r></w:p>', '', attachment);
  const {draft} = store.importWordDraft(sha(file),{title:'40-原题',body,filenameTitle:'40-原题'},
    {originalBody:'原题\n\n小标题',imageCount:1,mediaVersion:1,images:[{hash:imageKey,mime:'image/png',bytes:Buffer.from(png,'base64')}]});
  const {jobs:[old]}=store.createJobs({draftId:draft.id,platformIds:['baijiahao']});
  store.updateDraft(draft.id,{...draft,title:'编辑的标题',summary:'编辑的摘要',keywords:'编辑的词',body:'手工删过图的稿件'});
  await assert.rejects(importWord(store,'40-原题.docx',file),e=>e.status===409);
  assert.equal(store.draft(draft.id).body,'手工删过图的稿件');
  const prior=store.updateDraft(draft.id,{...store.draft(draft.id),body});
  const back=await importWord(store,'40-原题.docx',file);
  assert.equal(back.formattingRestored,true);assert.equal(back.restored,false);
  assert.deepEqual({...back.draft,body},{...prior});
  assert.match(back.draft.body,/\*\*小标题\*\*$/);
  assert.ok(!store.jobForPacket(old.id).snapshot.body.includes('**'));
  store.updateDraft(draft.id,prior);
  assert.equal((await importWord(store,'40-原题.docx',file)).draft.body,body);
});


test('原生 Word 表格在库中可渲染，转交两个编辑器后保留列值、加粗与顶部配图', async t => {
  const store=openStore(':memory:'); t.after(()=>store.close());
  const row = cells=>'<w:tr>'+cells.map(cell=>'<w:tc>'+cell+'</w:tc>').join('')+'</w:tr>';
  const xml='<w:tbl>'+row([paragraph('款号'),paragraph('件数')])+
    row([paragraph('A|01'),'<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>三件</w:t></w:r></w:p>'])+
    row([paragraph('先检查')+paragraph('再入库'),''])+'</w:tbl>';
  const lists=['先打包','再交接'].map(item=>'<w:p><w:pPr><w:pStyle w:val="ListNumber"/></w:pPr><w:r><w:t>'+item+'</w:t></w:r></w:p>').join('');
  const file=wordFile('<w:p>'+picture+'</w:p>'+lists+xml,'',attachment);
  let metadata;
  const capture={completedWordDraft:()=>null,importWordDraft(hash,article,info){metadata=info;return store.importWordDraft(hash,article,info);}};
  const {draft}=await importWord(capture,'核对清单.docx',file);
  assert.equal(metadata.tableVersions.length,1);
  assert.equal(metadata.tableVersions[0].legacy,'款号 ｜ 件数\n\nA|01 ｜ **三件**\n\n先检查 再入库 ｜ ');
  assert.ok(metadata.legacyBody.endsWith(metadata.tableVersions[0].legacy));
  assert.ok(metadata.legacyBody.includes("先打包\n\n再交接"));
  assert.ok(draft.body.endsWith(metadata.tableVersions[0].markdown));
  const {default:MarkdownIt}=await import('markdown-it');
  const html=new MarkdownIt({html:false}).render(draft.body);
  assert.match(html,/<table>/);assert.match(html,/<td>A\|01<\/td>/);assert.match(html,/<td><strong>三件<\/strong><\/td>/);
  const read={baijiahao:readBaijiahaoPacket,toutiao:readToutiaoPacket};
  for(const job of store.createJobs({draftId:draft.id,platformIds:Object.keys(read)}).jobs){
    const packet=buildAgentPacket(store.jobForPacket(job.id));
    const ready=read[job.platformId](packet,job.id);
    assert.deepEqual(ready.blocks,[{image:imageKey},'1. 先打包','2. 再交接','款号：A|01；件数：三件','款号：先检查 再入库；件数：']);
    assert.deepEqual(ready.bold,{2:[[0,2],[8,10],[11,13]],3:[[0,2],[11,13]]});
    const sections=read[job.platformId]({...packet,article:{...packet.article,body:'## 服务范围\n\n2. 先分拣\n3. 再入库'}},job.id);
    assert.equal(sections.body,'服务范围\n\n2. 先分拣\n\n3. 再入库');
    assert.deepEqual(sections.bold,{0:[[0,4]]});
    const bad={...packet,article:{...packet.article,body:'| 项 | 值 |\n| --- | --- |\n| 外链 | ![图](https://example.test/a.png) |'}};
    assert.throws(()=>read[job.platformId](bad,job.id),/外链/);
  }
});

test('Word 体检读取图片、表格、重名和重复标题，确认前不建稿或保存配图', async t => {
  const {api,upload,workspace} = await apiForTest(t);
  const inspect = file => fetch(api+'drafts/inspect-word?filename='+encodeURIComponent('核对稿.docx'),{
    method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file,
  });
  const title = paragraph('核对稿');
  const file = wordFile(title+title+'<w:p><w:r>'+picture+'</w:r></w:p>'+
    '<w:tbl><w:tr><w:tc>'+paragraph('尺码')+'</w:tc></w:tr></w:tbl>','',attachment);
  const response = await inspect(file);
  assert.equal(response.status,200);
  const info = await response.json();
  assert.equal(info.imageCount,1);
  assert.equal(info.tableCount,1);
  assert.match(info.thumbnail,/^data:image\/jpeg;base64,/);
  assert.deepEqual(info.tables,[['尺码']]);
  assert.equal(info.existing,null);
  assert.ok(info.warnings.some(x=>x.includes('重复')));
  assert.equal((await fetch(api+'word-images/'+imageKey)).status,404);
  assert.deepEqual((await workspace()).drafts,[]);
  assert.equal((await inspect(Buffer.from('bad'))).status,422);
  const oversized = await inspect(wordFile(paragraph('x'.repeat(250001))));
  assert.equal(oversized.status,400);
  assert.match((await oversized.json()).error,/250,000/);
  const {draft} = await (await upload('核对稿.docx',file)).json();
  assert.equal((await (await inspect(file)).json()).existing.id,draft.id);
  const changed = await (await inspect(wordFile(title+paragraph('新版本')))).json();
  assert.ok(changed.warnings.some(x=>x.includes('同名')));
  assert.ok(changed.warnings.some(x=>x.includes('图片')));
  assert.equal((await workspace()).drafts.length,1);
});

test('同一 Word 删除后重导，再恢复原稿，两份都沿用本稿的文件名来源', async t => {
  const store=openStore(':memory:');
  t.after(()=>store.close());
  const file=wordFile(paragraph('基于原 Word 的正文。'));
  const {draft:original}=await importWord(store,'01-样题.docx',file);
  store.deleteDraft(original.id);
  const deletedAt=store.trashedDraft(original.id).deletedAt;
  const {draft:newer}=await importWord(store,'02-再导入.docx',file);
  store.restoreDraft(original.id,deletedAt,[]);
  assert.notEqual(original.id,newer.id);
  for (const [draft,title] of [[original,'样题'],[newer,'再导入']]) {
    const {jobs}=store.createJobs({draftId:draft.id,platformIds:['toutiao','baijiahao']});
    assert.deepEqual(jobs.map(job=>buildAgentPacket(store.jobForPacket(job.id)).article.title),[title,title]);
  }
});
