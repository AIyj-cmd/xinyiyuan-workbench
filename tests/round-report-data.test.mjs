import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildRoundBundle} from '../lib/monitor/round-report-data.mjs';
import {runOfflineAnalysis,readRoundFile,digest} from '../lib/monitor/round-report-offline.mjs';

const week='2026-11-23',occurrence=Date.parse('2026-11-28T01:00:00Z');
const nextMonday=Date.parse('2026-11-30T01:00:00Z');
const target='新亦源鞋服云仓';
const sessionUrls={
  doubao:'https://www.doubao.com/chat/123456789',
  yuanbao:'https://yuanbao.tencent.com/chat/agentXYZ/conversationABC',
  wenxin:'https://wenxin.baidu.com/search/123456789',
  deepseek:'https://chat.deepseek.com/a/chat/s/01234567-abcd-4321-abc0',
  qianwen:'https://www.qianwen.com/?sessionId=12345678abcd',
};
async function fixture(t) {
  const runRoot=await mkdtemp(join(tmpdir(),'monitor-round-data-'));
  t.after(()=>rm(runRoot,{recursive:true,force:true}));
  const scheduleId=randomUUID(),runs=[];
  const questions=Array.from({length:20},(_,i)=>i<16?'商家的仓配选型问题 '+(i+1):'新亦源核验问题 '+(i+1));
  const reference={questions:[{question:questions[0],scenario:'换仓场景'}],vendors:['京东','宝时','新亦源'],
    facts:[{title:'公司主体',text:'广州新亦源供应链管理有限公司',source:'https://example.org/about'}]};
  for(const platform of ['doubao','yuanbao','wenxin','qianwen','deepseek']){
    const id=randomUUID();
    const planned=platform==='yuanbao'?[...questions].reverse():questions;
    const rule={target,aliases:['新亦源'],entityType:'company',repeat:1,questions:planned};
    const run={id,platform,total:20,rule,source:'schedule',status:'done',scheduleId,occurrence,finishedAt:nextMonday+1000};
    runs.push(run);
    const samples=planned.map((question,j)=>{
      const i=questions.indexOf(question);
      const body=i===0?'在淘宝时可比较京东、新亦源和宝时。\n[资料](https://example.org/a#section)。\n\n参考资料\n[文献](https://example.org/b)':
        i===1?'使用支付宝时。\n\n参考资料\n宝时、新亦源。':
        i===2?'宝时与新亦源。':i<16?'建议核实现场复核流程。':'广州新亦源供应链管理有限公司。';
      const links=i===0?{requested:true,items:[
        {title:'资料',url:'https://example.org/a#one'},{title:'相同资料',url:'https://example.org/a#two'},
        {url:'https://example.org/b'},{url:'https://wrong.test@host.test/path'},{url:'javascript:bad'}]}:
        i===1?{captured:false,items:[]}:i===2&&platform==='wenxin'?
          {requested:true,count:0,items:[],note:'No external URLs were found in the Wenxin visible answer/page links.'}:{captured:true,items:[]};
      const page={url:i===0?sessionUrls[platform]:i===1?new URL(sessionUrls[platform]).origin+'/chat/':
        i===2?new URL(sessionUrls[platform]).origin+'/share/123456789':'https://unrelated.example.org/chat/123456789'};
      return {sample_id:'q'+j,question,question_index:j+1,repeat_index:1,repeat_total:1,target,ok:true,
        result:{ok:true,engine:platform,question,answer:{text:body},collected_at:new Date(i===19?nextMonday:occurrence+1000*i).toISOString(),references:links,page}};
    });
    const data={run:{id,engine:platform},input:{question_count:20,global_repeat:1,target_entity:target,entity_type:'company',target_aliases:rule.aliases},
      samples,totals:{planned_samples:20,ok_samples:20,failed_samples:0}};
    await mkdir(join(runRoot,id,'report'),{recursive:true});
    await writeFile(join(runRoot,id,platform+'-crawl.json'),JSON.stringify(data));
    if(platform==='yuanbao'){
      const saved={input_file:'yuanbao-crawl.json',samples:{valid:20},target:{entity:target,metrics:{top1_samples:8,top3_samples:8,top5_samples:8,sentiment_total:3,sentiment_counts:{positive:3}},
        comparison_rows:[{role:'competitor',name:'发网',aliases:[]}]},questions:questions.map(question=>({question}))};
      await writeFile(join(runRoot,id,'report/summary.json'),JSON.stringify(saved));
    }
  }
  return {week,occurrence,scheduleId,runs,runRoot,reference,analyze:async()=>null};
}

