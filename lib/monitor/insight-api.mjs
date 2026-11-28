import {readFile,stat} from 'node:fs/promises';
import {RequestError} from '../request-error.mjs';
import {weekBounds} from '../monitor-reports.mjs';
import {extractArchiveInsightDetails} from './archive-insight-details.mjs';
import {readInsightAnswers} from './insight-answers.mjs';
import {listInsightLiveWeeks,readInsightLive} from './insight-live.mjs';

export function createInsightReader({reports,archive,db,runRoot,reportCode,now=Date.now}) {
  let lastArchive;
  function assetRoot(week) {
    return '/api/monitor/weekly/files/'+week+'/'+reportCode(week)+'/';
  }
  async function weekList() {
    const rows=new Map((await archive.weeks()).map(w=>[w.start,{...w,liveAvailable:false}]));
    for(const start of listInsightLiveWeeks(db)){
      const bounds=weekBounds(start);
      if(bounds.from>now())continue;
      const item=rows.get(start) ?? {start,end:bounds.end,available:false};
      rows.set(start,{...item,liveAvailable:true});
    }
    return {weeks:[...rows.values()].sort((a,b)=>b.start.localeCompare(a.start))};
  }
  async function archiveDetails(week) {
    let file;
    try{file=reports.file(week);}
    catch(error){if(error.status===404)return {available:false};throw error;}
    const info=await stat(file.path);
    if(info.size>16*1024*1024)throw new RequestError(422,'周报超出可解析的大小，可打开原报查看。');
    const key=file.path+'|'+info.mtimeMs+'|'+info.size;
    if(lastArchive?.key===key)return lastArchive.details;
    const extra=extractArchiveInsightDetails(await readFile(file.path,'utf8'));
    const details={...extra,available:true,assetBase:assetRoot(week)};
    lastArchive={key,details};
    return details;
  }
  return {async read(action,params) {
    if(action==='insight-weeks')return weekList();
    const week=params.get('week');
    if(!week || weekBounds(week).from>now())throw new RequestError(400,'请选择本周或之前的周一。');
    if(action==='evidence')return archiveDetails(week);
    if(action==='answers')return readInsightAnswers({week,params,file:name=>reports.file(week,name),
      fileUrl:name=>assetRoot(week)+encodeURIComponent(name)});
    return readInsightLive({db,runRoot,week,runId:params.get('run')});
  }};
}
