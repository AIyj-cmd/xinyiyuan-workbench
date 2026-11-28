import { createInsightReader } from './lib/monitor/insight-api.mjs';
import { createMonthlyArchive } from './lib/monitor/monthly-archive.mjs';
import { readMonthlyStatistics } from './lib/monitor/monthly-statistics.mjs';
import { beijingDay } from './public/publication.mjs';
import { handleBrandFacts } from './lib/brand-facts.mjs';
import { createMailService } from './lib/official-mail.mjs';
import { createMonitorService } from './lib/monitor-service.mjs';
import { createWeeklyReports, recentQuestionsSync, defaultReportRoot } from './lib/monitor-reports.mjs';
import { createWeeklyArchive, renderRunDocument } from './lib/monitor/weekly-archive.mjs';
import { createArchivedWordReader, repairArchivedWordDrafts } from './lib/archived-word-repair.mjs';
import { readPageSettings } from './lib/page-settings.mjs';
import { observeRequest } from './lib/log-request.mjs';
import { createServer } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore, RequestError } from './lib/store.mjs';
import { importWord, inspectWord, maxWordBytes } from './lib/word-import.mjs';
import { batchPreview, BatchInputError, rebaseSavedBatch } from './lib/baijiahao-plan.mjs';
import { publicationStatus } from './lib/publication-status.mjs';
import { createPublicationHistory } from './lib/publication-history.mjs';
import { checkRecordFilters, recordFilters, workloadRecords } from './public/workload-records.mjs';

const publicRoot = fileURLToPath(new URL('./public', import.meta.url));
const markdownScript = fileURLToPath(new URL('./node_modules/markdown-it/dist/browser/markdown-it.umd.min.js', import.meta.url));
const defaultDataDirectory = fileURLToPath(new URL('./.data', import.meta.url));
const maxRequestBytes = 2 * 1024 * 1024;
const extensionOrigin = 'chrome-extension://bklkgdbkhaiejfemgkakoogipjlpmhle';
const verifiedBindingPath = /^\/api\/bindings\/([a-z0-9-]+)\/verified$/;
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function secureHeaders(response) {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "img-src 'self' data: https://*:*/favicon.ico http://*:*/favicon.ico",
  ].join('; '));
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
}

function json(response, status, data) {
  response.audit?.output(data,status);
  const body = JSON.stringify(data);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  response.end(body);
}

async function readBytes(request, limit, tooLarge) {
  if (Number(request.headers['content-length']) > limit) throw new RequestError(413, tooLarge);
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new RequestError(413, tooLarge);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function readJson(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw new RequestError(415, '请以 application/json 提交数据。');
  }
  const bytes = await readBytes(request, maxRequestBytes, '请求内容过长。');
  let data;
  try {
    data=JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new RequestError(400, '请求内容不是有效的 JSON。');
  }
  request.audit?.input(data);
  return data;
}

async function serveStatic(request, response, pathname) {
  if (!['GET', 'HEAD'].includes(request.method)) throw new RequestError(405, '此页面仅支持读取。');
  const filename = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (!/^[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/.test(filename) || !Object.hasOwn(types, extname(filename))) {
    throw new RequestError(404, '找不到这个页面。');
  }

  let content;
  try {
    if (pathname === '/vendor/markdown-it.js') {
      content = await readFile(markdownScript);
    } else {
      const canonicalPath = await realpath(resolve(publicRoot, filename));
      if (!canonicalPath.startsWith(publicRoot + sep)) throw new RequestError(404, '找不到这个页面。');
      content = await readFile(canonicalPath);
    }
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) throw error;
    throw new RequestError(404, '找不到这个页面。');
  }

  response.writeHead(200, {
    'Content-Type': types[extname(filename)],
    'Content-Length': content.length,
  });
  response.end(request.method === 'HEAD' ? undefined : content);
}

