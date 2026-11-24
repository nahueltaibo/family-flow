import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { hashToken } from '../src/auth.js';
import { migrate } from '../src/db/index.js';
import { findInvite, useInvite } from '../src/invites.js';
import { rateLimiter } from '../src/ratelimit.js';
import { addMemberWithDevice, client, fakeClock, setUpFamily, testApp } from './helpers.js';

async function family(options = {}) {
  const { app, db } = testApp(options);
  const { admin, adminId } = await setUpFamily(app);
  return { app, db, admin, adminId };
}

const tokenOf = (path) => path.replace('/#/invite/', '');

test('fresh setup makes the first admin the super admin, and the session says so', async () => {
  const { app, db, admin, adminId } = await family();
  assert.equal(db.prepare('SELECT super_admin FROM members WHERE id = ?').get(adminId).super_admin, 1);
  assert.equal((await admin.get('/api/v1/session')).json().member.superAdmin, true);

  const other = await addMemberWithDevice(app, admin, { name: 'Jo', role: 'admin', pin: '5555', color: '#7fd1ae' });
  assert.equal(db.prepare('SELECT super_admin FROM members WHERE id = ?').get(other.id).super_admin, 0);
  assert.equal((await other.device.get('/api/v1/session')).json().member.superAdmin, false);
});

test('an upgrading server marks its first family’s first admin as super admin', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const dir = new URL('../src/db/migrations/', import.meta.url);
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (name >= '022') break;
    db.exec(fs.readFileSync(new URL(name, dir), 'utf8'));
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(name, '2026-01-01T00:00:00Z');
  }
  const addHousehold = (id, at) => db.prepare("INSERT INTO households (id, name, timezone, created_at) VALUES (?, ?, 'UTC', ?)").run(id, id, at);
  const addMember = (id, hh, role, at) => db.prepare("INSERT INTO members (id, household_id, name, role, color, pin_hash, created_at) VALUES (?, ?, ?, ?, '#6ca8ff', 'x', ?)").run(id, hh, id, role, at);
  addHousehold('later', '2026-03-01T00:00:00Z');
  addHousehold('first', '2026-02-01T00:00:00Z');
  addMember('kid', 'first', 'kid', '2026-02-01T00:00:00Z');
  addMember('second-admin', 'first', 'admin', '2026-02-03T00:00:00Z');
  addMember('owner', 'first', 'admin', '2026-02-02T00:00:00Z');
  addMember('other-admin', 'later', 'admin', '2026-01-01T00:00:00Z');

  migrate(db);
  const owners = db.prepare('SELECT id FROM members WHERE super_admin = 1').all().map((r) => r.id);
  assert.deepEqual(owners, ['owner']);
});

