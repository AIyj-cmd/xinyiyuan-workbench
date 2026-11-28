import { createDraftRunner } from '../../../lib/publishing-task.mjs';
import { isMain, printResult } from '../../../lib/publishing-cli.mjs';
import * as browser from './browser.mjs';

export const { readPacket, verifiedProfile, saveTask } = createDraftRunner({
  platformId: 'baijiahao', name: '百家号', maxTitleLength: 64, prefix: 'xyy-bjh', browser,
});

if (isMain(import.meta.url)) await printResult(() => saveTask(process.argv[2], process.argv[3]));