// Sandboxed report pages have opaque origins. A week-scoped, unguessable link lets their
// own relative HTML attachments open without giving other origins access to workbench APIs.
const reportLinkKey=randomBytes(32);
const reportCode=week=>createHmac('sha256',reportLinkKey).update(week).digest('hex').slice(0,32);
function isReportAttachment(request,pathname) {
  const match=/^\/api\/monitor\/weekly\/files\/(\d{4}-\d{2}-\d{2})\/([a-f0-9]{32})\/[^/]+$/.exec(pathname);
  return Boolean(match && request.method==='GET' && request.headers['sec-fetch-mode']==='navigate' &&
    timingSafeEqual(Buffer.from(match[2]),Buffer.from(reportCode(match[1]))));
}

async function serveMonitorReport(response, path, {generated=false,downloadName,embed=false}={}) {
  const content = await readFile(path);
  // Archived interactive reports may run their own charts in an opaque origin, with no network or form access.
  response.setHeader('Content-Security-Policy', (generated?"sandbox allow-popups allow-downloads":"sandbox allow-scripts allow-popups")+"; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; frame-ancestors "+(embed?"'self'":"'none'")+"; form-action 'none'");
  if(downloadName)response.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(downloadName));
  response.writeHead(200, {'Content-Type':'text/html; charset=utf-8','Content-Length':content.length});
  response.end(content);
}

