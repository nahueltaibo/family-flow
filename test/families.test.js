import assert from 'node:assert/strict';
import { test } from 'node:test';
import { senderOf } from '../src/mail/agent.js';
import { tick } from '../src/scheduler.js';
import { addMemberWithDevice, client, fakeClock, invite as sendInvite, inviteCode, joinDevice, lastMail, mailingApp, setUpFamily } from './helpers.js';

const robin = { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468' };
const ari = { name: 'Ari', role: 'kid', color: '#f2a65a', pin: '1357' };
const KIM = 'kim@example.net';
const guestForm = {
  deviceName: 'Kim’s phone',
  household: { name: 'The Okafors', timezone: 'Europe/Lisbon' },
  admin: { name: 'Kim', pin: '9753', color: '#c39bd3' },
};

/** The owner's family, and an invite emailed to Kim. */
async function hostWithInvite(options = {}) {
  const clock = fakeClock();
  const { app, db, outbox } = mailingApp({ now: clock.now, ...options });
  const { admin, adminId } = await setUpFamily(app);
  const token = await sendInvite(admin, outbox, KIM);
  return { app, db, outbox, clock, admin, adminId, token };
}

/** Two families on one server: the owner's, and one that joined by invite. Each has a kid. */
async function twoFamilies(options) {
  const host = await hostWithInvite(options);
  const { app, outbox, token } = host;
  const guest = client(app, { remoteAddress: '203.0.113.9' });
  const code = await inviteCode(guest, outbox, token, KIM);
  const res = await guest.post(`/api/v1/invites/${token}/accept`, { ...guestForm, code });
  assert.equal(res.statusCode, 201, res.body);
  const hostKid = await addMemberWithDevice(app, host.admin, robin);
  const guestKid = await addMemberWithDevice(app, guest, ari);
  return { ...host, hostKid, guest, guestId: res.json().admin.id, guestHouseholdId: res.json().household.id, guestKid };
}

test('an invite link shows only a masked address, and whether it works', async () => {
  const { app, token } = await hostWithInvite();
  const stranger = client(app, { remoteAddress: '203.0.113.9' });
  assert.deepEqual((await stranger.get(`/api/v1/invites/${token}`)).json(), { live: true, email: 'k•••@example.net' });
  assert.deepEqual((await stranger.get('/api/v1/invites/not-a-real-token')).json(), { live: false });
});

test('the code goes only to the invited address, and proves the inbox before the form', async () => {
  const { app, outbox, token, clock } = await hostWithInvite();
  const guest = client(app);
  const before = outbox.length;
  const sent = await guest.post(`/api/v1/invites/${token}/code`);
  assert.equal(sent.statusCode, 202);
  assert.deepEqual(sent.json(), { email: 'k•••@example.net', minutes: 30 });
  assert.equal(outbox.length, before + 1);
  const mail = lastMail(outbox, KIM);
  const code = mail.text.match(/\b\d{6}\b/)[0];
  assert.ok(!sent.body.includes(code));

  // No new code for a minute, so the link can't flood the inbox.
  const again = await guest.post(`/api/v1/invites/${token}/code`);
  assert.equal(again.statusCode, 429);
  assert.match(again.json().error, /Ask again in \d+ s/);

  const wrong = code === '000000' ? '111111' : '000000';
  const miss = await guest.post(`/api/v1/invites/${token}/verify`, { code: wrong });
  assert.equal(miss.statusCode, 400);
  assert.equal(miss.json().error, 'Wrong code. 4 tries left.');
  assert.equal((await guest.post(`/api/v1/invites/${token}/verify`, { code: '12' })).statusCode, 400);
  const hit = await guest.post(`/api/v1/invites/${token}/verify`, { code });
  assert.equal(hit.statusCode, 200);
  assert.deepEqual(hit.json(), { ok: true, invitedBy: 'Nahuel' });

  // A code lasts 30 minutes.
  clock.add(31);
  assert.equal((await guest.post(`/api/v1/invites/${token}/verify`, { code })).statusCode, 410);
  const fresh = await inviteCode(guest, outbox, token, KIM);
  assert.equal((await guest.post(`/api/v1/invites/${token}/verify`, { code: fresh })).statusCode, 200);
});

test('five wrong codes cancel it, and a new one must be asked for', async () => {
  const { app, outbox, token, clock } = await hostWithInvite();
  const guest = client(app);
  const code = await inviteCode(guest, outbox, token, KIM);
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 4; i += 1) assert.equal((await guest.post(`/api/v1/invites/${token}/verify`, { code: wrong })).statusCode, 400);
  const last = await guest.post(`/api/v1/invites/${token}/verify`, { code: wrong });
  assert.equal(last.statusCode, 429);
  assert.equal(last.json().error, 'Too many wrong codes. Ask for a new one.');
  assert.equal((await guest.post(`/api/v1/invites/${token}/verify`, { code })).statusCode, 409);
  assert.equal((await guest.post(`/api/v1/invites/${token}/accept`, { ...guestForm, code })).statusCode, 409);
  clock.add(2);
  const fresh = await inviteCode(guest, outbox, token, KIM);
  assert.equal((await guest.post(`/api/v1/invites/${token}/accept`, { ...guestForm, code: fresh })).statusCode, 201);
});

