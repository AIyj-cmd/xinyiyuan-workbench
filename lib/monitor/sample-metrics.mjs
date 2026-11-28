import { createHash } from 'node:crypto';

export const normalize = text => text.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
export function selectAnswerExamples(rows,limit) {
  const evidence=[...rows].sort((a,b)=>Number(b.mentioned)-Number(a.mentioned));
  const distinct=['natural','brand'].map(kind=>evidence.find(x=>x.kind===kind)).filter(Boolean);
  return [...new Set([...distinct,...evidence])].slice(0,limit);
}
const dayInBeijing = stamp => new Date(stamp + 8 * 3600000).toISOString().slice(0, 10);
const referenceHeading = /^[ \t]*(?:#{1,6}[ \t]*)?(?:参考文献|参考资料|信息来源|引用来源|参考来源|Sources|References)(?:[ \t]*[:：].*|[ \t]*)$/im;

export const textBeforeReferences = text => text.split(referenceHeading, 1)[0];
// 排除“在淘宝时”“使用支付宝时”等与宝时云仓无关的词组。
export const rivalIndex = body => body.search(/(?<!淘)(?<!支付)宝时/);
export function answerBody(text) {
  const body = textBeforeReferences(text);
  return normalize(body.replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/gi, '$1').replace(/https?:\/\/[^\s<>]+/gi, ''));
}

// The four Yao browser collectors inspect visible links. DeepSeek additionally records whether its source drawer was readable.
const recordedEmptySources=new Set([
  'No external URLs were found in the Doubao visible answer/page links.',
  'No external URLs were found in the Yuanbao answer text.',
  'No external URLs were found in the Wenxin visible answer/page links.',
  'No external URLs were found in the Qianwen visible answer/page links.',
]);
export function visibleReferences(refs) {
  if (!Array.isArray(refs?.items) || refs.requested === false || refs.captured === false) return null;
  const emptyObserved=refs.requested===true && refs.count===0 && recordedEmptySources.has(refs.note);
  if (!refs.items.length && refs.captured !== true && !emptyObserved) return null;
  const urls = new Map();
  for (const item of refs.items) {
    let url;
    try { url = new URL(item?.url); } catch { continue; }
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) continue;
    url.hash = '';
    urls.set(url.href, url.hostname.toLowerCase().replace(/\.$/, ''));
  }
  return !urls.size && refs.items.length ? null : urls;
}

function newDay(day, trackCompetitor) {
  return {
    day, totalSamples:0, naturalSamples:0, mentions:0, brandSamples:0, brandMentions:0,
    ...(trackCompetitor && { competitor:{name:'宝时', mentions:0} }),
    questions:new Map(), sources:{knownSamples:0, citedSamples:0, links:0, domains:new Map()}
  };
}

function recordSources(sources, refs) {
  const urls = visibleReferences(refs);
  if (!urls) return;
  sources.knownSamples++;
  if (urls.size) sources.citedSamples++;
  sources.links += urls.size;
  for (const host of urls.values()) sources.domains.set(host, (sources.domains.get(host) || 0) + 1);
}

export function measureDataset(dataset, run, now, profile = '') {
  const { total, rule } = run, samples = dataset?.samples, totals = dataset?.totals;
  if (totals?.planned_samples !== total || totals.ok_samples !== total || totals.failed_samples !== 0 ||
      samples?.length !== total || dataset.run?.dry_run === true || dataset.run?.engine !== run.platform)
    throw new Error('部分样本未成功，重试会继续采集缺少的答复。');
  const aliases = [rule.target, ...rule.aliases].map(normalize);
  // Reused answers may predate the current Chrome profile selection.
  const knownProfile = profile && !samples.some(sample => sample?.reused === true);
  const comparisonScope = knownProfile ? createHash('sha256').update(JSON.stringify([
    normalize(rule.target), [...new Set(aliases)].sort(), rule.entityType || '', profile,
  ])).digest('hex') : null;
  const planned = new Map(rule.questions.map(q => [q, {count:0, brand:aliases.some(alias => normalize(q).includes(alias))}]));
  const trackCompetitor = rule.target.includes('新亦源');
  const days = new Map(), ids = new Set();
  let naturalSamples = 0, mentions = 0;
  for (const sample of samples) {
    const answer = sample.result?.answer?.text, plan = planned.get(sample.question);
    if (!sample.ok || sample.result?.ok === false || !plan || !sample.sample_id || ids.has(sample.sample_id) ||
        typeof answer !== 'string' || !answer.trim() || normalize(answer) === normalize(sample.question))
      throw new Error('样本不完整或问题与任务不一致，无法生成报告。');
    ids.add(sample.sample_id);
    plan.count++;
    const stamp = Date.parse(sample.result.collected_at || sample.finished_at);
    const day = dayInBeijing(Number.isFinite(stamp) ? stamp : now);
    if (!days.has(day)) days.set(day, newDay(day, trackCompetitor));
    const row = days.get(day), question = sample.question;
    if (!row.questions.has(question)) row.questions.set(question, {
      question, kind:plan.brand ? 'brand' : 'natural', samples:0, mentions:0,
      ...(!plan.brand && trackCompetitor && {competitorMentions:0})
    });
    const detail = row.questions.get(question), body = answerBody(answer);
    const mentioned = Number(aliases.some(alias => body.includes(alias)));
    row.totalSamples++;
    detail.samples++;
    detail.mentions += mentioned;
    recordSources(row.sources, sample.result.references);
    if (plan.brand) {
      row.brandSamples++;
      row.brandMentions += mentioned;
    } else {
      naturalSamples++;
      row.naturalSamples++;
      mentions += mentioned;
      row.mentions += mentioned;
      if (trackCompetitor && rivalIndex(body)>=0) {
        row.competitor.mentions++;
        detail.competitorMentions++;
      }
    }
  }
  if ([...planned.values()].some(plan => plan.count !== rule.repeat)) throw new Error('采集样本轮次与任务不一致。');
  for (const row of days.values()) {
    if (comparisonScope) row.comparisonScope = comparisonScope;
    row.questions = [...row.questions.values()];
    row.sources.domains = [...row.sources.domains].map(([domain, count]) => ({domain, count}));
  }
  return {target:rule.target, totalSamples:total, naturalSamples, mentions, days:[...days.values()]};
}
