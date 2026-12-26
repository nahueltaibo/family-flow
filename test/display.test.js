import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tick } from '../src/scheduler.js';
import { addMemberWithDevice, client, fakeClock, joinDevice, setUpFamily, testApp } from './helpers.js';

const kid = { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468', birthday: '2018-11-28' };

/** A family with a kid, and a read-only shared screen the admin approved with its code. Monday 2026-11-23, 09:00 in Toronto. */
async function family() {
  const clock = fakeClock('2026-11-23T14:00:00Z');
  const { app, db } = testApp({ now: clock.now });
  const { admin, adminId } = await setUpFamily(app);
  const robin = await addMemberWithDevice(app, admin, kid);
  const { device: wall, deviceId } = await joinDevice(app, admin, 'Hall display', { display: true, readOnly: true });
  return { app, db, clock, admin, adminId, robin, wall, wallId: deviceId };
}

test('a shared screen joins with a code, stays approved, and reads the family’s day with no PIN', async () => {
  const { app, admin, wall } = await family();
  const session = (await wall.get('/api/v1/session')).json();
  assert.equal(session.device.display, true);
  assert.equal(session.device.readOnly, true);
  assert.equal(session.member, null);
  assert.deepEqual(session.wall, { nightStart: '20:30', nightEnd: '06:30', offStart: '00:00', offEnd: '06:00', idleSeconds: 15, timezone: 'America/Toronto' });

  const res = await wall.get('/api/v1/display');
  assert.equal(res.statusCode, 200, res.body);
  const day = res.json();
  assert.equal(day.today, '2026-11-23');
  assert.deepEqual(day.household, {
    name: 'The Taibos', timezone: 'America/Toronto', nightStart: '20:30', nightEnd: '06:30', offStart: '00:00', offEnd: '06:00', idleSeconds: 15,
  });
  assert.deepEqual(day.dayTypes, ['school', 'work']);
  assert.deepEqual(day.members.map((m) => m.name), ['Nahuel', 'Robin']);
  assert.ok(day.members.every((m) => !('pin_hash' in m)));

  // The cookie outlives a reboot: a second browser with the same cookie is the same display.
  const after = client(app);
  Object.assign(after.jar, wall.jar);
  assert.equal((await after.get('/api/v1/display')).statusCode, 200);

  const logged = (await admin.get('/api/v1/audit')).json().entries.find((e) => e.action === 'device.paired');
  assert.deepEqual([logged.target.name, logged.detail.for], ['Hall display', 'a read-only shared screen']);
  const listed = (await admin.get('/api/v1/devices')).json().devices.find((d) => d.name === 'Hall display');
  assert.deepEqual([listed.display, listed.readOnly], [true, true]);
});

test('the device cookie a display gets when it asks to join lasts two years', async () => {
  const { app } = testApp();
  await setUpFamily(app);
  const res = await client(app).post('/api/v1/devices/join', { deviceName: 'Wall display' });
  assert.equal(res.statusCode, 202);
  assert.match(res.headers['set-cookie'], /ff_device=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=63072000/);
});

test('the wall says an event is online, and never gets its link', async () => {
  const { admin, wall } = await family();
  const add = (title, more) => admin.post('/api/v1/events', { title, allDay: true, startDate: '2026-11-23', endDate: '2026-11-23', ...more });
  await add('A call', { link: 'https://meet.example.com/secret' });
  await add('B call', { location: 'Zoom', link: 'https://zoom.example.com/secret' });
  await add('C swim', { location: 'Pool' });
  await add('D call', { location: 'https://meet.example.com/secret' });
  await add('E call', { location: 'Zoom: https://zoom.example.com/secret' });
  const res = await wall.get('/api/v1/display');
  assert.deepEqual(res.json().events.map((e) => [e.title, e.location, e.online]), [['A call', 'Online', true], ['B call', 'Zoom', true], ['C swim', 'Pool', false], ['D call', 'Online', true], ['E call', 'Zoom', true]]);
  assert.doesNotMatch(res.body, /secret/);
});

test('the summary has today’s events, the next days, kids’ progress and stars, and countdowns', async () => {
  const { admin, robin, wall, clock } = await family();
  await admin.post('/api/v1/events', { title: 'Dentist', allDay: false, startDate: '2026-11-23', startTime: '12:30', endDate: '2026-11-23', endTime: '13:00', memberIds: [robin.id], location: 'Oak Street Dental' });
  await admin.post('/api/v1/events', { title: 'Piano', allDay: false, startDate: '2026-11-24', startTime: '17:00', endDate: '2026-11-24', endTime: '18:00', memberIds: [] });
  await admin.post('/api/v1/events', { title: 'Far away', allDay: false, startDate: '2026-12-20', startTime: '17:00', endDate: '2026-12-20', endTime: '18:00', memberIds: [] });
  const task = (title, showAt) => ({ memberId: robin.id, date: '2026-11-23', title, showAt, dueAt: '22:00', expiresAt: '23:00', reward: { amount: 5 } });
  const first = (await admin.post('/api/v1/tasks', task('Brush teeth', '07:00'))).json().task;
  await admin.post('/api/v1/tasks', task('Get dressed', '07:30'));
  await admin.post('/api/v1/tasks', task('Practise piano', '18:00'));
  await robin.device.post(`/api/v1/tasks/${first.id}/complete`);

  const day = (await wall.get('/api/v1/display')).json();
  assert.deepEqual(day.events.map((e) => [e.startDate, e.title]), [['2026-11-23', 'Dentist'], ['2026-11-24', 'Piano']]);
  const dentist = day.events[0];
  assert.deepEqual([dentist.location, dentist.memberIds, dentist.allDay], ['Oak Street Dental', [robin.id], false]);
  assert.equal(dentist.notes, null);

  const { tasks, ...counts } = day.kids[0];
  assert.deepEqual(counts, { memberId: robin.id, done: 1, missed: 0, upcoming: 1, total: 3, next: 'Get dressed', points: 5, streak: 0 });
  // Each task for the kid's lane, with only what a wall shows.
  assert.deepEqual(tasks.map((t) => [t.title, t.state, t.waiting]), [['Brush teeth', 'done', false], ['Get dressed', 'open', false], ['Practise piano', 'upcoming', false]]);
  assert.deepEqual(Object.keys(tasks[0]).sort(), ['expiresAt', 'icon', 'id', 'kind', 'showAt', 'state', 'title', 'waiting']);
  assert.ok(!('shopping' in day));
  assert.deepEqual(day.countdowns, [{ title: 'Robin’s birthday', kind: 'birthday', daysAway: 5 }]);
  assert.equal(day.weather, null);

  // The next day turns over in the family's zone, not the server's.
  clock.set('2026-11-24T05:30:00Z');
  assert.equal((await wall.get('/api/v1/display')).json().today, '2026-11-24');
});

test('a kid’s row carries their streak of paid all-done days', async () => {
  const { app, admin, robin, wall, clock } = await family();
  const { task } = (await admin.post('/api/v1/tasks', { memberId: robin.id, date: '2026-11-23', title: 'Feed the fish', showAt: '07:00', expiresAt: '23:00', reward: { amount: 5 } })).json();
  await robin.device.post(`/api/v1/tasks/${task.id}/complete`);
  assert.equal((await wall.get('/api/v1/display')).json().kids[0].streak, 0);
  clock.set('2026-11-24T05:01:00Z'); // Tuesday 00:01
  tick(app, clock.now() - 30_000);
  assert.equal((await wall.get('/api/v1/display')).json().kids[0].streak, 1);
});

test('a kid’s lane lists a taken job and a task waiting for a parent, and the counts leave the job out', async () => {
  const { admin, robin, wall } = await family();
  const task = (title, extra = {}) => ({ memberId: robin.id, date: '2026-11-23', title, showAt: '07:00', expiresAt: '23:00', reward: { amount: 5 }, ...extra });
  const check = (await admin.post('/api/v1/tasks', task('Tidy the room', { needsApproval: true }))).json().task;
  await admin.post('/api/v1/tasks', task('Feed the fish'));
  await robin.device.post(`/api/v1/tasks/${check.id}/complete`);
  const { routine } = (await admin.post('/api/v1/routines', {
    title: 'Wash the car', icon: '🚗', kind: 'optional', claim: 'one', anyKid: true, dayTypes: ['school'],
    showAt: '07:00', expiresAt: '20:00', reward: { amount: 40 }, requiredFirst: false,
  })).json();
  assert.equal((await robin.device.post(`/api/v1/jobs/${routine.id}/take`)).statusCode, 201);

  const kid = (await wall.get('/api/v1/display')).json().kids[0];
  assert.deepEqual(kid.tasks.map((t) => [t.title, t.kind, t.state, t.waiting]).sort(), [
    ['Feed the fish', 'required', 'open', false],
    ['Tidy the room', 'required', 'done', true],
    ['Wash the car', 'optional', 'open', false],
  ]);
  assert.deepEqual([kid.done, kid.total], [1, 2]);
});

test('the job board says who has a job and who could take one, read-only', async () => {
  const { app, admin, robin, wall } = await family();
  const sky = await addMemberWithDevice(app, admin, { name: 'Sky', role: 'kid', color: '#f2a65a', pin: '1357' });
  const job = (title, extra) => admin.post('/api/v1/routines', {
    title, icon: '🧰', kind: 'optional', claim: 'one', anyKid: true, dayTypes: ['school'],
    showAt: '07:00', expiresAt: '20:00', reward: { amount: 20 }, requiredFirst: false, ...extra,
  }).then((r) => r.json().routine);
  const car = await job('Wash the car');
  await job('Rake the leaves', { claim: 'each', reward: { amount: 10 } });
  await job('Sweep the porch', { anyKid: false, memberIds: [sky.id] });
  await job('Walk the dog', { showAt: '15:30' });
  assert.equal((await robin.device.post(`/api/v1/jobs/${car.id}/take`)).statusCode, 201);

  const { jobs } = (await wall.get('/api/v1/display')).json();
  const byTitle = Object.fromEntries(jobs.map((j) => [j.title, j]));
  assert.deepEqual(Object.keys(byTitle).sort(), ['Rake the leaves', 'Sweep the porch', 'Walk the dog', 'Wash the car']);
  // A job that isn't open yet says when it opens, on a 12-hour clock.
  assert.deepEqual(byTitle['Walk the dog'].kids.map((k) => k.reason), ['Opens at 3:30 PM', 'Opens at 3:30 PM']);
  assert.deepEqual([byTitle['Wash the car'].holderId, byTitle['Wash the car'].takerIds], [robin.id, []]);
  assert.deepEqual([byTitle['Rake the leaves'].claim, byTitle['Rake the leaves'].takerIds.sort()], ['each', [robin.id, sky.id].sort()]);
  assert.deepEqual(byTitle['Sweep the porch'].takerIds, [sky.id]);
  assert.equal(byTitle['Wash the car'].reward, 20);
  assert.equal(byTitle['Wash the car'].expiresAt, '2026-11-24T01:00:00.000Z');
  // The display still can't take one.
  assert.equal((await wall.post(`/api/v1/jobs/${car.id}/take`)).statusCode, 403);
});

test('the coming days carry their label: the family’s own note, a weekend, no school', async () => {
  const { admin, wall } = await family();
  await admin.put('/api/v1/days/2026-11-25', { types: ['work'], note: 'PD day' });
  await admin.put('/api/v1/days/2026-11-26', { types: ['work'] });
  const { days } = (await wall.get('/api/v1/display')).json();
  assert.deepEqual(days.map((d) => [d.date, d.text, d.off]), [
    ['2026-11-23', 'School', false],
    ['2026-11-24', 'School', false],
    ['2026-11-25', 'PD day', true],
    ['2026-11-26', 'No school', true],
    ['2026-11-27', 'School', false],
    ['2026-11-28', 'Weekend', false],
  ]);
});

test('another family’s events and people never show', async () => {
  const { db, admin, wall } = await family();
  db.exec(`INSERT INTO households (id, name, timezone, created_at) VALUES ('h2', 'Others', 'America/Toronto', '2026-01-01');
    INSERT INTO members (id, household_id, name, role, color, pin_hash, created_at) VALUES ('m2', 'h2', 'Stranger', 'kid', '#000000', 'x', '2026-01-01');
    INSERT INTO events (id, household_id, title, start_date, start_time, end_date, end_time, created_at, created_by)
      VALUES ('e2', 'h2', 'Their party', '2026-11-23', '12:00', '2026-11-23', '13:00', '2026-01-01', 'm2');
`);
  const day = (await wall.get('/api/v1/display')).json();
  assert.ok(!day.members.some((m) => m.name === 'Stranger'));
  assert.ok(!day.events.some((e) => e.title === 'Their party'));
  assert.ok(!day.kids.some((k) => k.memberId === 'm2'));
  // A job for any kid is for this family's kids only.
  await admin.post('/api/v1/routines', {
    title: 'Wash the car', icon: '🚗', kind: 'optional', claim: 'one', anyKid: true, dayTypes: ['school'],
    showAt: '07:00', expiresAt: '20:00', reward: { amount: 40 }, requiredFirst: false,
  });
  const { jobs } = (await wall.get('/api/v1/display')).json();
  assert.equal(jobs.length, 1);
  assert.ok(!jobs[0].takerIds.includes('m2'));
});

test('a shared screen with nobody signed in only reads its summary: no tasks, no people', async () => {
  const { admin, adminId, robin, wall, wallId } = await family();
  for (const url of ['/api/v1/tasks', '/api/v1/members', '/api/v1/weather', '/api/v1/events?from=2026-11-23&to=2026-11-24', '/api/v1/upcoming', `/api/v1/rewards/members/${robin.id}`, '/api/v1/devices']) {
    assert.equal((await wall.get(url)).statusCode, 403, url);
  }
  // Nobody signs in on a read-only one or asks for a person on it, and the family screen's routes are gone.
  assert.equal((await wall.post('/api/v1/session', { memberId: robin.id, pin: kid.pin })).statusCode, 403);
  assert.equal((await wall.post('/api/v1/devices/request', { memberId: robin.id })).statusCode, 409);
  assert.equal((await wall.post('/api/v1/devices/request-shared', { deviceName: 'Hall' })).statusCode, 404);
  assert.equal((await wall.post('/api/v1/screen/jobs/x', { memberId: robin.id, pin: kid.pin })).statusCode, 404);
  // An admin can't put a person on it either.
  const allow = await admin.post(`/api/v1/devices/${wallId}/members/${adminId}`, { decision: 'approve' });
  assert.equal(allow.statusCode, 409);
  assert.equal(allow.json().error, 'That’s a shared screen. Nobody is added to it: kids sign in there with their PIN.');
});

test('only a shared screen reads the display summary and its calendar', async () => {
  const { app, admin, robin } = await family();
  for (const url of ['/api/v1/display', '/api/v1/display/events?from=2026-11-23&to=2026-11-29']) {
    assert.equal((await admin.get(url)).statusCode, 403, url);
    assert.equal((await robin.device.get(url)).statusCode, 403, url);
    assert.equal((await client(app).get(url)).statusCode, 401, url);
  }
});

test('pairing asks for exactly one of people or a shared screen', async () => {
  const { app, admin, robin } = await family();
  const wants = async (body) => {
    const { join } = (await client(app).post('/api/v1/devices/join', { deviceName: 'Wall display' })).json();
    return admin.post('/api/v1/devices/pair', { code: join.code, ...body });
  };
  assert.equal((await wants({ display: true, shared: true })).statusCode, 400);
  assert.equal((await wants({ readOnly: true, memberIds: [robin.id] })).statusCode, 400);
  assert.equal((await wants({ display: true, readOnly: 'yes' })).statusCode, 400);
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
