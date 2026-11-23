import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notify } from '../src/notify.js';
import { tick } from '../src/scheduler.js';
import { addMemberWithDevice, client, fakeClock, joinDevice, setUpFamily, testApp } from './helpers.js';

const robin = { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468' };
const sam = { name: 'Sam', role: 'parent', color: '#f5c26b', pin: '1111' };
const sub = (n) => ({ endpoint: `https://push.example.com/send/${n}`, keys: { p256dh: 'BPk', auth: 'aa' } });

// Monday 2026-11-23 07:45 in Toronto.
async function family({ push, mailer = null, address = '142.250.1.1' } = {}) {
  const clock = fakeClock('2026-11-23T12:45:00Z');
  const sent = [];
  const pushFn = push ?? (async (s, payload) => { sent.push({ endpoint: s.endpoint, ...payload }); return 'ok'; });
  const net = { fetch: globalThis.fetch, lookup: async () => [{ address, family: 4 }] };
  const { app, db } = testApp({ now: clock.now, push: pushFn, vapidPublicKey: 'BPUBLIC', mailer, net });
  const { admin, adminId } = await setUpFamily(app);
  const kid = await addMemberWithDevice(app, admin, robin);
  const parent = await addMemberWithDevice(app, admin, sam);
  return { app, db, clock, admin, adminId, kid, parent, sent };
}

const bell = async (c) => (await c.get('/api/v1/notifications')).json();
const give = async (admin, memberId, extra = {}) => (await admin.post('/api/v1/tasks', {
  memberId, date: '2026-11-23', title: 'Feed the dog', showAt: '07:30', dueAt: '08:00', expiresAt: '09:00',
  reward: { amount: 5 }, ...extra,
})).json().task.id;

test('a task waiting for approval reaches every parent, and the review reaches the kid', async () => {
  const { app, admin, kid, parent, sent } = await family();
  await admin.post('/api/v1/notifications/read'); // the device requests from setting up
  assert.equal((await admin.post('/api/v1/push/subscriptions', sub(1))).statusCode, 201);
  const id = await give(admin, kid.id, { needsApproval: true });
  await kid.device.post(`/api/v1/tasks/${id}/complete`);
  await app.pendingPushes;

  const mine = await bell(admin);
  assert.equal(mine.notifications[0].title, 'Robin did “Feed the dog”');
  assert.equal(mine.unread, 1);
  assert.equal((await bell(parent.device)).notifications[0].kind, 'approval');
  assert.equal((await bell(kid.device)).unread, 0);
  assert.deepEqual(sent.map((s) => s.title), ['Robin did “Feed the dog”']);

  await admin.post(`/api/v1/tasks/${id}/review`, { decision: 'reject' });
  assert.equal((await bell(kid.device)).notifications[0].title, '“Feed the dog” was sent back');

  await admin.post('/api/v1/notifications/read');
  assert.equal((await bell(admin)).unread, 0);
});

test('reward requests reach parents, and device requests reach admins only', async () => {
  const { app, admin, kid, parent } = await family();
  await kid.device.post(`/api/v1/tasks/${await give(admin, kid.id)}/complete`);
  const item = (await admin.post('/api/v1/rewards/catalog', { title: 'Pick the movie', cost: 5 })).json().item;
  await kid.device.post('/api/v1/rewards/requests', { catalogId: item.id });
  assert.equal((await bell(parent.device)).notifications[0].title, 'Robin asks for “Pick the movie”');

  const { device: tablet } = await joinDevice(app, admin, 'Kitchen tablet', { memberIds: [parent.id] });
  await tablet.post('/api/v1/devices/request', { memberId: kid.id });
  assert.equal((await bell(admin)).notifications[0].title, '“Kitchen tablet” asks for access for Robin');
  assert.notEqual((await bell(parent.device)).notifications[0].kind, 'device');
});

test('the scheduler tells parents once about the tasks each kid missed', async () => {
  const { app, clock, admin, kid, parent } = await family();
  await give(admin, kid.id);
  await give(admin, kid.id, { title: 'Brush teeth' });
  const from = clock.now();
  clock.set('2026-11-23T14:05:00Z'); // 09:05, both expired
  tick(app, from);
  tick(app, clock.now());
  const missed = (await bell(parent.device)).notifications.filter((n) => n.kind === 'missed');
  assert.deepEqual(missed.map((n) => [n.title, n.body]), [['Robin missed 2 tasks', 'Feed the dog, Brush teeth']]);
});

test('push needs a public https address, and a gone subscription is dropped', async () => {
  const { app, db, admin } = await family({ push: async () => 'gone' });
  assert.equal((await admin.get('/api/v1/push/key')).json().publicKey, 'BPUBLIC');
  assert.equal((await admin.post('/api/v1/push/subscriptions', { ...sub(2), endpoint: 'http://push.example.com/x' })).statusCode, 400);
  assert.equal((await admin.post('/api/v1/push/subscriptions', { ...sub(2), extra: 1 })).statusCode, 400);
  assert.equal((await admin.post('/api/v1/push/subscriptions', sub(2))).statusCode, 201);

  notify(app, { householdId: db.prepare('SELECT id FROM households').get().id, to: 'admins', kind: 'test', title: 'Hello' });
  await app.pendingPushes;
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n, 0);

  await admin.post('/api/v1/push/subscriptions', sub(3));
  assert.equal((await admin.delete(`/api/v1/push/subscriptions?endpoint=${encodeURIComponent(sub(3).endpoint)}`)).statusCode, 204);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n, 0);

  const local = await family({ address: '192.168.1.5' });
  assert.equal((await local.admin.post('/api/v1/push/subscriptions', sub(4))).statusCode, 400);
});

