import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {createWorkbenchServer} from '../server.mjs';
import {monitorPlatforms} from '../lib/monitor-store.mjs';
import {weeklyReportSchedule} from '../lib/monitor/round-report-job.mjs';
import {measureDataset} from '../lib/monitor/sample-metrics.mjs';

const week='2026-11-23', occurrence=Date.parse('2026-11-28T09:00:00+08:00');
const prompts=Array.from({length:20},(_,i)=>(i<16?'如何选仓':'新亦源仓配服务')+' · 题'+(i+1)+'？');
const manualQuestion='仅手动试采的问题？';
async function waitFor(read,message) {
  for(let i=0;i<160;i++){const result=await read();if(result)return result;await delay(35);}
  assert.fail(message);
}

test('排期到点→五平台原答入库→完整周报及十附件→HTTP 看板，手动试采仅进入当周实采',async t=>{
  const root=await mkdtemp(join(tmpdir(),'xyy-full-report-flow-'));
  const databasePath=join(root,'workbench.sqlite'),runRoot=join(root,'tasks'),reportRoot=join(root,'reports');
  const stamp=occurrence+5_000;
  let completeLast;
  const delayLast=new Promise(resolve=>{completeLast=resolve;});
  const scheduled=[];
  const executor=async run=>{
    if(run.source==='schedule'){
      scheduled.push(run.platform);
      if(scheduled.length===5)await delayLast;
    }
    const samples=run.rule.questions.map((question,i)=>({sample_id:'q'+(i+1)+'-r1',question,question_index:i+1,repeat_index:1,
      repeat_total:1,ok:true,status:'done',result:{engine:run.platform,question,collected_at:new Date(stamp).toISOString(),
        answer:{text:run.platform+' 第 '+(i+1)+' 条原答。\n新亦源和宝时各有承接条件。'},
        references:{captured:true,items:i===0?[{title:'测试来源',url:'https://example.test/'+run.platform}]:[]}}}));
    const data={run:{id:run.id,engine:run.platform},totals:{planned_samples:samples.length,ok_samples:samples.length,failed_samples:0},samples};
    await mkdir(join(runRoot,run.id),{recursive:true});
    await writeFile(join(runRoot,run.id,run.platform+'-crawl.json'),JSON.stringify(data));
    return measureDataset(data,run,stamp,'isolated-profile');
  };
  const server=createWorkbenchServer({databasePath,now:()=>stamp,
    workRoot:join(root,'work'),mailOptions:{enabled:false},monitorOptions:{executor,autoArchive:true,reportRoot,runRoot,
      skillRoot:join(root,'skills'),defaultQuestions:prompts}});
  const db=new DatabaseSync(databasePath);
  t.after(async()=>{
    completeLast();
    await new Promise(done=>server.close(done));
    db.close();await rm(root,{recursive:true,force:true});
  });
  db.prepare('INSERT INTO monitor_schedules(id,config,enabled,due) VALUES(?,?,1,?)').run(weeklyReportSchedule,JSON.stringify({
    name:'隔离周六监测',frequency:'weekly',weekday:6,time:'09:00',executor:'codex',platforms:[...monitorPlatforms.keys()],questions:prompts,repeat:1,
  }),occurrence);
  const manualRule={questions:[manualQuestion],repeat:1,target:'新亦源鞋服云仓',aliases:['新亦源','新亦源云仓'],entityType:'company'};
  db.prepare(`INSERT INTO monitor_runs(id,platform,status,rule,source,executor,created,total)
    VALUES(?,'wenxin','queued',?,'manual','codex',?,1)`).run(randomUUID(),JSON.stringify(manualRule),occurrence-1000);

  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const get=async path=>{
    const res=await fetch(base+path);
    assert.equal(res.status,200,path);
    return res.json();
  };
  const summaryPath='/api/monitor/weekly?week='+week;
  await waitFor(()=>scheduled.length===5,'五个排期任务应由实际监测 worker 依次领取');
  assert.equal((await get(summaryPath)).reportUrl,null);
  completeLast();
  const result=await waitFor(async()=>{
    const data=await get(summaryPath);
    return data.reportUrl?data:null;
  },'第五个平台完成后应自动发布，无需手动生成或等待定时器');
  assert.equal(result.totalSamples,101);
  assert.equal(result.naturalSamples,81);
  assert.equal(result.reportScope,'scheduledRound');
  const original=await fetch(base+result.reportUrl);
  assert.equal(original.status,200);
  assert.ok((await original.text()).includes('data-workbench-round="'+occurrence+'"'));
  const folder=join(reportRoot,'11月','工作台完整周报-'+week);
  assert.equal((await readdir(folder)).length,11);
  const round=await get('/api/monitor/weekly/round?'+new URLSearchParams({week,schedule:weeklyReportSchedule,occurrence}));
  assert.equal(round.totalSamples,100);
  assert.equal(round.naturalSamples,80);
  const evidence=await get('/api/monitor/weekly/evidence?week='+week);
  assert.equal(evidence.brandChecks.rows.length,20);
  assert.equal(evidence.competition.breakdown.length,5);
  const directory=await get('/api/monitor/weekly/answers?week='+week);
  assert.equal(directory.platforms.length,5);
  for(const platform of directory.platforms){
    const query=new URLSearchParams({week,platform:platform.id});
    const list=await get('/api/monitor/weekly/answers?'+query);
    assert.deepEqual(list.answers.map(row=>row.question),prompts);
    const {answer}=await get('/api/monitor/weekly/answers?'+query+'&id=1');
    assert.match(answer.body,new RegExp('^'+platform.id+' 第 1 条原答。\\n'));
    assert.equal(answer.sources[0].url,'https://example.test/'+platform.id);
    const original=await fetch(base+answer.rawUrl);
    assert.equal(original.status,200);
    assert.ok((await original.text()).includes('id="q20"'));
  }
  const live=await get('/api/monitor/weekly/live?week='+week);
  assert.equal(live.runs.length,6);
  assert.equal(live.runs.filter(r=>r.source==='manual').length,1);
});
