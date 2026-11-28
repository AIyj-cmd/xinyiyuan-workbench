const dayMs = 86400000;
const beijingOffset = 8 * 3600000;

function dayKeys(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return null;
  const utc = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 10) !== value) return null;
  const daysSinceMonday = (new Date(utc).getUTCDay() + 6) % 7;
  return {instant:utc - beijingOffset, week:new Date(utc - daysSinceMonday * dayMs).toISOString().slice(0, 10)};
}

export function createSampleHistory(db, transaction) {
  function save(runId, platform, metrics) {
    if (!Array.isArray(metrics?.days)) return;
    const insert = db.prepare('INSERT INTO monitor_sample_days(run_id,platform,target,day_start,week,detail) VALUES(?,?,?,?,?,?)');
    for (const row of metrics.days) {
      const keys = dayKeys(row.day);
      if (keys) insert.run(runId, platform, metrics.target || '', keys.instant, keys.week, JSON.stringify(row));
    }
  }

  // Build the day index and backfill existing completed runs atomically. A restart after a failed migration can retry the whole migration.
  const installed = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='monitor_sample_days'");
  if (!installed.get()) transaction(() => {
    if (installed.get()) return;
    db.exec(`CREATE TABLE monitor_sample_days(
        run_id TEXT NOT NULL REFERENCES monitor_runs(id), platform TEXT NOT NULL, target TEXT NOT NULL,
        day_start INTEGER NOT NULL, week TEXT NOT NULL, detail TEXT NOT NULL, PRIMARY KEY(run_id,day_start)) STRICT;
      CREATE INDEX monitor_sample_day ON monitor_sample_days(day_start) WHERE instr(target,'新亦源')>0;
      CREATE INDEX monitor_sample_week ON monitor_sample_days(week) WHERE instr(target,'新亦源')>0;`);
    const legacy = db.prepare("SELECT id,platform,metrics FROM monitor_runs WHERE status='done' AND metrics IS NOT NULL");
    for (const run of legacy.iterate()) save(run.id, run.platform, JSON.parse(run.metrics));
  });

  const read = db.prepare(`SELECT run_id,platform,target,detail FROM monitor_sample_days
    WHERE instr(target,'新亦源')>0 AND day_start>=? AND day_start<? ORDER BY day_start,platform,run_id`);
  const round = db.prepare(`SELECT d.run_id,d.platform,d.target,d.detail FROM monitor_runs AS r
    JOIN monitor_sample_days AS d ON d.run_id=r.id
    WHERE r.source='schedule' AND r.status='done' AND r.schedule=? AND r.occurrence=? AND instr(d.target,'新亦源')>0
    ORDER BY d.day_start,d.platform,d.run_id`);
  const sample = row => ({...JSON.parse(row.detail), runId:row.run_id, platform:row.platform, target:row.target});
  const weeks = db.prepare("SELECT DISTINCT week FROM monitor_sample_days WHERE instr(target,'新亦源')>0 ORDER BY week DESC");
  return {
    save,
    between(start, end) {
      return read.all(start, end).map(sample);
    },
    round(scheduleId, occurrence) { return round.all(scheduleId, occurrence).map(sample); },
    weeks() { return weeks.all().map(row => row.week); }
  };
}