test('the super admin makes, lists and revokes invites; the token shows once', async () => {
  const { app, db, admin } = await family();
  const made = await admin.post('/api/v1/invites', { label: '  The Smiths ' });
  assert.equal(made.statusCode, 201);
  const body = made.json();
  assert.match(body.path, /^\/#\/invite\/[\w-]{40,}$/);
  assert.equal(tokenOf(body.path), body.token);
  assert.equal(body.invite.label, 'The Smiths');
  assert.equal(body.invite.status, 'waiting');
  assert.equal(Date.parse(body.invite.expiresAt) - Date.parse(body.invite.createdAt), 7 * 24 * 3600 * 1000);

  // Only the hash is stored, and nothing lists the token again.
  const row = db.prepare('SELECT * FROM household_invites WHERE id = ?').get(body.invite.id);
  assert.equal(row.token_hash, hashToken(body.token));
  assert.ok(!JSON.stringify(row).includes(body.token));
  const list = await admin.get('/api/v1/invites');
  assert.ok(!list.body.includes(body.token));
  assert.deepEqual(list.json().invites.map((i) => [i.label, i.status]), [['The Smiths', 'waiting']]);

  assert.ok(findInvite(db, body.token, app.nowIso()));
  assert.equal((await admin.delete(`/api/v1/invites/${body.invite.id}`)).statusCode, 204);
  assert.equal(findInvite(db, body.token, app.nowIso()), null);
  assert.equal((await admin.get('/api/v1/invites')).json().invites[0].status, 'revoked');
  assert.equal((await admin.delete(`/api/v1/invites/${body.invite.id}`)).statusCode, 409);
  assert.equal((await admin.delete('/api/v1/invites/nope')).statusCode, 404);

  const actions = (await admin.get('/api/v1/audit')).json().entries.map((e) => e.action);
  assert.ok(actions.includes('invite.created') && actions.includes('invite.revoked'));
});

test('a used invite shows the family it made and can’t be revoked or used again', async () => {
  const { app, db, admin } = await family();
  const { invite, token } = (await admin.post('/api/v1/invites', { label: 'The Parks' })).json();
  db.prepare("INSERT INTO households (id, name, timezone, created_at) VALUES ('parks', 'Park family', 'UTC', ?)").run(app.nowIso());
  const live = findInvite(db, token, app.nowIso());
  assert.equal(live.id, invite.id);
  assert.equal(useInvite(db, invite.id, 'parks', app.nowIso()), true);
  assert.equal(useInvite(db, invite.id, 'parks', app.nowIso()), false);
  assert.equal(findInvite(db, token, app.nowIso()), null);

  const [listed] = (await admin.get('/api/v1/invites')).json().invites;
  assert.equal(listed.status, 'used');
  assert.deepEqual(listed.family, { id: 'parks', name: 'Park family' });
  assert.equal((await admin.delete(`/api/v1/invites/${invite.id}`)).statusCode, 409);
});

test('an invite expires after 7 days', async () => {
  const clock = fakeClock();
  const { app, db, admin } = await family({ now: clock.now });
  const { invite, token } = (await admin.post('/api/v1/invites', { label: 'The Lees' })).json();
  clock.add(7 * 24 * 60 - 1);
  assert.ok(findInvite(db, token, app.nowIso()));
  clock.add(1);
  assert.equal(findInvite(db, token, app.nowIso()), null);
  assert.equal(useInvite(db, invite.id, 'x', app.nowIso()), false);
  assert.equal((await admin.get('/api/v1/invites')).json().invites[0].status, 'expired');
  assert.equal((await admin.delete(`/api/v1/invites/${invite.id}`)).statusCode, 409);
});

test('only the super admin may touch invites: never another admin, a parent, a kid, Claude or an unknown device', async () => {
  const { app, admin } = await family();
  const { invite } = (await admin.post('/api/v1/invites', { label: 'The Smiths' })).json();
  const otherAdmin = await addMemberWithDevice(app, admin, { name: 'Jo', role: 'admin', pin: '5555', color: '#7fd1ae' });
  const parent = await addMemberWithDevice(app, admin, { name: 'Sam', role: 'parent', pin: '6666', color: '#f2a65a' });
  const kid = await addMemberWithDevice(app, admin, { name: 'Robin', role: 'kid', pin: '7777', color: '#d7a6f5' });
  const { token } = (await admin.post('/api/v1/agent/tokens', { name: 'Laptop' })).json();
  const claude = {
    get: (url) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } }),
    post: (url, payload) => app.inject({ method: 'POST', url, payload, headers: { authorization: `Bearer ${token}` } }),
    delete: (url) => app.inject({ method: 'DELETE', url, headers: { authorization: `Bearer ${token}` } }),
  };
  const stranger = client(app);

  for (const [who, c, status] of [['admin', otherAdmin.device, 403], ['parent', parent.device, 403], ['kid', kid.device, 403], ['Claude', claude, 403], ['unknown device', stranger, 401]]) {
    assert.equal((await c.get('/api/v1/invites')).statusCode, status, `${who} list`);
    assert.equal((await c.post('/api/v1/invites', { label: 'Mine' })).statusCode, status, `${who} create`);
    assert.equal((await c.delete(`/api/v1/invites/${invite.id}`)).statusCode, status, `${who} revoke`);
  }
  assert.equal((await admin.get('/api/v1/invites')).json().invites[0].status, 'waiting');

  // A super admin who stops being an admin loses it too.
  const me = (await admin.get('/api/v1/session')).json().member;
  app.db.prepare("UPDATE members SET role = 'parent' WHERE id = ?").run(me.id);
  assert.equal((await admin.get('/api/v1/invites')).statusCode, 403);
});

test('invite input is checked, and waiting links are capped', async () => {
  const { admin } = await family({ limiter: rateLimiter({ factor: 0 }) });
  assert.equal((await admin.post('/api/v1/invites', { label: '   ' })).statusCode, 400);
  assert.equal((await admin.post('/api/v1/invites', {})).statusCode, 400);
  assert.equal((await admin.post('/api/v1/invites', { label: 'x'.repeat(81) })).statusCode, 400);
  assert.equal((await admin.post('/api/v1/invites', { label: 'A', householdId: 'x' })).statusCode, 400);
  for (let i = 0; i < 20; i += 1) assert.equal((await admin.post('/api/v1/invites', { label: `F${i}` })).statusCode, 201);
  assert.equal((await admin.post('/api/v1/invites', { label: 'One more' })).statusCode, 409);
});