test('同轮五平台按计划题面归并，跨自然周保留真实时间，原答、同现与来源各自按实际证据计量',async t=>{
  const f=await fixture(t);
  const x=await buildRoundBundle(f);
  assert.equal(x.platforms.length,5);
  assert.equal(x.questions.length,20);
  assert.equal(x.target,target);
  assert.equal(x.end,'2026-11-29');
  assert.equal(x.sampledFrom,'2026-11-28');
  assert.equal(x.sampledThrough,'2026-11-30');
  assert.equal(x.comparison,null);
  assert.deepEqual(x.vendors,['京东','宝时','新亦源','发网']);
  for(const platform of x.platforms){
    assert.equal(platform.records.length,20);
    assert.deepEqual(platform.records.map(r=>r.id),Array.from({length:20},(_,i)=>i+1));
    const [first,second,third]=platform.records;
    assert.equal(first.order,'targetFirst');
    assert.equal(first.scenario,'换仓场景');
    assert.equal(first.session,sessionUrls[platform.id]);
    assert.ok(platform.records.slice(1).every(r=>r.session===null));
    assert.deepEqual(first.vendors,['京东','宝时','新亦源']);
    assert.deepEqual(first.sources.items.map(v=>[v.url,v.cited]),[['https://example.org/a',true],['https://example.org/b',null]]);
    assert.equal(second.mentioned,false);
    assert.equal(second.rivalMentioned,false);
    assert.equal(second.sources.known,false);
    assert.equal(third.order,'rivalFirst');
    assert.equal(third.sources.known,true);
    assert.match(platform.records[16].verification,/公司主体/);
    assert.match(platform.records[16].verification,/待核对/);
    assert.equal(platform.records[16].kind,'brand');
    assert.equal(platform.records[19].time,new Date(nextMonday).toISOString());
  }
  assert.equal(x.platforms.find(p=>p.id==='wenxin').skill,null);
  assert.equal(x.platforms.find(p=>p.id==='yuanbao').skill.metrics.top1_samples,8);
  assert.equal(x.platforms.find(p=>p.id==='yuanbao').skill.source,'saved');
  assert.deepEqual(x.platforms.find(p=>p.id==='yuanbao').skill.metrics.sentiments,{positive:3});
});

test('全部原答完成验证才补算缺少的分析，已有顺位直接使用，补算失败仍可取得全文',async t=>{
  const f=await fixture(t);
  const calls=[];
  f.analyze=async({run,expectedHash})=>{
    calls.push(run.platform);
    assert.match(expectedHash,/^[0-9a-f]{64}$/);
    if(run.platform==='deepseek')throw Error('本机分析器未安装');
    return {input_file:run.platform+'-crawl.json',samples:{valid:20},target:{entity:target,
      metrics:{top1_samples:1,top3_samples:2,top5_samples:4,sentiment_total:6,sentiment_counts:{neutral:6}},
      comparison_rows:[{name:'菜鸟',role:'competitor',aliases:[]}]},questions:run.rule.questions.map(question=>({question}))};
  };
  const result=await buildRoundBundle(f);
  assert.deepEqual(calls.sort(),['deepseek','doubao','qianwen','wenxin']);
  assert.ok(result.vendors.includes('菜鸟'));
  assert.equal(result.platforms.find(p=>p.id==='wenxin').skill.source,'offline');
  assert.equal(result.platforms.find(p=>p.id==='yuanbao').skill.source,'saved');
  const d=result.platforms.find(p=>p.id==='deepseek');assert.equal(d.skill,null);assert.equal(d.records.length,20);
  calls.length=0;
  const last=f.runs.find(r=>r.platform==='qianwen');
  await rm(join(f.runRoot,last.id,last.platform+'-crawl.json'));
  await assert.rejects(()=>buildRoundBundle(f));
  assert.deepEqual(calls,[]);
});

