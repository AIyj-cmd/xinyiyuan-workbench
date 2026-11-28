import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {runOpenAiTool} from '../lib/agent-openai.mjs';

async function fixture(t, respond, settings={}) {
  const dir=await mkdtemp(join(tmpdir(),'xyy-agent-api-'));
  const seen=[];
  const server=createServer(async (req,res)=>{
    let raw='';
    for await(const chunk of req) raw+=chunk;
    const payload=JSON.parse(raw);
    seen.push({path:req.url,auth:req.headers.authorization,payload});
    const result=respond(payload);
    res.writeHead(result.code || 200,{'Content-Type':'application/json'});
    res.end(JSON.stringify(result.body));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const settingsPath=join(dir,'models.json');
  await writeFile(settingsPath,JSON.stringify({baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',
    proxyUrl:'http://127.0.0.1:1',apiKey:'local-sample',textModel:'fixture-text',...settings}));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
  return {seen,settingsPath};
}

const call=(name,args='{}')=>({type:'function_call',name,arguments:args,status:'completed'});
const job={agent:'toutiao-release',tool:'toutiao_publish',description:'运行本机已委托批次',task:{platform:'头条号',count:10}};

test('工作台 API 使用保存的网关和模型驱动指定工具，原样返回唯一的一次本机执行结果',async t=>{
  const {settingsPath,seen}=await fixture(t,payload=>({body:{status:'completed',output:[call(payload.tool_choice.name)]}}));
  let executions=0;
  const receipt={submitted:10};
  const result=await runOpenAiTool({...job,settingsPath,execute:()=>{executions++;return receipt;}});
  assert.equal(result,receipt);assert.equal(executions,1);assert.equal(seen.length,1);
  const {path,auth,payload}=seen[0];
  assert.equal(path,'/v1/responses');assert.equal(auth,'Bearer local-sample');
  assert.equal(payload.model,'fixture-text');assert.equal(payload.store,false);assert.equal(payload.parallel_tool_calls,false);
  assert.equal(payload.tools[0].strict,true);assert.equal(payload.tool_choice.name,'toutiao_publish');
  assert.ok(payload.instructions.includes('不投放广告'));assert.deepEqual(JSON.parse(payload.input),job.task);
  assert.ok(payload.instructions.includes('xyy-publish-toutiao'));
  assert.ok(payload.instructions.includes('当前渠道的业务规则如下'));
});

test('错误工具、重复调用、改动参数、未完成响应、接口拒绝与取消均不处理实际任务',async t=>{
  const responses=[
    {body:{status:'completed',output:[call('unexpected')]}},
    {body:{status:'completed',output:[call(job.tool),call(job.tool)]}},
    {body:{status:'completed',output:[call(job.tool,'{"count":1}')]}},
    {body:{status:'incomplete',output:[call(job.tool)]}},
    {code:401,body:{error:{message:'隐藏的私有诊断'}}},
  ];
  const {settingsPath,seen}=await fixture(t,()=>responses.shift());
  let executions=0;
  for(let i=0;i<5;i++) {
    await assert.rejects(runOpenAiTool({...job,settingsPath,execute:()=>executions++}),err=>
      /OpenAI/.test(err.message)&&!err.message.includes('私有诊断'));
  }
  await assert.rejects(runOpenAiTool({...job,settingsPath,signal:AbortSignal.abort(),execute:()=>executions++}));
  assert.equal(seen.length,5);assert.equal(executions,0);
});

test('发布、官网邮件与监测沿用通用模型和推理设置',async t=>{
  const clients=fileURLToPath(new URL('./agent_model_options.py',import.meta.url));
  for(const settings of [{},{textReasoningEffort:'high'},
    {textReasoningEffort:'low',residentModel:'legacy-resident',residentReasoningEffort:'high'}]){
    const {settingsPath,seen}=await fixture(t,payload=>({body:{output:payload.tools?[call(job.tool)]:
      [{type:'message',content:[{type:'output_text',text:'{}'}]}]}}),settings);
    await runOpenAiTool({...job,settingsPath,execute:()=>({})});
    await promisify(execFile)('python3',['-B',clients,settingsPath],{timeout:10000});
    assert.equal(seen.length,3);
    for(const {payload} of seen){
      assert.equal(payload.model,'fixture-text');
      assert.deepEqual(payload.reasoning,settings.textReasoningEffort?{effort:settings.textReasoningEffort}:undefined);
    }
  }
});
