import { DomUtils, parseDocument } from 'htmlparser2';
import { monitorPlatforms } from '../monitor-store.mjs';

const children = node => node?.children || [];
const tags = (node, tag) => DomUtils.getElementsByTagName(tag, children(node));
const text = node => node ? DomUtils.textContent(node).trim() : '';
const section = (doc, id) => DomUtils.getElementById(id, children(doc));
const classed = (node, cls) => DomUtils.findOne(el => el.attribs?.class?.split(/\s+/).includes(cls), children(node));
const cells = row => children(row).filter(el => el.name === 'th' || el.name === 'td');
const platformId = value => [...monitorPlatforms].find(([, name]) => value.startsWith(name))?.[0];
const whole = value => /^\d+$/.test(value) ? Number(value) : null;
const fraction = value => {
  const m = value.match(/^(\d+)\s*\/\s*(\d+)/);
  return m && +m[1] <= +m[2] ? [+m[1], +m[2]] : null;
};
const dates = value => [...value.matchAll(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})/g)]
  .map(m => [m[1], m[2].padStart(2,'0'), m[3].padStart(2,'0')].join('-'))
  .filter(date => {
    const stamp=Date.parse(date+'T00:00:00Z');
    return Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===date;
  });
function tableData(table) {
  const rows = tags(table,'tr').map(cells);
  return {headers:(rows.shift() || []).map(text), rows};
}

function sampleWindow(meta,sampled){
  const match=/采集[：:]\s*(\d{4}[/-]\d{1,2}[/-]\d{1,2})\s+(\d{1,2}:\d{2}(?::\d{2})?)\s*[-—–至~～]\s*(\d{4}[/-]\d{1,2}[/-]\d{1,2})\s+(\d{1,2}:\d{2}(?::\d{2})?)/.exec(meta);
  if(match){
    const stamp=(date,time)=>{
      const [day]=dates(date);
      const [h,m,s='00']=time.split(':');
      if(!day||Number(h)>23||Number(m)>59||Number(s)>59)return null;
      return day+'T'+h.padStart(2,'0')+':'+m+':'+s;
    };
    const start=stamp(match[1],match[2]),end=stamp(match[3],match[4]);
    if(start&&end&&start<=end)return [start,end];
  }
  // Day-only metadata cannot establish that two reports on the same day are independent.
  const days=[...sampled].sort();
  return [days[0]+'T00:00:00',days.at(-1)+'T23:59:59'];
}

function readPlatforms(doc) {
  const {headers, rows} = tableData(tags(section(doc,'competition'),'table')[0]);
  const col = headers.findIndex(value => /新亦源.*提及/.test(value));
  const rival = headers.findIndex(value => /宝时.*提及/.test(value));
  const bothColumn = headers.indexOf('双方同现');
  const orderColumn = headers.findIndex(value => /^同现首次[：:]\s*新先\s*\/\s*宝先$/.test(value));
  const channels = new Map();
  for (const row of rows) {
    const id = platformId(text(row[0]));
    const pair = fraction(text(tags(row[col],'small')[0]));
    if (!id || !pair || !pair[1] || channels.has(id)) continue;
    const [hits,total] = pair;
    const competitor = fraction(text(tags(row[rival],'small')[0]));
    const both = whole(text(row[bothColumn]));
    const order = text(row[orderColumn]).match(/^(\d+)\s*\/\s*(\d+)$/);
    // These two numbers are independent counts; they are not a numerator and denominator.
    const validOrder = order && competitor?.[1] === total && both !== null &&
      +order[1] + +order[2] === both && both <= Math.min(hits,competitor[0]) && hits + competitor[0] - both <= total;
    channels.set(id, {id, name:monitorPlatforms.get(id), method:text(tags(row[0],'small')[0]), hits, total,
      competitorHits:competitor?.[1] === total ? competitor[0] : null, totalSamples:null, sourceLinks:null, domains:[],
      ...(validOrder && {mentionOrder:{targetFirst:Number(order[1]),competitorFirst:Number(order[2]),both}})});
  }
  for (const t of tags(section(doc,'appendix'),'table')) {
    const {headers, rows} = tableData(t);
    const count = headers.indexOf('样本'), time = headers.indexOf('采集时间');
    if (count < 0) continue;
    for (const row of rows) {
      const p = channels.get(platformId(text(row[0])));
      if (!p) continue;
      const result = fraction(text(row[count])), sampled = dates(text(row[time]));
      if (result && result[0]>=p.total) p.totalSamples=result[0];
      if (sampled.length) p.sampledRange=[sampled[0],sampled.at(-1)];
    }
  }
  return channels;
}

