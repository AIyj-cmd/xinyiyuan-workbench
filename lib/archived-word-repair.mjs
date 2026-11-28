import {createHash} from 'node:crypto';
import { basename, extname, join, sep } from 'node:path';
import { readFile, realpath } from 'node:fs/promises';
import { RequestError } from './request-error.mjs';
import {importWord} from './word-import.mjs';

// Only a creation result explicitly linked at import time can identify the original.
// Different revisions often share a title, and a draft can acquire several identical sources.
function hasTable(db,name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name));
}

// Workspaces created after retiring the scheduler have no creation tables. On older
// versions the channel lived on the task rather than on the occurrence itself.
function geoItems(db) {
  if (!hasTable(db,'creation_items') || !hasTable(db,'creation_runs')) return null;
  const hasChannel=db.prepare("SELECT 1 FROM pragma_table_info('creation_runs') WHERE name='channel'").get();
  const start='FROM creation_items i JOIN creation_runs r ON r.id=i.run ';
  if (!hasTable(db,'creation_tasks')) return hasChannel ? start+"AND r.channel='geo'" : null;
  return start+"JOIN creation_tasks t ON t.id=r.task AND "+(hasChannel ? "COALESCE(r.channel,t.channel)" : "t.channel")+"='geo'";
}

function sourcesQuery(db) {
  if (!hasTable(db,'resident_output_links')) return null;
  const from=geoItems(db);
  return from && `SELECT i.run AS runId,i.ordinal,i.files,d.id AS draftId,
    w.file_hash AS hash ${from}
    JOIN resident_output_links l ON l.key='word:'||i.run||':'||i.ordinal
    JOIN drafts d ON d.id=l.value AND d.deleted_at IS NULL
    JOIN word_imports w ON w.draft_id=d.id`;
}

export function createArchivedWordReader(db,{workRoot}) {
  const from=geoItems(db);
  const item=from && db.prepare('SELECT r.day,i.files '+from+' WHERE i.run=? AND i.ordinal=?');
  const receipt=hasTable(db,'creation_word_revision_receipts') && db.prepare(
    'SELECT receipt FROM creation_word_revision_receipts WHERE run=? AND ordinal=?');
  function artifact(id,ordinal) {
    const row=item?.get(id,ordinal);
    if(!row)throw new RequestError(404,'找不到关联的 Word 原件。');
    const saved=receipt && receipt.get(id,ordinal);
    return {day:row.day,file:JSON.parse(row.files)[0],
      ...(saved && {wordRevision:JSON.parse(saved.receipt)})};
  }
  async function inside(root,path) {
    const [base,target]=await Promise.all([realpath(root),realpath(path)]);
    if(!target.startsWith(base+sep))throw new RequestError(404,'成品路径无效。');
    return target;
  }
  return {
    async wordResult(id,ordinal) {
      const {day,file,wordRevision}=artifact(id,ordinal);
      if(typeof file!=='string'||extname(file).toLowerCase()!=='.docx')throw new RequestError(409,'请选择 GEO 创作结果中的 Word 文档。');
      const folder=await inside(workRoot,join(workRoot,day,'GEO文章'));
      const bytes=await readFile(await inside(folder,join(folder,file)));
      if(wordRevision && createHash('sha256').update(bytes).digest('hex')!==wordRevision.outputSha256)
        throw new RequestError(409,'修订 Word 已与回读时的文件指纹不同。');
      return {file:basename(file),bytes,...(wordRevision&&{wordRevision})};
    },
  };
}

export async function repairArchivedWordDrafts({store,archive},{draftId,signal}={}){
  const summary={checked:0,updated:0,skipped:0,failed:0,results:[]};
  const source=sourcesQuery(store.db);
  if(!source)return summary;
  const filter=draftId?' AND d.id=?':'';
  const query=store.db.prepare(source+` WHERE w.media_version=2${filter} ORDER BY d.id,r.occurrence DESC,i.rowid DESC`);
  const rows=query.all(...(draftId?[draftId]:[]));
  const candidates=new Map();
  for(const row of rows){
    if(!candidates.has(row.draftId))candidates.set(row.draftId,[]);
    candidates.get(row.draftId).push(row);
  }
  summary.checked=candidates.size;
  const active=store.db.prepare(`SELECT d.body,w.media_version AS version FROM drafts d
    JOIN word_imports w ON w.draft_id=d.id WHERE d.id=? AND w.file_hash=? AND d.deleted_at IS NULL`);
  for(const [id,sources] of candidates){
    let result={status:'skipped',detail:'没有可识别的 GEO Word 原件。'};
    for(const row of sources){
      signal?.throwIfAborted();
      try{
        const fileName=JSON.parse(row.files)[0];
        if(typeof fileName!=='string'||extname(fileName).toLowerCase()!=='.docx')continue;
        const {file,bytes}=await archive.wordResult(row.runId,row.ordinal);
        if(createHash('sha256').update(bytes).digest('hex')!==row.hash){
          result={status:'skipped',detail:'原件的内容指纹已变化。'};
          continue;
        }
        await importWord({
          completedWordDraft:()=>null,
          importWordDraft:(hash,article,metadata)=>store.queueTransaction(()=>{
            signal?.throwIfAborted();
            // The file parser runs asynchronously. Recheck the active draft and its current
            // body inside the write transaction so concurrent edits or deletion win.
            const current=active.get(id,hash);
            if(!current||current.version!==2){result={status:'skipped',detail:'稿件已移除或已升级。'};return;}
            if(current.body!==metadata.legacyBody){result={status:'skipped',detail:'已保留与原 Word 导入版本不同的正文。'};return;}
            if(metadata.mediaVersion<=2)throw new Error('工作台尚未使用可保留原生表格的 Word 导入器。');
            const imported=store.importWordDraft(hash,article,metadata);
            if(imported.draft?.id!==id||imported.draft.body!==article.body)throw new Error('新正文未写入原稿件。');
            result={status:'updated',detail:'已按现有 Word 原件升级稿件库格式。'};
          }),
        },file,bytes);
        break;
      }catch(error){
        signal?.throwIfAborted();
        result={status:'failed',detail:error.message};
      }
    }
    summary[result.status]++;
    summary.results.push({draftId:id,...result});
  }
  return summary;
}