async function handleMonitor(monitor, weekly, request, response, route) {
  const parts = route.pathname.slice('/api/monitor'.length).split('/').slice(1);
  const [section, id, action] = parts;
  const method = request.method;
  if (section === 'questions' && id === 'history' && parts.length === 2 && method === 'GET')
    return json(response,200,monitor.questionHistory(route.searchParams.get('scope') || 'shared',route.searchParams.get('before')));
  if (section === undefined && method === 'GET') return json(response,200,await monitor.snapshot());
  if (section === 'monthly' && method === 'GET') {
    const monthly=weekly.monthly;
    const current=monthly.current();
    if (parts.length===2 && id==='months') {
      const months=monthly.originals.months().filter(month=>month<=current);
      return json(response,200,{months,current});
    }
    const month=route.searchParams.get('month');
    if (typeof month!=='string' || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month) || month>current)
      throw new RequestError(400,'请选择本月或之前的有效月份。');
    if (parts.length===2 && id==='report')
      return serveMonitorReport(response,monthly.originals.file(month).path,{embed:route.searchParams.get('embed')==='1'});
    if (parts.length===1) {
      const archivePreview=monthly.originals.preview(month);
      if(!archivePreview)throw new RequestError(404,'该月尚未归档月报原文。');
      const archiveUrl='/api/monitor/monthly/report?month='+month;
      const stats=await monthly.summary(month);
      return json(response,200,{...stats,current:month===current,archiveUrl,archivePreview});
    }
  }
  if (section === 'weekly' && parts.length === 2 && id === 'generate' && method === 'POST') {
    const input = await readJson(request);
    return json(response,200,await weekly.archive.generate(input?.week));
  }
  if (section === 'weekly' && method === 'GET') {
    const selected = route.searchParams.get('week') ?? undefined;
    if(parts.length === 2 && ['insight-weeks','evidence','answers','live'].includes(id))
      return json(response,200,await weekly.insights.read(id,route.searchParams));
    if(parts.length === 1) return json(response,200,await weekly.archive.summary(selected));
    if(parts.length === 2 && id === 'round')
      return json(response,200,weekly.round(selected,route.searchParams.get('schedule'),Number(route.searchParams.get('occurrence'))));
    if(parts.length === 2 && id === 'weeks') return json(response,200,{weeks:await weekly.archive.weeks()});
    if(parts.length === 2 && id === 'summary-report') {
      const path=await weekly.archive.file(selected);
      const content=await readFile(path);
      response.setHeader('Content-Security-Policy',"sandbox; default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
      if(route.searchParams.get('download')==='1')
        response.setHeader('Content-Disposition',"attachment; filename=\"GEO-"+selected+".html\"; filename*=UTF-8''"+encodeURIComponent('新亦源-GEO周报-'+selected+'.html'));
      response.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Length':content.length});
      return response.end(content);
    }
    if(parts.length === 2 && id === 'report') {
      const week = route.searchParams.get('week') || weekly.summary().start;
      const {name} = weekly.file(week);
      response.writeHead(302, {Location:'/api/monitor/weekly/files/' + encodeURIComponent(week) + '/' + reportCode(week) + '/' + encodeURIComponent(name)});
      return response.end();
    }
    if(parts.length === 5 && id === 'files' && parts[3] === reportCode(action)) {
      let name;
      try {name = decodeURIComponent(parts[4]);} catch {throw new RequestError(400,'报告文件名无效。');}
      const file=weekly.file(action,name);
      return serveMonitorReport(response,file.path,{generated:file.generated,downloadName:file.generated&&route.searchParams.get('download')==='1'&&name});
    }
  }
  if (section === 'questions' && parts.length === 1) {
    if (method === 'GET') return json(response,200,monitor.questionBank());
    if (method === 'PUT') return json(response,200,monitor.updateQuestions(await readJson(request)));
  }
  if (section === 'runs') {
    if(parts.length === 3 && action === 'statistics' && method === 'GET') {
      const content=await renderRunDocument(monitor.resultStatistics(id));
      response.setHeader('Content-Security-Policy',"sandbox; default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
      response.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Length':Buffer.byteLength(content)});
      return response.end(content);
    }
    if(parts.length === 3 && action === 'report' && method === 'GET') return serveMonitorReport(response,await monitor.reportPath(id));
  }
  throw new RequestError(404,'找不到这个数据监测接口。');
}

async function handleApi(store, history, mail, monitor, weekly, request, response, route) {
  const { pathname, searchParams } = route;
  const { method } = request;
  if(pathname==='/api/brand-facts'||pathname.startsWith('/api/brand-facts/'))
    return handleBrandFacts({store,history,request,response,route,readJson,json});
  if(pathname==='/api/monitor'||pathname.startsWith('/api/monitor/'))return handleMonitor(monitor,weekly,request,response,route);
  if(pathname==='/api/logs'&&method==='GET')return json(response,200,store.logs.list(searchParams));
  if(pathname==='/api/logs/interactions'&&method==='POST'){
    // Let tabs opened before the logging change discard their pending gesture batches.
    request.resume();
    return json(response,200,{saved:true,tracking:false});
  }
  if (pathname === '/api/mail' && method === 'GET') return json(response,200,mail.list(searchParams));
  if (pathname === '/api/mail/account' && method === 'PUT') {
    await mail.connect(await readJson(request),request.audit?.trace);
    return json(response,200,mail.list());
  }
  if (pathname === '/api/mail/account' && method === 'DELETE') {
    mail.disconnect();
    return json(response,200,mail.list());
  }
  if (pathname === '/api/mail/sync' && method === 'POST') {
    const result = await mail.collect((await readJson(request))?.older===true,request.audit?.trace);
    return json(response,200,result);
  }
  const letter=/^\/api\/mail\/letters\/(\d+)$/.exec(pathname);
  if (letter) {
    const id=Number(letter[1]);
    if (method==='GET') return json(response,200,mail.getLetter(id));
    if (method==='PATCH') return json(response,200,mail.edit(id,await readJson(request)));
  }
  if (pathname === '/api/workspace' && method === 'GET') {
    const summary = history.summaries();
    const workspace = store.workspace(summary.receipts);
    workspace.publicationHistory = summary;
    workspace.pageSettings=readPageSettings(store.db);
    return json(response, 200, workspace);
  }
  if (pathname === '/api/publications' && method === 'GET') {
    return json(response,200,{jobs:store.publicationJobs(history.receipts()),draftIds:store.activeDraftIds()});
  }
  const workload = /^\/api\/workload\/(\d{4}-\d{2})(?:\/(target|other|reports|records|export\.xlsx)(?:\/(month|\d{4}-\d{2}-\d{2}))?)?$/.exec(pathname);
  if (workload) {
    const [,month,action,slot] = workload;
    const channels = [...store.platforms(), ...store.platforms(true)];
    const jobs = () => store.publicationJobs(history.receipts());
    const read = () => store.workload.read(month,channels,jobs());
    const filtersFor = data => {
      const filters = recordFilters(searchParams);
      const error = checkRecordFilters(data,filters);
      if (error) throw new RequestError(400,error);
      return filters;
    };
    if (action === 'export.xlsx' && !slot) {
      if (method !== 'GET') throw new RequestError(405,'请使用 GET 导出 Excel。');
      const data = read();
      const scope = searchParams.get('scope') || 'month';
      if (!['month','records'].includes(scope)) throw new RequestError(400,'请选择导出范围。');
      const filters = filtersFor(data);
      const {workloadExcel} = await import('./lib/workload-excel.mjs');
      const bytes = await workloadExcel(data,scope,filters);
      const label = month+'-'+(scope==='month' ? '我的工作量' : '工作量筛选明细')+'.xlsx';
      response.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition':`attachment; filename="workload-${month}.xlsx"; filename*=UTF-8''${encodeURIComponent(label)}`,
        'Content-Length':bytes.length});
      return response.end(bytes);
    }
    if (action === 'records' && !slot) {
      if (method === 'GET') {
        const data = read();
        const records = workloadRecords(data,filtersFor(data));
        return json(response,200,{month,records,total:records.length});
      }
      if (!['POST','PATCH','DELETE'].includes(method)) throw new RequestError(405,'不支持此工作量记录操作。');
      const input = await readJson(request);
      store.workload.changeRecord(month,method,input,channels,jobs());
    } else if (action) {
      if (method !== 'PUT') throw new RequestError(405,'请使用 PUT 保存工作量。');
      const input = await readJson(request);
      if (action === 'target' && !slot) store.workload.setTarget(month,input);
      else if (action === 'other' && slot) store.workload.setOther(month,slot,input?.changes);
      else if (action === 'reports' && slot) store.workload.setReport(month,slot,input?.done);
      else throw new RequestError(404,'工作量记录不存在。');
    } else if (method !== 'GET') throw new RequestError(405,'请使用 GET 查看工作量。');
    return json(response,200,read());
  }
  if (pathname === '/api/queue/history' && method === 'GET') return json(response, 200, history.summaries());
  if (pathname === '/api/platforms' && method === 'GET') {
    if (searchParams.get('catalog') === '1') {
      const catalog = store.platformCatalog();
      return json(response, 200, catalog);
    }
    return json(response, 200, store.platforms());
  }
  if (pathname === '/api/platforms' && method === 'POST') {
    return json(response, 201, store.addPlatform(await readJson(request)));
  }
  const platformRoute = /^\/api\/platforms\/([a-z0-9-]+)(\/restore)?$/.exec(pathname);
  if (platformRoute && !platformRoute[2] && method === 'DELETE') {
    store.setPlatformEnabled(platformRoute[1], false);
    response.writeHead(204);
    return response.end();
  }
  if (platformRoute?.[2] && method === 'POST') {
    return json(response, 200, store.setPlatformEnabled(platformRoute[1], true));
  }
  if (pathname === '/api/drafts' && method === 'GET') {
    return json(response, 200, store.drafts(searchParams.get('q') ?? ''));
  }
  if (pathname === '/api/drafts' && method === 'POST') {
    return json(response, 201, store.createDraft(await readJson(request)));
  }
  if (pathname === '/api/drafts/trash' && method === 'GET')
    return json(response,200,store.trashedDrafts(searchParams.get('q')?.trim() || '', Number(searchParams.get('page'))));
  const trashed = /^\/api\/drafts\/trash\/([a-f\d-]{36})(\/restore)?$/.exec(pathname);
  if (trashed && !trashed[2] && method === 'GET') return json(response,200,store.trashedDraft(trashed[1]));
  if (trashed?.[2] && method === 'POST') {
    const input = await readJson(request);
    return json(response,200,store.restoreDraft(trashed[1],input?.deletedAt,history.receipts()));
  }
  if (['/api/drafts/import-word','/api/drafts/inspect-word'].includes(pathname) && method === 'POST') {
    const bytes = await readBytes(request, maxWordBytes, '每份 Word 文件最大为 20 MB，请拆分或压缩后重试。');
    if (pathname.endsWith('/inspect-word')) return json(response,200,await inspectWord(store,searchParams.get('filename'),bytes));
    const result = await importWord(store, searchParams.get('filename'), bytes);
    return json(response, result.created ? 201 : 200, result);
  }
  const wordImage = /^\/api\/word-images\/([0-9a-f]{64})$/.exec(pathname);
  if (wordImage && (method === 'GET' || method === 'HEAD')) {
    const { mime, bytes } = store.wordImage(wordImage[1]);
    response.writeHead(200, { 'Content-Type': mime, 'Content-Length': bytes.length });
    return response.end(method === 'GET' ? bytes : undefined);
  }
  if (pathname === '/api/jobs' && method === 'GET') {
    return json(response, 200, store.jobs({
      receipts: history.receipts(),
      q: searchParams.get('q') ?? '', platform: searchParams.get('platform') ?? '', status: searchParams.get('status') || 'all',
      view: searchParams.get('view') || '', day: searchParams.get('day') || '', page: searchParams.get('page'),
    }));
  }
  if (pathname === '/api/jobs' && method === 'POST') {
    const result = store.createJobs(await readJson(request));
    const statusOf = store.publicationLookup(history.receipts());
    for (const job of result.jobs) job.publication=statusOf(job);
    return json(response, result.createdCount ? 201 : 200, result);
  }
  if (pathname === '/api/jobs/manual' && method === 'POST') {
    const { job, created } = store.createManualJob(await readJson(request));
    return json(response, created ? 201 : 200, { ...job, publication:publicationStatus(job) });
  }
  const conflictRoute = /^\/api\/(baijiahao|toutiao)\/schedule-conflicts$/.exec(pathname);
  if (conflictRoute && method === 'GET') return json(response,200,history.scheduleConflicts(conflictRoute[1],{
    firstAt:searchParams.get('firstAt'), batchId:searchParams.get('batch')
  }));
  const receiptsRoute = /^\/api\/(baijiahao|toutiao)\/batches\/([a-f\d-]{36})\/receipts$/.exec(pathname);
  if (receiptsRoute && method === 'GET') return json(response,200,history.details(receiptsRoute[1],receiptsRoute[2]));
  const batchRoute = /^\/api\/(baijiahao|toutiao)\/(preview|batches|batch-articles)(?:\/([a-f\d-]{36}))?$/.exec(pathname);
  if (batchRoute) {
    const [, platformId, action, batchId] = batchRoute;
    if (action === 'batch-articles' && method === 'GET' && !batchId)
      return json(response,200,store.batchArticles(platformId,history.receipts()));
    if (action === 'preview' && method === 'GET' && !batchId) {
      store.requireActivePlatform(platformId);
      return json(response, 200, batchPreview(searchParams.get('firstAt'), [], platformId));
    }
    if (action === 'batches' && method === 'POST' && !batchId) {
      const input = await readJson(request);
      if (input && Object.hasOwn(input,'delegateAccount'))
        throw new RequestError(410,'工作台现仅保存手工排期。请刷新页面后重新保存。');
      const result = store.createBatch(platformId,input);
      return json(response, result.created ? 201 : 200, result);
    }
    if (action === 'batches' && method === 'GET' && batchId) {
      const batch = store.batch(platformId, batchId);
      if (searchParams.get('download') === '1')
        response.setHeader('Content-Disposition', `attachment; filename="${platformId}-plan-${batch.id}.json"`);
      return json(response, 200, searchParams.has('firstAt') ? rebaseSavedBatch(batch, searchParams.get('firstAt')) : batch);
    }
  }
  const binding = /^\/api\/bindings\/([a-z0-9-]+)$/.exec(pathname);
  if (binding && method === 'PUT') {
    return json(response, 200, store.bindAccount(binding[1], await readJson(request)));
  }
  if (binding && method === 'DELETE') {
    store.unbindAccount(binding[1]);
    response.writeHead(204);
    return response.end();
  }
  const draft = /^\/api\/drafts\/([a-f\d-]{36})$/.exec(pathname);
  if (draft && method === 'GET') {
    return json(response, 200, store.draft(draft[1]));
  }
  if (draft && method === 'PUT') {
    return json(response, 200, store.updateDraft(draft[1], await readJson(request)));
  }
  if (draft && method === 'DELETE') {
    store.deleteDraft(draft[1]);
    response.writeHead(204);
    return response.end();
  }
  const job = /^\/api\/jobs\/([a-f\d-]{36})$/.exec(pathname);
  if (job && method === 'GET') {
    const detail = store.job(job[1]);
    const receipt = history.receipts().find(r => r.task === job[1]);
    if (receipt) detail.receipt = receipt;
    if(detail.platformId==='bilibili' && detail.kind!=='manual'){
      const draft=history.draftReceipt(job[1]);
      if(draft)detail.draftReceipt=draft;
    }
    detail.publication = publicationStatus(detail,receipt,Boolean(detail.batchIds.length));
    response.setHeader('ETag', '"' + detail.revision + '"');
    return json(response, 200, detail);
  }
  if (job && method === 'PATCH') {
    const input = await readJson(request);
    const receipts = history.receipts();
    const updated = store.updateJob(job[1], input, request.headers['if-match'],receipts);
    updated.publication = store.publicationLookup(receipts)(updated);
    return json(response, 200, updated);
  }
  if (job && method === 'DELETE') {
    store.deleteJob(job[1], request.headers['if-match'],history.receipts());
    response.writeHead(204);
    return response.end();
  }
  throw new RequestError(404, '找不到这个接口。');
}

