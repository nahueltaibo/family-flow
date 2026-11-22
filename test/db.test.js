import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { backupDaily } from '../src/backup.js';
import { migrate, openDatabase } from '../src/db/index.js';

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'family-flow-'));

test('migrations run once and survive a reopen', () => {
  const file = path.join(tempDir(), 'ff.db');
  const db = openDatabase(file);
  migrate(db);
  const count = db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n;
  db.close();
  const reopened = openDatabase(file);
  assert.equal(reopened.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, count);
  reopened.close();
});

test('daily backup writes one snapshot per day and keeps the newest', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'ff.db'));
  db.prepare("INSERT INTO households (id, name, timezone, created_at) VALUES ('h1', 'Test', 'UTC', '2026-01-01')").run();
  const backups = path.join(dir, 'backups');

  for (let day = 1; day <= 5; day++) {
    backupDaily(db, backups, { keep: 3, now: new Date(`2026-11-0${day}T03:00:00Z`) });
  }
  const again = backupDaily(db, backups, { keep: 3, now: new Date('2026-11-05T09:00:00Z') });
  assert.equal(again.created, false);
  assert.deepEqual(fs.readdirSync(backups).sort(), [
    'family-flow-2026-11-03.db', 'family-flow-2026-11-04.db', 'family-flow-2026-11-05.db',
  ]);

  const snapshot = openDatabase(again.file);
  assert.equal(snapshot.prepare('SELECT name FROM households').get().name, 'Test');
  snapshot.close();
  db.close();
});
