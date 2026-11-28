import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createMonthlyArchive } from '../lib/monitor/monthly-archive.mjs';

test('月报按正文期间归档，跨年、合订目录、重名副本与常规新月报可区分', t => {
  const tmp = mkdtempSync(join(tmpdir(),'monthly-archive-'));
  t.after(()=>rmSync(tmp,{recursive:true,force:true}));
  const root = join(tmp,'reports'), archive = createMonthlyArchive(root);
  const save = (name,html) => {
    const path = join(root,name);
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,html);
    return path;
  };
  assert.deepEqual(archive.months(),[]);
  const intro = '<title>1 月 GEO 月报｜新亦源</title><p>周期：2026-12-28 至 2027-01-29</p>';
  save('合订/1月新亦源-GEO月报.html',intro);
  const original = save('1月/1月新亦源-GEO月报.html',intro);
  const june = save('10月/10月GEO月报/6月新亦源-GEO月报.html','<title>新亦源 GEO 内容体系报告</title><h1>新亦源六月GEO智能内容体系建设报告</h1><p>数据周期：2026.6.11 — 6.26</p>');
  save('1月/2027-02 新亦源 GEO 月报 (副本).html','<title>新亦源 2月 GEO月报</title>');
  save('1月/2月新亦源GEO月报.html','<title>新亦源 2月 GEO周报</title><p>2027-02-05</p>');
  save('1月/2027-03 新亦源 GEO 月报.html','<title>新亦源 4月 GEO月报</title>');
  save('模板/2027-04 新亦源 GEO 月报.html','<title>新亦源 4月 GEO月报</title>');
  const outside = join(tmp,'outside.html');
  writeFileSync(outside,'<title>新亦源 5月 GEO月报</title>');
  symlinkSync(outside,join(root,'1月','2027-05 新亦源 GEO 月报.html'));
  assert.deepEqual(archive.months(),['2027-01','2026-06']);
  assert.equal(archive.file('2027-01').path,original);
  assert.equal(archive.file('2026-06').path,june);
  assert.throws(()=>archive.file('../2026-06'),{status:400});
  assert.throws(()=>archive.file('2027-05'),{status:404});
  save('2月/新亦源-GEO月报-2027-02.html','<title>新亦源 GEO 月报</title>');
  assert.deepEqual(archive.months(),['2027-02','2027-01','2026-06']);
});

test('月报摘录取自当月结论，忽略目录、脚本、其他月份及缺少证据的正文',t=>{
  const root=mkdtempSync(join(tmpdir(),'monthly-preview-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const archive=createMonthlyArchive(root);
  const file=join(root,'新亦源-GEO月报-2027-01.html');
  const title='1 月 GEO 月报｜新亦源鞋服云仓';
  const summary='<section><h2>月报摘要</h2><p>1月完成两轮监测。</p></section>';
  writeFileSync(file,`<title>${title}</title><script>const template=${JSON.stringify(summary)}</script>
    <nav>${summary.replace('两轮','目录里的三轮')}</nav>
    <section><h2>月报摘要</h2><p>1月完成两轮监测。<script>不能展示。</script></p>
    <p>12月开展的试采。那次没有计数。</p><p>2026年1月的旧做法。</p><p>有效回答共200条。<a class="source-ref">[1]</a></p></section>`);
  assert.deepEqual(archive.preview('2027-01'),{title,excerpts:['1月完成两轮监测。','有效回答共200条。']});
  writeFileSync(file,`<title>${title}</title><section><h2>上月情况</h2><p>这段来自上月。</p></section>`);
  assert.deepEqual(archive.preview('2027-01'),{title,excerpts:[]});
  assert.equal(archive.preview('2027-02'),null);
});
