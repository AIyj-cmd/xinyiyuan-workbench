import { randomUUID } from 'node:crypto';
import MarkdownIt from 'markdown-it';
import { RequestError } from './request-error.mjs';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const categories = new Set(['仓点', '服务范围', '时效', '产能', '其他']);
const columns = 'id, version, category, name, statement, evidence, conditions, verified_on AS verifiedOn, phrases, updated_at AS updatedAt';
const fields = ['category','name','statement','evidence','conditions','verifiedOn','phrases'];
const markdown = new MarkdownIt({html:false});

function readInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new RequestError(400, '请填写事实内容。');
  const clean = (name, label, max, optional = false) => {
    const value = input[name] ?? '';
    if (typeof value !== 'string' || (!optional && !value.trim()) || value.length > max)
      throw new RequestError(400, '请核对' + label + '，最多 ' + max + ' 个字符。');
    return value.trim();
  };
  const category = clean('category', '分类', 12);
  if (!categories.has(category)) throw new RequestError(400, '请选择有效的事实分类。');
  const verifiedOn = clean('verifiedOn', '核实日期', 10);
  const date = new Date(verifiedOn + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(verifiedOn) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== verifiedOn)
    throw new RequestError(400, '请填写有效的核实日期。');
  const phrases = input.phrases ?? [];
  if (!Array.isArray(phrases) || phrases.length > 10 || phrases.some(s => typeof s !== 'string' || !s.trim() || s.length > 200))
    throw new RequestError(400, '可填写最多 10 个匹配短语，每个不超过 200 字。');
  return {
    category, name:clean('name','事实名称',120), statement:clean('statement','标准说法',1000),
    evidence:clean('evidence','证据来源',2000), conditions:clean('conditions','适用条件',1000,true),
    verifiedOn, phrases:[...new Set(phrases.map(s => s.trim()))],
  };
}

function fact(row) {
  return row && {...row, phrases:JSON.parse(row.phrases)};
}

function sameFact(a, b) {
  return fields.every(field => JSON.stringify(a[field]) === JSON.stringify(b[field]));
}

function* visibleInline(tokens) {
  let text='';
  for (const token of tokens) {
    if (token.type==='text' || token.type==='code_inline') text+=token.content;
    if (token.type==='softbreak') text+=' ';
    if (token.type==='image' || token.type==='hardbreak') {
      if (text) yield text;
      text='';
      if (token.type==='image') yield* visibleInline(token.children || []);
    }
  }
  if (text) yield text;
}

function* bodyParagraphs(body) {
  for (const token of markdown.parse(body,{})) {
    // Each paragraph, heading or table cell has a separate inline token.
    if (token.type==='inline') yield* visibleInline(token.children);
    if (token.type==='code_block' || token.type==='fence') yield token.content;
  }
}

function matchText(text, phrases, field) {
  for (const phrase of phrases) {
    const at=text.indexOf(phrase);
    if (at >= 0) return {field,phrase,before:text.slice(Math.max(0,at-32),at),after:text.slice(at+phrase.length,at+phrase.length+48)};
  }
  return null;
}

function articleMatcher(phrases) {
  const bodyCache=new Map();
  return article=>{
    const heading=matchText(article.title || '',phrases,'标题') || matchText(article.summary || '',phrases,'摘要');
    if (heading) return heading;
    const body=article.body || '';
    if (bodyCache.has(body)) return bodyCache.get(body);
    let match=null;
    for (const paragraph of bodyParagraphs(body)) {
      match=matchText(paragraph,phrases,'正文');
      if (match) break;
    }
    bodyCache.set(body,match);
    return match;
  };
}

