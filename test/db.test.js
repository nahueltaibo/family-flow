import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { backupDaily } from '../src/backup.js';
import { loadConfig } from '../src/config.js';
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

test('the lists migration drops lists and their items, and keeps Activity lines about them', () => {
  const db = openDatabase(path.join(tempDir(), 'ff.db'));
  migrate(db);
  const tables = () => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('lists', 'list_items', 'item_memory')").all();
  assert.deepEqual(tables(), []);

  // A family from before: lists with items, and a log line about one.
  db.exec(fs.readFileSync(new URL('../src/db/migrations/006_lists.sql', import.meta.url), 'utf8'));
  db.exec(`INSERT INTO households (id, name, timezone, created_at) VALUES ('h1', 'Test', 'UTC', '2026-01-01');
    INSERT INTO lists (id, household_id, name, kind, position, created_at) VALUES ('l1', 'h1', 'Shopping', 'shopping', 0, '2026-01-01');
    INSERT INTO list_items (id, list_id, household_id, name, created_at) VALUES ('i1', 'l1', 'h1', 'milk', '2026-01-01');
    INSERT INTO audit_log (household_id, at, actor_type, action, target_type, target_id, target_name) VALUES ('h1', '2026-01-01', 'system', 'list.created', 'list', 'l1', 'Shopping');
    DELETE FROM schema_migrations WHERE name = '020_no_lists.sql';`);
  migrate(db);
  assert.deepEqual(tables(), []);
  assert.equal(db.prepare("SELECT target_name FROM audit_log WHERE action = 'list.created'").get().target_name, 'Shopping');
  db.close();
});

const TORONTO = 'America/Toronto';

// Runs backupDaily once an hour from `from` and returns when each snapshot was written.
function tickHourly(db, dir, from, hours, opts = {}) {
  const written = {};
  for (let i = 0; i < hours; i++) {
    const now = new Date(Date.parse(from) + i * 3600_000);
    const { file, created } = backupDaily(db, dir, { timeZone: TORONTO, ...opts, now });
    if (created) written[path.basename(file)] = now.toISOString();
  }
  return written;
}

test('daily backup writes one snapshot per local day and keeps the newest', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'ff.db'));
  db.prepare("INSERT INTO households (id, name, timezone, created_at) VALUES ('h1', 'Test', 'UTC', '2026-01-01')").run();
  const backups = path.join(dir, 'backups');

  for (let day = 10; day <= 14; day++) {
    backupDaily(db, backups, { keep: 3, timeZone: TORONTO, now: new Date(`2026-11-${day}T07:30:00Z`) });
  }
  const again = backupDaily(db, backups, { keep: 3, timeZone: TORONTO, now: new Date('2026-11-14T22:00:00Z') });
  assert.equal(again.created, false);
  assert.deepEqual(fs.readdirSync(backups).sort(), [
    'family-flow-2026-11-12.db', 'family-flow-2026-11-13.db', 'family-flow-2026-11-14.db',
  ]);

  const snapshot = openDatabase(again.file);
  assert.equal(snapshot.prepare('SELECT name FROM households').get().name, 'Test');
  snapshot.close();
  db.close();
});

test('daily backup waits for the backup hour and names the snapshot by the local date', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'ff.db'));
  const backups = path.join(dir, 'backups');

  // 19:00 EST on the 13th is already the 14th in UTC. The 14th's snapshot waits for 02:00.
  assert.deepEqual(tickHourly(db, backups, '2026-11-14T00:00:00Z', 24), {
    'family-flow-2026-11-13.db': '2026-11-14T00:00:00.000Z',
    'family-flow-2026-11-14.db': '2026-11-14T07:00:00.000Z',
  });
  assert.deepEqual(tickHourly(db, backups, '2026-11-15T00:00:00Z', 24, { hour: 0 }), {
    'family-flow-2026-11-15.db': '2026-11-15T05:00:00.000Z',
  });
  assert.equal(backupDaily(db, backups, { timeZone: TORONTO, hour: 23, now: new Date('2026-11-17T03:00:00Z') }).created, false);
  db.close();
});

