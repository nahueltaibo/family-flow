import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { migrate } from '../src/db/index.js';
import { scheduleFor } from '../src/tasks.js';
import { addMemberWithDevice, fakeClock, setUpFamily, testApp } from './helpers.js';

const ezra = { name: 'Ezra', role: 'kid', color: '#f28b82', pin: '2468' };
const nell = { name: 'Nell', role: 'kid', color: '#9cc7f5', pin: '1357' };

/** The design's example: school mornings, a longer window on weekends and holidays, and Nell's own school days. */
const brushTeeth = (ezraId, nellId) => ({
  title: 'Brush teeth', icon: '🪥', memberIds: [ezraId, nellId], reward: { amount: 5 },
  schedules: [
    { dayTypes: ['school'], showAt: '07:00', expiresAt: '08:35', kids: [{ memberId: nellId, dayTypes: ['school'], weekdays: [1, 2, 4, 5], showAt: '07:00', expiresAt: '08:10' }] },
    { dayTypes: ['weekend', 'holiday'], showAt: '07:00', expiresAt: '10:00' },
  ],
});

async function family() {
  const clock = fakeClock();
  const { app, db } = testApp({ now: clock.now });
  const { admin, adminId } = await setUpFamily(app);
  const e = await addMemberWithDevice(app, admin, ezra);
  const n = await addMemberWithDevice(app, admin, nell);
  return { app, db, clock, admin, adminId, ezra: e, nell: n };
}

const hours = (s) => (s ? `${s.showAt}–${s.expiresAt}` : null);

test('each row of the design’s precedence table', async () => {
  const f = await family();
  const res = await f.admin.post('/api/v1/routines', brushTeeth(f.ezra.id, f.nell.id));
  assert.equal(res.statusCode, 201);
  const routine = f.db.prepare('SELECT * FROM routines WHERE id = ?').get(res.json().routine.id);
  const day = async (date, overrides = []) => {
    for (const o of overrides) assert.equal((await f.admin.put(`/api/v1/days/${date}`, o)).statusCode, 200);
    return [hours(scheduleFor(f.db, routine, date, f.ezra.id)), hours(scheduleFor(f.db, routine, date, f.nell.id))];
  };

  // Mon Nov 30, School and Work: the school card, with Nell's own window.
  assert.deepEqual(await day('2026-11-30'), ['07:00–08:35', '07:00–08:10']);
  // Sat Dec 5, Weekend: the weekends and holidays card for both.
  assert.deepEqual(await day('2026-12-05'), ['07:00–10:00', '07:00–10:00']);
  // Fri Dec 4: Nell's school calendar marks a PA day for her only.
  assert.deepEqual(await day('2026-12-04', [{ memberId: f.nell.id, types: ['holiday'], note: 'PA day' }]), ['07:00–08:35', '07:00–10:00']);
  // Fri Dec 25: a public holiday replaces School and Work.
  assert.deepEqual(await day('2026-12-25', [{ types: ['holiday'], note: 'Christmas' }]), ['07:00–10:00', '07:00–10:00']);
  // Wed Dec 2: Nell's own schedule leaves out Wednesdays, so she has no task.
  assert.deepEqual(await day('2026-12-02'), ['07:00–08:35', null]);
  // Thu Dec 10: a sick day for Nell has no types, so nothing runs for her.
  assert.deepEqual(await day('2026-12-10', [{ memberId: f.nell.id, types: [], note: 'Sick' }]), ['07:00–08:35', null]);
  // Wed Dec 16: a parent ticks Weekend on a school day, and Weekend outranks School for both.
  assert.deepEqual(await day('2026-12-16', [{ types: ['school', 'work', 'weekend'] }]), ['07:00–10:00', '07:00–10:00']);
});

