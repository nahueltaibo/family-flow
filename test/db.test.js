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

test('the stars migration turns minutes and cents into stars 1 to 1 and adds starter rewards', () => {
  const db = openDatabase(path.join(tempDir(), 'ff.db'));
  db.exec(`DELETE FROM schema_migrations WHERE name = '015_stars_only.sql';
    INSERT INTO households (id, name, timezone, created_at) VALUES ('h1', 'Test', 'UTC', '2026-01-01');
    INSERT INTO members (id, household_id, name, role, color, pin_hash, created_at) VALUES ('k1', 'h1', 'Robin', 'kid', '#7fd1ae', 'x', '2026-01-01');
    INSERT INTO ledger (household_id, member_id, kind, amount, reason, created_at) VALUES
      ('h1', 'k1', 'points', 40, 'task', '2026-01-02'), ('h1', 'k1', 'minutes', 45, 'task', '2026-01-02'),
      ('h1', 'k1', 'minutes', -15, 'payout', '2026-01-03'), ('h1', 'k1', 'cents', 320, 'correction', '2026-01-03');
    INSERT INTO tasks (id, household_id, member_id, date, title, show_at, due_at, expires_at, reward_kind, reward_amount, created_at)
      VALUES ('t1', 'h1', 'k1', '2026-01-04', 'Read', 'a', 'b', 'c', 'minutes', 10, '2026-01-04');`);
  migrate(db);
  assert.deepEqual(db.prepare('SELECT kind, SUM(amount) AS n FROM ledger GROUP BY kind').all().map((r) => ({ ...r })), [{ kind: 'points', n: 390 }]);
  assert.equal(db.prepare("SELECT reward_kind FROM tasks WHERE id = 't1'").get().reward_kind, 'points');
  assert.deepEqual(db.prepare("SELECT title, cost FROM catalog WHERE household_id = 'h1' ORDER BY cost").all().map((r) => [r.title, r.cost]),
    [['Screen time, 15 min', 15], ['$1 to spend', 100]]);
  db.close();
});
