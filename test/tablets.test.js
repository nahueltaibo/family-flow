import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tick } from '../src/scheduler.js';
import { addMemberWithDevice, client, fakeClock, joinDevice, setUpFamily, testApp } from './helpers.js';

const robin = { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468' };
const jo = { name: 'Jo', role: 'kid', color: '#d7a6f5', pin: '1357' };
const settings = { enabled: true, limit: 60, bedStart: null, bedEnd: null };

// Monday 2026-11-23 16:00 in Toronto (UTC-5).
async function family({ setup = {}, start = '2026-11-23T21:00:00Z' } = {}) {
  const clock = fakeClock(start);
  const { app, db } = testApp({ now: clock.now });
  const { admin } = await setUpFamily(app);
  const kid = await addMemberWithDevice(app, admin, robin);
  const { deviceId } = db.prepare('SELECT device_id AS deviceId FROM device_members WHERE member_id = ?').get(kid.id);
  const put = (body = {}, id = kid.id) => admin.put(`/api/v1/tablets/${id}`, { ...settings, deviceId, ...body });
  assert.equal((await put(setup)).statusCode, 200);
  const task = async (stars, extra = {}) => (await admin.post('/api/v1/tasks', {
    memberId: kid.id, date: '2026-11-23', title: 'Dishes', showAt: '00:00', expiresAt: '23:59', reward: { amount: stars }, ...extra,
  })).json().task.id;
  const done = async (stars, extra) => {
    const id = await task(stars, extra);
    assert.equal((await kid.device.post(`/api/v1/tasks/${id}/complete`)).statusCode, 200);
    return id;
  };
  const mine = async () => (await kid.device.get('/api/v1/tablets')).json().tablets[0];
  const stars = async () => (await kid.device.get(`/api/v1/rewards/members/${kid.id}`)).json().points;
  const claim = () => kid.device.post('/api/v1/tablets/claim');
  const report = async (body = {}) => (await kid.device.post('/api/v1/tablets/device', {
    date: '2026-11-23', usedSeconds: 0, screenOn: true, counting: true, canLock: true, ...body,
  })).json();
  return { app, db, clock, admin, kid, deviceId, put, task, done, mine, stars, claim, report };
}

test('a kid turns the stars earned so far into minutes, one for one', async () => {
  const f = await family();
  assert.equal((await f.mine()).lock, 'empty');
  const none = await f.claim();
  assert.equal(none.statusCode, 409);
  assert.match(none.json().error, /Do a task/);

  await f.done(25);
  await f.done(15);
  let t = await f.mine();
  assert.deepEqual([t.claimable, t.claimed, t.remainingSeconds, t.lock], [40, 0, 0, 'empty']);

  assert.equal((await f.claim()).json().minutes, 40);
  t = await f.mine();
  assert.deepEqual([t.claimable, t.claimed, t.remainingSeconds, t.lock], [0, 40, 2400, null]);
  assert.equal(await f.stars(), 0);
});

test('stars earned after asking add on up to the bar, and the rest are saved', async () => {
  const f = await family();
  await f.done(40);
  await f.claim();
  await f.report({ usedSeconds: 600 });
  await f.done(35);
  const t = await f.mine();
  assert.equal(t.claimed, 60);
  assert.equal(t.remainingSeconds, 50 * 60);
  assert.equal(await f.stars(), 15);
});

test('time up locks it, and new stars open it again without asking', async () => {
  const f = await family();
  await f.done(10);
  await f.claim();
  assert.equal((await f.report({ usedSeconds: 600 })).grantedSeconds, 600);
  assert.equal((await f.mine()).lock, 'empty');
  await f.done(5);
  const t = await f.mine();
  assert.deepEqual([t.lock, t.remainingSeconds], [null, 300]);
});

test('a tick taken back takes its minutes from what is left, never minutes already used', async () => {
  const f = await family();
  const a = await f.done(20);
  const b = await f.done(20);
  await f.claim();
  await f.kid.device.post(`/api/v1/tasks/${a}/undo`);
  assert.deepEqual([(await f.mine()).remainingSeconds, await f.stars()], [1200, 0]);

  await f.report({ usedSeconds: 15 * 60 });
  await f.kid.device.post(`/api/v1/tasks/${b}/undo`);
  const t = await f.mine();
  assert.equal(t.remainingSeconds, 0);
  assert.equal(t.claimed, 15);
  // The 15 used minutes stay paid for.
  assert.equal(await f.stars(), -15);
});

test('a task that needs approval fills the bar once a parent approves it', async () => {
  const f = await family();
  const id = await f.done(30, { needsApproval: true });
  assert.equal((await f.mine()).claimable, 0);
  await f.admin.post(`/api/v1/tasks/${id}/review`, { decision: 'approve' });
  assert.equal((await f.mine()).claimable, 30);
});

test('stars from before today, and stars promised in the shop, are not minutes', async () => {
  const f = await family();
  await f.admin.post('/api/v1/rewards/ledger', { memberId: f.kid.id, amount: 50 });
  assert.equal((await f.mine()).claimable, 0);

  await f.done(20);
  await f.admin.post('/api/v1/rewards/ledger', { memberId: f.kid.id, amount: -50 });
  const { items } = (await f.kid.device.get('/api/v1/rewards/catalog')).json();
  await f.kid.device.post('/api/v1/rewards/requests', { catalogId: items.find((i) => i.cost === 15).id });
  assert.equal((await f.mine()).claimable, 5);
});

test('a new day starts empty, and unasked stars stay saved', async () => {
  const f = await family();
  await f.done(30);
  await f.claim();
  await f.done(40); // 30 more to the bar, 10 saved
  f.clock.set('2026-11-24T05:00:00Z'); // midnight in Toronto
  const t = await f.mine();
  assert.deepEqual([t.claimed, t.claimable, t.remainingSeconds, t.lock], [0, 0, 0, 'empty']);
  assert.equal(await f.stars(), 10);
  // Yesterday's count, sent late, changes nothing today.
  await f.report({ usedSeconds: 900 });
  assert.equal((await f.mine()).usedSeconds, 0);
});

test('bedtime locks it with minutes left, across midnight', async () => {
  const f = await family({ setup: { bedStart: '20:30', bedEnd: '07:00' } });
  await f.done(40);
  await f.claim();
  assert.equal((await f.mine()).lock, null);
  f.clock.set('2026-11-24T01:30:00Z'); // 20:30
  assert.equal((await f.mine()).lock, 'bedtime');
  // A parent's lock at bedtime shows, so they can take it off again before morning.
  assert.equal((await f.admin.post(`/api/v1/tablets/${f.kid.id}/lock`, { locked: true })).json().tablet.parentLocked, true);
  assert.equal((await f.admin.post(`/api/v1/tablets/${f.kid.id}/lock`, { locked: false })).json().tablet.parentLocked, false);
  const refused = await f.claim();
  assert.equal(refused.statusCode, 409);
  assert.match(refused.json().error, /bedtime/);
  assert.equal((await f.admin.post(`/api/v1/tablets/${f.kid.id}/minutes`, { minutes: 15 })).statusCode, 409);
  const lock = await f.report();
  assert.deepEqual(lock.bedtime, { from: Date.parse('2026-11-24T01:30:00Z'), to: Date.parse('2026-11-24T12:00:00Z') });
  f.clock.set('2026-11-24T11:59:00Z');
  assert.equal((await f.mine()).lock, 'bedtime');
  f.clock.set('2026-11-24T12:00:00Z');
  assert.equal((await f.mine()).lock, 'empty');
});

test('a parent locks, unlocks and adds minutes', async () => {
  const f = await family();
  await f.done(20);
  await f.claim();
  await f.admin.post(`/api/v1/tablets/${f.kid.id}/lock`, { locked: true });
  assert.equal((await f.mine()).lock, 'parent');
  assert.equal((await f.report()).parentLocked, true);
  const refused = await f.claim();
  assert.equal(refused.statusCode, 409);
  assert.match(refused.json().error, /parent locked/);
  await f.admin.post(`/api/v1/tablets/${f.kid.id}/lock`, { locked: false });
  await f.admin.post(`/api/v1/tablets/${f.kid.id}/minutes`, { minutes: 15 });
  const t = await f.mine();
  assert.deepEqual([t.lock, t.extra, t.remainingSeconds], [null, 15, 35 * 60]);
  assert.equal(await f.stars(), 0);
  const log = (await f.admin.get('/api/v1/audit')).json().entries.map((e) => e.action);
  for (const action of ['tablet.settings', 'tablet.asked', 'tablet.locked', 'tablet.unlocked', 'tablet.minutes']) assert.ok(log.includes(action), action);
});

test('the lock keeps the highest count, and can ask for the minutes itself', async () => {
  const f = await family();
  await f.done(20);
  const claimed = (await f.kid.device.post('/api/v1/tablets/device/claim')).json();
  assert.deepEqual([claimed.on, claimed.name, claimed.grantedSeconds], [true, 'Robin', 1200]);
  await f.report({ usedSeconds: 300 });
  assert.equal((await f.report({ usedSeconds: 100 })).usedSeconds, 300);
  // Never past what was granted.
  assert.equal((await f.report({ usedSeconds: 5000 })).usedSeconds, 1200);
  // Signing out leaves the lock on: it speaks as the device.
  await f.kid.device.delete('/api/v1/session');
  assert.equal((await f.report()).on, true);
});

test('counting shows only while reports are fresh', async () => {
  const f = await family();
  await f.done(20);
  await f.claim();
  await f.report();
  assert.equal((await f.mine()).counting, true);
  await f.report({ counting: false, screenOn: false });
  assert.equal((await f.mine()).counting, false);
  await f.report();
  f.clock.add(2);
  assert.equal((await f.mine()).counting, false);
});

test('parents hear once when the lock is turned off or goes quiet, and not when the screen is off', async () => {
  const f = await family();
  const notices = async () => (await f.admin.get('/api/v1/notifications')).json().notifications.filter((n) => n.kind === 'tablet').map((n) => n.title);
  assert.equal((await f.mine()).setup, 'waiting');
  await f.report({ canLock: false });
  assert.equal((await f.mine()).setup, 'not-allowed');
  assert.deepEqual(await notices(), []);
  await f.report();
  await f.report({ canLock: false });
  await f.report({ canLock: false });
  assert.deepEqual(await notices(), ['The lock on Robin’s tablet was turned off']);

  await f.report({ screenOn: false });
  f.clock.add(60);
  tick(f.app, f.clock.now());
  assert.equal((await notices()).length, 1);
  await f.report();
  // Long enough for the app's own alarm to bring a stopped lock back first.
  f.clock.add(4);
  tick(f.app, f.clock.now());
  assert.equal((await notices()).length, 1);
  f.clock.add(2);
  tick(f.app, f.clock.now());
  tick(f.app, f.clock.now());
  assert.deepEqual((await notices()).length, 2);
  assert.equal((await f.mine()).setup, 'quiet');
  await f.report();
  assert.equal((await f.mine()).setup, 'ok');
});

test('only parents set a tablet up or control it, and only their own family’s', async () => {
  const f = await family();
  const other = await addMemberWithDevice(f.app, f.admin, jo);
  for (const [method, path, body] of [
    ['put', `/api/v1/tablets/${f.kid.id}`, { ...settings, deviceId: f.deviceId }],
    ['post', `/api/v1/tablets/${f.kid.id}/lock`, { locked: false }],
    ['post', `/api/v1/tablets/${f.kid.id}/minutes`, { minutes: 15 }],
  ]) {
    assert.equal((await f.kid.device[method](path, body)).statusCode, 403, path);
    assert.equal((await client(f.app)[method](path, body)).statusCode, 401, path);
    assert.equal((await f.admin[method](path.replace(f.kid.id, 'nobody'), body)).statusCode, 404, path);
  }
  assert.equal((await client(f.app).post('/api/v1/tablets/device', { usedSeconds: 0, screenOn: true, counting: true, canLock: true })).statusCode, 401);
  assert.equal((await client(f.app).post('/api/v1/tablets/claim')).statusCode, 401);

  // A kid sees only their own; Jo's lock is off.
  const theirs = (await other.device.get('/api/v1/tablets')).json().tablets;
  assert.deepEqual(theirs.map((t) => [t.memberId, t.enabled]), [[other.id, false]]);
  assert.equal((await other.device.post('/api/v1/tablets/claim')).statusCode, 409);
  assert.equal((await f.admin.post(`/api/v1/tablets/${other.id}/lock`, { locked: true })).statusCode, 409);
  // Jo's device isn't Robin's tablet, so it gets nothing and can't spend Robin's stars.
  assert.deepEqual((await other.device.post('/api/v1/tablets/device', { usedSeconds: 0, screenOn: true, counting: true, canLock: true })).json(), { on: false });
  assert.equal((await other.device.post('/api/v1/tablets/device/claim')).statusCode, 409);

  // Another family's kid looks like no kid at all.
  f.db.prepare("INSERT INTO households (id, name, timezone, created_at) VALUES ('h2', 'Others', 'America/Toronto', '2026-01-01')").run();
  f.db.prepare("INSERT INTO members (id, household_id, name, role, color, pin_hash, created_at) VALUES ('k2', 'h2', 'Sam', 'kid', '#fff', 'x', '2026-01-01')").run();
  assert.equal((await f.put({}, 'k2')).statusCode, 404);
  assert.equal((await f.admin.post('/api/v1/tablets/k2/lock', { locked: true })).statusCode, 404);
});

test('settings refuse half a bedtime, a missing or wrong tablet, and a silly limit', async () => {
  const f = await family();
  const other = await addMemberWithDevice(f.app, f.admin, jo);
  assert.equal((await f.put({ bedStart: '20:30' })).statusCode, 400);
  assert.equal((await f.put({ bedStart: '20:30', bedEnd: '20:30' })).statusCode, 400);
  assert.equal((await f.put({ bedStart: '25:00', bedEnd: '07:00' })).statusCode, 400);
  assert.equal((await f.put({ deviceId: null })).statusCode, 400);
  assert.equal((await f.put({ deviceId: 'nope' })).statusCode, 404);
  assert.equal((await f.put({ limit: 0 })).statusCode, 400);
  assert.equal((await f.put({}, other.id)).statusCode, 404);
  // Both kids use this one, but it's Robin's tablet.
  const { deviceId } = await joinDevice(f.app, f.admin, 'Shared tablet', { memberIds: [f.kid.id, other.id] });
  assert.equal((await f.put({ deviceId })).statusCode, 200);
  const taken = await f.put({ deviceId }, other.id);
  assert.equal(taken.statusCode, 409);
  assert.match(taken.json().error, /Robin/);
  // With Robin's lock off, the sibling can have it.
  assert.equal((await f.put({ enabled: false, deviceId })).statusCode, 200);
  assert.equal((await f.put({ deviceId }, other.id)).statusCode, 200);
});

test('turning the lock off, or the kid’s access to the device, lets the tablet go', async () => {
  const f = await family();
  assert.equal((await f.report()).on, true);
  await f.put({ enabled: false });
  assert.deepEqual(await f.report(), { on: false });
  assert.equal((await f.mine()).deviceId, null);
  await f.put();
  assert.equal((await f.mine()).setup, 'waiting');
  await f.admin.post(`/api/v1/devices/${f.deviceId}/members/${f.kid.id}`, { decision: 'reject' });
  assert.deepEqual(await f.report(), { on: false });
  // Parents see that the lock has no tablet, not that all is well.
  const { tablets } = (await f.admin.get('/api/v1/tablets')).json();
  assert.equal(tablets.find((t) => t.memberId === f.kid.id).setup, 'no-device');
});
