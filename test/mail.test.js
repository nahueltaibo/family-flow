import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runOnce, MAX_ATTEMPTS } from '../src/mail/agent.js';
import { authenticated, isUndo, readMessage } from '../src/mail/message.js';
import { addMemberWithDevice, client, fakeClock, invite, inviteCode, setUpFamily, testApp } from './helpers.js';

const robin = { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468' };

/** A raw email as Gmail would hand it over, with Gmail's own check on top. */
function email({ from = 'nahuel@example.org', subject = 'Swim', body = 'Swim lesson Tuesday 4pm', id, inReplyTo, references, auth = 'pass', extraHeaders = [], attachment }) {
  const domain = from.split('@')[1];
  const lines = [];
  if (auth) lines.push(`Authentication-Results: mx.google.com; dkim=${auth} header.i=@${domain}; spf=pass smtp.mailfrom=${from}; dmarc=${auth} (p=NONE sp=NONE dis=NONE) header.from=${domain}`);
  lines.push(...extraHeaders, `From: Someone <${from}>`, 'To: family@taibo.ca', `Subject: ${subject}`, 'Date: Mon, 23 Nov 2026 09:00:00 -0500', `Message-ID: ${id}`);
  if (inReplyTo) lines.push(`In-Reply-To: ${inReplyTo}`);
  if (references) lines.push(`References: ${references}`);
  lines.push('MIME-Version: 1.0');
  if (attachment) {
    lines.push('Content-Type: multipart/mixed; boundary="b1"', '', '--b1', 'Content-Type: text/plain; charset=utf-8', '', body, '--b1',
      `Content-Type: application/pdf; name="${attachment}"`, `Content-Disposition: attachment; filename="${attachment}"`, 'Content-Transfer-Encoding: base64', '',
      Buffer.from('%PDF-1.4 fake').toString('base64'), '--b1--');
  } else {
    lines.push('Content-Type: text/plain; charset=utf-8', '', body);
  }
  return Buffer.from(lines.join('\r\n'));
}

/** A mailbox, an outbox and a Claude that answers from a script. */
function fakes(answers) {
  const inbox = [];
  const filed = [];
  const sent = [];
  const asked = [];
  let uid = 0;
  return {
    inbox, filed, sent, asked,
    put(raw) { inbox.push({ uid: ++uid, raw }); },
    deps: {
      inbox: {
        async *messages() { for (const m of [...inbox]) yield m; },
        async file(id, status) {
          filed.push([id, status]);
          inbox.splice(inbox.findIndex((m) => m.uid === id), 1);
        },
      },
      send: async (msg, text) => { sent.push({ to: msg.from, subject: msg.subject, text }); },
      askClaude: async (args) => {
        asked.push(args);
        const next = answers.shift();
        if (next instanceof Error) throw next;
        const output = typeof next === 'function' ? next(args) : next;
        return { output, usage: { input_tokens: 4000, output_tokens: 300 }, costUsd: 0.0165, model: 'claude-test' };
      },
    },
  };
}

/** Confirms an address the way a person does: ask for a code, read it from the mail, type it in. */
async function confirmEmail(device, outbox, address) {
  assert.equal((await device.post('/api/v1/me/email', { email: address })).statusCode, 202);
  const code = outbox.findLast((m) => m.to === address).text.match(/\d{6}/)[0];
  assert.equal((await device.post('/api/v1/me/email/verify', { code })).statusCode, 200);
}

async function family() {
  const clock = fakeClock('2026-11-23T14:00:00Z');
  const outbox = [];
  const { app, db } = testApp({ now: clock.now, mailAddress: 'family@taibo.ca', mailer: async (m) => { outbox.push(m); } });
  const { admin, adminId } = await setUpFamily(app);
  await confirmEmail(admin, outbox, 'nahuel@example.org');
  const kid = await addMemberWithDevice(app, admin, robin);
  await confirmEmail(kid.device, outbox, 'robin@example.org');
  return { app, db, clock, outbox, admin, adminId, kid };
}

const eventArgs = { title: 'Swim lesson', allDay: false, startDate: '2026-11-24', startTime: '16:00', endDate: '2026-11-24', endTime: '17:00' };

test('Gmail’s own DMARC result is the only one that counts', () => {
  assert.ok(authenticated(email({ id: '<a@x>' }), 'nahuel@example.org'));
  assert.ok(!authenticated(email({ id: '<a@x>', auth: 'fail' }), 'nahuel@example.org'));
  assert.ok(!authenticated(email({ id: '<a@x>', auth: null }), 'nahuel@example.org'));
  // A pass copied in by the sender sits below Gmail's real header and doesn't count.
  const forged = email({ id: '<a@x>', auth: 'fail', extraHeaders: ['Authentication-Results: mx.google.com; dmarc=pass header.from=example.org'] });
  assert.ok(!authenticated(forged, 'nahuel@example.org'));
  assert.ok(!authenticated(email({ id: '<a@x>', from: 'evil@other.example' }), 'nahuel@example.org'));
  assert.ok(isUndo('Undo\n\nOn Mon, someone wrote:\n> Done in Family Flow'));
  assert.ok(!isUndo('Please don’t undo anything'));
});

test('a family member’s email becomes actions done as them, with a reply', async () => {
  const { app, admin } = await family();
  const f = fakes([{
    actions: [{ action: 'add_event', args: eventArgs }],
    note: 'I guessed the lesson is an hour.',
  }]);
  f.put(email({ id: '<m1@example.org>' }));
  await runOnce(app, f.deps);

  assert.deepEqual(f.filed.map(([, s]) => s), ['done']);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].to, 'nahuel@example.org');
  assert.match(f.sent[0].text, /Event: Swim lesson, 2026-11-24 16:00–17:00/);
  assert.match(f.sent[0].text, /I guessed the lesson is an hour/);
  assert.match(f.sent[0].text, /Reply “undo”/);

  // Claude was told who sent it, and offered only email's actions.
  assert.match(f.asked[0].system, /The sender is Nahuel \(admin\)/);
  const offered = f.asked[0].schema.properties.actions.items.anyOf.map((a) => a.properties.action.const);
  // An event already there is changed, not added twice; routines are never removed by email.
  assert.ok(offered.includes('add_routine') && offered.includes('update_event') && !offered.includes('delete_routine'));
  assert.ok(!offered.some((name) => /list/.test(name)));

  const log = (await admin.get('/api/v1/audit')).json().entries.filter((e) => e.actor.type === 'ai');
  assert.ok(log.every((e) => e.actor.name === 'Claude, for Nahuel (email)'));
  assert.equal((await admin.get('/api/v1/events?from=2026-11-23&to=2026-11-29')).json().occurrences.length, 1);
});

