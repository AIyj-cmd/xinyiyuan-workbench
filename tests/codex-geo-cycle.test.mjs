import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('GEO 排期流程的 Python 回归', () => {
  const file = fileURLToPath(new URL('./codex_geo_cycle.py', import.meta.url));
  execFileSync('python3', ['-IB', file], { stdio: 'inherit' });
});
