import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACTIONS } from '../src/permissions.js';
import { readFileSync } from 'node:fs';
import { rateLimiter } from '../src/ratelimit.js';
import { deviceKind } from '../src/auth.js';
import { addMemberWithDevice, client, fakeClock, joinDevice, setUpFamily, testApp, validSetup } from './helpers.js';

const kid = { name: 'Mia', role: 'kid', color: '#7fd1ae', pin: '2468' };

test('setup signs the admin in on the device that ran it', async () => {
  const { app } = testApp();
  const { admin } = await setUpFamily(app);
  const session = (await admin.get('/api/v1/session')).json();
  assert.equal(session.member.role, 'admin');
  assert.equal(session.members[0].access, 'approved');
  assert.equal(session.claimable, false);
});

test('a new device sees no names until an admin types in its code', async () => {
  const { app } = testApp();
  const { admin } = await setUpFamily(app);
  const mia = (await admin.post('/api/v1/members', kid)).json().member;

  const tablet = client(app, { remoteAddress: '203.0.113.7' });
  const before = (await tablet.get('/api/v1/session')).json();
  assert.deepEqual([before.household, before.members, before.claimable, before.join], [null, [], false, null]);
  // Unknown device: no PIN check at all, so it can't guess or lock anyone out.
  assert.equal((await tablet.post('/api/v1/session', { memberId: mia.id, pin: '2468' })).statusCode, 401);
  // Picking a person by id no longer works for a new device; it joins with a code.
  assert.equal((await tablet.post('/api/v1/devices/request', { memberId: mia.id, deviceName: 'Mia tablet' })).statusCode, 401);
  assert.equal((await tablet.post('/api/v1/devices/join', { deviceName: 'Mia tablet', extra: 1 })).statusCode, 400);

  const asked = await tablet.post('/api/v1/devices/join', { deviceName: 'Mia tablet' });
  assert.equal(asked.statusCode, 202);
  const { code } = asked.json().join;
  assert.match(code, /^\d{6}$/);
  // Asking again keeps the same code; the device still learns nothing and has no device yet.
  assert.equal((await tablet.post('/api/v1/devices/join', {})).json().join.code, code);
  const waiting = (await tablet.get('/api/v1/session')).json();
  assert.deepEqual([waiting.household, waiting.members, waiting.device, waiting.join.code, waiting.join.name], [null, [], null, code, 'Mia tablet']);
  assert.equal((await tablet.get('/api/v1/members')).statusCode, 401);
  assert.equal((await tablet.get('/api/v1/stream')).statusCode, 401);
  assert.ok(!JSON.stringify((await admin.get('/api/v1/devices')).json()).includes('Mia tablet'));

  // Only an admin pairs, with the right code, for people of their own family.
  assert.equal((await tablet.post('/api/v1/devices/pair', { code, memberIds: [mia.id] })).statusCode, 401);
  const parent = await addMemberWithDevice(app, admin, { name: 'Sam', role: 'parent', color: '#f2a65a', pin: '1357' });
  assert.equal((await parent.device.post('/api/v1/devices/pair', { code, memberIds: [mia.id] })).statusCode, 403);
  assert.equal((await admin.post('/api/v1/devices/pair', { code: code === '000000' ? '000001' : '000000', memberIds: [mia.id] })).statusCode, 404);
  assert.equal((await admin.post('/api/v1/devices/pair', { code: '12ab56', memberIds: [mia.id] })).statusCode, 400);
  assert.equal((await admin.post('/api/v1/devices/pair', { code })).statusCode, 400);
  assert.equal((await admin.post('/api/v1/devices/pair', { code, memberIds: [mia.id], shared: true })).statusCode, 400);
  assert.equal((await admin.post('/api/v1/devices/pair', { code, memberIds: ['nobody'] })).statusCode, 404);
  const paired = await admin.post('/api/v1/devices/pair', { code, memberIds: [mia.id] });
  assert.equal(paired.statusCode, 201);
  // A code works once.
  assert.equal((await admin.post('/api/v1/devices/pair', { code, memberIds: [mia.id] })).statusCode, 404);

  const after = (await tablet.get('/api/v1/session')).json();
  assert.equal(after.device.name, 'Mia tablet');
  assert.equal(after.members.find((m) => m.id === mia.id).access, 'approved');
  assert.equal(after.join, null);
  assert.equal((await tablet.post('/api/v1/devices/join', {})).statusCode, 409);
  const logged = (await admin.get('/api/v1/audit')).json().entries.find((e) => e.action === 'device.paired');
  assert.deepEqual([logged.target.name, logged.detail.for], ['Mia tablet', 'Mia']);

  assert.equal((await tablet.post('/api/v1/session', { memberId: mia.id, pin: '2468' })).statusCode, 200);
  assert.equal((await tablet.get('/api/v1/session')).json().member.name, 'Mia');

  // Kids can read the family, but not manage it, its devices or its log.
  assert.equal((await tablet.get('/api/v1/members')).statusCode, 200);
  assert.equal((await tablet.post('/api/v1/members', { ...kid, name: 'Leo' })).statusCode, 403);
  assert.equal((await tablet.get('/api/v1/devices')).statusCode, 403);
  assert.equal((await tablet.get('/api/v1/audit')).statusCode, 403);

  // Revoking the device signs the kid out at once.
  assert.equal((await admin.delete(`/api/v1/devices/${paired.json().device.id}`)).statusCode, 204);
  assert.equal((await tablet.get('/api/v1/members')).statusCode, 401);
});

