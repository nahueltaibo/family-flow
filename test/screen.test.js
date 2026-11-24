import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addMemberWithDevice, client, fakeClock, joinDevice, setUpFamily, testApp } from './helpers.js';

const robin = { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468' };

/** A family with a kid, and a kitchen screen the admin approved. */
async function family() {
  const clock = fakeClock('2026-11-23T14:00:00Z');
  const { app } = testApp({ now: clock.now });
  const { admin } = await setUpFamily(app);
  const kid = await addMemberWithDevice(app, admin, robin);
  const { device: screen, deviceId } = await joinDevice(app, admin, 'Kitchen', { shared: true });
  return { app, clock, admin, kid, screen, kitchenId: deviceId };
}

const task = (memberId) => ({
  memberId, date: '2026-11-23', title: 'Feed the dog', showAt: '08:00', expiresAt: '11:00', reward: { amount: 5 },
});

test('a shared screen needs an admin, then shows the family with no PIN', async () => {
  const { app, admin, screen } = await family();
  const session = (await screen.get('/api/v1/session')).json();
  assert.equal(session.device.shared, true);
  assert.equal(session.member, null);
  assert.equal(session.screen.idleSeconds, 20);
  assert.deepEqual([session.screen.nightStart, session.screen.nightEnd], ['20:30', '06:30']);

  for (const url of ['/api/v1/tasks', '/api/v1/members', '/api/v1/weather', '/api/v1/events?from=2026-11-23&to=2026-11-24']) {
    assert.equal((await screen.get(url)).statusCode, 200, url);
  }
  // The log names the screen.
  const logged = (await admin.get('/api/v1/audit')).json().entries.find((e) => e.action === 'device.paired');
  assert.deepEqual([logged.target.name, logged.detail.for], ['Kitchen', 'the family screen']);

  // Nothing personal or managing without a PIN.
  const kidId = (await screen.get('/api/v1/members')).json().members.find((m) => m.name === 'Robin').id;
  for (const [method, url, body] of [
    ['post', '/api/v1/tasks', task(kidId)],
    ['get', `/api/v1/rewards/members/${kidId}`],
    ['get', '/api/v1/devices'],
    ['get', '/api/v1/audit'],
    ['get', '/api/v1/me/email'],
  ]) {
    assert.equal((await screen[method](url, body)).statusCode, 403, `${method} ${url}`);
  }
  assert.ok(app);
});

test('a waiting or turned-down screen sees nothing', async () => {
  const { app } = testApp();
  const { admin, adminId } = await setUpFamily(app);
  // Approved for the admin first; it then asks to be the screen instead.
  const { device: screen } = await joinDevice(app, admin, 'Hall', { memberIds: [adminId] });
  assert.equal((await screen.post('/api/v1/devices/request-shared', { deviceName: 'Hall' })).statusCode, 202);
  assert.equal((await screen.get('/api/v1/session')).json().device.sharedStatus, 'pending');
  assert.equal((await screen.get('/api/v1/tasks')).statusCode, 401);
  const { devices } = (await admin.get('/api/v1/devices')).json();
  await admin.post(`/api/v1/devices/${devices.find((d) => d.name === 'Hall').id}/shared`, { decision: 'reject' });
  assert.equal((await screen.get('/api/v1/tasks')).statusCode, 401);
});

test('on the screen a PIN opens your own view, which closes after 20 s without a touch', async () => {
  const { clock, admin, kid, screen } = await family();
  const id = (await admin.post('/api/v1/tasks', task(kid.id))).json().task.id;

  // Robin never had this device approved: on a shared screen the PIN is enough.
  assert.equal((await screen.post('/api/v1/session', { memberId: kid.id, pin: '0000' })).statusCode, 401);
  const res = (await screen.post('/api/v1/session', { memberId: kid.id, pin: '2468' })).json();
  assert.equal(res.idleSeconds, 20);
  assert.equal((await screen.get('/api/v1/session')).json().member.name, 'Robin');

  // A change or a touch keeps it open for another 20 s; reads don't.
  clock.ms += 15_000;
  assert.equal((await screen.post(`/api/v1/tasks/${id}/complete`)).statusCode, 200);
  clock.ms += 15_000;
  assert.equal((await screen.post('/api/v1/session/touch')).statusCode, 204);
  clock.ms += 15_000;
  assert.equal((await screen.get(`/api/v1/rewards/members/${kid.id}`)).json().points, 15);

  // Background reads alone don't hold it: 20 s after the last touch, it closes.
  clock.ms += 6_000;
  const after = (await screen.get('/api/v1/session')).json();
  assert.equal(after.member, null);
  assert.equal((await screen.get(`/api/v1/rewards/members/${kid.id}`)).statusCode, 403);

  // Done closes it at once.
  await screen.post('/api/v1/session', { memberId: kid.id, pin: '2468' });
  assert.equal((await screen.delete('/api/v1/session')).statusCode, 204);
  assert.equal((await screen.get('/api/v1/session')).json().member, null);

  // On Robin's own tablet, the session is the usual long one.
  assert.equal((await kid.device.get('/api/v1/session')).json().screen, null);
});

test('the admin sets the screen’s night hours; revoking the screen signs everyone out', async () => {
  const { admin, kid, screen, kitchenId } = await family();
  assert.equal((await kid.device.put('/api/v1/household/night', { nightStart: '21:00', nightEnd: '06:00' })).statusCode, 403);
  assert.equal((await admin.put('/api/v1/household/night', { nightStart: '25:00', nightEnd: '06:00' })).statusCode, 400);
  assert.equal((await admin.put('/api/v1/household/night', { nightStart: '21:00', nightEnd: '06:00' })).statusCode, 200);
  assert.deepEqual((({ nightStart, nightEnd }) => [nightStart, nightEnd])((await screen.get('/api/v1/session')).json().screen), ['21:00', '06:00']);

  await screen.post('/api/v1/session', { memberId: kid.id, pin: '2468' });
  assert.equal((await admin.delete(`/api/v1/devices/${kitchenId}`)).statusCode, 204);
  assert.equal((await screen.get('/api/v1/tasks')).statusCode, 401);
  assert.equal((await screen.get('/api/v1/session')).json().device, null);
});

test('the family screen takes no per-person grants', async () => {
  const { admin, kid, kitchenId } = await family();
  const res = await admin.post(`/api/v1/devices/${kitchenId}/members/${kid.id}`, { decision: 'approve' });
  assert.equal(res.statusCode, 409);
});

test('the family screen ticks with a PIN once, then lets the same kid tick on for a few seconds', async () => {
  const { app, clock, admin, kid, screen } = await family();
  const sam = await addMemberWithDevice(app, admin, { ...robin, name: 'Sam', pin: '1357' });
  const make = async (memberId, extra = {}) => (await admin.post('/api/v1/tasks', { ...task(memberId), ...extra })).json().task.id;
  const [a, b, c, d] = [await make(kid.id), await make(kid.id), await make(kid.id), await make(sam.id, { needsApproval: true })];
  const tick = (id, body) => screen.post(`/api/v1/screen/tasks/${id}`, { action: 'complete', ...body });

  assert.equal((await tick(a, { memberId: kid.id })).json().pinNeeded, true);
  assert.equal((await tick(a, { memberId: kid.id, pin: '0000' })).statusCode, 401);
  const done = await tick(a, { memberId: kid.id, pin: '2468' });
  assert.equal(done.statusCode, 200);
  assert.equal(done.json().task.state, 'done');
  // The same kid, a moment later: no PIN.
  clock.add(0.1);
  assert.equal((await tick(b, { memberId: kid.id })).statusCode, 200);
  // Someone else always types their own.
  assert.equal((await tick(d, { memberId: sam.id })).statusCode, 401);
  assert.equal((await tick(c, { memberId: sam.id, pin: '1357' })).statusCode, 403);
  clock.add(1);
  assert.equal((await tick(c, { memberId: kid.id })).json().pinNeeded, true);

  // A kid can't approve; a parent's PIN can.
  assert.equal((await tick(d, { memberId: sam.id, pin: '1357' })).json().task.review, 'pending');
  assert.equal((await screen.post(`/api/v1/screen/tasks/${d}`, { action: 'approve', memberId: sam.id, pin: '1357' })).statusCode, 403);
  const { members } = (await admin.get('/api/v1/members')).json();
  const parent = members.find((m) => m.role === 'admin');
  const ok = await screen.post(`/api/v1/screen/tasks/${d}`, { action: 'approve', memberId: parent.id, pin: '1234' });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.json().task.review, 'approved');
});