function readQuestions(doc) {
  const {headers}=tableData(tags(section(doc,'matrix'),'table')[0]);
  const groups=new Map();
  for(const row of tableData(tags(section(doc,'groups'),'table')[0]).rows){
    const name=text(row[0]), range=text(row[1]).match(/^Q(\d+)\s*[-–—至]\s*Q?(\d+)$/i);
    if(!range||!name)continue;
    const first=Number(range[1]), last=Number(range[2]);
    if(!Number.isSafeInteger(last)||last<first||last-first>100)continue;
    for(let n=first;n<=last;n++)groups.set(n,name);
  }
  const data=[];
  // Some archived tables omit the header row. Their question text is still useful for the seed.
  const questions = tags(section(doc,'matrix'),'tr').map(cells);
  for (const row of questions) {
    const code=text(tags(row[0],'strong')[0]).match(/^Q(\d+)$/i);
    if (!code)continue;
    const question=children(row[0]).filter(node=>node.type==='text').map(text).join(' ').trim();
    if(!question)continue;
    const category=text(tags(row[0],'small')[0]);
    const kind = category.includes('品牌验证') ? 'brand' : category.includes('自然选型') ? 'natural' : null;
    const platforms=[];
    row.slice(1).forEach((cell,i)=>{
      const id=platformId(headers[i+1]||''),value=text(cell);
      if (!id || !kind || !value || value==='—')return;
      let mentions=null;
      if(kind==='natural'){
        if (/^(双方|仅新亦源)/.test(value))mentions=1;
        else if(/^(仅宝时|均未提及)/.test(value))mentions=0;
      }
      platforms.push({id,samples:1,mentions});
    });
    data.push({question,kind,platforms,scenario:groups.get(Number(code[1]))||null});
  }
  return data;
}

function readSources(doc, channels) {
  const tables = tags(section(doc,'sources'),'table');
  const {headers, rows}=tableData(tables[0]);
  const column = headers.indexOf('来源记录');
  if(column>=0)for(const row of rows){
    const p=channels.get(platformId(text(row[0])));
    if(p)p.sourceLinks=whole(text(row[column]));
  }
  // The archive pairs a platform's domain preview with its full source list. Prefer counts from the
  // complete list when they reconcile to that platform's published total.
  let channel=null;
  for(const t of tables.slice(1)){
    const {headers,rows}=tableData(t);
    const countIndex=headers.indexOf('记录次数'),domainIndex=headers.indexOf('主要域名');
    if(countIndex<0)continue;
    if(domainIndex>=0){
      let heading=t.parent?.prev;
      while(heading && heading.type!=='tag')heading=heading.prev;
      channel=heading?.name==='h3' && channels.get(platformId(text(heading)));
      if(!channel)continue;
      for(const row of rows){
        const domain=text(row[domainIndex]).toLowerCase().replace(/\.$/,'');
        const count=whole(text(row[countIndex]));
        if(domain && count!==null)channel.domains.push({domain,count});
      }
    }else if(channel && headers[0]==='来源'){
      const all=new Map();
      let total=0;
      for(const row of rows){
        const count=whole(text(row[countIndex]));
        let domain;
        try{domain=new URL(tags(row[0],'a')[0]?.attribs.href).hostname.toLowerCase().replace(/\.$/,'');}catch{}
        if(!domain||count===null)continue;
        all.set(domain,(all.get(domain)||0)+count);
        total+=count;
      }
      if(total===channel.sourceLinks)channel.domains=[...all].map(([domain,count])=>({domain,count}));
    }
  }
}

export function parseWeeklyHtml(html) {
  const doc=parseDocument(html),meta=text(classed(doc,'meta')),sampled=dates(meta);
  const roundWeek=tags(doc,'html')[0]?.attribs['data-workbench-week'];
  const sampledAt=sampled.at(-1);
  if(!sampledAt)return null;
  const platforms=readPlatforms(doc);
  if(!platforms.size&&!roundWeek)return null;
  const questionRows=readQuestions(doc);
  readSources(doc,platforms);
  const cards=classed(doc,'cards');
  const sampleCard=children(cards).find(el=>text(el).startsWith('采集样本'));
  const totalSamples=whole(text(tags(sampleCard,'b')[0]));
  const actionTable=tableData(tags(section(doc,'actions'),'table')[0]);
  const actions=actionTable.rows.map(row=>({priority:text(row[0]),title:text(row[1]),text:text(row[2])}))
    .filter(row=>row.title&&row.text);
  return {title:text(tags(doc,'h1')[0]),sampledAt,...(roundWeek&&{roundWeek,reviewed:!!tags(section(doc,'review'),'table').length}),platforms:[...platforms.values()],questions:questionRows.map(q=>q.question),
    questionRows,totalSamples,actions,sampleWindow:sampleWindow(meta,sampled)};
}
