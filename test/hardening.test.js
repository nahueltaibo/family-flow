import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';
import { gmailMailer, gmailSender } from '../src/mail/gmail.js';
import { isLocalAddress, parseTrustedProxies } from '../src/net.js';
import { rateLimiter } from '../src/ratelimit.js';
import { HEARTBEAT_MS } from '../src/routes/stream.js';
import { client, fakeClock, setUpFamily, testApp, validSetup } from './helpers.js';

test('sign-in tries are limited per address, and the limit says when to try again', async () => {
  const clock = fakeClock();
  const { app } = testApp({ now: clock.now, limiter: rateLimiter({ now: clock.now, limits: { signin: [3, 60] } }) });
  const { admin, adminId } = await setUpFamily(app);
  await admin.delete('/api/v1/session');
  for (let i = 0; i < 3; i++) assert.equal((await admin.post('/api/v1/session', { memberId: adminId, pin: '0000' })).statusCode, 401);
  const limited = await admin.post('/api/v1/session', { memberId: adminId, pin: '1234' });
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.headers['retry-after'], '60');
  assert.match(limited.json().error, /Try again in 60 s/);
  // Another address isn't held up, and the window ends.
  const other = client(app, { remoteAddress: '192.168.1.30' });
  other.jar.ff_device = admin.jar.ff_device;
  assert.equal((await other.post('/api/v1/session', { memberId: adminId, pin: '1234' })).statusCode, 200);
  clock.add(1);
  assert.equal((await admin.post('/api/v1/session', { memberId: adminId, pin: '1234' })).statusCode, 200);
});

test('setup, joining and /mcp are limited per address too', async () => {
  const limits = { setup: [2, 600], join: [2, 600], mcp: [2, 60] };
  const { app } = testApp({ limiter: rateLimiter({ limits }) });
  const outsider = client(app, { remoteAddress: '203.0.113.7' });
  assert.equal((await outsider.post('/api/v1/setup', { ...validSetup, admin: { name: '', pin: '1' } })).statusCode, 400);
  assert.equal((await outsider.post('/api/v1/setup', { ...validSetup, admin: { name: '', pin: '1' } })).statusCode, 400);
  assert.equal((await outsider.post('/api/v1/setup', validSetup)).statusCode, 429);
  const { admin } = await setUpFamily(app);

  for (let i = 0; i < 2; i++) assert.equal((await client(app, { remoteAddress: '203.0.113.8' }).post('/api/v1/devices/join', {})).statusCode, 202);
  assert.equal((await client(app, { remoteAddress: '203.0.113.8' }).post('/api/v1/devices/join', {})).statusCode, 429);
  // Asking for one more person from an approved device counts against the same bucket.
  assert.equal((await outsider.post('/api/v1/devices/request', { memberId: 'x' })).statusCode, 401);
  assert.equal((await outsider.post('/api/v1/devices/request', { memberId: 'x' })).statusCode, 401);
  assert.equal((await outsider.post('/api/v1/devices/request', { memberId: 'x' })).statusCode, 429);

  const mcp = () => app.inject({ method: 'POST', url: '/mcp', remoteAddress: '203.0.113.9', payload: {} });
  assert.notEqual((await mcp()).statusCode, 429);
  assert.notEqual((await mcp()).statusCode, 429);
  assert.equal((await mcp()).statusCode, 429);
  // Routes with no bucket are never limited.
  for (let i = 0; i < 5; i++) assert.equal((await admin.get('/api/v1/session')).statusCode, 200);
});

test('a factor of 0 turns the limits off', () => {
  const limiter = rateLimiter({ limits: { join: [1, 60] }, factor: 0 });
  for (let i = 0; i < 5; i++) assert.equal(limiter.hit('join', '1.2.3.4').ok, true);
  const scaled = rateLimiter({ limits: { join: [1, 60] }, factor: 3 });
  assert.deepEqual([1, 2, 3, 4].map(() => scaled.hit('join', '1.2.3.4').ok), [true, true, true, false]);
});

test('home, Tailscale and loopback addresses count as local; the internet does not', () => {
  for (const ip of ['192.168.1.5', '10.0.0.1', '172.20.0.3', '100.101.102.103', '127.0.0.1', '::1', '::ffff:192.168.1.5', 'fd7a:115c:a1e0::1']) {
    assert.equal(isLocalAddress(ip), true, ip);
  }
  for (const ip of ['203.0.113.7', '8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1', '::ffff:8.8.8.8', '', 'nonsense', undefined]) {
    assert.equal(isLocalAddress(ip), false, String(ip));
  }
});

test('FF_TRUSTED_PROXIES takes addresses and CIDR ranges, and trusts nobody by default', () => {
  assert.equal(parseTrustedProxies(''), false);
  assert.equal(parseTrustedProxies(undefined), false);
  assert.deepEqual(parseTrustedProxies(' 10.71.0.2 , 172.30.0.0/16,::1 '), ['10.71.0.2', '172.30.0.0/16', '::1']);
  assert.throws(() => parseTrustedProxies('cloudflared'), /isn’t an address/);
  assert.throws(() => parseTrustedProxies('10.0.0.0/33'), /isn’t an address/);
  assert.equal(typeof parseTrustedProxies(' 1 '), 'function');
  assert.throws(() => parseTrustedProxies('0'), /out of range/);
  assert.throws(() => parseTrustedProxies('9'), /out of range/);
  assert.equal(loadConfig({}).trustedProxies, false);
  assert.deepEqual(loadConfig({ FF_TRUSTED_PROXIES: '10.71.0.2' }).trustedProxies, ['10.71.0.2']);
});

