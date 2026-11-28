import {lstat,readFile,rename,unlink,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';

const startMarker='<!--workbench-review-start-->';
const endMarker='<!--workbench-review-end-->';
const escape=text=>String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
async function readJSON(path){
  try {
    const info=await lstat(path);
    if(!info.isFile()||info.size>1024*1024)return null;
    return JSON.parse(await readFile(path,'utf8'));
  }catch(err){if(err.code==='ENOENT')return null;throw err;}
}

// The research timer finishes independently. Only its accepted, same-occurrence decision may enrich the published report.
export async function attachRoundReview(researchRoot,{week,occurrence,scheduleId,mainPath}){
  const dir=join(researchRoot,week);
  const review=await readJSON(join(dir,'report-review.json'));
  if(!review || review.week!==week || review.occurrence!==occurrence || review.scheduleId!==scheduleId)return false;
  const receipt=await readJSON(join(dir,'source.json'));
  if(receipt?.coverage!=='complete' || receipt.week!==week || !/^[a-f0-9]{64}$/.test(review.signature) || review.signature!==receipt.signature)return false;
  if(!Array.isArray(review.rows)||review.rows.length!==33 || !review.rows.every(row=>Array.isArray(row)&&row.length===3&&
    row.every(s=>typeof s==='string'&&s.trim()&&s.length<=5000)))return false;
  const html=await readFile(mainPath,'utf8');
  const start=html.indexOf(startMarker),end=html.indexOf(endMarker,start+startMarker.length);
  if(start<0 || end<=start || !html.slice(0,1200).includes('data-workbench-round="'+occurrence+'"'))return false;
  const rows=review.rows.map(([kind,label,text])=>'<tr><td>'+escape(kind)+'</td><th scope="row">'+escape(label)+'</th><td>'+escape(text)+'</td></tr>').join('');
  const section='<section id="review"><h2>周末复盘</h2><div class="table-wrap" role="region" aria-label="本轮五平台原答复盘" tabindex="0"><table><caption>同轮五平台原答复盘</caption>'+
    '<thead><tr><th scope="col">类别</th><th scope="col">核对项</th><th scope="col">复盘结论</th></tr></thead><tbody>'+rows+'</tbody></table></div></section>';
  if(html.slice(start+startMarker.length,end)===section)return false;
  const tmp=mainPath+'.'+randomUUID()+'.tmp';
  try{
    await writeFile(tmp,html.slice(0,start+startMarker.length)+section+html.slice(end),{flag:'wx',mode:0o600});
    await rename(tmp,mainPath);
  }finally{await unlink(tmp).catch(err=>{if(err.code!=='ENOENT')throw err;});}
  return true;
}