test('a code runs out after 15 minutes, and only so many devices wait at once', async () => {
  const clock = fakeClock();
  const { app } = testApp({ now: clock.now, limiter: rateLimiter({ factor: 0 }) });
  const { admin, adminId } = await setUpFamily(app);
  const phone = client(app);
  const { code } = (await phone.post('/api/v1/devices/join', { deviceName: 'Phone' })).json().join;
  clock.add(16);
  assert.equal((await phone.get('/api/v1/session')).json().join, null);
  assert.equal((await admin.post('/api/v1/devices/pair', { code, memberIds: [adminId] })).statusCode, 404);
  // The same device asks again and gets a fresh code.
  const again = (await phone.post('/api/v1/devices/join', { deviceName: 'Phone' })).json().join;
  assert.equal((await admin.post('/api/v1/devices/pair', { code: again.code, memberIds: [adminId] })).statusCode, 201);

  for (let i = 0; i < 20; i++) assert.equal((await client(app).post('/api/v1/devices/join', {})).statusCode, 202);
  assert.equal((await client(app).post('/api/v1/devices/join', {})).statusCode, 429);
  clock.add(16);
  assert.equal((await client(app).post('/api/v1/devices/join', {})).statusCode, 202);
});

test('a device can’t join before setup', async () => {
  const { app } = testApp();
  assert.equal((await client(app).post('/api/v1/devices/join', {})).statusCode, 404);
});

test('devices nobody approved are revoked by the upgrade', async () => {
  const { app, db } = testApp();
  const { admin } = await setUpFamily(app);
  const householdId = db.prepare('SELECT id FROM households').get().id;
  const add = (id, shared) => db.prepare("INSERT INTO devices (id, household_id, name, token_hash, created_at, last_seen_at, shared_status) VALUES (?, ?, ?, ?, '2026-01-01', '2026-01-01', ?)")
    .run(id, householdId, id, `hash-${id}`, shared);
  add('waiting', null);
  add('screen-waiting', 'pending');
  add('screen', 'approved');
  db.prepare("INSERT INTO device_members (device_id, member_id, status, requested_at) SELECT 'waiting', id, 'pending', '2026-01-01' FROM members").run();
  db.exec(readFileSync(new URL('../src/db/migrations/018_device_join_codes.sql', import.meta.url), 'utf8').replace(/CREATE (TABLE|INDEX)[^;]+;/g, ''));
  const live = (await admin.get('/api/v1/devices')).json().devices.map((d) => d.name);
  // The admin's own device from setup stays, and so does the approved screen.
  assert.equal(live.length, 2);
  assert.ok(live.includes('screen') && !live.includes('waiting') && !live.includes('screen-waiting'));
});