async function handleVerifiedBinding(store, request, response, platformId) {
  response.setHeader('Vary', 'Origin');
  if (request.headers.origin !== extensionOrigin) {
    throw new RequestError(403, '请通过新亦源 Chrome 扩展确认绑定。');
  }
  response.setHeader('Access-Control-Allow-Origin', extensionOrigin);
  if (request.method === 'OPTIONS' && request.headers['access-control-request-method'] === 'PUT') {
    response.setHeader('Access-Control-Allow-Methods', 'PUT');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (request.headers['access-control-request-private-network'] === 'true') {
      response.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
    response.writeHead(204);
    return response.end();
  }
  if (request.method !== 'PUT') throw new RequestError(405, '此接口仅支持确认绑定。');
  return json(response, 200, store.bindVerifiedAccount(platformId, await readJson(request)));
}

export function createWorkbenchServer({
  databasePath = resolve(process.env.WORKBENCH_DATA_DIR || defaultDataDirectory, 'workbench.sqlite'),
  now, workRoot, mailOptions = {}, monitorOptions = {},
} = {}) {
  const store = openStore(databasePath,now);
  const transient = databasePath === ':memory:' ? mkdtempSync(resolve(tmpdir(),'xyy-workbench-')) : null;
  const dataDir = transient || dirname(resolve(databasePath));
  const archiveReader = createArchivedWordReader(store.db,{
    workRoot:workRoot || (transient ? resolve(transient,'work') : resolve(homedir(),'data','工作')),
  });
  const history = createPublicationHistory(store, {dataDir:transient ? null : dataDir,now});
  const mail = createMailService({dir:resolve(dataDir,'mail'),now,logs:store.logs,...mailOptions});
  const reportRoot=monitorOptions.reportRoot || process.env.WORKBENCH_GEO_REPORT_ROOT || defaultReportRoot;
  const runRoot=resolve(monitorOptions.runRoot || resolve(dataDir,'monitor-runs'));
  const monitor=createMonitorService(store.monitor,{
    dataDir,runRoot,now,defaultQuestions:monitorOptions.defaultQuestions ?? (()=>recentQuestionsSync(reportRoot,(now || Date.now)())),
  });
  const sampleWeeks=()=>monitor.sampleWeeks();
  const samples=(from,until)=>monitor.weeklySamples(from,until);
  const reports = createWeeklyReports({root:reportRoot,now,samples,sampleWeeks,
    roundSamples:monitor.roundSamples});
  const archive = createWeeklyArchive({root:reportRoot,now,reports,logs:store.logs});
  const insights=createInsightReader({reports,archive,db:store.db,runRoot,reportCode,now});
  const today=()=>beijingDay((now||Date.now)());
  const monthly={originals:createMonthlyArchive(reportRoot),current:()=>today().slice(0,7),
    summary:month=>readMonthlyStatistics(month,{archive,reports,samples})};
  const weekly = {...reports,archive,insights,monthly};
  const server = createServer({ requestTimeout: 30_000 }, async (request, response) => {
    secureHeaders(response);
    try {
      const port = server.address().port;
      const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      if (port === 80) allowedHosts.push('127.0.0.1', 'localhost');
      const host = request.headers.host?.toLowerCase();
      if (!allowedHosts.includes(host)) throw new RequestError(403, '请从本机访问工作台。');
      if (!request.url?.startsWith('/') || request.url.startsWith('//') || request.url.includes('\\')) {
        throw new RequestError(400, '请求路径无效。');
      }
      const route = new URL(request.url, `http://${host}`);
      const verifiedBinding = verifiedBindingPath.exec(route.pathname);
      if (verifiedBinding) {
        if(request.headers.origin===extensionOrigin)observeRequest(request,response,route,store.logs,now);
        await handleVerifiedBinding(store, request, response, verifiedBinding[1]);
        return;
      }
      if (route.pathname.startsWith('/api/')) {
        const origin = request.headers.origin;
        const fetchSite = request.headers['sec-fetch-site'];
        if (((origin && origin !== route.origin) || (fetchSite && !['same-origin', 'none'].includes(fetchSite))) && !isReportAttachment(request,route.pathname)) {
          throw new RequestError(403, '请在工作台内操作。');
        }
        observeRequest(request,response,route,store.logs,now);
        await handleApi(store, history, mail, monitor, weekly, request, response, route);
      } else {
        await serveStatic(request, response, route.pathname);
      }
    } catch (error) {
      request.resume();
      if (response.headersSent || response.destroyed) return;
      if (error instanceof BatchInputError) {
        json(response, 400, { error: error.message });
      } else if (error instanceof RequestError) {
        if (error.status === 413) response.setHeader('Connection', 'close');
        json(response, error.status, { error: error.message });
      } else {
        console.error(error);
        json(response, 500, { error: '工作台处理请求失败，请重试。' });
      }
    }
  });
  let startupRepair;
  const repairController=new AbortController();
  server.once('listening', () => {
    history.syncReceipts();
    startupRepair=repairArchivedWordDrafts({store,archive:archiveReader},{signal:repairController.signal}).then(summary=>{
      if(summary.updated||summary.failed)store.logs.append({source:'service',module:'drafts',action:'恢复 Word 原稿表格',
        result:summary.failed?'warning':'success',detail:`已升级 ${summary.updated} 篇，保留 ${summary.skipped} 篇现有正文，失败 ${summary.failed} 篇。`});
    }).catch(error=>{if(!repairController.signal.aborted)console.error('Word 旧稿格式恢复未完成',error.message);});
  });
  server.once('close', () => {
    repairController.abort();
    void Promise.allSettled([startupRepair,mail.close(),archive.close()]).then(()=>{
      store.close();
      if(transient)rmSync(transient,{recursive:true,force:true});
    });
  });
  return server;
}

const isEntryPoint = import.meta.main ?? (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url));
if (isEntryPoint) {
  const port = Number(process.env.PORT ?? 4173);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error('PORT 必须为 0 到 65535 之间的整数。');
  }
  const server = createWorkbenchServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`新亦源 GEO 发稿工作台 http://127.0.0.1:${server.address().port}`);
  });
  process.once('SIGTERM', () => server.close());
  process.once('SIGINT', () => server.close());
}
