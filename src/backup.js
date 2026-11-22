import fs from 'node:fs';
import path from 'node:path';

const PREFIX = 'family-flow-';

/**
 * Writes one consistent snapshot per day with VACUUM INTO and keeps the newest `keep`.
 * The homelab's nightly backup copies this folder, never the live WAL files.
 */
export function backupDaily(db, dir, { keep = 7, now = new Date() } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${PREFIX}${now.toISOString().slice(0, 10)}.db`);
  let created = false;
  if (!fs.existsSync(file)) {
    db.prepare('VACUUM INTO ?').run(file);
    created = true;
  }
  const snapshots = fs.readdirSync(dir).filter((f) => f.startsWith(PREFIX) && f.endsWith('.db')).sort();
  for (const old of snapshots.slice(0, Math.max(0, snapshots.length - keep))) {
    fs.rmSync(path.join(dir, old));
  }
  return { file, created };
}