export function createBrandFacts(db, transaction, now = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS brand_fact_versions (
    id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>=1),
    category TEXT NOT NULL, name TEXT NOT NULL, statement TEXT NOT NULL, evidence TEXT NOT NULL,
    conditions TEXT NOT NULL, verified_on TEXT NOT NULL, phrases TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY(id,version)
  ) STRICT`);
  const latest = db.prepare('SELECT '+columns+' FROM brand_fact_versions WHERE id=? ORDER BY version DESC LIMIT 1');
  const history = db.prepare('SELECT '+columns+' FROM brand_fact_versions WHERE id=? ORDER BY version DESC');
  const list = db.prepare(`SELECT ${columns} FROM brand_fact_versions f
    WHERE version=(SELECT max(version) FROM brand_fact_versions v WHERE f.id=v.id)
    ORDER BY updated_at DESC,name,id`);
  const insert = db.prepare('INSERT INTO brand_fact_versions (id,version,category,name,statement,evidence,conditions,verified_on,phrases,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)');
  const drafts = db.prepare('SELECT id,title,summary,body FROM drafts WHERE deleted_at IS NULL ORDER BY updated_at DESC,id');
  const jobs = db.prepare(`SELECT j.id,j.status,j.url,j.published_at AS publishedAt,j.updated_at AS updatedAt,
    j.platform_id AS platformId,p.name AS platformName,json_extract(j.snapshot,'$.title') AS title,
    json_extract(j.snapshot,'$.summary') AS summary,json_extract(j.snapshot,'$.body') AS body
    FROM jobs j LEFT JOIN platform_catalog p ON j.platform_id=p.id ORDER BY j.updated_at DESC,j.id`);

  function save(id, version, item) {
    insert.run(id,version,item.category,item.name,item.statement,item.evidence,item.conditions,item.verifiedOn,JSON.stringify(item.phrases),new Date(now()).toISOString());
    return fact(latest.get(id));
  }

  return {
    list: () => list.all().map(fact),
    create(input) {
      const item = readInput(input);
      const id = input.id ?? randomUUID();
      if (typeof id !== 'string' || !uuid.test(id)) throw new RequestError(400, '事实编号无效。');
      return transaction(() => {
        const existing=fact(latest.get(id));
        if (!existing) return save(id,1,item);
        if (sameFact(existing,item)) return existing;
        throw new RequestError(409,'该事实已保存，请重新打开核对。');
      });
    },
    update(id, input) {
      const item=readInput(input);
      if (!Number.isSafeInteger(input.version) || input.version < 1) throw new RequestError(400,'请提供正在编辑的版本号。');
      return transaction(() => {
        const previous=fact(latest.get(id));
        if (!previous) throw new RequestError(404,'找不到这项事实。');
        if (previous.version !== input.version) {
          if (previous.version === input.version + 1 && sameFact(previous,item)) return previous;
          throw new RequestError(409,'该事实已有新版本，请返回详情核对后再编辑。');
        }
        return sameFact(previous,item) ? previous : save(id,previous.version+1,item);
      });
    },
    detail(id, requestedVersion, statusOf) {
      const versions = history.all(id).map(fact);
      if (!versions.length) throw new RequestError(404,'找不到这项事实。');
      const selected = requestedVersion == null ? versions[1] ?? versions[0] : versions.find(v => String(v.version)===String(requestedVersion));
      if (!selected) throw new RequestError(404,'找不到这版事实。');
      const excerpt=articleMatcher([...new Set([selected.statement,...selected.phrases])]);
      const matches={drafts:[],published:[],queue:[]};
      for (const row of drafts.iterate()) {
        const match=excerpt(row);
        if (match) matches.drafts.push({id:row.id,title:row.title,match});
      }
      for (const row of jobs.iterate()) {
        const match=excerpt(row);
        if (!match) continue;
        const state=statusOf(row).state;
        const group=state==='published'?'published':'queue';
        matches[group].push({id:row.id,title:row.title,platformName:row.platformName || row.platformId,state,match});
      }
      return {fact:versions[0],versions,selectedVersion:selected.version,matches};
    },
  };
}

export async function handleBrandFacts({store,execution,request,response,route,readJson,json}) {
  const uri = route.pathname;
  const ledger = store.brandFacts;
  if (uri === '/api/brand-facts') {
    if (request.method === 'GET') return json(response,200,{facts:ledger.list()});
    if (request.method === 'POST') return json(response,201,ledger.create(await readJson(request)));
  } else {
    const id = uri.slice('/api/brand-facts/'.length);
    if (uuid.test(id)) {
      if (request.method === 'PUT') return json(response,200,ledger.update(id,await readJson(request)));
      if (request.method === 'GET') return json(response,200,ledger.detail(id,route.searchParams.get('version'),store.publicationLookup(execution.receipts())));
    }
  }
  throw new RequestError(404,'找不到这项事实操作。');
}
