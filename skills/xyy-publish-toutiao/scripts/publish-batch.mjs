import { executeBatch } from '../../../lib/publishing-batch-agent.mjs';
import { runRelease } from '../../../lib/publishing-progress.mjs';
import { isMain } from '../../../lib/publishing-cli.mjs';
import { readPacket, verifiedProfile } from './save-draft.mjs';
import { releaseBrowser, verifyReceipt } from './release-browser.mjs';

const adapter = { platformId:'toutiao', name:'头条号', prefix:'xyy-toutiao', readPacket, verifiedProfile, releaseBrowser, verifyReceipt };

export function publishBatch(input, execute = step => runRelease(step, adapter)) {
  return executeBatch(input, execute, adapter.name);
}

if (isMain(import.meta.url)) {
  try {
    if (!process.env.WORKBENCH_QUEUE_TOKEN) throw new Error('请从发布队列委托此批次。');
    console.log(JSON.stringify(await publishBatch(JSON.parse(process.argv[2]))));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
