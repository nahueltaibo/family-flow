import fs from 'node:fs';
import path from 'node:path';

const PREFIX = 'family-flow-';

// Wall-clock date and hour in `timeZone`, or the process's zone when it is undefined.
function localParts(now, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

/**
 * Writes one consistent snapshot per local day with VACUUM INTO, at the first run at or after
 * `hour`, and keeps the newest `keep`. The homelab's 03:00 backup copies this folder, never the live WAL files.
 */
export function backupDaily(db, dir, { keep = 7, hour = 2, timeZone, now = new Date() } = {}) {
  const local = localParts(now, timeZone);
  const file = path.join(dir, `${PREFIX}${local.date}.db`);
  if (local.hour < hour) return { file, created: false };
  fs.mkdirSync(dir, { recursive: true });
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
