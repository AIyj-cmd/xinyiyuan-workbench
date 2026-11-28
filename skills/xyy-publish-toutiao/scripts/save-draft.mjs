import { createDraftRunner } from '../../../lib/publishing-task.mjs';
import { isMain, printResult } from '../../../lib/publishing-cli.mjs';
import * as browser from './browser.mjs';

export const { readPacket, verifiedProfile, saveTask } = createDraftRunner({
  platformId: 'toutiao', name: '头条号', maxTitleLength: 30, prefix: 'xyy-toutiao', browser,
});

if (isMain(import.meta.url)) await printResult(() => saveTask(process.argv[2], process.argv[3]));
