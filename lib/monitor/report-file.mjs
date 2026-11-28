import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { basename, join, sep } from 'node:path';

export async function runFile(root,id,name) {
  if (!id || id==='.' || id==='..' || basename(id)!==id) throw new Error('采集记录目录无效。');
  const folder=join(await realpath(root),id), expected=join(folder,name);
  if (!expected.startsWith(folder+sep) || await realpath(expected)!==expected || !(await stat(expected)).isFile())
    throw new Error('文件不在对应采集记录目录。');
  return expected;
}

export async function readRunFile(root,id,name) {
  const path=await runFile(root,id,name);
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const info=await handle.stat();
    if(!info.isFile()||info.size>128*1024*1024)throw new Error('采集记录文件类型或大小异常。');
    return await handle.readFile();
  } finally {await handle.close();}
}
