import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { hashToken } from '../src/auth.js';
import { migrate } from '../src/db/index.js';
import { findInvite, useInvite } from '../src/invites.js';
import { rateLimiter } from '../src/ratelimit.js';
import { addMemberWithDevice, client, fakeClock, invite as sendInvite, lastMail, mailingApp, setUpFamily, testApp } from './helpers.js';

async function family(options = {}) {
  const { app, db, outbox } = mailingApp(options);
  const { admin, adminId } = await setUpFamily(app);
  return { app, db, outbox, admin, adminId };
}

/** Makes an invite and returns it as listed, with the token from the emailed link. */
async function make(admin, outbox, email) {
  const token = await sendInvite(admin, outbox, email);
  const invite = (await admin.get('/api/v1/invites')).json().invites.find((i) => i.email === email && i.status === 'waiting');
  return { invite, token };
}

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

test('the super admin invites an address: the link goes only to that inbox, and can be revoked', async () => {
  const { app, db, admin, outbox } = await family();
  const made = await admin.post('/api/v1/invites', { email: 'Kim@Example.NET' });
  assert.equal(made.statusCode, 201);
  const body = made.json();
  assert.deepEqual(Object.keys(body), ['invite']);
  assert.equal(body.invite.email, 'kim@example.net');
  assert.equal(body.invite.status, 'waiting');
  assert.equal(Date.parse(body.invite.expiresAt) - Date.parse(body.invite.createdAt), 7 * 24 * 3600 * 1000);

  const mail = lastMail(outbox, 'kim@example.net');
  assert.equal(mail.subject, 'Nahuel invited you to Family Flow');
  const token = mail.text.match(/http:\/\/localhost(:\d+)?\/#\/invite\/([\w-]{40,})/)[2];
  assert.match(mail.text, /we’ll send a code to this address/);

  // Only the hash is stored, and nothing the API returns holds the token.
  const row = db.prepare('SELECT * FROM household_invites WHERE id = ?').get(body.invite.id);
  assert.equal(row.token_hash, hashToken(token));
  assert.ok(!JSON.stringify(row).includes(token));
  const list = await admin.get('/api/v1/invites');
  assert.ok(!list.body.includes(token) && !made.body.includes(token));
  assert.deepEqual(list.json().invites.map((i) => [i.email, i.status]), [['kim@example.net', 'waiting']]);

  assert.ok(findInvite(db, token, app.nowIso()));
  assert.equal((await admin.delete(`/api/v1/invites/${body.invite.id}`)).statusCode, 204);
  assert.equal(findInvite(db, token, app.nowIso()), null);
  assert.equal((await admin.get('/api/v1/invites')).json().invites[0].status, 'revoked');
  assert.equal((await admin.delete(`/api/v1/invites/${body.invite.id}`)).statusCode, 409);
  assert.equal((await admin.delete('/api/v1/invites/nope')).statusCode, 404);

  const actions = (await admin.get('/api/v1/audit')).json().entries.map((e) => e.action);
  assert.ok(actions.includes('invite.created') && actions.includes('invite.revoked'));
});

test('inviting the same address again replaces the waiting link', async () => {
  const { app, db, admin, outbox } = await family();
  const first = await sendInvite(admin, outbox, 'kim@example.net');
  const second = await sendInvite(admin, outbox, 'kim@example.net');
  assert.equal(findInvite(db, first, app.nowIso()), null);
  assert.ok(findInvite(db, second, app.nowIso()));
  assert.deepEqual((await admin.get('/api/v1/invites')).json().invites.map((i) => i.status), ['waiting', 'revoked']);
});

test('with no mail on the server, or a mail that fails, no invite is made', async () => {
  const { app, db } = testApp();
  const { admin } = await setUpFamily(app);
  const res = await admin.post('/api/v1/invites', { email: 'kim@example.net' });
  assert.equal(res.statusCode, 503);
  assert.match(res.json().error, /Email isn’t set up/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM household_invites').get().n, 0);

  const failing = testApp({ mailAddress: 'flow@example.org', mailer: async () => { throw new Error('smtp down'); } });
  const owner = await setUpFamily(failing.app);
  assert.equal((await owner.admin.post('/api/v1/invites', { email: 'kim@example.net' })).statusCode, 502);
  assert.equal(failing.db.prepare('SELECT COUNT(*) AS n FROM household_invites').get().n, 0);
});

test('a used invite shows the family it made and can’t be revoked or used again', async () => {
  const { app, db, admin, outbox } = await family();
  const { invite, token } = await make(admin, outbox, 'park@example.net');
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
  const { app, db, admin, outbox } = await family({ now: clock.now });
  const { invite, token } = await make(admin, outbox, 'lee@example.net');
  clock.add(7 * 24 * 60 - 1);
  assert.ok(findInvite(db, token, app.nowIso()));
  clock.add(1);
  assert.equal(findInvite(db, token, app.nowIso()), null);
  assert.equal(useInvite(db, invite.id, 'x', app.nowIso()), false);
  assert.equal((await admin.get('/api/v1/invites')).json().invites[0].status, 'expired');
  assert.equal((await admin.delete(`/api/v1/invites/${invite.id}`)).statusCode, 409);
});

test('only the super admin may touch invites: never another admin, a parent, a kid, Claude or an unknown device', async () => {
  const { app, admin, outbox } = await family();
  const { invite } = await make(admin, outbox, 'smith@example.net');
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
    assert.equal((await c.post('/api/v1/invites', { email: 'mine@example.net' })).statusCode, status, `${who} create`);
    assert.equal((await c.delete(`/api/v1/invites/${invite.id}`)).statusCode, status, `${who} revoke`);
  }
  assert.equal((await admin.get('/api/v1/invites')).json().invites[0].status, 'waiting');

  // A super admin who stops being an admin loses it too.
  const me = (await admin.get('/api/v1/session')).json().member;
  app.db.prepare("UPDATE members SET role = 'parent' WHERE id = ?").run(me.id);
  assert.equal((await admin.get('/api/v1/invites')).statusCode, 403);
});

test('invite input is checked, and waiting invites are capped', async () => {
  const { admin } = await family({ limiter: rateLimiter({ factor: 0 }) });
  assert.equal((await admin.post('/api/v1/invites', { email: '   ' })).statusCode, 400);
  assert.equal((await admin.post('/api/v1/invites', { email: 'not an address' })).statusCode, 400);
  assert.equal((await admin.post('/api/v1/invites', {})).statusCode, 400);
  assert.equal((await admin.post('/api/v1/invites', { label: 'The Smiths' })).statusCode, 400);
  assert.equal((await admin.post('/api/v1/invites', { email: `${'x'.repeat(120)}@example.net` })).statusCode, 400);
  assert.equal((await admin.post('/api/v1/invites', { email: 'a@example.net', householdId: 'x' })).statusCode, 400);
  for (let i = 0; i < 20; i += 1) assert.equal((await admin.post('/api/v1/invites', { email: `f${i}@example.net` })).statusCode, 201);
  assert.equal((await admin.post('/api/v1/invites', { email: 'one-more@example.net' })).statusCode, 409);
  // Replacing a waiting one doesn't count against the cap.
  assert.equal((await admin.post('/api/v1/invites', { email: 'f3@example.net' })).statusCode, 201);
});

test('links made before email invites stop working', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const dir = new URL('../src/db/migrations/', import.meta.url);
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (name >= '023') break;
    db.exec(fs.readFileSync(new URL(name, dir), 'utf8'));
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(name, '2026-01-01T00:00:00Z');
  }
  db.exec(`INSERT INTO household_invites (id, token_hash, label, created_by, created_at, expires_at)
    VALUES ('old', 'h', 'The Smiths', 'owner', '2026-01-01T00:00:00Z', '2099-01-01T00:00:00Z')`);
  migrate(db);
  assert.ok(db.prepare("SELECT revoked_at FROM household_invites WHERE id = 'old'").get().revoked_at);
});

test('a reply to an invite goes to the inviter, once their address is confirmed', async () => {
  const { admin, outbox } = await family();
  await sendInvite(admin, outbox, 'first@example.net');
  assert.equal(lastMail(outbox, 'first@example.net').replyTo, undefined);

  assert.equal((await admin.post('/api/v1/me/email', { email: 'owner@example.org' })).statusCode, 202);
  const code = lastMail(outbox, 'owner@example.org').text.match(/\d{6}/)[0];
  assert.equal((await admin.post('/api/v1/me/email/verify', { code })).statusCode, 200);
  await sendInvite(admin, outbox, 'second@example.net');
  assert.equal(lastMail(outbox, 'second@example.net').replyTo, 'owner@example.org');
});
