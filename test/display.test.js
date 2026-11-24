import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addMemberWithDevice, client, fakeClock, joinDevice, setUpFamily, testApp } from './helpers.js';

const kid = { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468', birthday: '2018-11-28' };

/** A family with a kid, and a wall display the admin approved with its code. Monday 2026-11-23, 09:00 in Toronto. */
async function family() {
  const clock = fakeClock('2026-11-23T14:00:00Z');
  const { app, db } = testApp({ now: clock.now });
  const { admin, adminId } = await setUpFamily(app);
  const robin = await addMemberWithDevice(app, admin, kid);
  const { device: wall, deviceId } = await joinDevice(app, admin, 'Hall display', { display: true });
  return { app, db, clock, admin, adminId, robin, wall, wallId: deviceId };
}

test('a wall display joins with a code, stays approved, and reads the family’s day with no PIN', async () => {
  const { app, admin, wall } = await family();
  const session = (await wall.get('/api/v1/session')).json();
  assert.equal(session.device.display, true);
  assert.equal(session.device.shared, false);
  assert.equal(session.member, null);
  assert.equal(session.screen, null);

  const res = await wall.get('/api/v1/display');
  assert.equal(res.statusCode, 200, res.body);
  const day = res.json();
  assert.equal(day.today, '2026-11-23');
  assert.deepEqual(day.household, { name: 'The Taibos', timezone: 'America/Toronto', nightStart: '20:30', nightEnd: '06:30' });
  assert.deepEqual(day.dayTypes, ['school', 'work']);
  assert.deepEqual(day.members.map((m) => m.name), ['Nahuel', 'Robin']);
  assert.ok(day.members.every((m) => !('pin_hash' in m)));

  // The cookie outlives a reboot: a second browser with the same cookie is the same display.
  const after = client(app);
  Object.assign(after.jar, wall.jar);
  assert.equal((await after.get('/api/v1/display')).statusCode, 200);

  const logged = (await admin.get('/api/v1/audit')).json().entries.find((e) => e.action === 'device.paired');
  assert.deepEqual([logged.target.name, logged.detail.for], ['Hall display', 'a wall display']);
  const listed = (await admin.get('/api/v1/devices')).json().devices.find((d) => d.name === 'Hall display');
  assert.equal(listed.display, true);
});

test('the device cookie a display gets when it asks to join lasts two years', async () => {
  const { app } = testApp();
  await setUpFamily(app);
  const res = await client(app).post('/api/v1/devices/join', { deviceName: 'Wall display' });
  assert.equal(res.statusCode, 202);
  assert.match(res.headers['set-cookie'], /ff_device=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=63072000/);
});

test('the summary has today’s events, the next days, kids’ progress, shopping and countdowns', async () => {
  const { admin, robin, wall, clock } = await family();
  await admin.post('/api/v1/events', { title: 'Dentist', allDay: false, startDate: '2026-11-23', startTime: '12:30', endDate: '2026-11-23', endTime: '13:00', memberIds: [robin.id], location: 'Oak Street Dental' });
  await admin.post('/api/v1/events', { title: 'Piano', allDay: false, startDate: '2026-11-24', startTime: '17:00', endDate: '2026-11-24', endTime: '18:00', memberIds: [] });
  await admin.post('/api/v1/events', { title: 'Far away', allDay: false, startDate: '2026-12-20', startTime: '17:00', endDate: '2026-12-20', endTime: '18:00', memberIds: [] });
  const task = (title, showAt) => ({ memberId: robin.id, date: '2026-11-23', title, showAt, dueAt: '22:00', expiresAt: '23:00', reward: { amount: 5 } });
  const first = (await admin.post('/api/v1/tasks', task('Brush teeth', '07:00'))).json().task;
  await admin.post('/api/v1/tasks', task('Get dressed', '07:30'));
  await admin.post('/api/v1/tasks', task('Practise piano', '18:00'));
  await robin.device.post(`/api/v1/tasks/${first.id}/complete`);
  const { lists } = (await admin.get('/api/v1/lists')).json();
  const shopping = lists.find((l) => l.kind === 'shopping');
  for (const text of ['milk', 'eggs', 'bananas', 'bread']) await admin.post(`/api/v1/lists/${shopping.id}/items`, { text });

  const day = (await wall.get('/api/v1/display')).json();
  assert.deepEqual(day.events.map((e) => [e.startDate, e.title]), [['2026-11-23', 'Dentist'], ['2026-11-24', 'Piano']]);
  const dentist = day.events[0];
  assert.deepEqual([dentist.location, dentist.memberIds, dentist.allDay], ['Oak Street Dental', [robin.id], false]);
  assert.ok(!('notes' in dentist));

  assert.deepEqual(day.kids, [{ memberId: robin.id, done: 1, missed: 0, total: 3, next: 'Get dressed', points: 5 }]);
  assert.deepEqual(day.shopping, { count: 4, first: ['milk', 'eggs', 'bananas'] });
  assert.deepEqual(day.countdowns, [{ title: 'Robin’s birthday', kind: 'birthday', daysAway: 5 }]);
  assert.equal(day.weather, null);

  // The next day turns over in the family's zone, not the server's.
  clock.set('2026-11-24T05:30:00Z');
  assert.equal((await wall.get('/api/v1/display')).json().today, '2026-11-24');
});

test('another family’s events, people and shopping never show', async () => {
  const { db, admin, wall } = await family();
  await admin.get('/api/v1/lists');
  db.exec(`INSERT INTO households (id, name, timezone, created_at) VALUES ('h2', 'Others', 'America/Toronto', '2026-01-01');
    INSERT INTO members (id, household_id, name, role, color, pin_hash, created_at) VALUES ('m2', 'h2', 'Stranger', 'kid', '#000000', 'x', '2026-01-01');
    INSERT INTO events (id, household_id, title, start_date, start_time, end_date, end_time, created_at, created_by)
      VALUES ('e2', 'h2', 'Their party', '2026-11-23', '12:00', '2026-11-23', '13:00', '2026-01-01', 'm2');
    INSERT INTO lists (id, household_id, name, kind, position, created_at) VALUES ('l2', 'h2', 'Shopping', 'shopping', 0, '2026-01-01');
    INSERT INTO list_items (id, list_id, household_id, name, created_at) VALUES ('i2', 'l2', 'h2', 'caviar', '2026-01-01');`);
  const day = (await wall.get('/api/v1/display')).json();
  assert.ok(!day.members.some((m) => m.name === 'Stranger'));
  assert.ok(!day.events.some((e) => e.title === 'Their party'));
  assert.ok(!day.kids.some((k) => k.memberId === 'm2'));
  assert.deepEqual(day.shopping, { count: 0, first: [] });
});

test('a display only reads its summary: no PIN, no lists, no tasks, no people', async () => {
  const { admin, adminId, robin, wall, wallId } = await family();
  for (const url of ['/api/v1/tasks', '/api/v1/members', '/api/v1/lists', '/api/v1/weather', '/api/v1/events?from=2026-11-23&to=2026-11-24', '/api/v1/upcoming', `/api/v1/rewards/members/${robin.id}`, '/api/v1/devices']) {
    assert.equal((await wall.get(url)).statusCode, 403, url);
  }
  const { lists } = (await admin.get('/api/v1/lists')).json();
  assert.equal((await wall.post(`/api/v1/lists/${lists[0].id}/items`, { text: 'candy' })).statusCode, 403);
  // Nobody signs in on it, asks for a person on it, or turns it into the family screen.
  assert.equal((await wall.post('/api/v1/session', { memberId: robin.id, pin: kid.pin })).statusCode, 403);
  assert.equal((await wall.post('/api/v1/devices/request', { memberId: robin.id })).statusCode, 409);
  assert.equal((await wall.post('/api/v1/devices/request-shared', { deviceName: 'Hall' })).statusCode, 409);
  assert.equal((await wall.post('/api/v1/screen/jobs/x', { memberId: robin.id, pin: kid.pin })).statusCode, 403);
  // An admin can't put a person on it either.
  const allow = await admin.post(`/api/v1/devices/${wallId}/members/${adminId}`, { decision: 'approve' });
  assert.equal(allow.statusCode, 409);
  assert.equal(allow.json().error, 'That’s a wall display. Nobody signs in there.');
});

test('only a display reads the display summary', async () => {
  const { app, admin, robin } = await family();
  const { device: kitchen } = await joinDevice(app, admin, 'Kitchen', { shared: true });
  assert.equal((await admin.get('/api/v1/display')).statusCode, 403);
  assert.equal((await robin.device.get('/api/v1/display')).statusCode, 403);
  assert.equal((await kitchen.get('/api/v1/display')).statusCode, 403);
  assert.equal((await client(app).get('/api/v1/display')).statusCode, 401);
});

test('pairing asks for exactly one of people, the family screen or a display', async () => {
  const { app, admin, robin } = await family();
  const wants = async (body) => {
    const { join } = (await client(app).post('/api/v1/devices/join', { deviceName: 'Wall display' })).json();
    return admin.post('/api/v1/devices/pair', { code: join.code, ...body });
  };
  assert.equal((await wants({ display: true, shared: true })).statusCode, 400);
  assert.equal((await wants({ display: true, memberIds: [robin.id] })).statusCode, 400);
  assert.equal((await wants({ display: false })).statusCode, 400);
  assert.equal((await wants({ display: 'yes' })).statusCode, 400);
  // A kid can't approve a display.
  const { join } = (await client(app).post('/api/v1/devices/join', { deviceName: 'Wall display' })).json();
  assert.equal((await robin.device.post('/api/v1/devices/pair', { code: join.code, display: true })).statusCode, 403);
});

test('a revoked display is unknown again and has to show a new code', async () => {
  const { admin, wall, wallId } = await family();
  assert.equal((await admin.delete(`/api/v1/devices/${wallId}`)).statusCode, 204);
  assert.equal((await wall.get('/api/v1/display')).statusCode, 401);
  const session = (await wall.get('/api/v1/session')).json();
  assert.equal(session.device, null);
  assert.deepEqual(session.members, []);
});

test('the display page is served at /display', async () => {
  const { app } = testApp();
  const res = await app.inject({ method: 'GET', url: '/display' });
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /<script type="module" src="\/display.js">/);
});
