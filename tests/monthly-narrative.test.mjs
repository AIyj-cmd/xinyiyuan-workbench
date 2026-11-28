import assert from 'node:assert/strict';
import test from 'node:test';
import {buildMonthlyNarrative} from '../lib/monitor/monthly-narrative.mjs';

const week={start:'2026-11-02',end:'2026-11-08',mentions:1,naturalSamples:4,mentionRate:25,batchCount:1};
const stats={month:'2026-11',current:true,available:true,sampledAt:'2026-11-07',
  platforms:[{id:'doubao',name:'豆包',hits:0,total:2},{id:'wenxin',name:'文心',hits:1,total:2}],
  weeks:[week],mentions:1,naturalSamples:4,totalSamples:5,brandSamples:1,mentionRate:25,periodNote:'以样本北京时间归月。'};
const report={...week,source:'report',platforms:stats.platforms,
  scenarios:[{name:'服装退货',mentions:1,samples:2}],questions:[
    {kind:'natural',question:'怎样验收退回的衣服？',samples:2,mentions:0},
    {kind:'brand',question:'品牌点名未统计样本',mentions:null,samples:1}],
  competitor:{name:'宝时',hits:2,total:3},
  mentionOrder:{platforms:[{targetFirst:0,competitorFirst:1,both:1}]},
  sources:{links:12,coverage:'partial',domains:[{domain:'example.org',count:5}]},
  actions:[{priority:'P0',title:'客服联系方式',text:'复核总部联系页'}]};
const entry={report,label:'11 月 7 日采集',href:'#insights?week=2026-11-02',details:{
  review:{headers:['类别','核对项','复盘结论'],rows:[[['报告栏目'],['补证、发文方向、复测和验收依据'],['下轮验证仓点覆盖范围。']]]},
  sources:{stats:{headers:['平台','来源记录','正文引用记录'],rows:[[['文心'],['10'],['3']],[['豆包'],['2'],['—']]]}},
  brandChecks:{headers:['平台','验证项','核对结果','原文'],rows:[[['豆包'],['客服联系方式'],['总部路址待核实'],[{label:'Q20',href:'原文.html#q20'}]]]},
  benchmarks:{headers:['项目','公开信息','来源类型','链接'],rows:[[['官网 / 热线'],['原报中的热线'],['官网公示'],[{label:'原始页面',href:'https://example.org/contact'}]]]}
}};

test('阶段正文含月度判断、真实原问和事实核对，按各自分母解释竞品与来源',()=>{
  const sections=buildMonthlyNarrative(stats,[entry]);
  assert.deepEqual(sections.map(s=>s.id),['summary','weeks','platforms','scenarios','competition','facts','sources','actions','method']);
  const prose=id=>[...sections.find(s=>s.id===id).paragraphs,...sections.find(s=>s.id===id).items].join(' ');
  assert.match(prose('summary'),/5 条有效回答/);
  assert.match(prose('summary'),/豆包.*总部路址待核实.*复核总部联系页.*重问Q20 的原句/);
  assert.match(prose('competition'),/3 条自然回答中，2 条提及/);
  assert.match(prose('scenarios'),/怎样验收退回的衣服？」累计 0\/2/);
  assert.doesNotMatch(prose('scenarios'),/品牌点名未统计样本/);
  assert.match(prose('facts'),/总部路址待核实/);
  assert.equal(sections.find(s=>s.id==='facts').sources.at(-1).href,'https://example.org/contact');
  assert.match(prose('sources'),/11 月 7 日采集留存 12 条可见来源记录/);
  assert.match(prose('sources'),/10 条来源记录和 3 条正文引用记录/);
  assert.doesNotMatch(prose('sources'),/豆包的原报区分/);
  assert.match(prose('actions'),/复核总部联系页/);
  assert.match(prose('actions'),/下轮验证仓点覆盖范围/);
});

test('有实采但无自然选型分母时保留说明，无证据的分项及未来动作不伪造',()=>{
  const bare={...stats,current:false,platforms:[],totalSamples:1,brandSamples:1,naturalSamples:0,mentions:0,mentionRate:null,weeks:[{...week,naturalSamples:0,mentions:0,mentionRate:null}]};
  const result=buildMonthlyNarrative(bare,[]);
  assert.match(JSON.stringify(result),/未提供可计算自然提及率的有效分母/);
  assert.doesNotMatch(JSON.stringify(result),/null%|undefined|0\/0|本月阶段判断|品牌事实与回答准确性/);
  assert.deepEqual(buildMonthlyNarrative({...bare,available:false,weeks:[]},[]),[]);
});

test('同周多个批次与周合计均清晰标注，周看板入口去重',()=>{
  const result=buildMonthlyNarrative({...stats,weeks:[{...week,batchCount:2}]},[
    {...entry,label:'11 月 7 日上午'}, {...entry,label:'11 月 7 日下午'}]);
  const changes=result.find(s=>s.id==='weeks');
  assert.match(changes.items.join('\n'),/2 份独立采集批次/);
  assert.match(changes.items.join('\n'),/11 月 7 日下午记录/);
  assert.equal(changes.sources.length,1);
});
