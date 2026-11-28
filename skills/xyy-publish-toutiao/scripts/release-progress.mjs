import { runRelease } from '../../../lib/publishing-progress.mjs';
import { isMain, printResult } from '../../../lib/publishing-cli.mjs';
import { readPacket, verifiedProfile } from './save-draft.mjs';
import { releaseBrowser, verifyReceipt } from './release-browser.mjs';

if (isMain(import.meta.url)) await printResult(() => runRelease(JSON.parse(process.argv[2]), {
  platformId: 'toutiao', name: '头条号', prefix: 'xyy-toutiao', readPacket, verifiedProfile, releaseBrowser, verifyReceipt,
}));