test('accepting creates the family, its admin with the confirmed address, and signs them in here', async () => {
  const { app, db, outbox, token, adminId } = await hostWithInvite();
  const guest = client(app, { remoteAddress: '203.0.113.9' });
  const code = await inviteCode(guest, outbox, token, KIM);
  const res = await guest.post(`/api/v1/invites/${token}/accept`, { ...guestForm, code });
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
  // The code proved the inbox, so mail to Family Flow works from that address straight away.
  assert.deepEqual((await guest.get('/api/v1/me/email')).json(), { ...(await guest.get('/api/v1/me/email')).json(), email: KIM, verified: true });

  const row = db.prepare('SELECT super_admin, email, email_verified_at FROM members WHERE id = ?').get(admin.id);
  assert.equal(row.super_admin, 0);
  assert.ok(row.email_verified_at);
  assert.equal(db.prepare('SELECT super_admin FROM members WHERE id = ?').get(adminId).super_admin, 1);
  const used = db.prepare('SELECT used_at, household_id, code_hash FROM household_invites').get();
  assert.equal(used.household_id, household.id);
  assert.ok(used.used_at);
  assert.equal(used.code_hash, null);
  assert.equal((await guest.get('/api/v1/audit')).json().entries[0].action, 'household.created');
  assert.deepEqual((await client(app).get(`/api/v1/invites/${token}`)).json(), { live: false });
});

test('accept needs the right code, and a used, expired or revoked invite is refused', async () => {
  const { app, db, outbox, clock, admin, token } = await hostWithInvite();
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM households').get().n;
  const guest = client(app);
  assert.equal((await guest.post(`/api/v1/invites/${token}/accept`, guestForm)).statusCode, 400);
  assert.equal((await guest.post(`/api/v1/invites/${token}/accept`, { ...guestForm, code: '123456' })).statusCode, 409);
  const code = await inviteCode(guest, outbox, token, KIM);
  const wrong = code === '000000' ? '111111' : '000000';
  assert.equal((await guest.post(`/api/v1/invites/${token}/accept`, { ...guestForm, code: wrong })).statusCode, 400);
  assert.equal(count(), 1);
  assert.equal((await guest.post(`/api/v1/invites/${token}/accept`, { ...guestForm, code })).statusCode, 201);

  const again = await client(app).post(`/api/v1/invites/${token}/accept`, { ...guestForm, code });
  assert.equal(again.statusCode, 410);
  assert.match(again.json().error, /expired or was already used/);
  assert.equal((await client(app).post(`/api/v1/invites/${token}/code`)).statusCode, 410);

  const revoked = await sendInvite(admin, outbox, 'rev@example.net');
  const { invites } = (await admin.get('/api/v1/invites')).json();
  await admin.delete(`/api/v1/invites/${invites.find((i) => i.email === 'rev@example.net').id}`);
  assert.equal((await client(app).post(`/api/v1/invites/${revoked}/code`)).statusCode, 410);

  const old = await sendInvite(admin, outbox, 'old@example.net');
  const late = client(app);
  const oldCode = await inviteCode(late, outbox, old, 'old@example.net');
  clock.add(8 * 24 * 60);
  assert.deepEqual((await late.get(`/api/v1/invites/${old}`)).json(), { live: false });
  assert.equal((await late.post(`/api/v1/invites/${old}/accept`, { ...guestForm, code: oldCode })).statusCode, 410);
  assert.equal((await late.post('/api/v1/invites/made-up/accept', { ...guestForm, code: oldCode })).statusCode, 410);
  assert.equal(count(), 2);
});

