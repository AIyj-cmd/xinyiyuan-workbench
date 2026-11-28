import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openStore} from '../lib/store.mjs';
import {importWord} from '../lib/word-import.mjs';
import {createArchivedWordReader,repairArchivedWordDrafts} from '../lib/archived-word-repair.mjs';

function sampleWord(label){
  const rows=[['货号','数量'],[label,'10']].map(values=>'<w:tr>'+values.map(v=>'<w:tc><w:p><w:r><w:t>'+v+'</w:t></w:r></w:p></w:tc>').join('')+'</w:tr>').join('');
  const document='<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl>'+rows+'</w:tbl></w:body></w:document>';
  return execFileSync('python3',['-I','-c',`import io,sys,zipfile
b=io.BytesIO()
with zipfile.ZipFile(b,'w') as z:z.writestr('word/document.xml',sys.stdin.buffer.read())
sys.stdout.buffer.write(b.getvalue())`],{input:document});
}
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'xyy-word-repair-'));
  const store=openStore(':memory:');
  const workRoot=join(dir,'work'),day='2026-11-25',id='run-a';
  store.db.exec(`CREATE TABLE creation_tasks (id TEXT,channel TEXT,brief TEXT,quantity INTEGER,cadence TEXT,clock TEXT,enabled INTEGER,created INTEGER);
    CREATE TABLE creation_runs (id TEXT,task TEXT,occurrence INTEGER,quantity INTEGER,day TEXT,state TEXT,channel TEXT);
    CREATE TABLE creation_items (run TEXT,ordinal INTEGER,title TEXT,files TEXT,sources TEXT);
    CREATE TABLE resident_output_links (key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE creation_word_revision_receipts (run TEXT,ordinal INTEGER,receipt TEXT);`);
  const archive=createArchivedWordReader(store.db,{workRoot});
  t.after(async()=>{store.close();await rm(dir,{force:true,recursive:true});});
  const taskId='task-a';
  store.db.prepare('INSERT INTO creation_tasks (id,channel,brief,quantity,cadence,clock,enabled,created) VALUES(?,?,?,?,?,?,?,?)').run(taskId,'geo','验证',3,'now','',0,12);
  store.db.prepare('INSERT INTO creation_runs(id,task,occurrence,quantity,day,state,channel) VALUES(?,?,?,?,?,?,?)').run(id,taskId,12,3,day,'done','geo');
  const dirWord=join(workRoot,day,'GEO文章');
  await mkdir(dirWord,{recursive:true});
  async function seed(label,ordinal){
    const bytes=sampleWord(label),file=label+'.docx',title=label;
    const result=await importWord({completedWordDraft:()=>null,importWordDraft:(hash,article,meta)=>{
      assert.notEqual(meta.legacyBody,article.body);
      return store.importWordDraft(hash,{...article,body:meta.legacyBody},{...meta,mediaVersion:2});
    }},file,bytes);
    const draft=result.draft;
    store.db.prepare('INSERT INTO creation_items VALUES(?,?,?,?,?)').run(id,ordinal,title,JSON.stringify([file]),'[]');
    store.db.prepare('INSERT INTO resident_output_links VALUES(?,?)').run('word:'+id+':'+ordinal,draft.id);
    await writeFile(join(dirWord,file),bytes);
    return {draft,file,bytes,path:join(dirWord,file)};
  }
  return {store,archive,seed,id,workRoot};
}

test('仅以同一来源的原件恢复 v2 稿的可编辑表格，保留 ID、手工修改和队列快照',async t=>{
  const {store,archive,seed}=await fixture(t);
  const source=await seed('蓝衬衫',1), edited=await seed('白衬衫',2), changed=await seed('不同原件',3), deleted=await seed('移除过',4);
  const job=store.createJobs({draftId:source.draft.id,platformIds:['baijiahao']}).jobs[0];
  store.updateDraft(edited.draft.id,{...edited.draft,body:'负责人已修改正文'});
  store.deleteDraft(deleted.draft.id);await writeFile(changed.path,sampleWord('文件已替换'));
  const summary=await repairArchivedWordDrafts({store,archive});
  assert.deepEqual([summary.updated,summary.skipped,summary.failed],[1,2,0]);
  assert.match(store.draft(source.draft.id).body,/\|\s*-{3,}\s*\|/);
  assert.equal(store.job(job.id).snapshot.body,source.draft.body);
  assert.equal(store.draft(edited.draft.id).body,'负责人已修改正文');
  assert.equal(store.draft(changed.draft.id).body,changed.draft.body);
  assert.throws(()=>store.draft(deleted.draft.id),error=>error.status===404);
  assert.equal((await repairArchivedWordDrafts({store,archive},{draftId:source.draft.id})).checked,0);
});

test('原件异步读取途中库内原稿被删除，修复不会重新导入或改写发布历史',async t=>{
  const {store,archive,seed}=await fixture(t), {draft}=await seed('编辑中',1);
  const {jobs:[job]}=store.createJobs({draftId:draft.id,platformIds:['toutiao']});
  const delayed={wordResult:async(...args)=>{const original=await archive.wordResult(...args);store.deleteDraft(draft.id);return original;}};
  const res=await repairArchivedWordDrafts({store,archive:delayed},{draftId:draft.id});
  assert.equal(res.skipped,1);assert.throws(()=>store.draft(draft.id),error=>error.status===404);
  assert.equal(store.job(job.id).snapshot.body,draft.body);
});

test('新工作区不创建旧创作表；升级前的 Word 仍按历史运行、篇次和回执指纹读取',async t=>{
  const empty=openStore(':memory:');
  t.after(()=>empty.close());
  const noFiles=createArchivedWordReader(empty.db,{workRoot:'/unused'});
  assert.equal((await repairArchivedWordDrafts({store:empty,archive:noFiles})).checked,0);
  assert.deepEqual(empty.db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB 'creation_*'").all(),[]);

  const {store,seed,id,workRoot}=await fixture(t);
  const original=await seed('历史稿',1);
  store.db.exec('ALTER TABLE creation_runs DROP COLUMN channel');
  const archive=createArchivedWordReader(store.db,{workRoot});
  const receipt={outputSha256:createHash('sha256').update(original.bytes).digest('hex')};
  store.db.prepare('INSERT INTO creation_word_revision_receipts VALUES(?,?,?)').run(id,1,JSON.stringify(receipt));
  assert.deepEqual((await archive.wordResult(id,1)).bytes,original.bytes);
  await writeFile(original.path,'已替换');
  await assert.rejects(archive.wordResult(id,1),/指纹不同/);
});