test('a schedule with weekdays beats one without, and the stronger day type wins', async () => {
  const f = await family();
  const res = await f.admin.post('/api/v1/routines', {
    title: 'Piano', memberIds: [f.ezra.id], reward: { amount: 10 },
    schedules: [
      { dayTypes: ['school'], showAt: '15:30', expiresAt: '18:00' },
      { dayTypes: ['school'], weekdays: [3], showAt: '13:00', expiresAt: '14:00' },
      { dayTypes: ['work'], showAt: '19:00', expiresAt: '20:00' },
    ],
  });
  assert.equal(res.statusCode, 201);
  const routine = f.db.prepare('SELECT * FROM routines WHERE id = ?').get(res.json().routine.id);
  assert.equal(hours(scheduleFor(f.db, routine, '2026-12-02', f.ezra.id)), '13:00–14:00');
  // Monday is School and Work: School is the stronger.
  assert.equal(hours(scheduleFor(f.db, routine, '2026-11-30', f.ezra.id)), '15:30–18:00');
  await f.admin.put('/api/v1/days/2026-12-01', { types: ['work'] });
  assert.equal(hours(scheduleFor(f.db, routine, '2026-12-01', f.ezra.id)), '19:00–20:00');
  assert.equal(scheduleFor(f.db, routine, '2026-12-05', f.ezra.id), null);
});

test('today’s tasks take their schedule’s times, and only parents see which one applied', async () => {
  const f = await family();
  await f.admin.post('/api/v1/routines', brushTeeth(f.ezra.id, f.nell.id));
  const plain = (await f.admin.post('/api/v1/routines', { title: 'Make the bed', memberIds: [f.ezra.id], dayTypes: ['school'], showAt: '07:00', expiresAt: '09:00', reward: { amount: 5 } })).json().routine;
  assert.deepEqual(plain.schedules, [{ dayTypes: ['school'], weekdays: null, showAt: '07:00', expiresAt: '09:00', kids: [] }]);

  // Monday 2026-11-23, Toronto is UTC-5.
  const tasks = (await f.admin.get('/api/v1/tasks')).json().tasks;
  const teeth = (id) => tasks.find((t) => t.title === 'Brush teeth' && t.memberId === id);
  assert.equal(teeth(f.ezra.id).expiresAt, '2026-11-23T13:35:00.000Z');
  assert.equal(teeth(f.nell.id).expiresAt, '2026-11-23T13:10:00.000Z');
  assert.deepEqual(teeth(f.nell.id).schedule, {
    card: { dayTypes: ['school'], weekdays: null }, own: true, matched: 'school',
    dayTypes: ['school'], weekdays: [1, 2, 4, 5], showAt: '07:00', expiresAt: '08:10',
  });
  assert.equal(tasks.find((t) => t.title === 'Make the bed').schedule, undefined);

  const kidView = (await f.nell.device.get('/api/v1/tasks')).json().tasks;
  assert.ok(kidView.every((t) => !('schedule' in t)));

  // Saturday: the weekend card's times.
  f.clock.set('2026-11-28T12:00:00Z');
  const saturday = (await f.admin.get('/api/v1/tasks')).json().tasks.filter((t) => t.title === 'Brush teeth');
  assert.deepEqual(saturday.map((t) => t.expiresAt), ['2026-11-28T15:00:00.000Z', '2026-11-28T15:00:00.000Z']);
  assert.equal(saturday[0].schedule.matched, 'weekend');
});

test('saving schedules rebuilds today and records one audit entry', async () => {
  const f = await family();
  const { routine } = (await f.admin.post('/api/v1/routines', { title: 'Brush teeth', memberIds: [f.ezra.id, f.nell.id], dayTypes: ['school', 'weekend'], showAt: '07:00', expiresAt: '09:00', reward: { amount: 5 } })).json();
  assert.equal((await f.admin.get('/api/v1/tasks')).json().tasks.length, 2);

  const res = await f.admin.patch(`/api/v1/routines/${routine.id}`, { schedules: brushTeeth(f.ezra.id, f.nell.id).schedules });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().routine.schedules.length, 2);
  assert.deepEqual(res.json().routine.dayTypes, ['school']);
  assert.equal(res.json().routine.expiresAt, '08:35');
  const nells = (await f.admin.get('/api/v1/tasks')).json().tasks.find((t) => t.memberId === f.nell.id);
  assert.equal(nells.expiresAt, '2026-11-23T13:10:00.000Z');
  const updates = (await f.admin.get('/api/v1/audit')).json().entries.filter((e) => e.action === 'routine.updated');
  assert.equal(updates.length, 1);

  // The old single-schedule fields change only the first schedule and keep its kid.
  const flat = (await f.admin.patch(`/api/v1/routines/${routine.id}`, { expiresAt: '08:40' })).json().routine;
  assert.equal(flat.schedules[0].expiresAt, '08:40');
  assert.equal(flat.schedules[0].kids.length, 1);
  assert.equal(flat.schedules[1].expiresAt, '10:00');

  // Taking Nell off the task drops her own schedule with her.
  const without = (await f.admin.patch(`/api/v1/routines/${routine.id}`, { memberIds: [f.ezra.id] })).json().routine;
  assert.deepEqual(without.schedules[0].kids, []);

  // Back to one schedule.
  const one = (await f.admin.patch(`/api/v1/routines/${routine.id}`, { schedules: [{ dayTypes: ['school'], showAt: '07:00', expiresAt: '08:00' }] })).json().routine;
  assert.equal(one.schedules.length, 1);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM routine_schedules WHERE routine_id = ?').get(routine.id).n, 1);
});