test('a device that already belongs to a family can’t ask for a code or accept, and a bad form changes nothing', async () => {
  const { app, db, outbox, admin, token } = await hostWithInvite();
  assert.equal((await admin.post(`/api/v1/invites/${token}/code`)).statusCode, 409);
  const guest = client(app);
  const code = await inviteCode(guest, outbox, token, KIM);
  const mine = await admin.post(`/api/v1/invites/${token}/accept`, { ...guestForm, code });
  assert.equal(mine.statusCode, 409);
  assert.match(mine.json().error, /already belongs to a family/);

  assert.equal((await guest.post(`/api/v1/invites/${token}/accept`, { ...guestForm, code, admin: { name: 'Kim', pin: '12' } })).statusCode, 400);
  assert.equal((await guest.post(`/api/v1/invites/${token}/accept`, { ...guestForm, code, household: { name: '  ', timezone: 'UTC' } })).statusCode, 400);
  assert.equal((await guest.post(`/api/v1/invites/${token}/accept`, { ...guestForm, code, household: { name: 'X', timezone: 'Mars/Base' } })).statusCode, 400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM households').get().n, 1);

  // A device showing a join code may still accept, and its code goes away.
  const { join } = (await guest.post('/api/v1/devices/join', { deviceName: 'Tablet' })).json();
  assert.equal((await guest.post(`/api/v1/invites/${token}/accept`, { ...guestForm, code })).statusCode, 201);
  assert.equal((await admin.post('/api/v1/devices/pair', { code: join.code, display: true })).statusCode, 404);
});

test('two people racing one invite: only one family is made', async () => {
  const { app, db, outbox, token } = await hostWithInvite();
  const code = await inviteCode(client(app), outbox, token, KIM);
  const results = await Promise.all([1, 2, 3].map(() => client(app).post(`/api/v1/invites/${token}/accept`, { ...guestForm, code })));
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [201, 410, 410]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM households').get().n, 2);
});

test('the invite routes are rate-limited', async () => {
  const { rateLimiter } = await import('../src/ratelimit.js');
  const { app, token } = await hostWithInvite({ limiter: rateLimiter({ limits: { inviteLink: [2, 60] } }) });
  const c = client(app);
  assert.equal((await c.get(`/api/v1/invites/${token}`)).statusCode, 200);
  assert.equal((await c.post(`/api/v1/invites/${token}/verify`, { code: '123456' })).statusCode, 409);
  assert.equal((await c.post(`/api/v1/invites/${token}/verify`, { code: '123456' })).statusCode, 429);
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

  assert.equal((await guest.post('/api/v1/devices/pair', { code: join.code, memberIds: [guestKid.id] })).statusCode, 201);
  const session = (await tablet.get('/api/v1/session')).json();
  assert.equal(session.household.id, guestHouseholdId);
  assert.ok(!session.members.some((m) => m.id === hostKid.id));

  // The code is spent: the other family's admin can't take the device over.
  assert.equal((await admin.post('/api/v1/devices/pair', { code: join.code, display: true })).statusCode, 404);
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

/** Rows anywhere that still point at these households, members or devices. */
function leftovers(db, { householdIds, memberIds, deviceIds }) {
  const found = [];
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((t) => t.name);
  for (const table of tables) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    const checks = [['household_id', householdIds], ['member_id', memberIds], ['device_id', deviceIds]];
    if (table === 'households') checks.push(['id', householdIds]);
    for (const [column, ids] of checks) {
      if (!columns.includes(column) || !ids.length) continue;
      const n = db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} IN (${ids.map(() => '?').join(',')})`).get(...ids).n;
      if (n) found.push(`${table}.${column}: ${n}`);
    }
  }
  return found;
}

test('the server owner lists every family, and deletes one with everything tied to it', async () => {
  const { app, db, admin, hostKid, guest, guestHouseholdId, guestKid } = await twoFamilies();
  await guest.post('/api/v1/tasks', { memberId: guestKid.id, date: '2026-11-23', title: 'Water the cactus', showAt: '06:30', expiresAt: '09:00', reward: { amount: 2 } });
  await guest.post('/api/v1/routines', { title: 'Feed the fish', memberIds: [guestKid.id], dayTypes: ['school'], showAt: '07:00', expiresAt: '08:00', reward: { amount: 1 } });
  await guest.post('/api/v1/events', { title: 'Swim', allDay: false, startDate: '2026-11-24', startTime: '16:00', endDate: '2026-11-24', endTime: '17:00', memberIds: [guestKid.id] });
  const memberIds = db.prepare('SELECT id FROM members WHERE household_id = ?').all(guestHouseholdId).map((r) => r.id);
  const deviceIds = db.prepare('SELECT id FROM devices WHERE household_id = ?').all(guestHouseholdId).map((r) => r.id);
  db.prepare('INSERT INTO fcm_tokens (id, member_id, device_id, token, created_at) VALUES (?, ?, ?, ?, ?)').run('fcm-1', memberIds[0], deviceIds[0], 'tok-1', app.nowIso());
  const ids = { householdIds: [guestHouseholdId], memberIds, deviceIds };
  assert.ok(leftovers(db, ids).length > 5);

  const { families } = (await admin.get('/api/v1/families')).json();
  assert.deepEqual(families.map((f) => [f.name, f.members, f.yours, f.hasOwner]), [['The Taibos', 2, true, true], ['The Okafors', 2, false, false]]);

  const res = await admin.delete(`/api/v1/families/${guestHouseholdId}`, { name: '  The Okafors ' });
  assert.equal(res.statusCode, 204, res.body);
  assert.deepEqual(leftovers(db, ids), []);
  assert.deepEqual((await admin.get('/api/v1/families')).json().families.map((f) => f.name), ['The Taibos']);

  // Their devices are strangers now, and see no family.
  for (const c of [guest, guestKid.device]) {
    assert.equal((await c.get('/api/v1/session')).json().household, null);
    assert.equal((await c.get('/api/v1/tasks')).statusCode, 401);
  }
  // The invite that made it stays, pointing at nothing.
  assert.equal((await admin.get('/api/v1/invites')).json().invites[0].family, null);
  const entry = (await admin.get('/api/v1/audit')).json().entries[0];
  assert.equal(entry.action, 'household.deleted');
  assert.equal(entry.target.name, 'The Okafors');
  assert.equal(entry.actor.name, 'Nahuel');
  // The owner's family is untouched.
  assert.equal((await admin.get('/api/v1/members')).json().members.find((m) => m.id === hostKid.id).name, 'Robin');
  assert.equal((await hostKid.device.get('/api/v1/tasks')).statusCode, 200);
});

test('a deleted family gets no evening summary, and its mail is ignored', async () => {
  // Without a delete, the evening pass mails Kim and her mail is hers.
  const kept = await twoFamilies();
  kept.clock.set('2026-11-23T20:00:00Z');
  tick(kept.app, kept.clock.now() - 60_000);
  assert.ok(kept.outbox.some((m) => m.to === KIM && !m.text.includes('code')));
  assert.ok(senderOf(kept.db, { authenticated: true, from: KIM }).member);

  const gone = await twoFamilies();
  assert.equal((await gone.admin.delete(`/api/v1/families/${gone.guestHouseholdId}`, { name: 'The Okafors' })).statusCode, 204);
  const before = gone.outbox.length;
  gone.clock.set('2026-11-23T20:00:00Z');
  tick(gone.app, gone.clock.now() - 60_000);
  assert.deepEqual(gone.outbox.slice(before).filter((m) => m.to === KIM), []);
  assert.deepEqual(senderOf(gone.db, { authenticated: true, from: KIM }), { member: null });
});

test('only the server owner may delete a family, with its exact name, and never their own', async () => {
  const { app, db, adminId, admin, hostKid, guest, guestHouseholdId, guestKid } = await twoFamilies();
  const otherAdmin = await addMemberWithDevice(app, admin, { name: 'Morgan', role: 'admin', color: '#6ca8ff', pin: '3141' });
  const parent = await addMemberWithDevice(app, admin, { name: 'Jo', role: 'parent', color: '#f4e3a1', pin: '5151' });
  const url = `/api/v1/families/${guestHouseholdId}`;
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM households').get().n;

  for (const [who, c] of [['admin', otherAdmin.device], ['parent', parent.device], ['kid', hostKid.device], ['guest admin', guest], ['guest kid', guestKid.device]]) {
    assert.equal((await c.get('/api/v1/families')).statusCode, 403, who);
    assert.equal((await c.delete(url, { name: 'The Okafors' })).statusCode, 403, who);
  }
  assert.equal((await client(app).delete(url, { name: 'The Okafors' })).statusCode, 401);

  assert.equal((await admin.delete('/api/v1/families/not-a-family', { name: 'The Okafors' })).statusCode, 404);
  const wrong = await admin.delete(url, { name: 'the okafors' });
  assert.equal(wrong.statusCode, 400);
  assert.equal(wrong.json().error, 'Type the family’s name exactly to delete it.');
  assert.equal((await admin.delete(url)).statusCode, 400);
  assert.equal((await admin.delete(url, { name: 'The Okafors', extra: 1 })).statusCode, 400);
  const hostId = db.prepare('SELECT household_id FROM members WHERE id = ?').get(adminId).household_id;
  assert.equal((await admin.delete(`/api/v1/families/${hostId}`, { name: 'The Taibos' })).statusCode, 409);
  assert.equal(count(), 2);

  // A family holding the server owner stays, even when it isn't the caller's.
  db.prepare('UPDATE members SET super_admin = 1 WHERE household_id = ?').run(guestHouseholdId);
  assert.equal((await admin.delete(url, { name: 'The Okafors' })).statusCode, 409);
  assert.equal(count(), 2);
});

test('each family’s all-done bonus is paid at its own midnight, and logged only in its own activity', async () => {
  const { app, clock, admin, hostKid, guest, guestKid } = await twoFamilies();
  const task = (memberId) => ({ memberId, date: '2026-11-23', title: 'Feed the cat', showAt: '00:00', expiresAt: '23:59', reward: { amount: 5 } });
  const hostTask = (await admin.post('/api/v1/tasks', task(hostKid.id))).json().task;
  const guestTask = (await guest.post('/api/v1/tasks', task(guestKid.id))).json().task;
  await hostKid.device.post(`/api/v1/tasks/${hostTask.id}/complete`);
  await guestKid.device.post(`/api/v1/tasks/${guestTask.id}/complete`);

  clock.set('2026-11-24T00:01:00Z'); // Tuesday in Lisbon, still Monday evening in Toronto
  tick(app, clock.now() - 30_000);
  const stars = async (c, id) => (await c.get(`/api/v1/rewards/members/${id}`)).json().points;
  assert.deepEqual([await stars(admin, hostKid.id), await stars(guest, guestKid.id)], [5, 15]);
  const bonuses = async (c) => (await c.get('/api/v1/audit')).json().entries.filter((e) => e.action === 'bonus.earned').map((e) => e.target.name);
  assert.deepEqual([await bonuses(admin), await bonuses(guest)], [[], ['Ari']]);

  clock.set('2026-11-24T05:01:00Z'); // and now in Toronto
  tick(app, clock.now() - 30_000);
  assert.deepEqual([await stars(admin, hostKid.id), await bonuses(admin)], [15, ['Robin']]);
});