test('the evening summary goes once to each parent, by bell and confirmed email', async () => {
  const outbox = [];
  const { app, db, clock, admin, adminId, kid, parent } = await family({ mailer: async (m) => { outbox.push(m); } });
  db.prepare("UPDATE members SET email = 'nahuel@example.com', email_verified_at = '2026-11-01T00:00:00Z' WHERE id = ?").run(adminId);
  const done = await give(admin, kid.id);
  await give(admin, kid.id, { title: 'Brush teeth' });
  await kid.device.post(`/api/v1/tasks/${done}/complete`);
  await admin.post('/api/v1/events', { title: 'Swim class', allDay: false, startDate: '2026-11-24', startTime: '16:00', endDate: '2026-11-24', endTime: '17:00', memberIds: [kid.id] });

  assert.equal((await parent.device.put('/api/v1/household/summary', { time: '18:00' })).statusCode, 403);
  assert.equal((await admin.put('/api/v1/household/summary', { time: '18:00' })).statusCode, 200);

  clock.set('2026-11-23T22:30:00Z'); // 17:30, before the summary time
  tick(app, clock.now() - 30_000);
  assert.equal((await bell(admin)).notifications.filter((n) => n.kind === 'summary').length, 0);

  clock.set('2026-11-23T23:01:00Z'); // 18:01
  tick(app, clock.now() - 30_000);
  tick(app, clock.now());
  const summaries = (await bell(admin)).notifications.filter((n) => n.kind === 'summary');
  assert.equal(summaries.length, 1);
  assert.match(summaries[0].body, /Robin: 1 of 2 on time, 1 missed, ★ 5/);
  assert.match(summaries[0].body, /4:00 PM: Swim class \(Robin\)/);
  assert.equal((await bell(parent.device)).notifications.filter((n) => n.kind === 'summary').length, 1);
  assert.equal((await bell(kid.device)).notifications.filter((n) => n.kind === 'summary').length, 0);
  assert.deepEqual(outbox.map((m) => m.to), ['nahuel@example.com']);

  await admin.put('/api/v1/notifications/preferences', { summaryEmail: false });
  assert.equal((await bell(admin)).summaryEmail, false);
});

test('notices move to the archive after a day and are gone a month later', async () => {
  const { app, clock, admin, kid, parent } = await family();
  await admin.post('/api/v1/notifications/read');
  const item = (await admin.post('/api/v1/rewards/catalog', { title: 'Cake', cost: 5 })).json().item;
  await kid.device.post(`/api/v1/tasks/${await give(admin, kid.id)}/complete`);
  await kid.device.post('/api/v1/rewards/requests', { catalogId: item.id });
  const fresh = await bell(admin);
  assert.equal(fresh.unread, 1);
  assert.equal(fresh.archivedCount, 0);

  // Archiving by hand marks it read too; someone else's notice can't be archived.
  const other = (await bell(parent.device)).notifications[0].id;
  assert.equal((await admin.post(`/api/v1/notifications/${other}/archive`)).statusCode, 404);
  const mine = fresh.notifications[0].id;
  assert.equal((await admin.post(`/api/v1/notifications/${mine}/archive`)).statusCode, 200);
  assert.equal((await admin.post(`/api/v1/notifications/${mine}/archive`)).statusCode, 404);
  const after = await bell(admin);
  assert.deepEqual([after.unread, after.archivedCount], [0, 1]);
  assert.ok(!after.notifications.some((n) => n.id === mine));
  assert.equal((await admin.get('/api/v1/notifications?archived=true')).json().notifications[0].id, mine);

  // A day later the parent's untouched notice is archived on its own, unread count and all.
  clock.add(24 * 60 + 1);
  const later = await bell(parent.device);
  assert.equal(later.unread, 0);
  assert.ok(later.archivedCount >= 1);
  assert.ok((await parent.device.get('/api/v1/notifications?archived=true')).json().notifications.some((n) => n.id === other));

  // The scheduler does the same, and 30 days in the archive deletes them.
  clock.add(30 * 24 * 60);
  tick(app, clock.now() - 30_000);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM notifications').get().n, 0);
});