test('optional routines use schedules for the job board window', async () => {
  const f = await family();
  // Monday 07:00 in Toronto.
  const job = (await f.admin.post('/api/v1/routines', {
    title: 'Wash the car', kind: 'optional', claim: 'one', anyKid: true, requiredFirst: false, reward: { amount: 20 },
    schedules: [
      { dayTypes: ['weekend'], showAt: '10:00', expiresAt: '17:00' },
      { dayTypes: ['school'], showAt: '06:00', expiresAt: '20:00', kids: [{ memberId: f.nell.id, dayTypes: ['school'], showAt: '16:00', expiresAt: '18:00' }] },
    ],
  })).json().routine;
  const board = async (c, id) => (await c.get(`/api/v1/jobs?memberId=${id}`)).json().jobs.find((j) => j.id === job.id);
  assert.equal((await board(f.ezra.device, f.ezra.id)).status, 'open');
  assert.equal((await board(f.nell.device, f.nell.id)).status, 'later');
  assert.equal((await f.nell.device.post(`/api/v1/jobs/${job.id}/take`)).statusCode, 409);
  assert.equal((await f.ezra.device.post(`/api/v1/jobs/${job.id}/take`)).statusCode, 201);
});

test('schedules that overlap are refused, unless weekdays split them', async () => {
  const f = await family();
  const post = (schedules, extra = {}) => f.admin.post('/api/v1/routines', { title: 'Read', memberIds: [f.ezra.id, f.nell.id], reward: { amount: 3 }, schedules, ...extra });
  const s = (dayTypes, weekdays, kids) => ({ dayTypes, weekdays, showAt: '18:00', expiresAt: '19:00', ...(kids && { kids }) });

  const same = await post([s(['school', 'work']), s(['school'])]);
  assert.equal(same.statusCode, 400);
  assert.equal(same.json().error, 'School is in two schedules. Move it to one, or pick weekdays to split it.');
  assert.equal((await post([s(['school'], [1, 3]), s(['school'], [3, 5])])).statusCode, 400);
  assert.equal((await post([s(['school'], [1, 3]), s(['school'], [2, 4])])).statusCode, 201);
  assert.equal((await post([s(['school']), s(['school'], [3])])).statusCode, 201);
  // A kid's own days can't land on another card's day type either.
  const kidClash = await post([s(['school'], null, [{ memberId: f.nell.id, dayTypes: ['school', 'weekend'], showAt: '18:00', expiresAt: '19:00' }]), s(['weekend'])]);
  assert.equal(kidClash.statusCode, 400);
  assert.equal(kidClash.json().error, 'Weekend is in two schedules. Move it to one, or pick weekdays to split it.');
  // No cap: one schedule per weekday is fine.
  assert.equal((await post([0, 1, 2, 3, 4, 5, 6].map((d) => s(['school', 'weekend'], [d])))).statusCode, 201);
});