test('strangers and forged senders get nothing, not even a reply', async () => {
  const { app } = await family();
  const f = fakes([]);
  f.put(email({ id: '<s1@x>', from: 'stranger@other.example' }));
  f.put(email({ id: '<s2@x>', auth: 'fail' }));
  await runOnce(app, f.deps);
  assert.deepEqual(f.filed.map(([, s]) => s), ['ignored', 'ignored']);
  assert.equal(f.asked.length, 0);
  assert.equal(f.sent.length, 0);
});

test('an address that isn’t confirmed yet is ignored, like a stranger’s', async () => {
  const { app, admin } = await family();
  const sam = await addMemberWithDevice(app, admin, { name: 'Sam', role: 'parent', color: '#f2a65a', pin: '5678' });
  // Sam asks for a code but never types it in.
  await sam.device.post('/api/v1/me/email', { email: 'sam@example.org' });
  const f = fakes([]);
  f.put(email({ id: '<p1@example.org>', from: 'sam@example.org' }));
  await runOnce(app, f.deps);
  assert.deepEqual(f.filed.map(([, st]) => st), ['ignored']);
  assert.equal(f.asked.length + f.sent.length, 0);
});

test('a kid’s email can add nothing, so Claude isn’t asked', async () => {
  const { app } = await family();
  const f = fakes([]);
  f.put(email({ id: '<k1@example.org>', from: 'robin@example.org' }));
  await runOnce(app, f.deps);
  assert.equal(f.asked.length, 0);
  assert.deepEqual(f.filed.map(([, s]) => s), ['nothing']);
  assert.match(f.sent[0].text, /Ask a parent/);
});

test('an email asking for a list item gets a reply that lists aren’t in the app', async () => {
  const { app, admin } = await family();
  const f = fakes([{ actions: [], note: 'Lists aren’t in Family Flow, so I didn’t add milk.' }]);
  f.put(email({ id: '<l1@example.org>', body: 'Add milk to the shopping list' }));
  await runOnce(app, f.deps);
  assert.match(f.asked[0].system, /Family Flow has no lists/);
  assert.ok(!/add_list_item/.test(JSON.stringify(f.asked[0].schema)));
  assert.match(f.sent[0].text, /Nothing to do in Family Flow from this email/);
  assert.match(f.sent[0].text, /Lists aren’t in Family Flow/);
  assert.equal((await admin.get('/api/v1/lists')).statusCode, 404);
});

test('undo skips a step from before lists left the app', async () => {
  const { app, db, admin } = await family();
  const f = fakes([{ actions: [{ action: 'add_event', args: eventArgs }] }]);
  f.put(email({ id: '<o1@example.org>' }));
  await runOnce(app, f.deps);
  const [m] = (await admin.get('/api/v1/mail')).json().messages;
  db.prepare(`INSERT INTO mail_actions (id, mail_id, thread_key, action, summary, target_id, undo_action, undo_args, created_at)
    SELECT 'old', mail_id, thread_key, 'add_list_item', 'Added to Shopping: milk', 'i1', 'remove_list_item', '{"id":"i1"}', created_at FROM mail_actions LIMIT 1`).run();
  const { lines } = (await admin.post(`/api/v1/mail/${m.id}/undo`)).json();
  assert.deepEqual(lines, ['Took back: Event: Swim lesson, 2026-11-24 16:00–17:00 (everyone)']);
  assert.ok(db.prepare("SELECT undone_at FROM mail_actions WHERE id = 'old'").get().undone_at);
});

