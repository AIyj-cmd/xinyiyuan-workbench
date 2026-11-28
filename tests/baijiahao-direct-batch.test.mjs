import assert from 'node:assert/strict';
import { test } from 'node:test';
import { batchPreview } from '../lib/baijiahao-plan.mjs';
import { publishBatch } from '../skills/xyy-publish-baijiahao/scripts/publish-batch.mjs';

test('正式 Agent 连续登记 14 个原生定时，跨日只看平台回执', async () => {
  const anchor = '2032-05-31T23:48';
  const slots = batchPreview(anchor).slots.map(s => ({ ...s, title:'稿件 ' + s.position,
    scheduledAt:s.position===1?null:new Date(Date.UTC(2032,5,1,1,7)+(s.position-2)*1200000).toISOString().slice(0,16)+'+08:00' }));
  const calls = [];
  let done = 0;
  const status = () => ({slot:slots[done],confirmedCount:done,scheduledCount:Math.max(0,done-1)});
  const result = await publishBatch({batchId:'example',session:'agent'}, async input => {
    const { action, position } = input;
    calls.push({action,position});
    if (action === 'authorize') return status();
    assert.equal(position, done+1);
    if (action === 'prepare-editor') return {page:'editor'};
    if (action === 'schedule-slot') return status();
    if (action === 'set-schedule') { assert.ok(slots[done].scheduledAt); return true; }
    if (action === 'ready') return true;
    if (action === 'reserve') return {maySubmit:true,ticket:'new'};
    if (action === 'submit') { assert.equal(input.ticket,'new'); return {}; }
    const receipt = {observedTitle:slots[done].title,receiptState:done?'scheduled':'submitted',platformAt:done?slots[done].scheduledAt.slice(0,16):anchor};
    if (action === 'read-receipt') return receipt;
    assert.equal(action,'confirm'); assert.equal(input.platformAt,receipt.platformAt);
    done++; return status();
  });
  assert.deepEqual(result,{confirmed:15,scheduled:14});
  assert.deepEqual(calls.filter(c=>c.action==='set-schedule').map(c=>c.position),slots.slice(1).map(s=>s.position));
  assert.equal(slots[1].scheduledAt,'2032-06-01T01:07+08:00');
  assert.equal(slots.at(-1).scheduledAt,'2032-06-01T05:27+08:00');
});

test('有提交意图的任务只读取回执，后续定时受到平台限制时保留现有安排', async () => {
  const slots = batchPreview('2030-01-01T08:00').slots;
  const calls = [];
  await assert.rejects(publishBatch({batchId:'example',session:'agent'},async ({action}) => {
    calls.push(action);
    if (action==='authorize') return {slot:slots[0],requiresReconciliation:true};
    if (action==='read-receipt') return {platformAt:'2030-01-01T08:00'};
    if (action==='confirm') return {slot:slots[1]};
    if (action==='prepare-editor') return {page:'editor2'};
    if (action==='schedule-slot') return {slot:slots[1]};
    if (action==='set-schedule') throw Error('平台允许的最早时间为 09:00');
    assert.fail(action);
  }), /第 2 篇.*最早时间为 09:00/);
  assert.deepEqual(calls,['authorize','read-receipt','confirm','prepare-editor','schedule-slot','set-schedule']);
});

test('平台暂时生成封面时，Agent 在本篇编辑器继续，公共提交只执行一次', async () => {
  const slot = {position:1,title:'示例',action:'immediate'};
  let prepares = 0, submits = 0;
  const result = await publishBatch({batchId:'example',session:'agent'}, async ({action})=>{
    if (action==='authorize') return {slot};
    if (action==='prepare-editor') {
      prepares++;
      if (prepares===1) throw Error('百家号尚未返回封面设置结果。');
      return {page:'same-page'};
    }
    if (action==='ready') return true;
    if (action==='reserve') return {maySubmit:true,ticket:'one-ticket'};
    if (action==='submit') { submits++; return {}; }
    if (action==='read-receipt') return {observedTitle:slot.title,receiptState:'submitted',platformAt:'2030-01-01T08:00'};
    if (action==='confirm') return {slot:null,confirmedCount:1,scheduledCount:0};
    assert.fail(action);
  });
  assert.equal(prepares,2);
  assert.equal(submits,1);
  assert.equal(result.confirmed,1);
});

test('作品管理只登记匹配时间的回执，历史同名草稿和旧作品不占本批名额', async t => {
  const {readWork} = await import('../skills/xyy-publish-baijiahao/scripts/works-receipt.mjs');
  const title='同名作品';
  const row = (status,time) => {
    const info = {
      textContent:[title,status,time].join(' '),
      cloneNode(){return this;},
      querySelectorAll(selector){return selector.includes('articleTags')?[{innerText:status}]:[];},
      querySelector(selector){return selector==='.time'?{innerText:time}:null;},
    };
    return {querySelector(selector){return selector==='.article-info'?info:{innerText:title};}};
  };
  const rows=[row('草稿','2026-11-20 09:00:00'),row('已发布','2026-11-21 08:00:00'),row('定时发布','2026-11-23 17:33:00')];
  const previousLocation=globalThis.location, previousDocument=globalThis.document;
  globalThis.location=new URL('https://baijiahao.baidu.com/builder/rc/content');
  globalThis.document={querySelectorAll:()=>rows};
  t.after(()=>{
    if (previousLocation===undefined) delete globalThis.location; else globalThis.location=previousLocation;
    if (previousDocument===undefined) delete globalThis.document; else globalThis.document=previousDocument;
  });
  assert.deepEqual(readWork(title,{action:'scheduled',scheduledAt:'2026-11-23T17:33+08:00'}),{observedTitle:title,receiptState:'scheduled',platformAt:'2026-11-23T17:33'});
  assert.equal(readWork(title,{action:'immediate',reservedAt:'2026-11-23T06:00:40Z'}),null);
  rows.push(row('审核中','2026-11-23 14:01:05'));
  assert.deepEqual(readWork(title,{action:'immediate',reservedAt:'2026-11-23T06:00:40Z'}),{observedTitle:title,receiptState:'submitted',platformAt:'2026-11-23T14:01'});
});