test('only an approved family screen ticks this way', async () => {
  const { admin, kid } = await family();
  const id = (await admin.post('/api/v1/tasks', task(kid.id))).json().task.id;
  assert.equal((await admin.post(`/api/v1/screen/tasks/${id}`, { action: 'complete', memberId: kid.id, pin: '2468' })).statusCode, 403);
});

test('on the family screen a parent’s PIN marks a missed task done; the kid’s can’t', async () => {
  const { app, clock, admin, kid, screen } = await family();
  const id = (await admin.post('/api/v1/tasks', task(kid.id))).json().task.id;
  clock.set('2026-11-23T17:00:00Z'); // 12:00, past Gone at
  const tick = (memberId, pin) => screen.post(`/api/v1/screen/tasks/${id}`, { action: 'complete', memberId, pin });

  assert.equal((await tick(kid.id, '2468')).statusCode, 403);
  const parent = (await admin.get('/api/v1/members')).json().members.find((m) => m.role === 'admin');
  const done = await tick(parent.id, '1234');
  assert.equal(done.statusCode, 200, done.body);
  assert.equal(done.json().task.afterGoneAt, true);
  assert.equal(app.db.prepare("SELECT SUM(amount) AS n FROM ledger WHERE task_id = ? AND reason = 'task'").get(id).n, 5);
});

test('the family screen reads each kid’s stars, and nothing else does', async () => {
  const { admin, kid, screen } = await family();
  const kidId = (await screen.get('/api/v1/members')).json().members.find((m) => m.name === 'Robin').id;
  await admin.post('/api/v1/rewards/ledger', { memberId: kidId, amount: 12, note: 'Head start' });
  const res = await screen.get('/api/v1/screen/stars');
  assert.equal(res.statusCode, 200);
  // Kids only: the admin's balance stays off the shared screen.
  assert.deepEqual(res.json().members, [{ memberId: kidId, points: 12 }]);
  assert.equal((await kid.device.get('/api/v1/screen/stars')).statusCode, 403);
  assert.equal((await admin.get('/api/v1/screen/stars')).statusCode, 403);
});