test('replying “undo” takes the thread back; a fix removes only what the thread added', async () => {
  const { app, admin } = await family();
  let eventId;
  const f = fakes([
    { actions: [{ action: 'add_event', args: eventArgs }] },
    (args) => {
      eventId = args.system.match(/- ([0-9a-f-]{36}), Event: Swim lesson/)[1];
      return { actions: [
        { action: 'delete_event', args: { id: eventId } },
        { action: 'add_event', args: { ...eventArgs, startTime: '17:00', endTime: '18:00' } },
        { action: 'delete_event', args: { id: 'not-from-this-thread' } },
      ] };
    },
  ]);
  f.put(email({ id: '<t1@example.org>' }));
  await runOnce(app, f.deps);
  f.put(email({ id: '<t2@example.org>', subject: 'Re: Swim', body: 'Wrong time, it is 5pm', inReplyTo: '<t1@example.org>', references: '<t1@example.org>' }));
  await runOnce(app, f.deps);

  assert.match(f.sent[1].text, /email can only remove what this thread added/);
  let events = (await admin.get('/api/v1/events?from=2026-11-23&to=2026-11-29')).json().occurrences;
  assert.deepEqual(events.map((e) => e.start), ['2026-11-24T22:00:00.000Z']);

  f.put(email({ id: '<t3@example.org>', subject: 'Re: Swim', body: 'undo\n\n> Done in Family Flow', inReplyTo: '<t2@example.org>', references: '<t1@example.org> <t2@example.org>' }));
  await runOnce(app, f.deps);
  assert.equal(f.asked.length, 2, 'undo needs no Claude');
  assert.match(f.sent[2].text, /Took back: Event: Swim lesson, 2026-11-24 17:00–18:00/);
  events = (await admin.get('/api/v1/events?from=2026-11-23&to=2026-11-29')).json().occurrences;
  assert.deepEqual(events, []);
});

test('a parent can undo an email from the app', async () => {
  const { app, admin, kid } = await family();
  const f = fakes([{ actions: [{ action: 'add_event', args: eventArgs }] }]);
  f.put(email({ id: '<u1@example.org>' }));
  await runOnce(app, f.deps);
  const [m] = (await admin.get('/api/v1/mail')).json().messages;
  assert.equal(m.canUndo, true);
  assert.equal((await kid.device.post(`/api/v1/mail/${m.id}/undo`)).statusCode, 403);
  assert.deepEqual((await admin.post(`/api/v1/mail/${m.id}/undo`)).json().lines, ['Took back: Event: Swim lesson, 2026-11-24 16:00–17:00 (everyone)']);
  assert.equal((await admin.get('/api/v1/mail')).json().messages[0].canUndo, false);
  // The undo was the parent's own, so the log names them.
  assert.equal((await admin.get('/api/v1/audit')).json().entries[0].actor.name, 'Nahuel');
});

