import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { RequestError } from './request-error.mjs';

const defaults = {
  baseUrl: 'https://api.openai.com/v1', proxyUrl: '', apiKey: '',
  textModel: 'gpt-6.2-sol', textReasoningEffort: '',
};
const efforts = new Set(['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const run = promisify(execFile);
const gatewayScript = fileURLToPath(new URL('./media/gateway.py', import.meta.url));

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

function apiAddress(value) {
  let url;
  try { url = new URL(value); } catch { throw new RequestError(400,'API 地址无效。'); }
  const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.search || url.hash || url.username || url.password) {
    throw new RequestError(400,'请使用 HTTPS API 地址，本机地址也支持 HTTP。');
  }
  return url.href.replace(/\/+$/, '');
}

function proxyAddress(value) {
  if (typeof value === 'string') {
    if (!value.trim()) return '';
    try {
      const url = new URL(value);
      if (['http:', 'https:'].includes(url.protocol) && url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password) return url.origin;
    } catch { /* Show the same field error for invalid proxy URLs. */ }
  }
  throw new RequestError(400,'请填写 HTTP(S) 代理地址，例如 http://127.0.0.1:17890，或留空跟随系统。');
}

export async function probeModelGateway(input) {
  const baseUrl = apiAddress(input?.baseUrl);
  const proxyUrl = proxyAddress(input?.proxyUrl ?? '');
  let result;
  try {
    const {stdout} = await run('python3', ['-B', gatewayScript, baseUrl, proxyUrl], {timeout:15000, maxBuffer:4096});
    result = JSON.parse(stdout);
  } catch (error) {
    throw new RequestError(502, error.killed ? '网关连接超时，请检查代理和 API 地址。' : '无法启动网关测试，请检查本机 Python 环境。');
  }
  if (result.error) throw new RequestError(502, result.error);
  return result;
}

function sameOrigin(left, right) {
  return new URL(left).origin === new URL(right).origin;
}

export function settingsAt(path) {
  const current = () => ({...defaults, ...readPrivateJson(path, {})});
  function gateway() {
    const {baseUrl, proxyUrl, apiKey} = current();
    return {baseUrl, proxyUrl, apiKey};
  }
  function visible() {
    const {baseUrl, proxyUrl, apiKey, textModel, textReasoningEffort} = current();
    return {baseUrl, proxyUrl, hasKey:Boolean(apiKey), textModel, textReasoningEffort};
  }
  function save(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new RequestError(400,'请填写 API 设置。');
    const previous = current();
    const config = {...previous};
    if (input.baseUrl !== undefined) config.baseUrl = apiAddress(input.baseUrl);
    if (input.proxyUrl !== undefined) config.proxyUrl = proxyAddress(input.proxyUrl);
    if (input.textModel !== undefined) {
      const model = input.textModel;
      if (typeof model !== 'string' || !model.trim() || model.length > 256 || /[\r\n]/.test(model)) {
        throw new RequestError(400,'请填写有效的模型名称。');
      }
      config.textModel = model.trim();
    }
    if (input.textReasoningEffort !== undefined) {
      if (!efforts.has(input.textReasoningEffort)) throw new RequestError(400,'推理强度无效。');
      config.textReasoningEffort = input.textReasoningEffort;
    }
    if (input.apiKey != null && (typeof input.apiKey !== 'string' || /[\r\n]/.test(input.apiKey))) {
      throw new RequestError(400,'API Key 格式无效。');
    }
    config.apiKey = input.clearKey ? '' : input.apiKey?.trim() || (sameOrigin(config.baseUrl,previous.baseUrl) ? previous.apiKey : '');
    writePrivateJson(path,config);
    return visible();
  }
  return {visible,save,gateway};
}
