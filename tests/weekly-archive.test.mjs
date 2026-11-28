import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createWeeklyArchive } from '../lib/monitor/weekly-archive.mjs';
import { createWeeklyReports } from '../lib/monitor-reports.mjs';

const now = () => Date.parse('2026-11-24T10:00:00+08:00');
const key = '2026-11-16';
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'xyy-week-archive-'));
  const logs=[];
  let rows=[];
  const reports=createWeeklyReports({root,now,samples:()=>rows,sampleWeeks:()=>[key]});
  const archive=createWeeklyArchive({root,now,reports,sampleWeeks:()=>[key],logs:{append:event=>logs.push(event)}});
  t.after(async()=>{await archive.close();await rm(root,{recursive:true,force:true});});
  const row={day:'2026-11-19',platform:'wenxin',naturalSamples:1,mentions:0,totalSamples:1,
    questions:[{kind:'natural',question:'</script><b>如何选仓？</b>',samples:1,mentions:0}]};
  return {archive,root,logs,row,set(data){rows=data;}};
}
test('周报可生成、打开和更新；重复归档与并发保存只写一份，失去原始数据仍可查阅',async t=>{
  const f=await fixture(t), a=f.archive;
  await assert.rejects(a.generate(key),{status:409});
  await assert.rejects(a.file(key),{status:404});
  f.set([f.row]);
  const result=await Promise.all([a.generate(key),a.generate(key)]);
  assert.deepEqual(result[0],result[1]);
  const path=await a.file(key);
  const initial=await readFile(path,'utf8');
  assert.match(initial,/GEO 统计周报/);
  assert.ok(!initial.includes('</script><b>如何选仓？</b>'));
  assert.deepEqual(await readdir(dirname(path)),['新亦源-GEO周报-2026-11-16.html']);
  const before=(await stat(path)).mtimeMs;
  assert.equal((await a.generate(key)).updated,false);
  assert.equal((await stat(path)).mtimeMs,before);
  assert.equal(f.logs.length,1);
  f.set([f.row,{...f.row,mentions:1,platform:'doubao'}]);
  assert.equal((await a.summary(key)).archive.stale,true);
  await a.tick();
  assert.equal((await a.summary(key)).archive.stale,false);
  assert.equal((await a.summary(key)).mentionRate,50);
  f.set([]);
  const saved=await a.summary(key);
  assert.equal(saved.totalSamples,2);
  assert.equal(saved.available,true);
  assert.equal(saved.reportUrl,null);
  assert.ok((await a.weeks()).some(item=>item.start===key&&item.available));
  assert.ok(await a.file(key));
});
test('历史归档统计损坏时仍可列出其他周，直接读取提示修复并保留原文件',async t=>{
  const f=await fixture(t);
  f.set([f.row]);
  await f.archive.generate(key);
  const healthy=await f.archive.file(key);
  const html=await readFile(healthy,'utf8');
  const earlier='2026-11-09';
  const damaged=join(dirname(healthy),'新亦源-GEO周报-'+earlier+'.html');
  for(const broken of ['{','null',JSON.stringify({start:earlier,end:null})]){
    const copy=html.replace(/(id="weekly-statistics">)[^<]*/,(_,tag)=>tag+broken);
    await writeFile(damaged,copy);
    const weeks=await f.archive.weeks();
    assert.ok(weeks.some(w=>w.start===key && w.available));
    assert.ok(!weeks.some(w=>w.start===earlier && w.available));
    await assert.rejects(f.archive.summary(earlier),{status:409});
    await assert.rejects(f.archive.generate(earlier),{status:409});
    assert.equal(await readFile(damaged,'utf8'),copy);
  }
});

test('归档只处理已结束的周；手动可查看本周，保全同名外部文件',async t=>{
  const f=await fixture(t);
  const current={...f.row,day:'2026-11-24'};
  f.set([f.row,current]);
  await f.archive.tick();
  const list=await readdir(join(f.root,'11月','工作台周报'));
  assert.deepEqual(list,['新亦源-GEO周报-'+key+'.html']);
  await f.archive.generate('2026-11-23');
  const path=await f.archive.file(key);
  await rename(path,path+'.original');
  await writeFile(path,'其他人编写的周报');
  await assert.rejects(f.archive.generate(key),{status:409});
  assert.equal(await readFile(path,'utf8'),'其他人编写的周报');
  assert.throws(()=>f.archive.generate('../其他'),{status:400});
});

test('历史原报移走后，用归档保留的原始统计并入新采集，不覆盖成部分周报',async t=>{
  const f=await fixture(t);
  const dir=join(f.root,'11月','第三周');
  await mkdir(dir,{recursive:true});
  const original=join(dir,'第三周GEO周报.html');
  await writeFile(original,'<h1>原始报告</h1><p class="meta">采集：2026/11/19</p><div class="cards"><div>采集样本<b>100</b></div></div><section id="competition"><table><tr><th>平台</th><th>新亦源提及</th></tr><tr><td>豆包</td><td><small>48/80题</small></td></tr></table></section>');
  f.set([f.row]);
  await f.archive.generate(key);
  assert.equal((await f.archive.summary(key)).totalSamples,101);
  await rename(original,original+'.移出');
  f.set([f.row,{...f.row,platform:'qianwen',day:'2026-11-21'}]);
  await f.archive.tick();
  const after=await f.archive.summary(key);
  assert.equal(after.totalSamples,102);
  assert.equal(after.reportUrl,null);
  assert.equal(after.archive.stale,false);
  const file=await readFile(await f.archive.file(key),'utf8');
  assert.match(file,/"totalSamples":102/);
});

test('补入看板专用的同现顺序可见于数据接口，已归档的周报内容与时间保持原样',async t=>{
  const f=await fixture(t);
  const dir=join(f.root,'11月','第三周');
  await mkdir(dir,{recursive:true});
  const path=join(dir,'第三周GEO周报.html');
  const report=header=>'<h1>周报</h1><p class="meta">采集 2026/11/21</p><section id="competition"><table>'+
    '<thead><tr><th>平台</th><th>新亦源提及</th><th>宝时提及</th><th>双方同现</th><th>'+header+'</th></tr></thead>'+
    '<tbody><tr><td>元宝</td><td><small>15/16题</small></td><td><small>14/16题</small></td><td>13</td><td>8 / 5</td></tr></tbody></table></section>';
  await writeFile(path,report('其他'));
  const saved=await f.archive.generate(key);
  const before=await readFile(await f.archive.file(key));
  await writeFile(path,report('同现首次：新先 / 宝先'));
  const changed=await f.archive.summary(key);
  assert.equal(changed.mentionOrder.platforms[0].both,13);
  assert.equal(changed.archive.stale,false);
  await f.archive.tick();
  assert.deepEqual(await readFile(await f.archive.file(key)),before);
  assert.equal((await f.archive.summary(key)).archive.generatedAt,saved.generatedAt);
});