test('five wrong PINs lock a member for a minute', async () => {
  let clock = Date.parse('2026-11-22T12:00:00Z');
  const { app } = testApp({ now: () => clock });
  const { admin, adminId } = await setUpFamily(app);
  await admin.delete('/api/v1/session');
  assert.ok(admin.jar.ff_device && !admin.jar.ff_session);

  for (let i = 1; i <= 4; i++) {
    const res = await admin.post('/api/v1/session', { memberId: adminId, pin: '0000' });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().attemptsLeft, 5 - i);
  }
  assert.equal((await admin.post('/api/v1/session', { memberId: adminId, pin: '0000' })).statusCode, 429);
  assert.equal((await admin.post('/api/v1/session', { memberId: adminId, pin: '1234' })).statusCode, 429);
  clock += 61_000;
  assert.equal((await admin.post('/api/v1/session', { memberId: adminId, pin: '1234' })).statusCode, 200);

  const { entries } = (await admin.get('/api/v1/audit')).json();
  assert.ok(entries.some((e) => e.action === 'member.locked'));
});

test('an admin with no approved device claims one with the PIN', async () => {
  const { app, db } = testApp();
  const { admin: first, adminId } = await setUpFamily(app);
  // The state of a family created before devices existed.
  db.exec('DELETE FROM devices');

  // From the internet, even through the trusted tunnel, the claim is off and no name shows.
  const outside = client(app, { remoteAddress: '203.0.113.7' });
  const seen = (await outside.get('/api/v1/session')).json();
  assert.deepEqual([seen.claimable, seen.members, seen.household], [false, [], null]);
  assert.equal((await outside.post('/api/v1/devices/request', { memberId: adminId, deviceName: 'X', pin: '1234' })).statusCode, 401);
  assert.equal(outside.jar.ff_device, undefined);

  // From home, only the admins show, and the PIN claims the device.
  const phone = client(app, { remoteAddress: '192.168.1.20' });
  const home = (await phone.get('/api/v1/session')).json();
  assert.equal(home.claimable, true);
  assert.deepEqual(home.members.map((m) => m.role), ['admin']);
  assert.equal((await phone.post('/api/v1/devices/request', { memberId: adminId, deviceName: 'Phone', pin: '0000' })).statusCode, 401);
  assert.equal(phone.jar.ff_device, undefined);
  assert.equal((await phone.post('/api/v1/devices/request', { memberId: adminId, deviceName: 'Phone', pin: '1234' })).json().status, 'approved');
  assert.equal((await phone.post('/api/v1/session', { memberId: adminId, pin: '1234' })).statusCode, 200);

  // Once an admin device exists, the PIN alone no longer claims another.
  const stranger = client(app);
  assert.equal((await stranger.get('/api/v1/session')).json().members.length, 0);
  assert.equal((await stranger.post('/api/v1/devices/request', { memberId: adminId, deviceName: 'X', pin: '1234' })).statusCode, 401);
  assert.equal((await first.get('/api/v1/members')).statusCode, 401);
});

