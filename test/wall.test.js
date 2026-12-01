import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { addMemberWithDevice, client, fakeClock, joinDevice, setUpFamily, testApp } from './helpers.js';

const robin = { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468' };
const sky = { name: 'Sky', role: 'kid', color: '#f2a65a', pin: '1357' };
const dana = { name: 'Dana', role: 'parent', color: '#6ca8ff', pin: '9753' };

/** A family with two kids and a parent, and a touch screen in the hall. Monday 2026-11-23, 09:00 in Toronto. */
async function family() {
  const clock = fakeClock('2026-11-23T14:00:00Z');
  const { app, db } = testApp({ now: clock.now });
  const { admin } = await setUpFamily(app);
  const r = await addMemberWithDevice(app, admin, robin);
  const s = await addMemberWithDevice(app, admin, sky);
  const d = await addMemberWithDevice(app, admin, dana);
  const { device: wall, deviceId: wallId } = await joinDevice(app, admin, 'Hall wall', { display: true });
  return { app, db, clock, admin, robin: r, sky: s, dana: d, wall, wallId };
}

const signIn = (wall, member, pin) => wall.post('/api/v1/session', { memberId: member.id, pin });

test('a kid signs in on a touch screen with their PIN, for a session that ends on Done', async () => {
  const { robin: r, wall } = await family();
  const res = await signIn(wall, r, robin.pin);
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual([res.json().member.name, res.json().idleSeconds], ['Robin', 15]);

  const session = (await wall.get('/api/v1/session')).json();
  assert.equal(session.member.name, 'Robin');
  assert.equal(session.device.readOnly, false);
  assert.equal(session.wall.idleSeconds, 15);
  // Signed in, the screen is Robin: their own tasks.
  assert.equal((await wall.get('/api/v1/tasks')).statusCode, 200);

  assert.equal((await wall.delete('/api/v1/session')).statusCode, 204);
  const after = (await wall.get('/api/v1/session')).json();
  assert.equal(after.member, null);
  assert.equal((await wall.get('/api/v1/display')).statusCode, 200);
  assert.equal((await wall.get('/api/v1/tasks')).statusCode, 403);
});

test('a session on a touch screen ends by itself when nobody touches it, and a touch keeps it', async () => {
  const { clock, robin: r, wall } = await family();
  await signIn(wall, r, robin.pin);
  // The screen counts 15 s itself; the server gives it 15 s more for touches it sends late.
  clock.ms += 25_000;
  assert.equal((await wall.post('/api/v1/session/touch')).statusCode, 204);
  clock.ms += 25_000;
  assert.equal((await wall.get('/api/v1/session')).json().member.name, 'Robin');
  // Reading doesn't keep it open: only a touch or a change does.
  clock.ms += 10_000;
  assert.equal((await wall.get('/api/v1/session')).json().member, null);
  assert.equal((await wall.post('/api/v1/session/touch')).statusCode, 403);
});

test('a kid signed in on a shared screen can’t reach admin routes', async () => {
  const { robin: r, wall, wallId } = await family();
  await signIn(wall, r, robin.pin);
  assert.equal((await wall.put('/api/v1/household/screens', { offStart: '22:00', offEnd: '06:00', idleSeconds: 10 })).statusCode, 403);
  assert.equal((await wall.patch(`/api/v1/devices/${wallId}`, { readOnly: true })).statusCode, 403);
  assert.equal((await wall.get('/api/v1/devices')).statusCode, 403);
});

test('a second kid signing in on the screen signs the first one out', async () => {
  const { app, robin: r, sky: s, wall } = await family();
  await signIn(wall, r, robin.pin);
  const stale = client(app);
  Object.assign(stale.jar, wall.jar);
  await signIn(wall, s, sky.pin);
  assert.equal((await wall.get('/api/v1/session')).json().member.name, 'Sky');
  assert.equal((await stale.get('/api/v1/session')).json().member, null);
});

test('parents don’t sign in on a shared screen, and nobody from another family does', async () => {
  const { db, dana: d, wall } = await family();
  const res = await signIn(wall, d, dana.pin);
  assert.equal(res.statusCode, 403);
  assert.equal(res.json().error, 'Only kids sign in on a shared screen. Parents use their phones.');
  db.exec(`INSERT INTO households (id, name, timezone, created_at) VALUES ('h2', 'Others', 'America/Toronto', '2026-01-01');
    INSERT INTO members (id, household_id, name, role, color, pin_hash, created_at) VALUES ('m2', 'h2', 'Stranger', 'kid', '#000000', 'x', '2026-01-01');`);
  assert.equal((await wall.post('/api/v1/session', { memberId: 'm2', pin: '1234' })).statusCode, 403);
});

test('a phone approved for a person can’t read a shared screen’s calendar or summary', async () => {
  const { robin: r, admin } = await family();
  for (const who of [r.device, admin]) {
    assert.equal((await who.get('/api/v1/display/events?from=2026-11-23&to=2026-11-29')).statusCode, 403);
    assert.equal((await who.get('/api/v1/display')).statusCode, 403);
  }
});

test('an unknown device can’t sign anyone in or read a shared screen’s data', async () => {
  const { app, robin: r } = await family();
  const stranger = client(app);
  assert.equal((await signIn(stranger, r, robin.pin)).statusCode, 401);
  assert.equal((await stranger.get('/api/v1/display')).statusCode, 401);
  assert.equal((await stranger.get('/api/v1/display/events?from=2026-11-23&to=2026-11-29')).statusCode, 401);
});

test('five wrong PINs on a shared screen lock that kid for 30 s, and only that kid', async () => {
  const { clock, robin: r, sky: s, wall } = await family();
  for (let left = 4; left >= 1; left -= 1) {
    const res = await signIn(wall, r, '0000');
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().attemptsLeft, left);
  }
  const locked = await signIn(wall, r, '0000');
  assert.equal(locked.statusCode, 429);
  assert.equal(locked.json().retryAfter, 30);
  // The right PIN doesn't help while the lock runs, and the server says how long is left.
  clock.ms += 10_000;
  const still = await signIn(wall, r, robin.pin);
  assert.equal(still.statusCode, 429);
  assert.equal(still.json().retryAfter, 20);
  // Another kid isn't locked.
  assert.equal((await signIn(wall, s, sky.pin)).statusCode, 200);
  clock.ms += 20_000;
  assert.equal((await signIn(wall, r, robin.pin)).statusCode, 200);
});

