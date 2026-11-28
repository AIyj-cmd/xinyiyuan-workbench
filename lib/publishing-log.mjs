import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { eventWriter, failureNote } from './activity-log.mjs';
import { builtInChannels, uuidPattern } from '../public/log-schema.mjs';

const defaultDir=fileURLToPath(new URL('../.data',import.meta.url));

// Standalone draft Agents run outside the queue process and report once when their work finishes.
export async function recordDraftOutcome(platform,taskId,work) {
  if(!Object.hasOwn(builtInChannels,platform)||!uuidPattern.test(taskId))return work();
  let failure;
  try{return await work();}
  catch(error){failure=error;throw error;}
  finally{
    const path=resolve(process.env.WORKBENCH_DATA_DIR||defaultDir,'workbench.sqlite');
    if(existsSync(path)){
      let db;
      try{
        db=new DatabaseSync(path);
        db.exec('PRAGMA busy_timeout=2000');
        eventWriter(db)({source:'agent',module:'queue',action:'存入平台草稿箱',ref:taskId,result:failure?'failed':'success',
          detail:[builtInChannels[platform],failure?failureNote(failure):''].filter(Boolean).join(' · ')});
      }catch{console.error('未能写入本次平台草稿任务结果。');}
      finally{db?.close();}
    }
  }
}