test('behind the tunnel, the client address comes only from a trusted proxy', async () => {
  const { app, db } = testApp({ trustProxy: ['10.71.0.2'] });
  const { adminId } = await setUpFamily(app);
  db.exec('DELETE FROM devices');
  // The tunnel says the caller is on the internet: no claim, even though the tunnel itself is local.
  const viaTunnel = client(app, { remoteAddress: '10.71.0.2', headers: { 'x-forwarded-for': '203.0.113.7', 'x-forwarded-proto': 'https' } });
  assert.equal((await viaTunnel.get('/api/v1/session')).json().claimable, false);
  // A home device can't pretend to be anyone else, and a public one can't pretend to be home.
  const spoofHome = client(app, { remoteAddress: '203.0.113.9', headers: { 'x-forwarded-for': '192.168.1.5' } });
  assert.equal((await spoofHome.get('/api/v1/session')).json().claimable, false);
  // The client's own fake header is kept left of the real address, which wins.
  const sneaky = client(app, { remoteAddress: '10.71.0.2', headers: { 'x-forwarded-for': '192.168.1.5, 203.0.113.7', 'x-forwarded-proto': 'https' } });
  assert.equal((await sneaky.get('/api/v1/session')).json().claimable, false);
  // Cookies set through the tunnel are Secure; a direct LAN call stays plain HTTP.
  const join = await viaTunnel.post('/api/v1/devices/join', {});
  assert.match(join.headers['set-cookie'], /; Secure/);
  const lan = await client(app, { remoteAddress: '192.168.1.5', headers: { 'x-forwarded-proto': 'https' } }).post('/api/v1/devices/join', {});
  assert.doesNotMatch(lan.headers['set-cookie'], /Secure/);
  assert.ok(adminId);
});

test('with no trusted proxy, forwarded headers are ignored', async () => {
  const { app } = testApp();
  await setUpFamily(app);
  const res = await app.inject({ method: 'POST', url: '/api/v1/devices/join', payload: {}, remoteAddress: '192.168.1.5', headers: { 'x-forwarded-for': '203.0.113.7', 'x-forwarded-proto': 'https' } });
  assert.doesNotMatch(res.headers['set-cookie'], /Secure/);
});

test('member rules: last admin stays, and changes are logged without PINs', async () => {
  const { app } = testApp();
  const { admin, adminId } = await setUpFamily(app);
  assert.equal((await admin.patch(`/api/v1/members/${adminId}`, { role: 'parent' })).statusCode, 409);
  assert.equal((await admin.delete(`/api/v1/members/${adminId}`)).statusCode, 409);
  assert.equal((await admin.post('/api/v1/members', { ...kid, pin: '12' })).statusCode, 400);

  const mia = (await admin.post('/api/v1/members', kid)).json().member;
  assert.equal((await admin.patch(`/api/v1/members/${mia.id}`, { name: 'Mia T', pin: '1357' })).json().member.name, 'Mia T');
  assert.equal((await admin.delete(`/api/v1/members/${mia.id}`)).statusCode, 204);

  const log = (await admin.get('/api/v1/audit')).json();
  assert.deepEqual(log.entries.map((e) => e.action), ['member.removed', 'member.updated', 'member.created', 'household.created']);
  assert.ok(!JSON.stringify(log).includes('1357'));
});

test('a new PIN signs the member out of their other devices', async () => {
  const { app } = testApp();
  const { admin } = await setUpFamily(app);
  const mia = (await admin.post('/api/v1/members', kid)).json().member;
  const { device: tablet } = await joinDevice(app, admin, 'Tablet', { memberIds: [mia.id] });
  await tablet.post('/api/v1/session', { memberId: mia.id, pin: '2468' });

  await admin.patch(`/api/v1/members/${mia.id}`, { pin: '1357' });
  assert.equal((await tablet.get('/api/v1/members')).statusCode, 401);
  assert.equal((await tablet.post('/api/v1/session', { memberId: mia.id, pin: '1357' })).statusCode, 200);
});

test('an API route without a valid access level fails at startup', () => {
  const { app } = testApp();
  assert.throws(() => app.get('/api/v1/open', async () => ({})), /config.access/);
  assert.throws(() => app.get('/api/v1/typo', { config: { access: 'members.mange' } }, async () => ({})), /config.access/);
  assert.ok(Object.values(ACTIONS).every((roles) => roles.includes('admin')));
});

