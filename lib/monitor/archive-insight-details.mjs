import {DomUtils,parseDocument} from 'htmlparser2';

const children=node=>node?.children??[];
const tags=(node,tag)=>DomUtils.getElementsByTagName(tag,children(node));
const value=node=>node?DomUtils.textContent(node).trim():'';
const section=(doc,id)=>DomUtils.getElementById(id,children(doc));
const cells=node=>children(node).filter(c=>c.name==='th'||c.name==='td');
const whole=str=>/^\d+$/.test(str)&&Number.isSafeInteger(+str)?+str:null;
const fraction=str=>{const m=/^(\d+)\s*\/\s*(\d+)(?:题)?$/.exec(str);return m&&+m[1]<=+m[2]&&+m[2]>0?[+m[1],+m[2]]:null;};
const platform=value=>value.match(/^(?:DeepSeek(?: API)?|豆包|元宝|文心|千问)/)?.[0];

// Keep text, note boundaries and labelled evidence links. Never copy report HTML into the page.
function parts(node) {
  if(!node)return [];
  if(node.type==='text')return [node.data];
  if(['style','script','input','button'].includes(node.name)||node.type==='comment')return [];
  if(node.name==='br')return ['\n'];
  if(node.name==='a')return [{label:value(node),href:node.attribs?.href||''}];
  if(node.name==='details')return [{summary:value(tags(node,'summary')[0]),
    detail:children(node).filter(c=>c.name!=='summary').flatMap(parts)}];
  const content=children(node).flatMap(parts);
  return node.name==='small'?['\n',...content]:content;
}
function rows(table) {
  const tr=tags(table,'tr');
  return {headers:cells(tr[0]).map(value),rows:tr.slice(1).map(cells).filter(r=>r.length)};
}
function tableData(table) {
  const raw=rows(table);
  if(!raw.headers.length || !raw.rows.length)return null;
  return {headers:raw.headers,rows:raw.rows.map(row=>row.map(parts))};
}
function tableWith(tables,needed) {
  return tables.find(t=>{const headers=cells(tags(t,'tr')[0]).map(value);return needed.every(h=>headers.includes(h));});
}
function combinations(table) {
  const {headers,rows:list}=rows(table);
  const brand=headers.indexOf('新亦源提及'),rival=headers.indexOf('宝时提及'),bothColumn=headers.indexOf('双方同现');
  if(Math.min(brand,rival,bothColumn)<0)return [];
  return list.flatMap(r=>{
    const x=fraction(value(tags(r[brand],'small')[0])||value(r[brand]));
    const b=fraction(value(tags(r[rival],'small')[0])||value(r[rival]));
    const both=whole(value(r[bothColumn]));
    const name=platform(value(r[0]));
    if(!name||!x||!b||x[1]!==b[1]||both===null||both>Math.min(x[0],b[0]))return [];
    const neither=x[1]-x[0]-b[0]+both;
    if(neither<0)return [];
    return [{name,total:x[1],targetOnly:x[0]-both,rivalOnly:b[0]-both,both,neither}];
  });
}
function vendorRanks(table) {
  const {headers,rows:list}=rows(table);
  if(!headers.length||headers.slice(1).some(h=>!platform(h)))return [];
  return list.flatMap(r=>{
    if(r.length!==headers.length||r.length<2)return [];
    const counts=r.slice(1).map(c=>fraction(children(c).filter(v=>v.type==='text').map(value).join('').trim()));
    if(!counts.every(Boolean))return [];
    return [{name:value(r[0]),hits:counts.reduce((n,a)=>n+a[0],0),total:counts.reduce((n,a)=>n+a[1],0)}];
  }).sort((a,b)=>b.hits/b.total-a.hits/a.total);
}
function readSources(source) {
  const all=tags(source,'table');
  const stats=tableData(tableWith(all,['平台','来源记录']));
  const catalogs=[];
  let current;
  for(const element of children(source)) {
    if(element.name==='h3'){
      current={name:value(element),domains:null,items:[]};
      catalogs.push(current);
    }
    if(!current)continue;
    const table=tags(element,'table')[0];
    if(!table)continue;
    const {headers,rows:list}=rows(table);
    if(headers.includes('主要域名')){current.domains=tableData(table);continue;}
    const title=headers.indexOf('来源'),count=headers.indexOf('记录次数'),qs=headers.indexOf('关联题目'),body=headers.indexOf('正文引用题数');
    if(Math.min(title,count,qs)<0)continue;
    for(const row of list){
      const anchor=tags(row[title],'a')[0];
      const questionRefs=parts(row[qs]).map(part=>{
        if(typeof part==='string')return part;
        const hit=/^(豆包|文心|元宝|千问|DeepSeek(?: API)?)-[^/\\%?#]*采集原文\.html#q(\d{1,3})$/i.exec(part.href||'');
        return hit && platform(hit[1])?.replace(/ API$/,'')===platform(current.name)?.replace(/ API$/,'') && /^Q\d+$/i.test(part.label) &&
          Number(part.label.slice(1))===Number(hit[2]) ? part : part.label || '';
      });
      current.items.push({title:value(anchor)||value(row[title]),url:anchor?.attribs?.href||'',domain:value(tags(row[title],'small')[0]),
        count:whole(value(row[count])),questions:value(row[qs]),...(questionRefs.some(p=>p?.href)&&{questionRefs}),cited:body<0?null:value(row[body])});
    }
  }
  return {stats,catalogs:catalogs.filter(g=>g.domains||g.items.length)};
}
export function extractArchiveInsightDetails(html) {
  const doc=parseDocument(html);
  const tables=id=>tags(section(doc,id),'table');
  const comp=tables('competition'),brand=tables('brand'),vendors=tables('others')[0];
  const first=tableWith(comp,['新亦源提及','宝时提及','双方同现']);
  const changeTable=comp.find(t=>{
    const headers=cells(tags(t,'tr')[0]).map(value);
    return headers.filter(h=>h==='差值').length===2 || headers.includes('新亦源自然提及率变化（百分点）');
  });
  const collection=tables('appendix');
  return {
    competition:{breakdown:combinations(first),summary:tableData(first),
      codes:tableData(tableWith(comp,['仅宝时题目','仅新亦源题目'])),
      comparison:{title:value(tags(section(doc,'competition'),'h3')[0]),table:tableData(changeTable)}},
    matrix:tableData(tables('matrix')[0]),scenarios:tableData(tables('groups')[0]),
    brandChecks:tableData(tableWith(brand,['验证项','核对结果'])),benchmarks:tableData(tableWith(brand,['项目','公开信息'])),
    vendors:{ranks:vendorRanks(vendors),table:tableData(vendors)},sources:readSources(section(doc,'sources')),
    actions:tableData(tables('actions')[0]),collection:tableData(tableWith(collection,['平台','样本'])),
    files:tableData(tableWith(collection,['平台','平台报告'])),
    review:tableData(tables('review')[0]),
  };
}
