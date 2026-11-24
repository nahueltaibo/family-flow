import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createInvite } from '../src/invites.js';
import { addMemberWithDevice, client, fakeClock, joinDevice, setUpFamily, testApp } from './helpers.js';

const robin = { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468' };
const ari = { name: 'Ari', role: 'kid', color: '#f2a65a', pin: '1357' };
const guestForm = {
  deviceName: 'Kim’s phone',
  household: { name: 'The Okafors', timezone: 'Europe/Lisbon' },
  admin: { name: 'Kim', pin: '9753', color: '#c39bd3' },
};

/** The owner's family, with a kid, and an invite link for a friend. */
async function hostWithInvite(options = {}) {
  const clock = fakeClock();
  const { app, db } = testApp({ now: clock.now, ...options });
  const { admin, adminId } = await setUpFamily(app);
  const invite = createInvite(db, { label: 'For the Okafors', createdBy: adminId, nowIso: app.nowIso() });
  return { app, db, clock, admin, adminId, invite };
}

/** Two families on one server: the owner's, and one that joined by invite. Each has a kid. */
async function twoFamilies(options) {
  const host = await hostWithInvite(options);
  const { app, invite } = host;
  const guest = client(app, { remoteAddress: '203.0.113.9' });
  const res = await guest.post(`/api/v1/invites/${invite.token}/accept`, guestForm);
  assert.equal(res.statusCode, 201, res.body);
  const hostKid = await addMemberWithDevice(app, host.admin, robin);
  const guestKid = await addMemberWithDevice(app, guest, ari);
  return { ...host, hostKid, guest, guestId: res.json().admin.id, guestHouseholdId: res.json().household.id, guestKid };
}

test('an invite link says only whether it works, and its label', async () => {
  const { app, invite } = await hostWithInvite();
  const stranger = client(app, { remoteAddress: '203.0.113.9' });
  assert.deepEqual((await stranger.get(`/api/v1/invites/${invite.token}`)).json(), { live: true, label: 'For the Okafors' });
  assert.deepEqual((await stranger.get('/api/v1/invites/not-a-real-token')).json(), { live: false });
});

test('accepting an invite creates a family, its admin and catalog, and signs them in here', async () => {
  const { app, db, invite, adminId } = await hostWithInvite();
  const guest = client(app, { remoteAddress: '203.0.113.9' });
  const res = await guest.post(`/api/v1/invites/${invite.token}/accept`, guestForm);
  assert.equal(res.statusCode, 201);
  const { household, admin } = res.json();
  assert.deepEqual(household, { id: household.id, name: 'The Okafors', timezone: 'Europe/Lisbon' });

  const session = (await guest.get('/api/v1/session')).json();
  assert.equal(session.household.id, household.id);
  assert.equal(session.member.name, 'Kim');
  assert.equal(session.member.color, '#c39bd3');
  assert.deepEqual(session.members.map((m) => m.name), ['Kim']);
  assert.equal(session.device.name, 'Kim’s phone');
  assert.ok((await guest.get('/api/v1/rewards/catalog')).json().items.length > 0);

  // Only the server owner is a super admin; the invite records the family it made.
  assert.equal(db.prepare('SELECT super_admin FROM members WHERE id = ?').get(admin.id).super_admin, 0);
  assert.equal(db.prepare('SELECT super_admin FROM members WHERE id = ?').get(adminId).super_admin, 1);
  const used = db.prepare('SELECT used_at, household_id FROM household_invites WHERE id = ?').get(invite.id);
  assert.equal(used.household_id, household.id);
  assert.ok(used.used_at);
  assert.equal((await guest.get('/api/v1/audit')).json().entries[0].action, 'household.created');

  // The link is spent.
  assert.deepEqual((await client(app).get(`/api/v1/invites/${invite.token}`)).json(), { live: false });
});

test('a used, expired or revoked invite is refused, and nothing is created', async () => {
  const { app, db, clock, adminId, invite } = await hostWithInvite();
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM households').get().n;
  assert.equal((await client(app).post(`/api/v1/invites/${invite.token}/accept`, guestForm)).statusCode, 201);

  const again = await client(app).post(`/api/v1/invites/${invite.token}/accept`, guestForm);
  assert.equal(again.statusCode, 410);
  assert.match(again.json().error, /expired or was already used/);

  const revoked = createInvite(db, { label: 'Revoked', createdBy: adminId, nowIso: app.nowIso() });
  db.prepare('UPDATE household_invites SET revoked_at = ? WHERE id = ?').run(app.nowIso(), revoked.id);
  assert.equal((await client(app).post(`/api/v1/invites/${revoked.token}/accept`, guestForm)).statusCode, 410);

  const old = createInvite(db, { label: 'Old', createdBy: adminId, nowIso: app.nowIso() });
  clock.add(8 * 24 * 60);
  assert.deepEqual((await client(app).get(`/api/v1/invites/${old.token}`)).json(), { live: false });
  assert.equal((await client(app).post(`/api/v1/invites/${old.token}/accept`, guestForm)).statusCode, 410);
  assert.equal((await client(app).post('/api/v1/invites/made-up/accept', guestForm)).statusCode, 410);
  assert.equal(count(), 2);
});

test('a device that already belongs to a family can’t accept, and a bad form changes nothing', async () => {
  const { app, db, admin, invite } = await hostWithInvite();
  const mine = await admin.post(`/api/v1/invites/${invite.token}/accept`, guestForm);
  assert.equal(mine.statusCode, 409);
  assert.match(mine.json().error, /already belongs to a family/);

  const guest = client(app);
  assert.equal((await guest.post(`/api/v1/invites/${invite.token}/accept`, { ...guestForm, admin: { name: 'Kim', pin: '12' } })).statusCode, 400);
  assert.equal((await guest.post(`/api/v1/invites/${invite.token}/accept`, { ...guestForm, household: { name: '  ', timezone: 'UTC' } })).statusCode, 400);
  assert.equal((await guest.post(`/api/v1/invites/${invite.token}/accept`, { ...guestForm, household: { name: 'X', timezone: 'Mars/Base' } })).statusCode, 400);
  assert.equal((await guest.post(`/api/v1/invites/${invite.token}/accept`, {})).statusCode, 400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM households').get().n, 1);
  assert.deepEqual((await guest.get(`/api/v1/invites/${invite.token}`)).json(), { live: true, label: 'For the Okafors' });

  // A device showing a join code may still accept, and its code goes away.
  const { join } = (await guest.post('/api/v1/devices/join', { deviceName: 'Tablet' })).json();
  assert.equal((await guest.post(`/api/v1/invites/${invite.token}/accept`, guestForm)).statusCode, 201);
  assert.equal((await admin.post('/api/v1/devices/pair', { code: join.code, shared: true })).statusCode, 404);
});

test('two people racing one invite: only one family is made', async () => {
  const { app, db, invite } = await hostWithInvite();
  const results = await Promise.all([1, 2, 3].map(() => client(app).post(`/api/v1/invites/${invite.token}/accept`, guestForm)));
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [201, 410, 410]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM households').get().n, 2);
});

test('the invite routes are rate-limited', async () => {
  const { rateLimiter } = await import('../src/ratelimit.js');
  const { app, invite } = await hostWithInvite({ limiter: rateLimiter({ limits: { inviteLink: [2, 60] } }) });
  const c = client(app);
  assert.equal((await c.get(`/api/v1/invites/${invite.token}`)).statusCode, 200);
  assert.equal((await c.get('/api/v1/invites/x')).statusCode, 200);
  assert.equal((await c.get(`/api/v1/invites/${invite.token}`)).statusCode, 429);
});

test('an unknown device learns no family’s name, and only the owner’s family can claim from home', async () => {
  const { app, db, guestId, guestHouseholdId } = await twoFamilies();
  for (const address of ['127.0.0.1', '203.0.113.9']) {
    const session = (await client(app, { remoteAddress: address }).get('/api/v1/session')).json();
    assert.equal(session.household, null);
    assert.deepEqual(session.members, []);
    assert.equal(session.claimable, false);
    assert.doesNotMatch(JSON.stringify(session), /Okafor|Taibo|Kim|Nahuel|Ari|Robin/);
  }

  // With every admin device revoked, the hosted family still can't claim by PIN, even from home.
  db.prepare('UPDATE devices SET revoked_at = ? WHERE household_id = ?').run(app.nowIso(), guestHouseholdId);
  const home = client(app);
  assert.equal((await home.get('/api/v1/session')).json().household, null);
  assert.equal((await home.post('/api/v1/devices/request', { memberId: guestId, pin: guestForm.admin.pin, deviceName: 'X' })).statusCode, 401);

  // The owner's family can, from home, and the claim shows only that family.
  const hostId = db.prepare('SELECT id FROM households ORDER BY created_at, rowid LIMIT 1').get().id;
  db.prepare('UPDATE devices SET revoked_at = ? WHERE household_id = ?').run(app.nowIso(), hostId);
  const claim = (await home.get('/api/v1/session')).json();
  assert.equal(claim.claimable, true);
  assert.equal(claim.household.name, 'The Taibos');
  assert.deepEqual(claim.members.map((m) => m.name), ['Nahuel']);
});

test('a join code paired by one family’s admin joins that family only', async () => {
  const { app, admin, guest, guestHouseholdId, guestKid, hostKid } = await twoFamilies();
  const tablet = client(app);
  const { join } = (await tablet.post('/api/v1/devices/join', { deviceName: 'Tablet' })).json();

  // The owner can't pair it for someone in the other family.
  assert.equal((await admin.post('/api/v1/devices/pair', { code: join.code, memberIds: [guestKid.id] })).statusCode, 404);

  assert.equal((await guest.post('/api/v1/devices/pair', { code: join.code, shared: true })).statusCode, 201);
  const session = (await tablet.get('/api/v1/session')).json();
  assert.equal(session.household.id, guestHouseholdId);
  assert.ok(!session.members.some((m) => m.id === hostKid.id));

  // The code is spent: the other family's admin can't take the device over.
  assert.equal((await admin.post('/api/v1/devices/pair', { code: join.code, shared: true })).statusCode, 404);
  // Nor ask on it for one of their people.
  assert.equal((await tablet.post('/api/v1/devices/request', { memberId: hostKid.id })).statusCode, 404);
});

test('one family never sees or changes another’s people, tasks, events, devices or notifications', async () => {
  const { app, admin, hostKid, guest, guestKid } = await twoFamilies();
  // The owner's family gets a task, an event, a reward request and a notification.
  const task = (await admin.post('/api/v1/tasks', {
    memberId: hostKid.id, date: '2026-11-23', title: 'Walk the llama', showAt: '06:30', expiresAt: '09:00', reward: { amount: 5 }, needsApproval: true,
  })).json().task;
  await hostKid.device.post(`/api/v1/tasks/${task.id}/complete`);
  const earn = (await admin.post('/api/v1/tasks', {
    memberId: hostKid.id, date: '2026-11-23', title: 'Feed the llama', showAt: '06:30', expiresAt: '09:00', reward: { amount: 5 },
  })).json().task;
  await hostKid.device.post(`/api/v1/tasks/${earn.id}/complete`);
  const event = (await admin.post('/api/v1/events', {
    title: 'Llama show', allDay: false, startDate: '2026-11-24', startTime: '16:00', endDate: '2026-11-24', endTime: '17:00', memberIds: [hostKid.id],
  })).json().event;
  const item = (await admin.post('/api/v1/rewards/catalog', { title: 'Llama ride', cost: 1 })).json().item;
  const request = (await hostKid.device.post('/api/v1/rewards/requests', { catalogId: item.id })).json().request;
  const routine = (await admin.post('/api/v1/routines', {
    title: 'Brush the llama', memberIds: [hostKid.id], dayTypes: ['school'], showAt: '07:00', expiresAt: '08:00', reward: { amount: 1 },
  })).json().routine;
  const notification = (await admin.get('/api/v1/notifications')).json().notifications[0];
  assert.ok(notification);
  const { devices } = (await admin.get('/api/v1/devices')).json();
  const secrets = [hostKid.id, task.id, event.id, item.id, request.id, routine.id, notification.id, ...devices.map((d) => d.id), 'Robin', 'Nahuel', 'llama', 'Taibos'];

  // Everything the other family's admin and kid can read.
  const reads = ['/api/v1/session', '/api/v1/members', '/api/v1/tasks', '/api/v1/tasks?date=2026-11-23', '/api/v1/routines', '/api/v1/jobs',
    '/api/v1/days?from=2026-11-23&to=2026-11-30', '/api/v1/events?from=2026-11-20&to=2026-11-30', '/api/v1/upcoming', '/api/v1/devices',
    '/api/v1/notifications', '/api/v1/audit', '/api/v1/rewards/catalog', '/api/v1/rewards/requests', '/api/v1/rewards/overview',
    '/api/v1/rewards/week', '/api/v1/rewards/ledger', '/api/v1/rewards/rules', '/api/v1/mail', '/api/v1/feeds', '/api/v1/agent/tokens'];
  for (const [who, c] of [['guest admin', guest], ['guest kid', guestKid.device]]) {
    for (const url of reads) {
      const res = await c.get(url);
      for (const secret of secrets) assert.ok(!res.body.includes(secret), `${who} ${url} shows ${secret}`);
    }
  }

  // Their ids look like they don't exist.
  const changes = [
    ['get', `/api/v1/rewards/members/${hostKid.id}`],
    ['patch', `/api/v1/members/${hostKid.id}`, { name: 'Taken' }],
    ['delete', `/api/v1/members/${hostKid.id}`],
    ['post', `/api/v1/tasks/${task.id}/review`, { decision: 'approve' }],
    ['delete', `/api/v1/tasks/${task.id}`],
    ['patch', `/api/v1/events/${event.id}`, { title: 'Taken' }],
    ['delete', `/api/v1/events/${event.id}`],
    ['patch', `/api/v1/routines/${routine.id}`, { title: 'Taken' }],
    ['post', `/api/v1/rewards/requests/${request.id}/decision`, { decision: 'approve' }],
    ['delete', `/api/v1/rewards/catalog/${item.id}`],
    ['post', `/api/v1/notifications/${notification.id}/archive`],
    ...devices.map((d) => ['delete', `/api/v1/devices/${d.id}`]),
    ['post', `/api/v1/devices/${devices[0].id}/members/${guestKid.id}`, { decision: 'approve' }],
    ['post', '/api/v1/tasks', { memberId: hostKid.id, date: '2026-11-23', title: 'X', showAt: '07:30', expiresAt: '09:00', reward: { amount: 1 } }],
    ['post', '/api/v1/events', { title: 'X', allDay: false, startDate: '2026-11-24', startTime: '16:00', endDate: '2026-11-24', endTime: '17:00', memberIds: [hostKid.id] }],
  ];
  for (const [method, url, body] of changes) {
    const res = await guest[method](url, body);
    assert.equal(res.statusCode, 404, `${method} ${url}: ${res.statusCode} ${res.body}`);
  }

  // And the owner's family still has all of it.
  assert.equal((await admin.get('/api/v1/members')).json().members.find((m) => m.id === hostKid.id).name, 'Robin');
  assert.equal((await admin.get('/api/v1/devices')).json().devices.length, devices.length);
  assert.ok((await admin.get('/api/v1/events?from=2026-11-20&to=2026-11-30')).json().occurrences.some((o) => o.title === 'Llama show'));
  assert.ok(app);
});

test('a joined device is that family’s only', async () => {
  const { app, guest, guestKid } = await twoFamilies();
  const { device } = await joinDevice(app, guest, 'Ari tablet', { memberIds: [guestKid.id] });
  const session = (await device.get('/api/v1/session')).json();
  assert.equal(session.household.name, 'The Okafors');
  assert.deepEqual(session.members.map((m) => m.name).sort(), ['Ari', 'Kim']);
});