test('an admin renames a device and turns one person off it, keeping the rest', async () => {
  const { app } = testApp();
  const { admin, adminId } = await setUpFamily(app);
  const mia = (await admin.post('/api/v1/members', kid)).json().member;
  const leo = (await admin.post('/api/v1/members', { ...kid, name: 'Leo', pin: '1357' })).json().member;
  const { device: tablet, deviceId: id } = await joinDevice(app, admin, 'Tablet', { memberIds: [mia.id] });
  // Leo never asked: an admin can still let him use the tablet.
  assert.equal((await admin.post(`/api/v1/devices/${id}/members/${leo.id}`, { decision: 'approve' })).statusCode, 200);
  assert.equal((await tablet.post('/api/v1/session', { memberId: mia.id, pin: '2468' })).statusCode, 200);

  assert.deepEqual((await admin.patch(`/api/v1/devices/${id}`, { name: '  Kids tablet ' })).json(), { id, name: 'Kids tablet', theme: 'system' });
  assert.equal((await admin.patch(`/api/v1/devices/${id}`, { theme: 'dark' })).json().theme, 'dark');
  assert.equal((await admin.patch(`/api/v1/devices/${id}`, { theme: 'pink' })).statusCode, 400);
  assert.equal((await admin.patch(`/api/v1/devices/${id}`, {})).statusCode, 400);
  assert.equal((await tablet.get('/api/v1/session')).json().device.theme, 'dark');
  assert.equal((await admin.patch(`/api/v1/devices/${id}`, { name: '   ' })).statusCode, 400);
  assert.equal((await admin.patch('/api/v1/devices/nope', { name: 'X' })).statusCode, 404);
  assert.equal((await tablet.patch(`/api/v1/devices/${id}`, { name: 'Mine' })).statusCode, 403);

  // Turning Mia off ends her session there; the tablet and Leo stay.
  assert.equal((await admin.post(`/api/v1/devices/${id}/members/${mia.id}`, { decision: 'reject' })).statusCode, 200);
  assert.equal((await tablet.get('/api/v1/members')).statusCode, 401);
  assert.equal((await tablet.post('/api/v1/session', { memberId: mia.id, pin: '2468' })).statusCode, 403);
  assert.equal((await tablet.post('/api/v1/session', { memberId: leo.id, pin: '1357' })).statusCode, 200);
  const device = (await admin.get('/api/v1/devices')).json().devices.find((d) => d.id === id);
  assert.equal(device.name, 'Kids tablet');
  assert.deepEqual(device.members.map((m) => [m.memberId, m.status]).sort(), [[leo.id, 'approved'], [mia.id, 'rejected']].sort());

  // Turning someone off needs a link; an admin can't lock themselves out of the device in hand.
  const admins = (await admin.get('/api/v1/devices')).json().devices.find((d) => d.current).id;
  assert.equal((await admin.post(`/api/v1/devices/${admins}/members/${adminId}`, { decision: 'reject' })).statusCode, 409);
  assert.equal((await admin.post(`/api/v1/devices/${admins}/members/${mia.id}`, { decision: 'reject' })).statusCode, 404);

  const actions = (await admin.get('/api/v1/audit')).json().entries.map((e) => e.action);
  assert.ok(actions.includes('device.renamed') && actions.includes('device.rejected'));
});

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  androidPhone: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
  androidTablet: 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
};

test('a device’s kind is guessed from its browser, and an unknown one stays unknown', () => {
  assert.equal(deviceKind(UA.iphone), 'phone');
  assert.equal(deviceKind(UA.androidPhone), 'phone');
  assert.equal(deviceKind(UA.ipad), 'tablet');
  assert.equal(deviceKind(UA.androidTablet), 'tablet');
  assert.equal(deviceKind(UA.windows), 'laptop');
  assert.equal(deviceKind(UA.mac), 'laptop');
  assert.equal(deviceKind('curl/8.4.0'), null);
  assert.equal(deviceKind(undefined), null);
});

