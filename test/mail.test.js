import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runOnce, MAX_ATTEMPTS } from '../src/mail/agent.js';
import { authenticated, isUndo, readMessage } from '../src/mail/message.js';
import { addMemberWithDevice, fakeClock, setUpFamily, testApp } from './helpers.js';

const robin = { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468', email: 'robin@example.org' };

/** A raw email as Gmail would hand it over, with Gmail's own check on top. */
function email({ from = 'nahuel@example.org', subject = 'Swim', body = 'Swim lesson Tuesday 4pm', id, inReplyTo, references, auth = 'pass', extraHeaders = [], attachment }) {
  const domain = from.split('@')[1];
  const lines = [];
  if (auth) lines.push(`Authentication-Results: mx.google.com; dkim=${auth} header.i=@${domain}; spf=pass smtp.mailfrom=${from}; dmarc=${auth} (p=NONE sp=NONE dis=NONE) header.from=${domain}`);
  lines.push(...extraHeaders, `From: Someone <${from}>`, 'To: flow@taibo.ca', `Subject: ${subject}`, 'Date: Mon, 23 Nov 2026 09:00:00 -0500', `Message-ID: ${id}`);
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
        return typeof next === 'function' ? next(args) : next;
      },
    },
  };
}

async function family() {
  const clock = fakeClock('2026-11-23T14:00:00Z');
  const { app, db } = testApp({ now: clock.now });
  const { admin, adminId } = await setUpFamily(app);
  await admin.patch(`/api/v1/members/${adminId}`, { email: 'nahuel@example.org' });
  const kid = await addMemberWithDevice(app, admin, robin);
  const { lists } = (await admin.get('/api/v1/lists')).json();
  return { app, db, admin, adminId, kid, shopping: lists.find((l) => l.kind === 'shopping') };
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
  const { app, admin, shopping } = await family();
  const f = fakes([{
    actions: [
      { action: 'add_event', args: eventArgs },
      { action: 'add_list_item', args: { id: shopping.id, text: '2 avocados' } },
    ],
    note: 'I guessed the lesson is an hour.',
  }]);
  f.put(email({ id: '<m1@example.org>' }));
  await runOnce(app, f.deps);

  assert.deepEqual(f.filed.map(([, s]) => s), ['done']);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].to, 'nahuel@example.org');
  assert.match(f.sent[0].text, /Event: Swim lesson, 2026-11-24 16:00–17:00/);
  assert.match(f.sent[0].text, /Added to Shopping: 2 avocados/);
  assert.match(f.sent[0].text, /I guessed the lesson is an hour/);
  assert.match(f.sent[0].text, /Reply “undo”/);

  // Claude was told who sent it and which lists exist, and offered only email's actions.
  assert.match(f.asked[0].system, /The sender is Nahuel \(admin\)/);
  assert.match(f.asked[0].system, new RegExp(shopping.id));
  const offered = f.asked[0].schema.properties.actions.items.anyOf.map((a) => a.properties.action.const);
  assert.ok(offered.includes('add_routine') && !offered.includes('delete_routine') && !offered.includes('update_event'));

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

test('a trusted outside sender gets Claude’s own narrow scope and no reply', async () => {
  const { app, admin, kid } = await family();
  assert.equal((await kid.device.put('/api/v1/mail/settings', { trustedSenders: ['news@school.example'] })).statusCode, 403);
  assert.equal((await admin.put('/api/v1/mail/settings', { trustedSenders: ['News@School.example'] })).statusCode, 200);
  const f = fakes([{
    actions: [
      { action: 'add_event', args: { title: 'PD day', allDay: true, startDate: '2026-11-27', endDate: '2026-11-27' } },
      { action: 'add_task', args: { memberId: kid.id, date: '2026-11-24', title: 'Bring form', showAt: '07:00', dueAt: '08:30', expiresAt: '09:00', reward: { kind: 'points', amount: 5 } } },
    ],
  }]);
  f.put(email({ id: '<n1@school.example>', from: 'news@school.example', subject: 'Newsletter' }));
  await runOnce(app, f.deps);

  assert.equal(f.sent.length, 0);
  const offered = f.asked[0].schema.properties.actions.items.anyOf.map((a) => a.properties.action.const);
  assert.deepEqual(offered.sort(), ['add_event', 'add_list_item', 'add_task']);
  const { messages } = (await admin.get('/api/v1/mail')).json();
  assert.deepEqual(messages[0].steps.map((s) => s.summary), ['Event: PD day, 2026-11-27 (everyone)']);
  assert.equal((await admin.get('/api/v1/tasks?date=2026-11-24')).json().tasks.length, 0);
});

test('a kid’s email can only do what the kid can', async () => {
  const { app, shopping } = await family();
  const f = fakes([{ actions: [{ action: 'add_event', args: eventArgs }, { action: 'add_list_item', args: { id: shopping.id, text: 'chocolate' } }] }]);
  f.put(email({ id: '<k1@example.org>', from: 'robin@example.org' }));
  await runOnce(app, f.deps);
  const offered = f.asked[0].schema.properties.actions.items.anyOf.map((a) => a.properties.action.const);
  assert.deepEqual(offered, ['add_list_item', 'remove_list_item']);
  assert.match(f.sent[0].text, /Skipped add_event: not allowed by email/);
  assert.match(f.sent[0].text, /Added to Shopping: chocolate/);
});

test('replying “undo” takes the thread back; a fix removes only what the thread added', async () => {
  const { app, admin, shopping } = await family();
  let eventId;
  const f = fakes([
    { actions: [{ action: 'add_event', args: eventArgs }, { action: 'add_list_item', args: { id: shopping.id, text: 'milk' } }] },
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
  assert.match(f.sent[2].text, /Took back: Added to Shopping: milk/);
  events = (await admin.get('/api/v1/events?from=2026-11-23&to=2026-11-29')).json().occurrences;
  assert.deepEqual(events, []);
  assert.equal((await admin.get(`/api/v1/lists/${shopping.id}`)).json().items.length, 0);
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

test('member emails: an admin sets them, they’re unique, and only the admin sees them', async () => {
  const { app, admin, kid } = await family();
  const sam = await addMemberWithDevice(app, admin, { name: 'Sam', role: 'parent', color: '#f2a65a', pin: '5678' });
  const clash = await admin.patch(`/api/v1/members/${sam.id}`, { email: 'Robin@Example.org' });
  assert.equal(clash.statusCode, 409);
  assert.equal((await admin.get('/api/v1/members')).json().members.find((m) => m.name === 'Robin').email, 'robin@example.org');
  assert.equal((await sam.device.get('/api/v1/members')).json().members.find((m) => m.name === 'Robin').email, undefined);
  assert.equal((await kid.device.get('/api/v1/mail')).statusCode, 403);
  assert.equal((await sam.device.get('/api/v1/mail/settings')).json().enabled, false);
});