test('Claude failing is retried, then the sender hears; a message is never handled twice', async () => {
  const { app } = await family();
  const f = fakes(Array.from({ length: MAX_ATTEMPTS }, () => new Error('usage limit')));
  const attempts = new Map();
  f.put(email({ id: '<f1@example.org>' }));
  for (let i = 1; i < MAX_ATTEMPTS; i++) {
    await runOnce(app, f.deps, attempts);
    assert.equal(f.filed.length, 0);
  }
  await runOnce(app, f.deps, attempts);
  assert.deepEqual(f.filed.map(([, s]) => s), ['failed']);
  assert.match(f.sent[0].text, /couldn't read this email[\s\S]*usage limit/);

  const g = fakes([{ actions: [] }]);
  g.put(email({ id: '<d1@example.org>' }));
  g.put(email({ id: '<d1@example.org>' }));
  await runOnce(app, g.deps);
  assert.deepEqual(g.filed.map(([, s]) => s), ['nothing', 'seen']);
  assert.equal(g.asked.length, 1);
});

test('attachments reach Claude as files; other kinds are only named', async () => {
  const { app } = await family();
  const f = fakes([{ actions: [] }]);
  f.put(email({ id: '<a1@example.org>', attachment: 'field trip form.pdf' }));
  await runOnce(app, f.deps);
  assert.equal(f.asked[0].files[0].filename, '1-field_trip_form.pdf');
  assert.equal(f.asked[0].files[0].content.toString(), '%PDF-1.4 fake');
  assert.match(f.asked[0].prompt, /Attached files in the working folder: 1-field_trip_form\.pdf/);
  const parsed = await readMessage(email({ id: '<a2@x>' }));
  assert.equal(parsed.threadKey, '<a2@x>');
});

test('each person confirms their own address with a code; nobody sets someone else’s', async () => {
  const { app, clock, outbox, admin, adminId, kid } = await family();
  const sam = await addMemberWithDevice(app, admin, { name: 'Sam', role: 'parent', color: '#f2a65a', pin: '5678' });

  // The admin can't set an address for anyone: the field is refused.
  assert.equal((await admin.patch(`/api/v1/members/${sam.id}`, { email: 'sam@example.org' })).statusCode, 400);
  assert.equal((await sam.device.get('/api/v1/me/email')).json().email, null);

  // A code goes to the address; it only counts when typed in by the same person.
  assert.equal((await sam.device.post('/api/v1/me/email', { email: 'Sam@Example.org' })).statusCode, 202);
  const mail = outbox.at(-1);
  assert.equal(mail.to, 'sam@example.org');
  const code = mail.text.match(/\d{6}/)[0];
  assert.equal((await sam.device.get('/api/v1/me/email')).json().pending, 'sam@example.org');
  assert.equal((await kid.device.post('/api/v1/me/email/verify', { code })).statusCode, 410, 'Robin has no pending code');
  assert.match((await sam.device.post('/api/v1/me/email/verify', { code: code === '000000' ? '111111' : '000000' })).json().error, /4 tries left/);
  const ok = (await sam.device.post('/api/v1/me/email/verify', { code })).json();
  assert.deepEqual([ok.email, ok.verified, ok.pending], ['sam@example.org', true, null]);

  // An address already confirmed by someone else in the family can't be claimed.
  assert.equal((await sam.device.post('/api/v1/me/email', { email: 'robin@example.org' })).statusCode, 409);

  // Codes expire, and five wrong ones cancel the request.
  const lastCode = () => outbox.at(-1).text.match(/\d{6}/)[0];
  await sam.device.post('/api/v1/me/email', { email: 'sam2@example.org' });
  clock.add(31);
  assert.equal((await sam.device.post('/api/v1/me/email/verify', { code: lastCode() })).statusCode, 410);
  await sam.device.post('/api/v1/me/email', { email: 'sam2@example.org' });
  const wrong = lastCode() === '999999' ? '888888' : '999999';
  for (let i = 0; i < 4; i++) await sam.device.post('/api/v1/me/email/verify', { code: wrong });
  assert.equal((await sam.device.post('/api/v1/me/email/verify', { code: wrong })).statusCode, 429);
  // The confirmed address is untouched by any of that.
  assert.equal((await sam.device.get('/api/v1/me/email')).json().email, 'sam@example.org');

  // Nobody sees anyone else's address, and Claude can't change it.
  assert.ok((await admin.get('/api/v1/members')).json().members.every((m) => m.email === undefined));
  const { token } = (await admin.post('/api/v1/agent/tokens', { name: 'Laptop' })).json();
  const res = await app.inject({ method: 'POST', url: '/api/v1/me/email', payload: { email: 'x@example.org' }, headers: { authorization: `Bearer ${token}` } });
  assert.equal(res.statusCode, 403);

  assert.equal((await sam.device.delete('/api/v1/me/email')).statusCode, 204);
  assert.equal((await sam.device.get('/api/v1/me/email')).json().email, null);
  assert.ok(adminId);
});

test('with no mailbox on the server, addresses can’t be added', async () => {
  const { app } = testApp();
  const { admin } = await setUpFamily(app);
  assert.equal((await admin.post('/api/v1/me/email', { email: 'a@example.org' })).statusCode, 503);
  assert.equal((await admin.get('/api/v1/me/email')).json().mailEnabled, false);
  assert.deepEqual((await admin.get('/api/v1/mail/settings')).json(), { address: null, enabled: false });
});

test('mail settings show the address people email, to parents but not kids', async () => {
  const { admin, kid } = await family();
  assert.deepEqual((await admin.get('/api/v1/mail/settings')).json(), { address: 'family@taibo.ca', enabled: true });
  assert.equal((await kid.device.get('/api/v1/mail/settings')).statusCode, 403);
});

test('a school calendar PDF by email sets a whole break in one step, and undo takes it back', async () => {
  const { app, admin, kid } = await family();
  const f = fakes([{ actions: [
    { action: 'set_day_type', args: { date: '2027-03-15', until: '2027-03-19', memberId: kid.id, types: ['holiday'], note: 'March break' } },
    { action: 'set_day_type', args: { date: '2026-11-27', memberId: kid.id, types: ['holiday'], note: 'PA Day' } },
  ] }]);
  f.put(email({ id: '<cal1@example.org>', subject: 'School year calendar', body: 'Here is the board calendar', attachment: 'calendar-2026-27.pdf' }));
  await runOnce(app, f.deps);

  assert.match(f.asked[0].system, /PA or PD day is \["holiday"\] for each kid/);
  assert.match(f.asked[0].system, /give until/);
  assert.match(f.sent[0].text, /Day: 2027-03-15 to 2027-03-19 set to holiday for Robin/);
  const days = (await admin.get('/api/v1/days?from=2027-03-13&to=2027-03-19')).json().days;
  assert.deepEqual(days.filter((d) => d.overrides.length).map((d) => d.date), ['2027-03-15', '2027-03-16', '2027-03-17', '2027-03-18', '2027-03-19']);

  f.put(email({ id: '<cal2@example.org>', subject: 'Re: School year calendar', body: 'undo', inReplyTo: '<cal1@example.org>', references: '<cal1@example.org>' }));
  await runOnce(app, f.deps);
  const after = (await admin.get('/api/v1/days?from=2027-03-15&to=2027-03-19')).json().days;
  assert.ok(after.every((d) => !d.overrides.length));
});

/** A second family on the same server, joined by invite, whose admin confirms an address. */
async function hostedFamily(app, admin, outbox, address) {
  const token = await invite(admin, outbox, address);
  const guest = client(app);
  const code = await inviteCode(guest, outbox, token, address);
  const res = await guest.post(`/api/v1/invites/${token}/accept`, {
    household: { name: 'The Okafors', timezone: 'Europe/Lisbon' }, admin: { name: 'Kim', pin: '9753' }, code,
  });
  assert.equal(res.statusCode, 201);
  return guest;
}

test('an email goes to the sender’s own family, never the first one on the server', async () => {
  const { app, admin, outbox } = await family();
  const guest = await hostedFamily(app, admin, outbox, 'kim@example.net');
  const f = fakes([{ actions: [{ action: 'add_event', args: eventArgs }] }]);
  f.put(email({ id: '<k1@example.net>', from: 'kim@example.net' }));
  await runOnce(app, f.deps);

  assert.deepEqual(f.filed.map(([, s]) => s), ['done']);
  assert.match(f.asked[0].system, /Family: The Okafors/);
  assert.match(f.asked[0].system, /The sender is Kim \(admin\)/);
  assert.doesNotMatch(f.asked[0].system, /Nahuel|Robin/);
  assert.equal((await guest.get('/api/v1/events?from=2026-11-23&to=2026-11-29')).json().occurrences.length, 1);
  assert.equal((await admin.get('/api/v1/events?from=2026-11-23&to=2026-11-29')).json().occurrences.length, 0);
  assert.equal((await guest.get('/api/v1/mail')).json().messages.length, 1);
  assert.equal((await admin.get('/api/v1/mail')).json().messages.length, 0);
});

test('an address confirmed in two families does nothing, and says why', async () => {
  const { app, db, admin, outbox } = await family();
  await hostedFamily(app, admin, outbox, 'nahuel@example.org');
  const f = fakes([]);
  f.put(email({ id: '<d1@example.org>' }));
  await runOnce(app, f.deps);
  assert.deepEqual(f.filed.map(([, s]) => s), ['ignored']);
  assert.equal(f.asked.length, 0);
  assert.match(f.sent[0].text, /more than one family/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mail_log').get().n, 0);
});

// --- The calendar Claude checks, and what it remembers -------------------------------

/** One email through the agent, with Claude answering `answer`. */
async function mailOnce(app, answer, { id, ...rest } = {}) {
  const f = fakes([answer]);
  f.put(email({ id: id ?? `<${Math.random().toString(36).slice(2)}@example.org>`, ...rest }));
  await runOnce(app, f.deps);
  return f;
}

test('Claude sees the calendar ahead, family events by id and calendar links read-only, and nothing past', async () => {
  const { app, db, admin, adminId } = await family();
  const dentist = (await admin.post('/api/v1/events', { title: 'Dentist', allDay: false, startDate: '2026-11-26', startTime: '09:00', endDate: '2026-11-26', endTime: '10:00', location: 'Oak St', memberIds: [adminId] })).json().event;
  await admin.post('/api/v1/events', { title: 'Piano', allDay: false, startDate: '2026-11-02', startTime: '17:00', endDate: '2026-11-02', endTime: '18:00', repeat: { freq: 'weekly', byday: ['MO'] } });
  await admin.post('/api/v1/events', { title: 'Last week’s fair', allDay: true, startDate: '2026-11-16', endDate: '2026-11-16' });
  db.prepare("INSERT INTO feeds (id, household_id, name, url, color, created_at) VALUES ('f1', ?, 'School', 'https://example.org/s.ics', '#000000', '2026-11-01')").run(app.db.prepare('SELECT household_id FROM members WHERE id = ?').get(adminId).household_id);
  db.prepare("INSERT INTO feed_events (feed_id, uid, title, all_day, start, end) VALUES ('f1', 'u1', 'PA Day', 1, '2026-11-27', '2026-11-28')").run();

  const f = await mailOnce(app, { actions: [] });
  const { system } = f.asked[0];
  assert.match(system, new RegExp(`- ${dentist.id}, 2026-11-26 09:00–10:00, Dentist, at Oak St, for Nahuel`));
  // A repeating event shows once, from its next date, with its rule.
  assert.match(system, /, 2026-11-23 17:00–18:00, Piano, for everyone, repeats \(FREQ=WEEKLY;BYDAY=MO\)/);
  assert.equal(system.match(/Piano/g).length, 1);
  assert.match(system, /- calendar link, 2026-11-27, PA Day/);
  assert.doesNotMatch(system, /Last week’s fair/);
  assert.match(system, /What earlier emails taught you about this family[^\n]*\nNothing yet\./);
});

test('an event already on the calendar isn’t added again, even when Claude proposes it', async () => {
  const { app, admin, adminId, kid } = await family();
  await admin.post('/api/v1/events', { ...eventArgs, title: 'Swim Lesson – Ultra Swim 4', memberIds: [kid.id] });
  const f = await mailOnce(app, { actions: [
    // The same lesson, worded and capitalised differently, half an hour off: a duplicate.
    { action: 'add_event', args: { ...eventArgs, title: 'SWIM LESSON', startTime: '16:30', endTime: '17:30' } },
    // The same words for someone else, or at night, are a different event.
    { action: 'add_event', args: { ...eventArgs, title: 'Swim lesson', memberIds: [adminId] } },
    { action: 'add_event', args: { ...eventArgs, startTime: '19:00', endTime: '20:00' } },
  ] });
  assert.match(f.sent[0].text, /Already on the calendar: Swim Lesson – Ultra Swim 4, 2026-11-24\. Not added again\./);
  const added = (await admin.get('/api/v1/events?from=2026-11-24&to=2026-11-24')).json().occurrences
    .map((e) => [e.title, e.start, e.memberIds.join()]).sort((a, b) => a[1].localeCompare(b[1]) || a[2].localeCompare(b[2]));
  assert.deepEqual(added, [
    ['Swim Lesson – Ultra Swim 4', '2026-11-24T21:00:00.000Z', kid.id],
    ['Swim lesson', '2026-11-24T21:00:00.000Z', adminId],
    ['Swim lesson', '2026-11-25T00:00:00.000Z', ''],
  ].sort((a, b) => a[1].localeCompare(b[1]) || a[2].localeCompare(b[2])));
});

test('a calendar link’s event counts too, and an all-day one never matches a timed one', async () => {
  const { app, db, admin, adminId } = await family();
  const householdId = db.prepare('SELECT household_id FROM members WHERE id = ?').get(adminId).household_id;
  db.prepare("INSERT INTO feeds (id, household_id, name, url, color, created_at) VALUES ('f1', ?, 'School', 'https://example.org/s.ics', '#000000', '2026-11-01')").run(householdId);
  db.prepare("INSERT INTO feed_events (feed_id, uid, title, all_day, start, end) VALUES ('f1', 'u1', 'Pizza day', 1, '2026-11-25', '2026-11-26')").run();
  const f = await mailOnce(app, { actions: [
    { action: 'add_event', args: { title: 'Pizza Day!', allDay: true, startDate: '2026-11-25', endDate: '2026-11-25' } },
    { action: 'add_event', args: { title: 'Pizza day', allDay: false, startDate: '2026-11-25', startTime: '12:00', endDate: '2026-11-25', endTime: '13:00' } },
  ] });
  assert.match(f.sent[0].text, /Already on the calendar: Pizza day, 2026-11-25/);
  const family_ = (await admin.get('/api/v1/events?from=2026-11-25&to=2026-11-25')).json().occurrences.filter((o) => o.source === 'family');
  assert.deepEqual(family_.map((o) => o.allDay), [false]);
});

test('an email that changes an event updates it instead of adding another; undo puts it back', async () => {
  const { app, admin } = await family();
  const swim = (await admin.post('/api/v1/events', eventArgs)).json().event;
  const f = fakes([
    { actions: [{ action: 'update_event', args: { id: swim.id, startTime: '17:00', endTime: '18:00', location: 'Lakeside Pool' } }] },
    // A reply in the same thread can't delete what was there before it.
    { actions: [{ action: 'delete_event', args: { id: swim.id } }] },
  ]);
  f.put(email({ id: '<c1@example.org>', body: 'Swim moved to 5pm at Lakeside' }));
  await runOnce(app, f.deps);
  assert.match(f.sent[0].text, /Changed: Swim lesson \(startTime, endTime, location\)/);
  let event = (await admin.get(`/api/v1/events/${swim.id}`)).json().event;
  assert.deepEqual([event.startTime, event.location], ['17:00', 'Lakeside Pool']);

  f.put(email({ id: '<c2@example.org>', subject: 'Re: Swim', body: 'Actually drop it', inReplyTo: '<c1@example.org>', references: '<c1@example.org>' }));
  await runOnce(app, f.deps);
  assert.match(f.sent[1].text, /email can only remove what this thread added/);

  f.put(email({ id: '<c3@example.org>', subject: 'Re: Swim', body: 'undo', inReplyTo: '<c2@example.org>', references: '<c1@example.org> <c2@example.org>' }));
  await runOnce(app, f.deps);
  assert.match(f.sent[2].text, /Took back: Changed: Swim lesson/);
  event = (await admin.get(`/api/v1/events/${swim.id}`)).json().event;
  assert.deepEqual([event.startTime, event.endTime, event.location], ['16:00', '17:00', null]);
});

test('an online event from an email keeps its link; a later email can bring or drop one, and undo works', async () => {
  const { app, admin } = await family();
  const link = 'https://zoom.example.com/j/123?pwd=abc';
  const f = await mailOnce(app, { actions: [{ action: 'add_event', args: { ...eventArgs, title: 'Telehealth', location: 'Zoom', link } }] });
  assert.match(f.sent[0].text, /Event: Telehealth, 2026-11-24 16:00–17:00 \(everyone\), online: https:\/\/zoom\.example\.com\/j\/123\?pwd=abc/);
  assert.match(f.asked[0].system, /put the link that joins it in link/);
  const add = f.asked[0].schema.properties.actions.items.anyOf.find((a) => a.properties.action.const === 'add_event');
  assert.ok(add.properties.args.properties.link);
  const [o] = (await admin.get('/api/v1/events?from=2026-11-24&to=2026-11-24')).json().occurrences;
  assert.deepEqual([o.location, o.link], ['Zoom', link]);

  const g = fakes([{ actions: [{ action: 'update_event', args: { id: o.eventId, location: 'Oak St Clinic', link: null } }] }]);
  g.put(email({ id: '<o1@example.org>', body: 'Now in person' }));
  await runOnce(app, g.deps);
  // Claude sees the link an event already has.
  assert.match(g.asked[0].system, /Telehealth, at Zoom, online link https:\/\/zoom\.example\.com/);
  const read = async () => (await admin.get(`/api/v1/events/${o.eventId}`)).json().event;
  assert.deepEqual([(await read()).location, (await read()).link], ['Oak St Clinic', null]);
  g.put(email({ id: '<o2@example.org>', body: 'undo', inReplyTo: '<o1@example.org>', references: '<o1@example.org>' }));
  await runOnce(app, g.deps);
  assert.deepEqual([(await read()).location, (await read()).link], ['Zoom', link]);
});

test('a link that isn’t a web address is skipped, and the reply says so', async () => {
  const { app } = await family();
  const f = await mailOnce(app, { actions: [{ action: 'add_event', args: { ...eventArgs, link: 'javascript:alert(1)' } }] });
  assert.match(f.sent[0].text, /Skipped add_event: The online link must be a web address/);
});

test('Claude gets the link behind a Join button that the text part leaves out', async () => {
  const { app } = await family();
  const raw = email({ id: '<h1@example.org>' }).toString().split('Content-Type: text/plain')[0] + [
    'Content-Type: multipart/alternative; boundary="b2"', '', '--b2', 'Content-Type: text/plain; charset=utf-8', '', 'Class Tuesday 4pm. Info: https://example.com/info', '--b2',
    'Content-Type: text/html; charset=utf-8', '',
    '<p>Class Tuesday 4pm</p><a class="btn" href="https://zoom.example.com/j/1?a=1&amp;b=2"><b>Join</b> class</a> <a href="https://example.com/info">Info</a> <a href="mailto:x@example.com">Mail</a>',
    '--b2--'].join('\r\n');
  const f = fakes([{ actions: [] }]);
  f.put(Buffer.from(raw));
  await runOnce(app, f.deps);
  assert.match(f.asked[0].prompt, /Class Tuesday 4pm[^]*Links behind the email's buttons and words:\n- Join class: https:\/\/zoom\.example\.com\/j\/1\?a=1&b=2$/);
  // Text-only mail has no such list.
  assert.deepEqual((await readMessage(email({ id: '<h2@example.org>' }))).links, []);
});

test('changing an event that isn’t there, or another family’s, is skipped', async () => {
  const { app } = await family();
  const f = await mailOnce(app, { actions: [{ action: 'update_event', args: { id: 'nope', title: 'Hacked' } }] });
  assert.match(f.sent[0].text, /Skipped update_event: No such event/);
});

test('Claude remembers facts from an email and reads them with the next one', async () => {
  const { app, admin } = await family();
  const first = await mailOnce(app, { actions: [], remember: ['Robin goes to St. Benedict CS, grade 3.', '  Robin goes to St. Benedict CS, grade 3. '] });
  assert.match(first.sent[0].text, /Remembered: Robin goes to St\. Benedict CS, grade 3\./);
  assert.equal(first.sent[0].text.match(/Remembered/g).length, 1, 'the same fact twice is kept once');
  const [fact] = (await admin.get('/api/v1/mail/facts')).json().facts;
  assert.deepEqual([fact.text, fact.from], ['Robin goes to St. Benedict CS, grade 3.', 'Nahuel']);

  // The next email sees it, and can correct it.
  const second = await mailOnce(app, (args) => {
    assert.match(args.system, new RegExp(`- ${fact.id}, Robin goes to St\\. Benedict CS, grade 3\\.`));
    return { actions: [], forget: [fact.id, 'not-ours'], remember: ['Robin goes to St. Benedict CS, grade 4.'] };
  });
  assert.match(second.sent[0].text, /Forgot: Robin goes to St\. Benedict CS, grade 3\./);
  assert.deepEqual((await admin.get('/api/v1/mail/facts')).json().facts.map((x) => x.text), ['Robin goes to St. Benedict CS, grade 4.']);
  const log = (await admin.get('/api/v1/audit')).json().entries.filter((e) => e.action.startsWith('fact.'));
  assert.deepEqual(log.map((e) => [e.action, e.actor.name]), [['fact.remembered', 'Claude, for Nahuel (email)'], ['fact.forgotten', 'Claude, for Nahuel (email)'], ['fact.remembered', 'Claude, for Nahuel (email)']]);
});

test('undo takes back what an email taught, and brings back what it forgot', async () => {
  const { app, admin } = await family();
  const f = fakes([
    { actions: [], remember: ['Grandma Mirta is Nahuel’s mother.'] },
    (args) => ({ actions: [], forget: [args.system.match(/- ([0-9a-f-]{36}), Grandma/)[1]], remember: ['Grandma Mirta lives in Toronto.'] }),
  ]);
  f.put(email({ id: '<g1@example.org>' }));
  await runOnce(app, f.deps);
  f.put(email({ id: '<g2@example.org>', subject: 'Grandma' }));
  await runOnce(app, f.deps);
  f.put(email({ id: '<g3@example.org>', subject: 'Re: Grandma', body: 'undo', inReplyTo: '<g2@example.org>', references: '<g2@example.org>' }));
  await runOnce(app, f.deps);
  assert.match(f.sent[2].text, /Took back: Remembered: Grandma Mirta lives in Toronto\./);
  assert.match(f.sent[2].text, /Took back: Forgot: Grandma Mirta is Nahuel’s mother\./);
  assert.deepEqual((await admin.get('/api/v1/mail/facts')).json().facts.map((x) => [x.text, x.from]), [['Grandma Mirta is Nahuel’s mother.', 'Nahuel']]);
});

test('a family’s memory holds 100 facts; past that the sender hears it’s full', async () => {
  const { app, db, admin } = await family();
  const { household_id: householdId } = db.prepare("SELECT household_id FROM members WHERE name = 'Nahuel'").get();
  for (let i = 0; i < 100; i += 1) db.prepare('INSERT INTO mail_facts (id, household_id, text, created_at) VALUES (?, ?, ?, ?)').run(`f${i}`, householdId, `Fact ${i}`, '2026-11-01');
  const f = await mailOnce(app, { actions: [], remember: ['One more fact.'] });
  assert.match(f.sent[0].text, /memory for your family is full/);
  assert.equal((await admin.get('/api/v1/mail/facts')).json().facts.length, 100);
});

test('parents see and remove what Claude remembers; kids and other families can’t', async () => {
  const { app, db, admin, kid } = await family();
  await mailOnce(app, { actions: [], remember: ['Robin plays soccer on Saturdays.'] });
  const [fact] = (await admin.get('/api/v1/mail/facts')).json().facts;
  assert.equal((await kid.device.get('/api/v1/mail/facts')).statusCode, 403);
  assert.equal((await kid.device.delete(`/api/v1/mail/facts/${fact.id}`)).statusCode, 403);

  // Another family's fact looks like it doesn't exist, and never reaches this family's Claude.
  db.exec(`INSERT INTO households (id, name, timezone, created_at) VALUES ('h2', 'Others', 'America/Toronto', '2026-01-01');
    INSERT INTO mail_facts (id, household_id, text, created_at) VALUES ('theirs', 'h2', 'Their secret fact.', '2026-11-01');`);
  assert.equal((await admin.delete('/api/v1/mail/facts/theirs')).statusCode, 404);
  const f = await mailOnce(app, { actions: [] });
  assert.doesNotMatch(f.asked[0].system, /Their secret fact/);

  assert.equal((await admin.delete(`/api/v1/mail/facts/${fact.id}`)).statusCode, 204);
  assert.deepEqual((await admin.get('/api/v1/mail/facts')).json().facts, []);
  const entry = (await admin.get('/api/v1/audit')).json().entries[0];
  assert.deepEqual([entry.action, entry.actor.name, entry.target.name], ['fact.forgotten', 'Nahuel', 'Robin plays soccer on Saturdays.']);
});