test('the kind is stored when a device joins and shows in the device list', async () => {
  const { app } = testApp();
  const admin = client(app, { headers: { 'user-agent': UA.windows } });
  await admin.post('/api/v1/setup', { ...validSetup, deviceName: 'Chrome on Windows' });
  const mia = (await admin.post('/api/v1/members', kid)).json().member;
  const join = async (ua, name) => {
    const device = client(app, { headers: { 'user-agent': ua } });
    const { join: { code } } = (await device.post('/api/v1/devices/join', { deviceName: name })).json();
    // The admin's own browser types the code in: the new device's browser is what counts.
    return (await admin.post('/api/v1/devices/pair', { code, memberIds: [mia.id] })).json().device.id;
  };
  const phone = await join(UA.iphone, 'Mia phone');
  const tablet = await join(UA.androidTablet, 'Mia tablet');
  const odd = await join('SomeKiosk/1.0', 'Odd one');
  const kinds = Object.fromEntries((await admin.get('/api/v1/devices')).json().devices.map((d) => [d.id, d.kind]));
  assert.deepEqual([kinds[phone], kinds[tablet], kinds[odd]], ['phone', 'tablet', null]);
  assert.ok(Object.values(kinds).includes('laptop'), 'the setup device is the admin’s laptop');
});

test('devices from before kinds get one from their starting name', async () => {
  const { app, db } = testApp();
  const { admin } = await setUpFamily(app);
  const householdId = db.prepare('SELECT id FROM households').get().id;
  const add = (name, extra = {}) => db.prepare("INSERT INTO devices (id, household_id, name, token_hash, created_at, last_seen_at, shared_status, display) VALUES (?, ?, ?, ?, '2026-01-01', '2026-01-01', ?, ?)")
    .run(name, householdId, name, `hash-${name}`, extra.shared ?? null, extra.display ? 1 : 0);
  add('Safari on iPhone');
  add('Chrome on Android tablet');
  add('Edge on Windows');
  add('Kitchen frame on Linux', { shared: 'approved' });
  add('Hallway', { display: true });
  db.exec(readFileSync(new URL('../src/db/migrations/021_device_kind.sql', import.meta.url), 'utf8').replace(/ALTER TABLE[^;]+;/g, ''));
  const kind = (id) => db.prepare('SELECT kind FROM devices WHERE id = ?').get(id).kind;
  assert.deepEqual(['Safari on iPhone', 'Chrome on Android tablet', 'Edge on Windows', 'Kitchen frame on Linux', 'Hallway'].map(kind), ['phone', 'tablet', 'laptop', null, null]);
  assert.equal((await admin.get('/api/v1/devices')).statusCode, 200);
});

test('Settings’ calls refuse a parent who isn’t an admin, and a kid', async () => {
  const { app } = testApp();
  const { admin } = await setUpFamily(app);
  const parent = await addMemberWithDevice(app, admin, { name: 'Sam', role: 'parent', color: '#f2a65a', pin: '1357' });
  const child = await addMemberWithDevice(app, admin, kid);
  const { deviceId } = await joinDevice(app, admin, 'Spare tablet', { memberIds: [child.id] });
  const calls = [
    ['get', '/api/v1/devices'],
    ['patch', `/api/v1/devices/${deviceId}`, { theme: 'dark' }],
    ['patch', `/api/v1/devices/${deviceId}`, { name: 'Mine' }],
    ['post', `/api/v1/devices/${deviceId}/members/${parent.id}`, { decision: 'approve' }],
    ['delete', `/api/v1/devices/${deviceId}`],
    ['post', '/api/v1/members', { ...kid, name: 'Leo' }],
    ['put', '/api/v1/household/night', { nightStart: '21:00', nightEnd: '07:00' }],
    ['put', '/api/v1/household/summary', { time: '18:00' }],
    ['put', '/api/v1/household/holidays', { region: null }],
    ['put', '/api/v1/ai/limit', { tokens: 5000 }],
  ];
  for (const who of [parent.device, child.device]) {
    for (const [method, url, body] of calls) assert.equal((await who[method](url, body)).statusCode, 403, `${method} ${url}`);
  }
  // The device is untouched, and an admin still can.
  const spare = (await admin.get('/api/v1/devices')).json().devices.find((d) => d.id === deviceId);
  assert.deepEqual([spare.name, spare.theme], ['Spare tablet', 'system']);
  assert.equal((await admin.put('/api/v1/household/night', { nightStart: '21:00', nightEnd: '07:00' })).statusCode, 200);
});
