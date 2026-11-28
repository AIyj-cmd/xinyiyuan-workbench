import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { isChildPaused } from './resident-child-control.mjs';

const defaultDir = fileURLToPath(new URL('../.data/', import.meta.url));

// OpenCode and the standalone Skill CLIs run in separate processes from the workbench.
export function assertPublishingChildEnabled(agentId, directory = process.env.WORKBENCH_DATA_DIR || defaultDir) {
  const path = resolve(directory, 'workbench.sqlite');
  if (!existsSync(path)) return;
  const db = new DatabaseSync(path, { readOnly:true });
  try {
    db.exec('PRAGMA busy_timeout=3000');
    if (isChildPaused(db, agentId)) {
      throw new Error(agentId + ' 已由主 Agent 暂停，恢复后可继续。');
    }
  } finally { db.close(); }
}