test('the compose file trusts only the tunnel and the network’s gateway', () => {
  const compose = fs.readFileSync(new URL('../deploy/docker-compose.yml', import.meta.url), 'utf8');
  const trusted = compose.match(/FF_TRUSTED_PROXIES=(\S+)/)[1];
  const tunnel = compose.match(/cloudflared:[\s\S]*?ipv4_address: (\S+)/)[1];
  const gateway = compose.match(/gateway: (\S+)/)[1];
  assert.deepEqual(parseTrustedProxies(trusted).sort(), [tunnel, gateway].sort());
  // Containers without a fixed address are kept out of the tunnel's.
  assert.match(compose, /ip_range: 172\.30\.71\.128\/25/);
  assert.match(compose, /profiles: \[tunnel\]/);
});

test('the live stream pings well inside Cloudflare’s idle timeout', () => {
  assert.ok(HEARTBEAT_MS <= 60_000);
});

test('behind Fly, two hops in is the client, whatever it prepends', async () => {
  const { app } = testApp({ trustProxy: parseTrustedProxies('2') });
  app.get('/whoami', { config: { access: 'public' } }, async (request) => ({ ip: request.ip }));
  const res = await app.inject({ url: '/whoami', remoteAddress: '66.241.124.217', headers: { 'x-forwarded-for': '127.0.0.1, 203.0.113.7, 66.241.124.217' } });
  assert.equal(res.json().ip, '203.0.113.7');
});

test('outgoing mail can go through another SMTP service, which needs all of its settings', () => {
  const base = { FF_MAIL_USER: 'flow@example.org', FF_MAIL_PASSWORD: 'app pass word', FF_MAIL_ADDRESS: 'flow@family.example' };
  assert.equal(loadConfig(base).mail.send, null);
  const send = { FF_SMTP_HOST: 'smtp.resend.com', FF_SMTP_USER: 'resend', FF_SMTP_PASSWORD: 're_x', FF_MAIL_FROM: 'Family Flow <family@mail.example>' };
  assert.deepEqual(loadConfig({ ...base, ...send }).mail.send, { host: 'smtp.resend.com', port: 465, user: 'resend', password: 're_x', from: 'Family Flow <family@mail.example>' });
  assert.equal(loadConfig({ ...base, ...send, FF_SMTP_PORT: '587' }).mail.send.port, 587);
  assert.throws(() => loadConfig({ ...base, ...send, FF_MAIL_FROM: '' }), /FF_MAIL_FROM/);
  assert.throws(() => loadConfig({ ...base, FF_SMTP_HOST: 'smtp.resend.com' }), /FF_SMTP_USER/);
});

test('the address people email is FF_MAIL_ADDRESS, and shown in dev mail only when set up there', () => {
  const box = { FF_MAIL_USER: 'robot@example.org', FF_MAIL_PASSWORD: 'app pass word' };
  assert.equal(loadConfig({ ...box, FF_MAIL_ADDRESS: 'family@taibo.ca' }).mailAddress, 'family@taibo.ca');
  assert.equal(loadConfig(box).mailAddress, 'robot@example.org');
  assert.equal(loadConfig({ FF_DEV_MAIL: '1', FF_MAIL_ADDRESS: 'family@taibo.ca' }).mailAddress, 'family@taibo.ca');
  assert.equal(loadConfig({ FF_DEV_MAIL: '1' }).mailAddress, 'family@localhost');
  // Not set up: no mailbox and no dev mail, so no address is shown.
  assert.equal(loadConfig({ FF_MAIL_ADDRESS: 'family@taibo.ca' }).mailAddress, null);
});

test('mail sent through another service replies to the family inbox, unless the message says otherwise', async () => {
  const sent = [];
  const transport = { sendMail: async (m) => { sent.push(m); } };
  const mailer = gmailMailer(transport, 'Family Flow <family@mail.example>', 'flow@family.example');
  await mailer({ to: 'kim@example.net', subject: 'Code', text: '123456' });
  await mailer({ to: 'kim@example.net', subject: 'Invite', text: 'x', replyTo: 'owner@example.org' });
  assert.deepEqual(sent.map((m) => [m.from, m.replyTo]), [['Family Flow <family@mail.example>', 'flow@family.example'], ['Family Flow <family@mail.example>', 'owner@example.org']]);
  await gmailSender(transport, 'Family Flow <family@mail.example>', 'flow@family.example')({ from: 'kim@example.net', subject: 'Swim', messageId: '<a@x>', references: [] }, 'Done');
  assert.equal(sent[2].replyTo, 'flow@family.example');
  assert.equal(sent[2].subject, 'Re: Swim');
});
