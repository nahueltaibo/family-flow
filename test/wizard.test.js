import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../src/db/index.js';
import { TEMPLATES, TEMPLATE_STARS, daysText, routineBodies, templateProblem } from '../web/templates.js';
import { addMemberWithDevice, client, invite as sendInvite, inviteCode, mailingApp, setUpFamily, testApp } from './helpers.js';

const mia = { name: 'Mia', role: 'kid', color: '#f2a65a', pin: '1357' };
const alex = { name: 'Alex', role: 'parent', color: '#d7a6f5', pin: '9753' };
const stepOf = async (c) => (await c.get('/api/v1/session')).json().setupStep;

test('a new family starts the wizard at its second step, and only the admin sees it', async () => {
  const { app } = testApp();
  const { admin } = await setUpFamily(app);
  assert.equal(await stepOf(admin), 2);
  const kid = await addMemberWithDevice(app, admin, mia);
  const parent = await addMemberWithDevice(app, admin, alex);
  assert.equal(await stepOf(kid.device), null);
  assert.equal(await stepOf(parent.device), null);
});

test('the admin moves through the steps, then leaves the wizard for good', async () => {
  const { app, db } = testApp();
  const { admin } = await setUpFamily(app);
  for (const step of [3, 5, 4, 6]) {
    const res = await admin.put('/api/v1/household/setup', { step });
    assert.equal(res.statusCode, 200);
    assert.equal(await stepOf(admin), step);
  }
  assert.equal((await admin.put('/api/v1/household/setup', { step: null })).statusCode, 200);
  assert.equal(await stepOf(admin), null);
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action = 'household.setup.done'").get());
  // A tab left open on an old step can't bring it back.
  const again = await admin.put('/api/v1/household/setup', { step: 3 });
  assert.equal(again.statusCode, 409);
  assert.equal(again.json().error, 'Setup is already finished.');
  assert.equal(await stepOf(admin), null);
});

test('the wizard step refuses bad input, other roles and unknown devices', async () => {
  const { app } = testApp();
  const { admin } = await setUpFamily(app);
  for (const body of [{ step: 1 }, { step: 7 }, { step: 'next' }, {}, { step: 3, extra: true }]) {
    assert.equal((await admin.put('/api/v1/household/setup', body)).statusCode, 400, JSON.stringify(body));
  }
  const kid = await addMemberWithDevice(app, admin, mia);
  const parent = await addMemberWithDevice(app, admin, alex);
  assert.equal((await kid.device.put('/api/v1/household/setup', { step: null })).statusCode, 403);
  assert.equal((await parent.device.put('/api/v1/household/setup', { step: null })).statusCode, 403);
  const stranger = client(app, { remoteAddress: '203.0.113.9' });
  assert.equal((await stranger.put('/api/v1/household/setup', { step: null })).statusCode, 401);
  assert.equal(await stepOf(admin), 2);
});

test('the admin sets the family’s time zone; a made-up zone, a parent and a stranger are refused', async () => {
  const { app, db } = testApp();
  const { admin } = await setUpFamily(app);
  const res = await admin.put('/api/v1/household/timezone', { timezone: 'America/Vancouver' });
  assert.equal(res.statusCode, 200);
  assert.equal((await admin.get('/api/v1/session')).json().household.timezone, 'America/Vancouver');
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action = 'household.timezone'").get());

  assert.equal((await admin.put('/api/v1/household/timezone', { timezone: 'Mars/Olympus' })).statusCode, 400);
  assert.equal((await admin.put('/api/v1/household/timezone', { timezone: '' })).statusCode, 400);
  const parent = await addMemberWithDevice(app, admin, alex);
  assert.equal((await parent.device.put('/api/v1/household/timezone', { timezone: 'Europe/Paris' })).statusCode, 403);
  const stranger = client(app, { remoteAddress: '203.0.113.9' });
  assert.equal((await stranger.put('/api/v1/household/timezone', { timezone: 'Europe/Paris' })).statusCode, 401);
  assert.equal((await admin.get('/api/v1/session')).json().household.timezone, 'America/Vancouver');
});

