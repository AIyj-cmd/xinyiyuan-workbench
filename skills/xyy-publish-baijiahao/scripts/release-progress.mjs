import { runRelease } from '../../../lib/publishing-progress.mjs';
import { isMain, printResult } from '../../../lib/publishing-cli.mjs';
import { readPacket, verifiedProfile } from './save-draft.mjs';
import { releaseBrowser, verifyReceipt } from './release-browser.mjs';
export { openProgress } from '../../../lib/publishing-progress.mjs';

if (isMain(import.meta.url)) await printResult(() => runRelease(JSON.parse(process.argv[2]), {
  platformId: 'baijiahao', name: '百家号', prefix: 'xyy-bjh', readPacket, verifiedProfile, releaseBrowser, verifyReceipt,
}));