test('a read-only screen checks no PIN, and turning it read-only signs the kid out', async () => {
  const { admin, db, robin: r, wall, wallId } = await family();
  await signIn(wall, r, robin.pin);
  const res = await admin.patch(`/api/v1/devices/${wallId}`, { readOnly: true });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().readOnly, true);
  assert.equal((await wall.get('/api/v1/session')).json().member, null);
  assert.equal((await wall.get('/api/v1/tasks')).statusCode, 403);

  // Even the right PIN is refused, and wrong ones count for nothing.
  const refused = await signIn(wall, r, robin.pin);
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.json().error, 'This screen is read-only. Nobody signs in there.');
  for (let i = 0; i < 6; i += 1) assert.equal((await signIn(wall, r, '0000')).statusCode, 403);
  assert.equal(db.prepare('SELECT failed_pin_attempts AS n FROM members WHERE id = ?').get(r.id).n, 0);
  assert.equal((await wall.get('/api/v1/session')).json().device.readOnly, true);

  const logged = (await admin.get('/api/v1/audit')).json().entries.find((e) => e.action === 'device.read_only');
  assert.deepEqual([logged.target.name, logged.detail.readOnly], ['Hall wall', true]);
  // Back to touch: kids sign in again.
  await admin.patch(`/api/v1/devices/${wallId}`, { readOnly: false });
  assert.equal((await signIn(wall, r, robin.pin)).statusCode, 200);
});