test('schedules are refused for the wrong kid, another family, a once task, or bad input', async () => {
  const f = await family();
  const base = { title: 'Read', memberIds: [f.ezra.id], reward: { amount: 3 } };
  const s = (kids) => [{ dayTypes: ['school'], showAt: '18:00', expiresAt: '19:00', kids }];
  const kid = (memberId) => ({ memberId, dayTypes: ['school'], showAt: '18:30', expiresAt: '19:00' });

  const notOnTask = await f.admin.post('/api/v1/routines', { ...base, schedules: s([kid(f.nell.id)]) });
  assert.equal(notOnTask.statusCode, 400);
  assert.equal(notOnTask.json().error, 'A kid’s own schedule needs that kid on the task.');
  assert.equal((await f.admin.post('/api/v1/routines', { ...base, anyKid: true, schedules: s([kid(f.adminId)]) })).statusCode, 400);

  f.db.prepare("INSERT INTO households (id, name, timezone, created_at) VALUES ('h2', 'The Others', 'UTC', '2026-01-01')").run();
  f.db.prepare("INSERT INTO members (id, household_id, name, role, color, pin_hash, created_at) VALUES ('m2', 'h2', 'Pip', 'kid', '#000000', 'x', '2026-01-01')").run();
  assert.equal((await f.admin.post('/api/v1/routines', { ...base, schedules: s([kid('m2')]) })).statusCode, 404);
  assert.equal((await f.admin.post('/api/v1/routines', { ...base, anyKid: true, schedules: s([kid('m2')]) })).statusCode, 404);

  const once = await f.admin.post('/api/v1/routines', { ...base, date: '2026-11-25', showAt: '18:00', expiresAt: '19:00', schedules: s([]) });
  assert.equal(once.statusCode, 400);
  assert.equal(once.json().error, 'A once task has one date and time. Schedules are for repeating tasks.');
  const onceTask = (await f.admin.post('/api/v1/routines', { ...base, date: '2026-11-25', showAt: '18:00', expiresAt: '19:00' })).json().routine;
  assert.deepEqual(onceTask.schedules, []);
  assert.equal((await f.admin.patch(`/api/v1/routines/${onceTask.id}`, { schedules: s([]) })).statusCode, 400);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM routine_schedules WHERE routine_id = ?').get(onceTask.id).n, 0);

  assert.equal((await f.admin.post('/api/v1/routines', { ...base, schedules: [{ dayTypes: [], showAt: '18:00', expiresAt: '19:00' }] })).statusCode, 400);
  assert.equal((await f.admin.post('/api/v1/routines', { ...base, schedules: [{ dayTypes: ['school'], showAt: '19:00', expiresAt: '18:00' }] })).statusCode, 400);
  assert.equal((await f.admin.post('/api/v1/routines', { ...base, schedules: [] })).statusCode, 400);
  assert.equal((await f.admin.post('/api/v1/routines', { ...base, memberIds: [f.ezra.id, f.nell.id], schedules: s([kid(f.nell.id), kid(f.nell.id)]) })).statusCode, 400);
  assert.equal((await f.admin.post('/api/v1/routines', { ...base, dayTypes: ['school'] })).statusCode, 400);
  // Kids can't set schedules.
  assert.equal((await f.ezra.device.post('/api/v1/routines', { ...base, schedules: s([]) })).statusCode, 403);
});

test('the migration gives each repeating routine its schedule and leaves once tasks alone', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const dir = new URL('../src/db/migrations/', import.meta.url);
  const later = fs.readdirSync(dir).filter((f) => f >= '025');
  // Run every migration before this one, add routines as an older build would, then run the rest.
  const hidden = later.map((name) => [name, fs.readFileSync(new URL(name, dir))]);
  db.exec('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const [name] of hidden) db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(name, 'x');
  migrate(db);
  db.prepare("INSERT INTO households (id, name, timezone, created_at) VALUES ('h', 'The Testers', 'UTC', 'x')").run();
  const add = db.prepare(`INSERT INTO routines (id, household_id, title, day_types, weekdays, show_at, due_at, expires_at, reward_kind, reward_amount, once_date, created_at)
    VALUES (?, 'h', 'T', ?, ?, '07:00', '08:00', '08:00', 'points', 1, ?, 'x')`);
  add.run('r1', '["school","weekend"]', '[1,3]', null);
  add.run('r2', '[]', null, '2026-12-01');
  for (const [name] of hidden) db.prepare('DELETE FROM schema_migrations WHERE name = ?').run(name);
  migrate(db);

  const rows = db.prepare('SELECT * FROM routine_schedules').all();
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0], id: undefined }, {
    id: undefined, routine_id: 'r1', parent_id: null, member_id: null, day_types: '["school","weekend"]', weekdays: '[1,3]', show_at: '07:00', expires_at: '08:00', position: 0,
  });
});