test('a family made from an invite starts the wizard too, and its steps never touch the host’s', async () => {
  const { app, outbox } = mailingApp();
  const { admin: host } = await setUpFamily(app);
  await host.put('/api/v1/household/setup', { step: null });
  const token = await sendInvite(host, outbox, 'kim@example.net');
  const guest = client(app, { remoteAddress: '203.0.113.9' });
  const code = await inviteCode(guest, outbox, token, 'kim@example.net');
  const accepted = await guest.post(`/api/v1/invites/${token}/accept`, {
    household: { name: 'The Okafors', timezone: 'Europe/Lisbon' }, admin: { name: 'Kim', pin: '9753' }, code,
  });
  assert.equal(accepted.statusCode, 201, accepted.body);
  assert.equal(await stepOf(guest), 2);

  await guest.put('/api/v1/household/timezone', { timezone: 'Europe/Madrid' });
  await guest.put('/api/v1/household/setup', { step: 4 });
  assert.equal(await stepOf(guest), 4);
  assert.equal(await stepOf(host), null);
  assert.equal((await host.get('/api/v1/session')).json().household.timezone, 'America/Toronto');
});

test('families that were set up before the wizard never see it', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const dir = new URL('../src/db/migrations/', import.meta.url);
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (name >= '024') break;
    db.exec(fs.readFileSync(new URL(name, dir), 'utf8'));
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(name, '2026-01-01T00:00:00Z');
  }
  db.exec("INSERT INTO households (id, name, timezone, created_at) VALUES ('old', 'The Rivers', 'America/Toronto', '2026-01-01T00:00:00Z')");
  migrate(db);
  assert.equal(db.prepare("SELECT setup_step FROM households WHERE id = 'old'").get().setup_step, null);
});

test('each template saves as routines the API takes, for the chosen kids and tasks', async () => {
  const { app } = testApp();
  const { admin } = await setUpFamily(app);
  const { member: kid } = (await admin.post('/api/v1/members', mia)).json();
  for (const template of TEMPLATES) {
    const titles = template.tasks.map(([, title]) => title).slice(1);
    const bodies = routineBodies(template, { titles, memberIds: [kid.id], showAt: template.showAt, expiresAt: template.expiresAt, dayTypes: template.dayTypes });
    assert.deepEqual(bodies.map((b) => b.title), titles);
    for (const body of bodies) {
      const res = await admin.post('/api/v1/routines', body);
      assert.equal(res.statusCode, 201, res.body);
      const { routine } = res.json();
      assert.deepEqual(routine.memberIds, [kid.id]);
      assert.equal(routine.kind, 'required');
      assert.equal(routine.reward.amount, TEMPLATE_STARS);
    }
  }
});

test('a template with nothing picked says what’s missing, in plain words', () => {
  const ok = { titles: ['Brush teeth'], memberIds: ['k'], showAt: '07:00', expiresAt: '08:15', dayTypes: ['school'] };
  assert.equal(templateProblem(ok), null);
  assert.equal(templateProblem({ ...ok, memberIds: [] }), 'Pick who it’s for.');
  assert.equal(templateProblem({ ...ok, titles: [] }), 'Keep at least one task.');
  assert.equal(templateProblem({ ...ok, dayTypes: [] }), 'Pick at least one kind of day.');
  assert.equal(templateProblem({ ...ok, showAt: '09:00' }), 'Shows from has to come before Closes at.');
  assert.equal(templateProblem({ ...ok, expiresAt: '' }), 'Shows from has to come before Closes at.');
});

test('day types read as plain words', () => {
  assert.equal(daysText(['school']), 'School days');
  assert.equal(daysText(['holiday', 'weekend']), 'Weekends and Holidays');
  assert.equal(daysText(['school', 'work', 'weekend', 'holiday']), 'Every day');
  assert.equal(daysText([]), 'No days');
});
