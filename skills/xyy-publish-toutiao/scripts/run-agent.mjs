import { runAgent } from '../../../lib/run-publishing-agent.mjs';

await runAgent('toutiao', process.argv.slice(2));
