import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { credentialEnv } from '../src/mail/claude.js';
import { runOnce } from '../src/mail/agent.js';
import { loadSecretKey, secretBox } from '../src/secrets.js';
import { addMemberWithDevice, fakeClock, setUpFamily, testApp } from './helpers.js';

// Short enough that the CI secret scan doesn't mistake it for a real token.
const FAKE_TOKEN = 'sk-ant-oat01-FAKEabcd';

function email(id, body = 'add milk') {
  return Buffer.from([
    'Authentication-Results: mx.google.com; dkim=pass header.i=@example.org; dmarc=pass (p=NONE) header.from=example.org',
    'From: Nahuel <nahuel@example.org>', 'Subject: Hi', 'Date: Mon, 23 Nov 2026 09:00:00 -0500', `Message-ID: ${id}`,
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', '', body,
  ].join('\r\n'));
}

/** A family whose admin confirmed nahuel@example.org, and a Claude stand-in that records each call. */
async function family() {
  const clock = fakeClock('2026-11-23T14:00:00Z');
  const outbox = [];
  const { app, db } = testApp({ now: clock.now, mailAddress: 'family@taibo.ca', mailer: async (m) => { outbox.push(m); } });
  const { admin } = await setUpFamily(app);
  await admin.post('/api/v1/me/email', { email: 'nahuel@example.org' });
  await admin.post('/api/v1/me/email/verify', { code: outbox.at(-1).text.match(/\d{6}/)[0] });
  const calls = [];
  const sent = [];
  const queue = [];
  const deps = {
    inbox: {
      async *messages() { for (const m of [...queue]) yield m; },
      async file(uid) { queue.splice(queue.findIndex((m) => m.uid === uid), 1); },
    },
    send: async (msg, text) => { sent.push(text); },
    askClaude: async (args) => {
      calls.push(args);
      return { output: { actions: [] }, usage: { input_tokens: 4000, output_tokens: 300, cache_read_input_tokens: 500 }, costUsd: 0.0165, model: 'claude-test' };
    },
  };
  let uid = 0;
  const deliver = async (raw) => {
    queue.push({ uid: ++uid, raw });
    await runOnce(app, deps);
  };
  return { app, db, clock, admin, calls, sent, deliver };
}

test('secrets are sealed with the server’s key and can’t be altered', () => {
  const box = secretBox(Buffer.alloc(32, 7));
  const sealed = box.encrypt(FAKE_TOKEN);
  assert.ok(!sealed.includes('FAKE'));
  assert.equal(box.decrypt(sealed), FAKE_TOKEN);
  const tampered = Buffer.from(sealed, 'base64');
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => box.decrypt(tampered.toString('base64')));
  assert.throws(() => secretBox(Buffer.alloc(32, 8)).decrypt(sealed));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-key-'));
  const key = loadSecretKey({}, dir);
  assert.equal(key.length, 32);
  assert.deepEqual(loadSecretKey({}, dir), key, 'the key file is made once and reused');
  assert.throws(() => loadSecretKey({ FF_SECRET_KEY: 'dG9vIHNob3J0' }, dir), /32 bytes/);
});

test('a family credential replaces the server’s in Claude’s environment', () => {
  const base = { CLAUDE_CODE_OAUTH_TOKEN: 'server', ANTHROPIC_API_KEY: 'server-key', PATH: 'x' };
  assert.equal(credentialEnv(base, null).CLAUDE_CODE_OAUTH_TOKEN, 'server');
  const sub = credentialEnv(base, { kind: 'subscription', secret: 'mine' });
  assert.deepEqual([sub.CLAUDE_CODE_OAUTH_TOKEN, sub.ANTHROPIC_API_KEY, sub.PATH], ['mine', undefined, 'x']);
  const key = credentialEnv(base, { kind: 'api_key', secret: 'my-key' });
  assert.deepEqual([key.CLAUDE_CODE_OAUTH_TOKEN, key.ANTHROPIC_API_KEY], [undefined, 'my-key']);
});

