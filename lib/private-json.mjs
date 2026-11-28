import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';

export function readPrivateJson(path, fallback) {
  try { return JSON.parse(readFileSync(path,'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

export function writePrivateJson(path, value) {
  mkdirSync(dirname(path), {recursive:true,mode:0o700});
  const tmp = path + '.' + randomUUID() + '.tmp';
  writeFileSync(tmp, JSON.stringify(value), {mode:0o600, flag:'wx'});
  renameSync(tmp, path);
}