test('only an admin sets the read-only flag, only on a shared screen of their own family', async () => {
  const { admin, db, robin: r, dana: d, wallId } = await family();
  assert.equal((await d.device.patch(`/api/v1/devices/${wallId}`, { readOnly: true })).statusCode, 403);
  assert.equal((await r.device.patch(`/api/v1/devices/${wallId}`, { readOnly: true })).statusCode, 403);
  assert.equal((await admin.patch(`/api/v1/devices/${wallId}`, { readOnly: 'yes' })).statusCode, 400);
  const tablet = db.prepare("SELECT id FROM devices WHERE name = 'Robin device'").get().id;
  const res = await admin.patch(`/api/v1/devices/${tablet}`, { readOnly: true });
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().error, 'Only a shared screen can be read-only.');
  db.exec(`INSERT INTO households (id, name, timezone, created_at) VALUES ('h2', 'Others', 'America/Toronto', '2026-01-01');
    INSERT INTO devices (id, household_id, name, token_hash, created_at, last_seen_at, display) VALUES ('d2', 'h2', 'Their wall', 'x', '2026-01-01', '2026-01-01', 1);`);
  assert.equal((await admin.patch('/api/v1/devices/d2', { readOnly: true })).statusCode, 404);
  assert.equal(db.prepare("SELECT read_only FROM devices WHERE id = 'd2'").get().read_only, 0);
});

test('an admin sets screens off and the touch timeout in Home and schedule', async () => {
  const { admin, dana: d, wall } = await family();
  const ok = await admin.put('/api/v1/household/screens', { offStart: '23:00', offEnd: '05:30', idleSeconds: 30 });
  assert.equal(ok.statusCode, 200, ok.body);
  const { wall: settings } = (await wall.get('/api/v1/session')).json();
  assert.deepEqual([settings.offStart, settings.offEnd, settings.idleSeconds], ['23:00', '05:30', 30]);
  assert.deepEqual(((await wall.get('/api/v1/display')).json().household.idleSeconds), 30);
  const mine = (await admin.get('/api/v1/session')).json();
  assert.deepEqual([mine.offStart, mine.offEnd, mine.wallIdleSeconds], ['23:00', '05:30', 30]);
  const logged = (await admin.get('/api/v1/audit')).json().entries.find((e) => e.action === 'household.screens');
  assert.deepEqual(logged.detail, { offStart: '23:00', offEnd: '05:30', idleSeconds: 30 });

  // Only 10, 15, 30 or 60 s, and real times.
  for (const body of [
    { offStart: '23:00', offEnd: '05:30', idleSeconds: 20 },
    { offStart: '23:00', offEnd: '05:30', idleSeconds: '15' },
    { offStart: '25:00', offEnd: '05:30', idleSeconds: 15 },
    { offStart: '23:00', offEnd: '5:30', idleSeconds: 15 },
    { offStart: '23:00', idleSeconds: 15 },
  ]) assert.equal((await admin.put('/api/v1/household/screens', body)).statusCode, 400, JSON.stringify(body));
  // A parent who isn't an admin can't change them.
  assert.equal((await d.device.put('/api/v1/household/screens', { offStart: '22:00', offEnd: '06:00', idleSeconds: 10 })).statusCode, 403);
  assert.equal((await wall.get('/api/v1/session')).json().wall.idleSeconds, 30);
});

test('the touch timeout sets how long a new session lasts', async () => {
  const { admin, clock, robin: r, wall } = await family();
  await admin.put('/api/v1/household/screens', { offStart: '00:00', offEnd: '06:00', idleSeconds: 60 });
  assert.equal((await signIn(wall, r, robin.pin)).json().idleSeconds, 60);
  clock.ms += 70_000;
  assert.equal((await wall.get('/api/v1/session')).json().member.name, 'Robin');
  clock.ms += 10_000;
  assert.equal((await wall.get('/api/v1/session')).json().member, null);
});

test('the job board says why a kid can’t take a job yet', async () => {
  const { admin, robin: r, sky: s, wall } = await family();
  await admin.post('/api/v1/tasks', { memberId: s.id, date: '2026-11-23', title: 'Homework', showAt: '07:00', expiresAt: '23:00', reward: { amount: 5 } });
  await admin.post('/api/v1/routines', {
    title: 'Fold the laundry', icon: '🧺', kind: 'optional', claim: 'one', anyKid: true, dayTypes: ['school'],
    showAt: '07:00', expiresAt: '18:00', reward: { amount: 8 }, requiredFirst: true,
  });
  const [job] = (await wall.get('/api/v1/display')).json().jobs;
  assert.deepEqual([job.title, job.icon, job.takerIds], ['Fold the laundry', '🧺', [r.id]]);
  assert.deepEqual(job.kids, [{ memberId: r.id, reason: null }, { memberId: s.id, reason: 'Finish your tasks first · 1 left' }]);
  assert.ok(job.id);
});

