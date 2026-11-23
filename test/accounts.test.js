import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACTIONS } from '../src/permissions.js';
import { client, setUpFamily, testApp } from './helpers.js';

const kid = { name: 'Mia', role: 'kid', color: '#7fd1ae', pin: '2468' };

test('setup signs the admin in on the device that ran it', async () => {
  const { app } = testApp();
  const { admin } = await setUpFamily(app);
  const session = (await admin.get('/api/v1/session')).json();
  assert.equal(session.member.role, 'admin');
  assert.equal(session.members[0].access, 'approved');
  assert.equal(session.claimable, false);
});

test('a kid gets in only after an admin approves the device', async () => {
  const { app } = testApp();
  const { admin } = await setUpFamily(app);
  const mia = (await admin.post('/api/v1/members', kid)).json().member;

  const tablet = client(app);
  // Unknown device: no PIN check at all, so it can't guess or lock anyone out.
  assert.equal((await tablet.post('/api/v1/session', { memberId: mia.id, pin: '2468' })).statusCode, 401);
  assert.equal((await tablet.post('/api/v1/devices/request', { memberId: mia.id, deviceName: 'Mia tablet' })).statusCode, 202);
  assert.equal((await tablet.post('/api/v1/session', { memberId: mia.id, pin: '2468' })).statusCode, 403);

  const { devices } = (await admin.get('/api/v1/devices')).json();
  const pending = devices.find((d) => d.name === 'Mia tablet');
  assert.equal(pending.members[0].status, 'pending');
  await admin.post(`/api/v1/devices/${pending.id}/members/${mia.id}`, { decision: 'approve' });

  assert.equal((await tablet.post('/api/v1/session', { memberId: mia.id, pin: '2468' })).statusCode, 200);
  assert.equal((await tablet.get('/api/v1/session')).json().member.name, 'Mia');

  // Kids can read the family, but not manage it, its devices or its log.
  assert.equal((await tablet.get('/api/v1/members')).statusCode, 200);
  assert.equal((await tablet.post('/api/v1/members', { ...kid, name: 'Leo' })).statusCode, 403);
  assert.equal((await tablet.get('/api/v1/devices')).statusCode, 403);
  assert.equal((await tablet.get('/api/v1/audit')).statusCode, 403);

  // Revoking the device signs the kid out at once.
  assert.equal((await admin.delete(`/api/v1/devices/${pending.id}`)).statusCode, 204);
  assert.equal((await tablet.get('/api/v1/members')).statusCode, 401);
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

  const phone = client(app);
  assert.equal((await phone.get('/api/v1/session')).json().claimable, true);
  assert.equal((await phone.post('/api/v1/devices/request', { memberId: adminId, deviceName: 'Phone', pin: '0000' })).statusCode, 401);
  assert.equal(phone.jar.ff_device, undefined);
  assert.equal((await phone.post('/api/v1/devices/request', { memberId: adminId, deviceName: 'Phone', pin: '1234' })).json().status, 'approved');
  assert.equal((await phone.post('/api/v1/session', { memberId: adminId, pin: '1234' })).statusCode, 200);

  // Once an admin device exists, the PIN alone no longer claims another.
  const stranger = client(app);
  assert.equal((await stranger.post('/api/v1/devices/request', { memberId: adminId, deviceName: 'X', pin: '1234' })).json().status, 'pending');
  assert.equal((await first.get('/api/v1/members')).statusCode, 401);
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
  const tablet = client(app);
  await tablet.post('/api/v1/devices/request', { memberId: mia.id, deviceName: 'Tablet' });
  const { devices } = (await admin.get('/api/v1/devices')).json();
  await admin.post(`/api/v1/devices/${devices.find((d) => d.name === 'Tablet').id}/members/${mia.id}`, { decision: 'approve' });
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
  const tablet = client(app);
  await tablet.post('/api/v1/devices/request', { memberId: mia.id, deviceName: 'Tablet' });
  const id = (await admin.get('/api/v1/devices')).json().devices.find((d) => d.name === 'Tablet').id;
  await admin.post(`/api/v1/devices/${id}/members/${mia.id}`, { decision: 'approve' });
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
