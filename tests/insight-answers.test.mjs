import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readInsightAnswers} from '../lib/monitor/insight-answers.mjs';
import {RequestError} from '../lib/request-error.mjs';

const raw='元宝-20题采集原文.html',report='元宝-新亦源鞋服云仓GEO报告.html';
const local=(q,file=raw)=>'<a href="'+file+'#q'+q+'">Q'+q+'</a>';
const header=(cols)=>'<tr>'+cols.map(h=>'<th>'+h+'</th>').join('')+'</tr>';
const row=(cells)=>'<tr>'+cells.map(s=>'<td>'+s+'</td>').join('')+'</tr>';
const table=(cols,...rows)=>'<table>'+header(cols)+rows.map(row).join('')+'</table>';
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'insight-answers-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const files={
    'summary.html':'<section id="appendix">'+table(['平台','平台报告','20题原文'],
      ['元宝','<a href="'+report+'">报告</a>','<a href="'+raw+'">原文</a>'],
      ['豆包','<a href="../豆包-GEO报告.html">越界</a>','<a href="'+raw+'">跨平台</a>'])+
      table(['平台','样本','采集方式','模型 / 模式','采集时间','回答含原题外前提'],['元宝','2/2','网页','联网','某天','Q01'])+'</section>',
    [raw]:'<section id="q1"><h2>Q01 哪个仓库？</h2><div class="meta"><span>2026/11/22 16:00</span><span><a href="https://chat.example/a">原会话</a></span></div><pre data-question="1" class="answer">第一段\n第二段 &lt;b&gt;保留原文&lt;/b&gt;</pre></section>'+
      '<section id="q2"><h2>Q02 品牌做什么？</h2><pre class="answer" data-question="2">第二篇</pre></section>',
    [report]:'<section id="questions">'+table(['题目','类型','结果','原文'],['Q01 哪个仓库？','自然选型','仅新亦源',local(1)],['Q02 旧问题？','品牌验证','旧题结果',local(2)])+'</section>'+
      '<section id="sources">'+table(['来源','记录次数','关联题目','正文引用题数'],
      ['<a href="https://source.example/article">材料 A</a>','4',local(1),'2'],
      ['<a href="javascript:alert(1)">隐藏</a>','1',local(1),'0'],
      ['<a href="https://user:pass@example.com/">私密地址</a>','1',local(1),'0'],
      ['<a href="https://other.example">其他平台的来源</a>','1',local(1,'豆包-20题采集原文.html'),'0'])+'</section>'+
      '<section id="brand">'+table(['验证项','核对结果','原文'],['案例','已有公司披露',local(2)])+'</section>'+
      '<section id="actions">'+table(['优先级','优化项','执行内容','对应题目'],['P1','补齐案例','补上适用条件',local(2)])+'</section>',
  };
  await Promise.all(Object.entries(files).map(([name,body])=>writeFile(join(dir,name),body)));
  const reads=[];
  const read=query=>readInsightAnswers({
    params:new URLSearchParams(query),fileUrl:name=>'/local/'+encodeURIComponent(name),
    file:(name='summary.html')=>{reads.push(name);if(!Object.hasOwn(files,name))throw new RequestError(404,'missing');return {path:join(dir,name),name};},
  });
  return {read,reads,dir};
}

test('目录按对应周与平台校验附件，只在查询明细时读取原答正文和关联来源',async t=>{
  const {read,reads}=await fixture(t);
  const {platforms}=await read('');
  assert.deepEqual(reads,['summary.html']);
  assert.deepEqual(platforms.map(p=>p.id),['yuanbao']);
  assert.equal(platforms[0].premiseText,'Q01');
  assert.equal(platforms[0].method,'网页');
  const result=await read('platform=yuanbao');
  assert.equal(result.answers.length,2);
  assert.equal(result.answers[0].body,undefined);
  assert.equal(result.actions[0].priority,'P1');
  const {answer}=await read('platform=yuanbao&id=1');
  assert.equal(answer.rawUrl,'/local/'+encodeURIComponent(raw)+'#q1');
  assert.equal(answer.body,'第一段\n第二段 <b>保留原文</b>');
  assert.equal(answer.time,'2026/11/22 16:00');
  assert.equal(answer.session,'https://chat.example/a');
  assert.equal(answer.kind,'自然选型');
  assert.deepEqual(answer.sources,[{title:'材料 A',url:'https://source.example/article'}]);
  assert.equal(answer.hasSourceIndex,true);
  const changed=(await read('platform=yuanbao&id=2')).answer;
  assert.equal(changed.result,'');
  assert.equal(changed.verification,null);
  assert.equal(changed.hasSourceIndex,false);
});

test('不存在的周与附件、无效参数或编号有单独状态',async t=>{
  const {read}=await fixture(t);
  await assert.rejects(read('platform=other'),{status:400});
  await assert.rejects(read('id=1'),{status:400});
  await assert.rejects(read('platform=yuanbao&id=../1'),{status:400});
  await assert.rejects(read('platform=deepseek'),{status:404});
  await assert.rejects(read('platform=yuanbao&id=9'),{status:404});
  const absent=await readInsightAnswers({params:new URLSearchParams(),file:()=>{throw new RequestError(404,'缺原报');}});
  assert.deepEqual(absent,{platforms:[]});
});
