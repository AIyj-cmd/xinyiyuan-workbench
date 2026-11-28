const defaults = {
  overview: {scrollSpeed: 'normal'},
  drafts: {sort: 'updated'},
  queue: {batchesPerPage: 5, intervalMinutes: 20},
  platforms: {preferred: 'auto'},
  logs: {result: 'all'},
};

// Existing workspaces may have saved preferences from the former page editor.
export function readPageSettings(db) {
  const hasPreferences = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='resident_page_changes'").get();
  if (!hasPreferences) return defaults;
  const latest = db.prepare('SELECT settings FROM resident_page_changes WHERE page=? ORDER BY revision DESC LIMIT 1');
  return Object.fromEntries(Object.entries(defaults).map(([page, initial]) => [
    page, {...initial, ...JSON.parse(latest.get(page)?.settings || '{}')},
  ]));
}