test('each email’s Claude use is recorded per person and month', async () => {
  const { app, admin, deliver } = await family();
  await deliver(email('<u1@example.org>'));
  await deliver(email('<u2@example.org>'));
  const u = (await admin.get('/api/v1/ai/usage')).json();
  assert.equal(u.month, '2026-11');
  assert.deepEqual(u.total, { requests: 2, inputTokens: 9000, outputTokens: 600, costUsd: 0.033 });
  assert.deepEqual(u.byMember.map((r) => [r.name, r.requests]), [['Nahuel', 2]]);
  assert.deepEqual(u.byCredential.map((r) => r.credential), ['server']);
  assert.equal((await admin.get('/api/v1/ai/usage?month=2026-10')).json().total.requests, 0);

  const sam = await addMemberWithDevice(app, admin, { name: 'Sam', role: 'parent', color: '#f2a65a', pin: '5678' });
  const kid = await addMemberWithDevice(app, admin, { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468' });
  assert.equal((await sam.device.get('/api/v1/ai/usage')).statusCode, 200);
  assert.equal((await kid.device.get('/api/v1/ai/usage')).statusCode, 403);
});

test('at the monthly cap, email stops without calling Claude, and says so', async () => {
  const { app, admin, calls, sent, deliver } = await family();
  const sam = await addMemberWithDevice(app, admin, { name: 'Sam', role: 'parent', color: '#f2a65a', pin: '5678' });
  assert.equal((await sam.device.put('/api/v1/ai/limit', { tokens: 4000 })).statusCode, 403);
  assert.equal((await admin.put('/api/v1/ai/limit', { tokens: 500 })).json().error, 'tokens must be at least 1000.');
  // One email uses 4,800 tokens (cache reads count), so the second one is over a 4,000 cap.
  assert.equal((await admin.put('/api/v1/ai/limit', { tokens: 4000 })).statusCode, 200);

  await deliver(email('<c1@example.org>'));
  assert.equal(calls.length, 1);
  await deliver(email('<c2@example.org>'));
  assert.equal(calls.length, 1, 'over the cap, Claude isn’t asked');
  assert.match(sent.at(-1), /this month’s Claude limit/);

  // Lifting the cap lets email through again.
  await admin.put('/api/v1/ai/limit', { tokens: null });
  await deliver(email('<c3@example.org>'));
  assert.equal(calls.length, 2);
});

test('a family’s own credential is sealed, used for its email, and never shown', async () => {
  const { app, db, admin, calls, deliver } = await family();
  const sam = await addMemberWithDevice(app, admin, { name: 'Sam', role: 'parent', color: '#f2a65a', pin: '5678' });
  assert.equal((await sam.device.put('/api/v1/ai/credential', { kind: 'subscription', secret: FAKE_TOKEN })).statusCode, 403);
  assert.match((await admin.put('/api/v1/ai/credential', { kind: 'api_key', secret: FAKE_TOKEN })).json().error, /sk-ant-api/);

  const set = (await admin.put('/api/v1/ai/credential', { kind: 'subscription', secret: FAKE_TOKEN })).json();
  assert.deepEqual([set.credential.kind, set.credential.hint], ['subscription', 'abcd']);
  const row = db.prepare('SELECT ai_credential_enc FROM households').get();
  assert.ok(row.ai_credential_enc && !row.ai_credential_enc.includes('FAKE'));
  assert.ok(!JSON.stringify((await admin.get('/api/v1/ai/usage')).json()).includes('FAKE'));

  await deliver(email('<k1@example.org>'));
  assert.deepEqual(calls.at(-1).credential, { kind: 'subscription', secret: FAKE_TOKEN });
  assert.deepEqual((await admin.get('/api/v1/ai/usage')).json().byCredential.map((r) => r.credential), ['household']);

  // A body-less request labelled JSON is still checked for permission, not a server error.
  const empty = await app.inject({ method: 'DELETE', url: '/api/v1/ai/credential', headers: { 'content-type': 'application/json' }, cookies: sam.device.jar });
  assert.equal(empty.statusCode, 403);
  assert.equal((await admin.delete('/api/v1/ai/credential')).statusCode, 204);
  await deliver(email('<k2@example.org>'));
  assert.equal(calls.at(-1).credential, null);

  const log = (await admin.get('/api/v1/audit')).json().entries.map((e) => e.action);
  assert.ok(log.includes('ai.credential.set') && log.includes('ai.credential.removed'));
  assert.ok(!JSON.stringify((await admin.get('/api/v1/audit')).json()).includes('FAKE'));
});

test('a token pasted with breaks or spaces is saved as one line, and odd characters are refused', async () => {
  const { db, app, admin, calls, deliver } = await family();
  const wrapped = `  ${FAKE_TOKEN.slice(0, 9)}\r\n${FAKE_TOKEN.slice(9, 15)}  ${FAKE_TOKEN.slice(15)}\n`;
  const set = (await admin.put('/api/v1/ai/credential', { kind: 'subscription', secret: wrapped })).json();
  assert.equal(set.credential.hint, 'abcd');
  await deliver(email('<w1@example.org>'));
  assert.deepEqual(calls.at(-1).credential, { kind: 'subscription', secret: FAKE_TOKEN });

  const bad = await admin.put('/api/v1/ai/credential', { kind: 'subscription', secret: `${FAKE_TOKEN}​"x` });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.json().error, /as one line/);

  // A token saved before this fix, with a space inside, is still used cleaned.
  db.prepare('UPDATE households SET ai_credential_enc = ?').run(app.secrets.encrypt(`${FAKE_TOKEN.slice(0, 15)} ${FAKE_TOKEN.slice(15)}`));
  await deliver(email('<w2@example.org>'));
  assert.deepEqual(calls.at(-1).credential, { kind: 'subscription', secret: FAKE_TOKEN });
});