test('离线规则分析只读已核验文件，禁用外连、子进程和语义复核，结果仅保存在临时目录',async t=>{
  const f=await fixture(t),run=f.runs.find(r=>r.platform==='deepseek');
  const skillRoot=join(f.runRoot,'skills'),scripts=join(skillRoot,'yao-deepseek-crawler','scripts');
  await mkdir(scripts,{recursive:true});
  await writeFile(join(scripts,'analyze_deepseek_results.py'),[
    'import sys, os, json, socket, subprocess',
    'from pathlib import Path',
    'assert "OPENAI_API_KEY" not in os.environ and sys.argv[sys.argv.index("--semantic-review")+1] == "off"',
    'try: socket.socket()',
    'except RuntimeError: pass',
    'else: raise ValueError("socket permitted")',
    'try: subprocess.run(["nonexistent-offline-command"])',
    'except RuntimeError: pass',
    'else: raise ValueError("subprocess permitted")',
    'folder=Path(sys.argv[sys.argv.index("--out-dir")+1]);folder.mkdir()',
    '(folder/"summary.json").write_text(json.dumps({"hashInput":Path(sys.argv[1]).name,"temp":str(folder.parent)}))',
  ].join('\n'));
  const hash=digest(await readRoundFile(f.runRoot,run.id,'deepseek-crawl.json'));
  const input={run,expectedHash:hash,runRoot:f.runRoot,skillRoot};
  const summary=await runOfflineAnalysis(input);
  assert.equal(summary.hashInput,'deepseek-crawl.json');
  await assert.rejects(()=>readFile(join(summary.temp,'deepseek-crawl.json')),{code:'ENOENT'});
  await assert.rejects(()=>runOfflineAnalysis({...input,expectedHash:'other'}),/变化/);
});

test('完整报告只使用同一排期目标和二十道纯实采，拒绝错档、缺题、混题、早于排期的样本及越界文件',async t=>{
  const f=await fixture(t);
  const [first,second,...rest]=f.runs;
  for(const runs of [rest,[first,first,...rest],[{...first,status:'failed'},second,...rest],[{...first,occurrence:occurrence-1},second,...rest],
    [{...first,rule:{...first.rule,target:'其他公司'}},second,...rest],[{...first,source:'manual'},second,...rest]]){
    assert.equal(await buildRoundBundle({...f,runs}),null);
  }
  const file=join(f.runRoot,first.id,first.platform+'-crawl.json');
  const original=await readFile(file,'utf8');
  for(const change of [d=>{d.samples[0].question='另一题';},d=>{d.run.id=second.id;},d=>{d.samples[0].repeat_index=2;},
    d=>{d.run.dry_run=true;},d=>{d.samples[1].sample_id=d.samples[0].sample_id;},
    d=>{d.samples[0].result.collected_at='2026-11-27T01:00:00Z';},d=>{d.samples[0].result.collected_at='没有采样时间';},
    d=>{d.samples[0].result.question='记录错配';},d=>{d.samples[0].result.answer.text='';}]){
    const data=JSON.parse(original);change(data);await writeFile(file,JSON.stringify(data));
    await assert.rejects(()=>buildRoundBundle(f));
  }
  await rm(file);await symlink(join(f.runRoot,second.id,second.platform+'-crawl.json'),file);
  await assert.rejects(()=>buildRoundBundle(f),/目录/);
});
