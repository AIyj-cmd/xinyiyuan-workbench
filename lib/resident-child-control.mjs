export function initChildControl(db){
  db.exec(`CREATE TABLE IF NOT EXISTS resident_child_controls (
    agent_id TEXT PRIMARY KEY, paused INTEGER NOT NULL, reason TEXT NOT NULL, revision INTEGER NOT NULL, changed_at INTEGER NOT NULL
  ) STRICT`);
}
export function isChildPaused(db,id){
  if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='resident_child_controls'").get())return false;
  return !!db.prepare('SELECT paused FROM resident_child_controls WHERE agent_id=?').get(id)?.paused;
}
