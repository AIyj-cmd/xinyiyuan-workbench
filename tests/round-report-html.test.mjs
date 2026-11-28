import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseDocument,DomUtils} from 'htmlparser2';
import {monitorPlatforms} from '../lib/monitor-store.mjs';
import {renderRoundReports} from '../lib/monitor/round-report-html.mjs';
import {parseWeeklyHtml} from '../lib/monitor/archive-statistics.mjs';
import {extractArchiveInsightDetails} from '../lib/monitor/archive-insight-details.mjs';
import {readInsightAnswers} from '../lib/monitor/insight-answers.mjs';

function example(){
  const questions=Array.from({length:20},(_,i)=>({id:i+1,question:(i<16?'如何选择仓配服务':'新亦源提供的服务')+(i+1)+' <&>？',
    kind:i<16?'natural':'brand',scenario:i<3?'仓配选择':null}));
  const platforms=[...monitorPlatforms].map(([id,name])=>({id,name,method:'网页 · 工作台采集',model:null,skill:null,
    records:questions.map(q=>({...q,body:'第一段 & <script>alert(1)</script>\n  第二段',time:'2026-11-30T04:05:06Z',
      session:q.id===1?'https://chat.example/1':'javascript:alert(1)',mentioned:q.id%2===0,rivalMentioned:q.id%3===0,order:q.id%6===0?'targetFirst':null,
      vendors:q.id%3===0?['甲仓']:[],verification:q.kind==='brand'?'该说法待核验。':null,
      sources:{known:q.id!==19,items:q.id===2||q.id===3?[{title:'来源 <&>',url:'https://ref.example/1',cited:q.id===2?true:null}]:[]}}))}));
  platforms[0].skill={source:'offline',valid:20,metrics:{top1_samples:3,sentiment_total:2,sentiments:{positive:2}}};
  return {week:'2026-11-23',end:'2026-11-29',scheduleId:'test',occurrence:1795827600000,
    sampledFrom:'2026-11-28',sampledThrough:'2026-11-30',questions,platforms,vendors:['甲仓','乙仓'],
    facts:[{title:'示例事实',text:'可核对的事实',source:'https://fact.example/' }],comparison:null};
}
const main='新亦源-GEO完整周报-2026-11-23.html';
const tags=(doc,name)=>DomUtils.getElementsByTagName(name,doc.children);

test('完整周报生成主报告和十附件，原有看板解析品牌、场景、来源题号和真实采样日',()=>{
  const b=example(),files=renderRoundReports(b),html=files.get(main);
  assert.equal(files.size,11);
  assert.match(files.get('豆包-GEO报告.html'),/本地规则分析器根据本轮原答生成/);
  assert.match(html,/data-workbench-round="1795827600000" data-workbench-week="2026-11-23"/);
  const parsed=parseWeeklyHtml(html);
  assert.equal(parsed.totalSamples,100);
  assert.equal(parsed.sampledAt,'2026-11-30');
  assert.equal(parsed.questionRows.length,20);
  assert.equal(parsed.questionRows[0].scenario,'仓配选择');
  assert.equal(parsed.questionRows[3].scenario,null);
  assert.equal(parsed.questionRows[0].question,b.questions[0].question);
  for(const p of parsed.platforms){
    assert.equal(p.hits,8);assert.equal(p.total,16);assert.equal(p.totalSamples,20);assert.equal(p.sourceLinks,2);
    assert.deepEqual(p.mentionOrder,{targetFirst:2,competitorFirst:0,both:2});
    assert.deepEqual(p.domains,[{domain:'ref.example',count:2}]);
  }
  const extra=extractArchiveInsightDetails(html);
  assert.equal(extra.competition.breakdown.length,5);
  assert.equal(extra.brandChecks.rows.length,20);assert.equal(extra.benchmarks.rows.length,1);
  assert.deepEqual(extra.vendors.ranks,[{name:'甲仓',hits:25,total:80},{name:'乙仓',hits:0,total:80}]);
  assert.equal(extra.sources.catalogs.length,5);
  const item=extra.sources.catalogs[0].items[0];
  assert.equal(item.cited,'至少 1 题，另有 1 题未标记');
  assert.deepEqual(item.questionRefs.filter(p=>p.href).map(p=>p.label),['Q02','Q03']);
  assert.match(html,/<!--workbench-review-start--><section id="review">/);
  const documents=new Map([...files].map(([name,source])=>[name,parseDocument(source)]));
  for(const [name,doc] of documents){
    assert.equal(tags(doc,'script').length,0);
    for(const a of tags(doc,'a')){
      const href=a.attribs.href;
      if(/^https?:\/\//.test(href))continue;
      const [s,hash]=href.split('#');
      const target=(s||name).split('?')[0];assert.ok(files.has(target),href);
      if(hash)assert.ok(DomUtils.getElementById(hash,documents.get(target).children),href);
    }
  }
});

test('全部归档原答可按平台和题号读取，保留段落与证据链接，区分已观察与引用状态',async t=>{
  const b=example(),files=renderRoundReports(b),dir=await mkdtemp(join(tmpdir(),'round-report-html-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await Promise.all([...files].map(([name,html])=>writeFile(join(dir,name),html)));
  const read=params=>readInsightAnswers({params:new URLSearchParams(params),file:(name=main)=>({name,path:join(dir,name)}),fileUrl:name=>'/files/'+encodeURIComponent(name)});
  assert.equal((await read({})).platforms.length,5);
  for(const p of b.platforms){
    const records=(await read({platform:p.id})).answers;
    assert.deepEqual(records.map(r=>r.question),b.questions.map(q=>q.question));
    for(const r of p.records){
      const {answer:a}=await read({platform:p.id,id:r.id});
      assert.equal(a.body,r.body);assert.equal(a.question,r.question);assert.ok(a.result);
      assert.equal(a.session,r.id===1?'https://chat.example/1':null);
      assert.equal(a.verification?.assessment??null,r.verification);
      assert.equal(a.sources.length,r.sources.items.length);
      assert.equal(a.time,'2026-11-30 12:05:06（北京时间）');
    }
  }
});
