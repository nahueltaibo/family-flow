import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import { fcmSender, loadFcmAccount, notify, pushTopic } from '../src/notify.js';
import { tick } from '../src/scheduler.js';
import { addMemberWithDevice, client, fakeClock, joinDevice, setUpFamily, testApp } from './helpers.js';

const robin = { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468' };
const sam = { name: 'Sam', role: 'parent', color: '#f5c26b', pin: '1111' };
const sub = (n) => ({ endpoint: `https://push.example.com/send/${n}`, keys: { p256dh: 'BPk', auth: 'aa' } });

// Monday 2026-11-23 07:45 in Toronto.
async function family({ push, mailer = null, address = '142.250.1.1' } = {}) {
  const clock = fakeClock('2026-11-23T12:45:00Z');
  const sent = [];
  const pushFn = push ?? (async (s, payload, options) => { sent.push({ endpoint: s.endpoint, ...payload, ...options }); return 'ok'; });
  const net = { fetch: globalThis.fetch, lookup: async () => [{ address, family: 4 }] };
  const { app, db } = testApp({ now: clock.now, push: pushFn, vapidPublicKey: 'BPUBLIC', mailer, net });
  const { admin, adminId } = await setUpFamily(app);
  const kid = await addMemberWithDevice(app, admin, robin);
  const parent = await addMemberWithDevice(app, admin, sam);
  return { app, db, clock, admin, adminId, kid, parent, sent };
}

const bell = async (c) => (await c.get('/api/v1/notifications')).json();
const give = async (admin, memberId, extra = {}) => (await admin.post('/api/v1/tasks', {
  memberId, date: '2026-11-23', title: 'Feed the dog', showAt: '07:30', expiresAt: '09:00',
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
  // The kid only heard that the task was there.
  assert.deepEqual((await bell(kid.device)).notifications.map((n) => n.title), ['New task: “Feed the dog”']);
  assert.deepEqual(sent.map((s) => s.title), ['Robin did “Feed the dog”']);

  await admin.post(`/api/v1/tasks/${id}/review`, { decision: 'reject' });
  assert.equal((await bell(kid.device)).notifications[0].title, '“Feed the dog” was sent back');

  await admin.post('/api/v1/notifications/read');
  assert.equal((await bell(admin)).unread, 0);
});

test('a desktop push carries when it happened and a topic per kind, so a browser that was off gets the newest only', async () => {
  const { app, clock, admin, kid, sent } = await family();
  await admin.post('/api/v1/push/subscriptions', sub(1));
  const id = await give(admin, kid.id, { needsApproval: true });
  await kid.device.post(`/api/v1/tasks/${id}/complete`);
  await app.pendingPushes;
  assert.deepEqual(sent.map((s) => [s.kind, s.topic, s.at]), [['approval', 'ff-approval', clock.now()]]);
  assert.equal(pushTopic('a kind/with spaces and a very long name indeed'), 'ff-akindwithspacesandaverylongna');
  assert.match(pushTopic('x'.repeat(40)), /^[A-Za-z0-9_-]{1,32}$/);
});

/** Runs the service worker's push handler against a fake notification tray. */
function worker() {
  const listeners = {};
  const tray = [];
  const registration = {
    getNotifications: async ({ tag }) => tray.filter((n) => n.tag === tag),
    showNotification: async (title, options) => {
      const at = tray.findIndex((n) => n.tag === options.tag);
      if (at >= 0) tray.splice(at, 1);
      tray.push({ title, ...options });
    },
  };
  const self = { addEventListener: (type, fn) => { listeners[type] = fn; }, registration, location: { origin: 'https://ff.test' } };
  const clock = { now: Date.parse('2026-11-23T12:45:00Z') };
  const context = vm.createContext({ self, caches: {}, fetch: () => {}, URL, Response, Date: { now: () => clock.now } });
  vm.runInContext(fs.readFileSync(new URL('../web/sw.js', import.meta.url), 'utf8'), context);
  const push = async (data) => {
    let done;
    listeners.push({ data: { json: () => data }, waitUntil: (p) => { done = p; } });
    await done;
  };
  return { tray, push, clock };
}

test('the worker shows one notification for a burst of pushes, and only pops up for fresh news', async () => {
  const { tray, push, clock } = worker();
  await push({ title: 'Robin did “Feed the dog”', body: 'Waiting for your OK.', at: clock.now });
  assert.equal(tray.length, 1);
  assert.deepEqual([tray[0].title, tray[0].body, tray[0].renotify, tray[0].silent], ['Robin did “Feed the dog”', 'Waiting for your OK.', true, false]);

  // Thirty more right after: still one notification, counting them, and no more pop-ups.
  for (let i = 1; i <= 30; i += 1) await push({ title: `Update ${i}`, at: clock.now });
  assert.equal(tray.length, 1);
  assert.equal(tray[0].title, 'Family Flow: 31 updates');
  assert.equal(tray[0].body, 'Update 30\nUpdate 29\nUpdate 28\nUpdate 27\nand 27 more');
  assert.deepEqual([tray[0].renotify, tray[0].silent], [false, true]);

  // Something new a few minutes later pops up again, on the same notification.
  clock.now += 5 * 60_000;
  await push({ title: 'Sam asks for “Pick the movie”', at: clock.now });
  assert.deepEqual([tray.length, tray[0].title, tray[0].renotify], [1, 'Family Flow: 32 updates', true]);

  // Once it's dismissed, the count starts again; news from hours ago shows quietly.
  tray.length = 0;
  await push({ title: 'Old news', at: clock.now - 2 * 3600_000 });
  assert.deepEqual([tray[0].title, tray[0].renotify, tray[0].silent], ['Old news', false, true]);
  await push({});
  assert.equal(tray[0].title, 'Family Flow: 2 updates');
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
  assert.match(summaries[0].body, /Robin: 1 of 2 done, 1 missed, ★ 5/);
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

test('kids hear once per pass about the tasks that just showed up', async () => {
  const { app, clock, admin, kid, parent } = await family();
  clock.set('2026-11-23T11:50:00Z'); // 06:50
  await admin.post('/api/v1/routines', { title: 'Get dressed', memberIds: [kid.id], dayTypes: ['school'], showAt: '07:00', expiresAt: '08:45', reward: { amount: 5 } });
  await admin.post('/api/v1/routines', { title: 'Make the bed', memberIds: [kid.id], dayTypes: ['school'], showAt: '07:00', expiresAt: '08:45', reward: { amount: 2 } });
  await admin.post('/api/v1/routines', { title: 'Homework', memberIds: [kid.id], dayTypes: ['school'], showAt: '16:00', expiresAt: '18:00', reward: { amount: 3 } });
  let last = tick(app, clock.now());
  const tasks = async () => (await bell(kid.device)).notifications.filter((n) => n.kind === 'task');
  assert.deepEqual(await tasks(), []);

  clock.set('2026-11-23T12:01:00Z'); // 07:01
  last = tick(app, last);
  last = tick(app, last);
  assert.deepEqual((await tasks()).map((n) => [n.title, n.body]), [['2 new tasks', 'Get dressed, Make the bed']]);

  clock.set('2026-11-23T21:00:30Z'); // 16:00
  tick(app, last);
  assert.deepEqual((await tasks()).map((n) => [n.title, n.body])[0], ['New task: “Homework”', '★ 3']);
  assert.equal((await bell(parent.device)).notifications.filter((n) => n.kind === 'task').length, 0);
});

test('a task added after its show time is told about at once, and not again by the scheduler', async () => {
  const { app, clock, admin, kid } = await family();
  const from = clock.now();
  await give(admin, kid.id, { title: 'Brush teeth', showAt: '07:45' }); // it's 07:45 now
  await give(admin, kid.id, { title: 'Tidy up', showAt: '08:00' });
  tick(app, from);
  const titles = async () => (await bell(kid.device)).notifications.filter((n) => n.kind === 'task').map((n) => n.title);
  assert.deepEqual(await titles(), ['New task: “Brush teeth”']);
  clock.set('2026-11-23T13:00:30Z'); // 08:00
  tick(app, from + 30_000);
  assert.deepEqual(await titles(), ['New task: “Tidy up”', 'New task: “Brush teeth”']);
});

// An app with Firebase on, whose sends land in `sent`.
async function appFamily() {
  const sent = [];
  const clock = fakeClock('2026-11-23T12:45:00Z');
  const net = { fetch: globalThis.fetch, lookup: async () => [{ address: '142.250.1.1', family: 4 }] };
  const fcm = async (token, message, options = {}) => { sent.push({ token, ...message, ...options }); return token.includes('gone') ? 'gone' : 'ok'; };
  const { app, db } = testApp({ now: clock.now, fcm, net });
  const { admin, adminId } = await setUpFamily(app);
  const kid = await addMemberWithDevice(app, admin, robin);
  const parent = await addMemberWithDevice(app, admin, sam);
  const settle = async () => { await app.pendingPushes; await app.pendingSummaries; };
  return { app, db, clock, admin, adminId, kid, parent, sent, settle };
}
const token = (n) => `token-${n}-${'x'.repeat(40)}`;

test('the Android app registers its token, and a notice that isn’t a summary reaches it with its group and where a tap goes', async () => {
  const { app, db, admin, kid, parent, sent, settle } = await appFamily();
  assert.equal((await admin.get('/api/v1/push/key')).json().fcm, true);
  assert.equal((await parent.device.post('/api/v1/push/fcm', { token: 'bad token with spaces and more text' })).statusCode, 400);
  assert.equal((await parent.device.post('/api/v1/push/fcm', { token: token(1) })).statusCode, 201);
  assert.equal((await kid.device.post('/api/v1/push/fcm', { token: token(2) })).statusCode, 201);
  assert.equal((await kid.device.post('/api/v1/push/fcm', { token: token(2) })).statusCode, 201);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM fcm_tokens').get().n, 2);
  await settle();

  const id = await give(admin, kid.id, { needsApproval: true });
  await settle();
  await kid.device.post(`/api/v1/tasks/${id}/complete`);
  await settle();
  sent.length = 0;
  await admin.post(`/api/v1/tasks/${id}/review`, { decision: 'approve' });
  await settle();
  const review = sent.find((m) => m.kind === 'review');
  assert.deepEqual([review.token, review.title, review.channel, review.open], [token(2), '“Feed the dog” is approved', 'tasks', 'notifications']);
  // Approvals, requests, devices and new tasks only reach the app as summaries.
  assert.equal(sent.filter((m) => m.kind && m.kind !== 'review').length, 0);

  // The same phone, signed in as someone else, moves the token; a token Firebase forgot is dropped.
  await admin.post('/api/v1/push/fcm', { token: token(1) });
  assert.equal(db.prepare('SELECT member_id FROM fcm_tokens WHERE token = ?').get(token(1)).member_id, db.prepare("SELECT id FROM members WHERE role = 'admin'").get().id);
  assert.equal((await parent.device.delete(`/api/v1/push/fcm?token=${token(1)}`)).statusCode, 204);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM fcm_tokens WHERE token = ?').get(token(1)).n, 1);
  assert.equal((await admin.delete(`/api/v1/push/fcm?token=${token(1)}`)).statusCode, 204);
  await kid.device.post('/api/v1/push/fcm', { token: token('gone') });
  await settle();
  notify(app, { householdId: db.prepare('SELECT id FROM households').get().id, to: [kid.id], kind: 'test', title: 'Hello' });
  await settle();
  assert.deepEqual(db.prepare('SELECT token FROM fcm_tokens').all().map((r) => r.token), [token(2)]);
});

test('parents’ phones keep one Needs you summary while anything waits, and it clears when nothing does', async () => {
  const { db, admin, kid, parent, sent, settle } = await appFamily();
  await parent.device.post('/api/v1/push/fcm', { token: token('sam') });
  await kid.device.post('/api/v1/push/fcm', { token: token('robin') });
  await settle();
  // Turning on shows the current state at once: nothing yet.
  assert.deepEqual(sent.map((m) => [m.token.split('-')[1], m.type, m.channel]), [['sam', 'clear', 'needs'], ['robin', 'clear', 'tasks']]);
  const forSam = () => sent.filter((m) => m.token === token('sam'));

  sent.length = 0;
  const feed = await give(admin, kid.id, { needsApproval: true });
  const teeth = await give(admin, kid.id, { title: 'Brush teeth', needsApproval: true });
  await settle();
  await kid.device.post(`/api/v1/tasks/${feed}/complete`);
  await settle();
  assert.deepEqual(forSam().map((m) => [m.type, m.title, m.body, m.count, m.alert, m.collapseKey, m.open]),
    [['summary', 'Family needs you', 'Robin did “Feed the dog”', 1, 1, 'summary-needs', 'today']]);

  sent.length = 0;
  await kid.device.post(`/api/v1/tasks/${teeth}/complete`);
  await settle();
  assert.deepEqual(forSam().map((m) => [m.title, m.body, m.alert]), [['Family needs you · 2', 'Robin did “Feed the dog”\nRobin did “Brush teeth”', 1]]);

  // One handled: the summary shrinks without a buzz. A change that doesn't move it sends nothing.
  sent.length = 0;
  await admin.post(`/api/v1/tasks/${feed}/review`, { decision: 'approve' });
  await settle();
  assert.deepEqual(forSam().map((m) => [m.title, m.alert]), [['Family needs you', 0]]);
  sent.length = 0;
  const { item } = (await admin.post('/api/v1/rewards/catalog', { title: 'Pick the movie', cost: 1 })).json();
  await settle();
  assert.deepEqual(forSam(), []);

  // A reward request joins it; the last one handled clears it.
  await kid.device.post('/api/v1/rewards/requests', { catalogId: item.id });
  await settle();
  assert.deepEqual(forSam().map((m) => [m.body, m.alert]), [['Robin did “Brush teeth”\nRobin asks for “Pick the movie”', 1]]);
  sent.length = 0;
  await admin.post(`/api/v1/tasks/${teeth}/review`, { decision: 'approve' });
  const request = db.prepare("SELECT id FROM redemptions WHERE status = 'pending'").get();
  assert.equal((await admin.post(`/api/v1/rewards/requests/${request.id}/decision`, { decision: 'approve' })).statusCode, 200);
  await settle();
  assert.deepEqual(forSam().map((m) => m.type).at(-1), 'clear');
});

test('only admins’ summaries carry devices asking to join', async () => {
  const { app, admin, kid, parent, sent, settle } = await appFamily();
  await admin.post('/api/v1/push/fcm', { token: token('admin') });
  await parent.device.post('/api/v1/push/fcm', { token: token('sam') });
  await settle();
  sent.length = 0;
  const { device: tablet } = await joinDevice(app, admin, 'Kitchen tablet', { memberIds: [parent.id] });
  await tablet.post('/api/v1/devices/request', { memberId: kid.id });
  await settle();
  assert.deepEqual(sent.filter((m) => m.type === 'summary').map((m) => [m.token.split('-')[1], m.body]), [['admin', '“Kitchen tablet” asks for access for Robin']]);
});

test('a kid’s phone keeps one summary of the tasks still to do, kept current by the scheduler as they open and close', async () => {
  const { app, db, clock, admin, kid, sent, settle } = await appFamily();
  clock.set('2026-11-23T11:50:00Z'); // 06:50
  await admin.post('/api/v1/routines', { title: 'Get dressed', memberIds: [kid.id], dayTypes: ['school'], showAt: '07:00', expiresAt: '08:45', reward: { amount: 5 } });
  await admin.post('/api/v1/routines', { title: 'Make the bed', memberIds: [kid.id], dayTypes: ['school'], showAt: '07:00', expiresAt: '08:00', reward: { amount: 2 } });
  await kid.device.post('/api/v1/push/fcm', { token: token('robin') });
  let last = tick(app, clock.now());
  await settle();
  sent.length = 0;

  clock.set('2026-11-23T12:01:00Z'); // 07:01
  last = tick(app, last);
  await settle();
  last = tick(app, last);
  await settle();
  assert.deepEqual(sent.map((m) => [m.type, m.title, m.body, m.alert, m.channel]), [['summary', '2 tasks to do', 'Make the bed, Get dressed', 1, 'tasks']]);

  sent.length = 0;
  const dressed = db.prepare("SELECT id FROM tasks WHERE title = 'Get dressed'").get();
  assert.equal((await kid.device.post(`/api/v1/tasks/${dressed.id}/complete`)).statusCode, 200);
  await settle();
  assert.deepEqual(sent.map((m) => [m.title, m.alert]), [['1 task to do', 0]]);

  // The last one closes untouched: the summary goes.
  sent.length = 0;
  clock.set('2026-11-23T13:00:30Z'); // 08:00
  tick(app, last);
  await settle();
  assert.deepEqual(sent.map((m) => m.type), ['clear']);
});

test('without a Firebase account, the app is told its notifications are off', async () => {
  const { app } = testApp();
  const { admin } = await setUpFamily(app);
  assert.equal((await admin.get('/api/v1/push/key')).json().fcm, false);
  assert.equal((await admin.post('/api/v1/push/fcm', { token: `token-${'x'.repeat(40)}` })).statusCode, 503);
});

test('the FCM sender signs in as the service account, keeps the access token, and spots forgotten tokens', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const account = { project_id: 'family-flow-test', client_email: 'push@family-flow-test.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  const calls = [];
  const replies = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const [status, body] = replies.shift();
    return new Response(JSON.stringify(body), { status });
  };
  const clock = fakeClock();
  const send = fcmSender(account, { fetch, now: clock.now });

  replies.push([200, { access_token: 'AT1', expires_in: 3600 }], [200, { name: 'x' }]);
  assert.equal(await send('tok', { title: 'Hi', body: null, kind: 'task' }), 'ok');
  const assertion = new URLSearchParams(calls[0].init.body).get('assertion');
  const [head, claims, signature] = assertion.split('.');
  assert.ok(createVerify('RSA-SHA256').update(`${head}.${claims}`).verify(publicKey, signature, 'base64url'));
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).iss, account.client_email);
  assert.equal(calls[1].url, 'https://fcm.googleapis.com/v1/projects/family-flow-test/messages:send');
  assert.equal(calls[1].init.headers.authorization, 'Bearer AT1');
  assert.deepEqual(JSON.parse(calls[1].init.body).message, { token: 'tok', data: { title: 'Hi', kind: 'task' }, android: { priority: 'HIGH', ttl: '43200s' } });

  // The access token is reused, and a 401 gets a fresh one once.
  replies.push([401, {}], [200, { access_token: 'AT2', expires_in: 3600 }], [200, {}]);
  assert.equal(await send('tok', { title: 'Again' }), 'ok');
  assert.deepEqual(calls.slice(2).map((c) => c.init.headers?.authorization ?? 'sign-in'), ['Bearer AT1', 'sign-in', 'Bearer AT2']);

  replies.push([404, { error: { status: 'NOT_FOUND' } }]);
  assert.equal(await send('old', { title: 'x' }), 'gone');
  replies.push([400, { error: { details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }] } }]);
  assert.equal(await send('old', { title: 'x' }), 'gone');
  replies.push([500, {}]);
  await assert.rejects(send('tok', { title: 'x' }), /FCM 500/);

  // Near the end of its hour, it signs in again.
  clock.add(59);
  replies.push([200, { access_token: 'AT3', expires_in: 3600 }], [200, {}]);
  await send('tok', { title: 'Later' });
  assert.equal(calls.at(-1).init.headers.authorization, 'Bearer AT3');
});

test('the Firebase account comes from FF_FCM_SERVICE_ACCOUNT', () => {
  assert.equal(loadFcmAccount({}), null);
  assert.throws(() => loadFcmAccount({ FF_FCM_SERVICE_ACCOUNT: 'nope' }), /key file/);
  assert.throws(() => loadFcmAccount({ FF_FCM_SERVICE_ACCOUNT: '{"project_id":"p"}' }), /client_email/);
  assert.equal(loadFcmAccount({ FF_FCM_SERVICE_ACCOUNT: '{"project_id":"p","client_email":"e","private_key":"k"}' }).project_id, 'p');
});