test('daily backup takes one snapshot a day across daylight saving changes', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'ff.db'));
  const backups = path.join(dir, 'backups');

  // Clocks go back at 02:00 EDT on 1 Nov 2026, so 01:00 local happens twice.
  // The first tick, at 19:30, catches up on a day with no snapshot yet.
  assert.deepEqual(tickHourly(db, backups, '2026-10-31T23:30:00Z', 48, { keep: 10 }), {
    'family-flow-2026-10-31.db': '2026-10-31T23:30:00.000Z',
    'family-flow-2026-11-01.db': '2026-11-01T07:30:00.000Z',
    'family-flow-2026-11-02.db': '2026-11-02T07:30:00.000Z',
  });
  // Clocks jump from 02:00 to 03:00 on 8 Mar 2026: no 02:xx run, so it lands at 03:30 EDT.
  assert.deepEqual(tickHourly(db, backups, '2026-03-08T00:30:00Z', 48, { keep: 10 }), {
    'family-flow-2026-03-07.db': '2026-03-08T00:30:00.000Z',
    'family-flow-2026-03-08.db': '2026-03-08T07:30:00.000Z',
    'family-flow-2026-03-09.db': '2026-03-09T06:30:00.000Z',
  });
  db.close();
});

test('FF_BACKUP_HOUR defaults to 2 and refuses anything but an hour of the day', () => {
  assert.equal(loadConfig({}).backupHour, 2);
  assert.equal(loadConfig({ FF_BACKUP_HOUR: '0' }).backupHour, 0);
  assert.equal(loadConfig({ FF_BACKUP_HOUR: '' }).backupHour, 2);
  for (const bad of ['24', '-1', '2.5', 'two']) {
    assert.throws(() => loadConfig({ FF_BACKUP_HOUR: bad }), /FF_BACKUP_HOUR/);
  }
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

test('the no-due-time migration moves every due time to Gone at and keeps past late ticks unpaid', () => {
  const db = openDatabase(path.join(tempDir(), 'ff.db'));
  db.exec(`DELETE FROM schema_migrations WHERE name = '019_no_due_time.sql';
    INSERT INTO households (id, name, timezone, created_at) VALUES ('h1', 'Test', 'UTC', '2026-01-01');
    INSERT INTO members (id, household_id, name, role, color, pin_hash, created_at) VALUES ('k1', 'h1', 'Robin', 'kid', '#7fd1ae', 'x', '2026-01-01');
    INSERT INTO routines (id, household_id, title, day_types, show_at, due_at, expires_at, reward_kind, reward_amount, created_at)
      VALUES ('r1', 'h1', 'Get dressed', '["school"]', '07:00', '07:45', '08:45', 'points', 5, '2026-01-01');
    INSERT INTO tasks (id, household_id, member_id, date, title, show_at, due_at, expires_at, reward_kind, reward_amount, done_at, done_late, created_at) VALUES
      ('open', 'h1', 'k1', '2026-01-04', 'Read', '2026-01-04T07:00:00Z', '2026-01-04T07:45:00Z', '2026-01-04T08:45:00Z', 'points', 5, NULL, NULL, '2026-01-04'),
      ('late', 'h1', 'k1', '2026-01-03', 'Read', '2026-01-03T07:00:00Z', '2026-01-03T07:45:00Z', '2026-01-03T08:45:00Z', 'points', 5, '2026-01-03T08:00:00Z', 1, '2026-01-03');`);
  migrate(db);
  assert.equal(db.prepare("SELECT due_at FROM routines WHERE id = 'r1'").get().due_at, '08:45');
  assert.deepEqual(db.prepare('SELECT id, due_at, done_late FROM tasks ORDER BY id').all().map((r) => [r.id, r.due_at, r.done_late]),
    [['late', '2026-01-03T08:45:00Z', 1], ['open', '2026-01-04T08:45:00Z', null]]);
  db.close();
});
