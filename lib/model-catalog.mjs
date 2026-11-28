import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RequestError } from './request-error.mjs';

const helper=fileURLToPath(new URL('./media/model_catalog.py',import.meta.url));
const cache=join(homedir(),'.codex','models_cache.json');
const levels=['none','minimal','low','medium','high','xhigh','max','ultra'];

function efforts(values) {
  if (!Array.isArray(values)) return [];
  const names=values.map(value=>typeof value==='string'?value:value?.effort);
  return levels.filter(level=>names.includes(level));
}
function validId(id) {
  return typeof id==='string' && id.trim()===id && id.length>0 && id.length<=256 && !/[\x00-\x1f\x7f]/.test(id);
}
async function gatewayModels(connection) {
  if (!connection.apiKey) throw new RequestError(409,'请先保存该网关的 API Key，再读取模型。');
  const output=await new Promise((resolve,reject)=>{
    const child=execFile('python3',['-B',helper],{timeout:22000,maxBuffer:4*1024*1024},(error,stdout)=>{
      if (error) reject(new RequestError(502,'读取网关模型失败，请检查连接后重试。'));
      else resolve(stdout);
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify(connection));
  });
  const result=JSON.parse(output);
  if (result.error) throw new RequestError(502,result.error);
  return result.models;
}

export async function modelCatalog(settings,refresh=false) {
  let known=new Map();
  try {
    const local=JSON.parse(await readFile(cache,'utf8'));
    known=new Map(local.models.filter(m=>m.visibility!=='hide' && m.supported_in_api!==false && validId(m.slug))
      .map(m=>[m.slug,efforts(m.supported_reasoning_levels)]));
  } catch (error) {
    if (!['ENOENT','EACCES'].includes(error.code) && !(error instanceof SyntaxError || error instanceof TypeError)) throw error;
  }
  const rows=refresh ? await gatewayModels(settings.gateway())
    : [...new Set([...known.keys(),settings.visible().textModel])].map(id=>({id}));
  const models=new Map();
  for (const row of rows) {
    if (!validId(row.id)) continue;
    const declared=efforts(row.efforts);
    models.set(row.id,{id:row.id,efforts:declared.length?declared:known.get(row.id)||[]});
  }
  return {source:refresh?'gateway':'local',models:[...models.values()],levels};
}
