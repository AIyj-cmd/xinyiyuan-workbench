import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildAgentPacket } from '../lib/agent.mjs';
import { readPacket } from '../skills/xyy-publish-baijiahao/scripts/save-draft.mjs';
import { releaseButton } from '../skills/xyy-publish-baijiahao/scripts/release-browser.mjs';
import { coverControl } from '../skills/xyy-publish-baijiahao/scripts/cover.mjs';
import { readPacket as toutiaoPacket } from '../skills/xyy-publish-toutiao/scripts/save-draft.mjs';

function article(body, platformId = 'baijiahao') {
  const job = { id: randomUUID(), draftId: randomUUID(), platformId, snapshot: { title: '配图测试', body } };
  return (platformId === 'baijiahao' ? readPacket : toutiaoPacket)(buildAgentPacket(job), job.id);
}
const a = 'a'.repeat(64), b = 'b'.repeat(64);
const first = '![](/api/word-images/' + a + '?w=1280&h=720)';
const second = '![](/api/word-images/' + b + ')';

test('百家号按正文顺序识别第一张 Word 原图，保留后续配图和重复使用的图片', () => {
  assert.deepEqual(article(first + '\n\n说明' + second + '尾段\n\n' + first).blocks,
    [{image:a}, '说明', {image:b}, '尾段', {image:a}]);
  assert.deepEqual(article('首段\n\n' + second + '\n\n' + first).blocks, ['首段', {image:b}, {image:a}]);
  assert.deepEqual(article('纯文字正文'), { title: '配图测试', body: '纯文字正文' });
});

test('外链、混入的远程图片及非稿件库文件不能交给百家号上传', () => {
  for (const src of ['https://example.com/test.jpg', '//example.com/api/word-images/' + a,
    '/api/jobs/' + a, '/api/word-images/' + a + '?from=http://example.com', '/api/word-images/' + a + '/extra']) {
    assert.throws(() => article(first + '\n\n![插图](' + src + ')'));
  }
  const localFile = article(first + '\n\n![插图](file:///tmp/test.jpg)');
  assert.deepEqual(localFile.blocks.filter(b => typeof b !== 'string'), [{image:a}]);
  assert.throws(() => article(first + '\n\n[外部链接](https://example.com)'));
  assert.deepEqual(article(first, 'toutiao').blocks, [{image:a}]);
});

test('百家号缺少已核对的首图封面时，立即、定时和二次确认均在触及按钮前停止', () => {
  for (const slot of [{action:'immediate'}, {action:'scheduled',scheduledAt:'2099-11-23T10:20+08:00'}]) {
    for (const dialog of [false,true]) {
      for (const view of [null, {preview:true,coverMatches:true}, {coverMatches:false}]) {
        assert.equal(releaseButton(view, {title:'配图测试'}, slot, dialog, true), false);
      }
    }
  }
});

function picker({tabLabel='正文/本地上传(1)',active=true,disabled=false,buttons=['取消','确定 (1)'],blocks=[{image:a}],
  directRelease=true,coverMatches=false,visibilityState='visible',animation=null}={}){
  const clicks=[];
  const visible={checkVisibility:options=>!animation||!options?.opacityProperty,getBoundingClientRect:()=>({width:140}),
    closest:selector=>animation==='enter'&&selector.includes('cheetah-zoom-appear')||
      animation==='leave'&&selector.includes('cheetah-zoom-leave')};
  const tab={...visible,innerText:tabLabel,getAttribute:key=>key==='aria-selected'?String(active):null,
    click:()=>{active=true;clicks.push('切换正文');}};
  const controls=buttons.map(label=>({...visible,innerText:label,disabled,getAttribute:()=>null,click:()=>clicks.push(label)}));
  const dialog={...visible,dataset:{},contains:()=>false,querySelectorAll:selector=>selector==='button'?controls:[tab]};
  // The single-image fast path must work when the platform no longer exposes the old pane ID / thumbnail CSS.
  const document={visibilityState,querySelectorAll:()=>[dialog],getElementById:()=>null};
  const view={first:{src:'https://example.test/original.jpg'},firstKey:'article & image',single:{},singleChecked:true,area:{dataset:{}},coverMatches};
  const run=step=>runInNewContext('('+coverControl.toString()+')(view,article,step)',{document,view,article:{blocks,directRelease},step});
  return {run,clicks,view};
}

test('正式稿唯一正文图片已被平台选中时直接确认封面，只点封面窗口内的确定 (1)',()=>{
  const {run,clicks,view}=picker({tabLabel:'正文 / 本地上传 （ 1 ）',buttons:['取消','确认','确定 (1)'],coverMatches:true});
  assert.equal(run('pick'),true);
  assert.deepEqual(clicks,[]);
  assert.equal(run('confirm'),true);
  assert.deepEqual(clicks,['确定 (1)']);
  assert.equal(view.area.dataset.xyyCoverPending,view.firstKey);
});

test('Chrome 后台暂停进入动画时确认正在使用的首图弹窗，退出或前台透明弹窗不点击',()=>{
  const live=picker({visibilityState:'hidden',animation:'enter'});
  assert.equal(live.run('pick'),true);
  assert.equal(live.run('confirm'),true);
  assert.deepEqual(live.clicks,['确定 (1)']);
  for(const options of [{visibilityState:'hidden',animation:'leave'},{visibilityState:'visible',animation:'enter'}]){
    const stale=picker(options);
    assert.equal(stale.run('confirm'),false);assert.deepEqual(stale.clicks,[]);
  }
});

test('多图、其他图库、不可用按钮或私有草稿均不通过唯一图的快捷确认',()=>{
  for(const options of [{blocks:[{image:a},{image:b}]},{tabLabel:'正文/本地上传(2)'},{tabLabel:'AI封面(1)'},
    {disabled:true},{buttons:['确认']},{buttons:['确定 (1)','确定 (1)']},{directRelease:false}]){
    const {run,clicks}=picker(options);
    assert.equal(run('confirm'),false);assert.deepEqual(clicks,[]);
  }
  const switched=picker({active:false});
  assert.equal(switched.run('pick'),false);
  assert.equal(switched.run('confirm'),false); // A selection carried from another tab needs item-level evidence.
  assert.deepEqual(switched.clicks,['切换正文']);
});