test('the calendar on a shared screen reads a range of events, notes included, from its own family only', async () => {
  const { admin, db, robin: r, wall } = await family();
  await admin.post('/api/v1/events', { title: 'Field trip', allDay: true, startDate: '2026-11-25', endDate: '2026-11-25', memberIds: [r.id], notes: 'Packed lunch' });
  await admin.post('/api/v1/events', { title: 'Too far', allDay: true, startDate: '2027-02-01', endDate: '2027-02-01', memberIds: [] });
  db.exec(`INSERT INTO households (id, name, timezone, created_at) VALUES ('h2', 'Others', 'America/Toronto', '2026-01-01');
    INSERT INTO members (id, household_id, name, role, color, pin_hash, created_at) VALUES ('m2', 'h2', 'Stranger', 'kid', '#000000', 'x', '2026-01-01');
    INSERT INTO events (id, household_id, title, start_date, start_time, end_date, end_time, created_at, created_by)
      VALUES ('e2', 'h2', 'Their party', '2026-11-25', '12:00', '2026-11-25', '13:00', '2026-01-01', 'm2');`);
  const res = await wall.get('/api/v1/display/events?from=2026-11-23&to=2026-11-29');
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json().events.map((e) => [e.startDate, e.title, e.notes, e.memberIds]), [['2026-11-25', 'Field trip', 'Packed lunch', [r.id]]]);
  for (const q of ['from=2026-11-29&to=2026-11-23', 'from=2026-11-23&to=2027-02-01', 'from=nope&to=2026-11-29', 'from=2026-11-23']) {
    assert.equal((await wall.get(`/api/v1/display/events?${q}`)).statusCode, 400, q);
  }
});

test('the upgrade turns the family screen into a touch screen, and old wall displays read-only', () => {
  const dir = new URL('../src/db/migrations/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const db = new DatabaseSync(':memory:');
  const run = (f) => db.exec(readFileSync(new URL(f, dir), 'utf8'));
  files.filter((f) => f < '028').forEach(run);
  db.exec(`INSERT INTO households (id, name, timezone, created_at) VALUES ('h', 'Us', 'UTC', '2026-01-01');
    INSERT INTO members (id, household_id, name, role, color, pin_hash, created_at) VALUES ('k', 'h', 'Kid', 'kid', '#000000', 'x', '2026-01-01');
    INSERT INTO devices (id, household_id, name, token_hash, created_at, last_seen_at, shared_status, display) VALUES
      ('kitchen', 'h', 'Kitchen', 'a', '2026-01-01', '2026-01-01', 'approved', 0),
      ('asking', 'h', 'Tablet', 'b', '2026-01-01', '2026-01-01', 'pending', 0),
      ('hall', 'h', 'Hall', 'c', '2026-01-01', '2026-01-01', NULL, 1);
    INSERT INTO sessions (id, token_hash, device_id, member_id, created_at, expires_at, idle_seconds) VALUES ('s', 't', 'kitchen', 'k', '2026-01-01', '2099-01-01', 20);`);
  files.filter((f) => f >= '028').forEach(run);
  const rows = Object.fromEntries(db.prepare('SELECT id, display, read_only, shared_status FROM devices').all().map((d) => [d.id, [d.display, d.read_only, d.shared_status]]));
  assert.deepEqual(rows, { kitchen: [1, 0, 'approved'], asking: [0, 0, null], hall: [1, 1, null] });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
  assert.deepEqual({ ...db.prepare('SELECT wall_idle_seconds, screens_off_start, screens_off_end FROM households').get() },
    { wall_idle_seconds: 15, screens_off_start: '00:00', screens_off_end: '06:00' });
});
