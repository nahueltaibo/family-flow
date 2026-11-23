import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { backupDaily, copyOffsite, decryptFile, encryptFile } from '../src/backup.js';
import { loadConfig } from '../src/config.js';
import { isLocalAddress, parseTrustedProxies } from '../src/net.js';
import { rateLimiter } from '../src/ratelimit.js';
import { HEARTBEAT_MS } from '../src/routes/stream.js';
import { client, fakeClock, setUpFamily, testApp, validSetup } from './helpers.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ff-hardening-'));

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
  assert.equal(loadConfig({}).trustedProxies, false);
  assert.deepEqual(loadConfig({ FF_TRUSTED_PROXIES: '10.71.0.2' }).trustedProxies, ['10.71.0.2']);
});

test('the off-site copy needs both a folder and a passphrase', () => {
  assert.equal(loadConfig({}).backupCopy, null);
  assert.equal(loadConfig({ FF_BACKUP_COPY_DIR: '/mnt/nas' }).backupCopy, null);
  assert.equal(loadConfig({ FF_BACKUP_COPY_DIR: '/mnt/nas' }).backupCopyHalfSet, true);
  const set = loadConfig({ FF_BACKUP_COPY_DIR: '/mnt/nas', FF_BACKUP_PASSPHRASE: 'made up words' });
  assert.equal(set.backupCopy.passphrase, 'made up words');
  assert.equal(set.backupCopy.keep, 30);
  assert.equal(set.backupCopyHalfSet, false);
});

test('a backup is encrypted, can be read back only with the passphrase, and is never left half-written', async () => {
  const dir = tmp();
  const plain = path.join(dir, 'family-flow-2026-11-23.db');
  fs.writeFileSync(plain, 'SQLite format 3\0 The Rivers');
  const sealed = path.join(dir, 'copy.enc');
  await encryptFile(plain, sealed, 'correct horse');
  const bytes = fs.readFileSync(sealed);
  assert.ok(!bytes.includes('Rivers'));
  assert.equal(bytes.subarray(0, 4).toString(), 'FFB1');
  assert.ok(!fs.existsSync(`${sealed}.part`));

  await decryptFile(sealed, path.join(dir, 'back.db'), 'correct horse');
  assert.equal(fs.readFileSync(path.join(dir, 'back.db'), 'utf8'), 'SQLite format 3\0 The Rivers');
  await assert.rejects(decryptFile(sealed, path.join(dir, 'bad.db'), 'wrong'));
  bytes[40] ^= 1;
  fs.writeFileSync(sealed, bytes);
  await assert.rejects(decryptFile(sealed, path.join(dir, 'bad.db'), 'correct horse'));
  fs.writeFileSync(sealed, 'not a backup');
  await assert.rejects(decryptFile(sealed, path.join(dir, 'bad.db'), 'correct horse'), /Not a Family Flow backup/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the newest snapshot is copied off-site once, catching up a missed night, and old copies go', async () => {
  const dir = tmp();
  const backups = path.join(dir, 'backups');
  const offsite = path.join(dir, 'nas');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t (x); INSERT INTO t VALUES (42);');
  assert.deepEqual(await copyOffsite((fs.mkdirSync(backups), backups), offsite, 'pw'), { file: null, copied: false });

  for (const day of ['01', '02', '03']) {
    backupDaily(db, backups, { now: new Date(`2026-11-${day}T03:00:00Z`) });
    assert.equal((await copyOffsite(backups, offsite, 'pw', { keep: 2 })).copied, true);
    assert.equal((await copyOffsite(backups, offsite, 'pw', { keep: 2 })).copied, false);
  }
  assert.deepEqual(fs.readdirSync(offsite).sort(), ['family-flow-2026-11-02.db.enc', 'family-flow-2026-11-03.db.enc']);

  const restored = path.join(dir, 'restored.db');
  await decryptFile(path.join(offsite, 'family-flow-2026-11-03.db.enc'), restored, 'pw');
  const back = new DatabaseSync(restored);
  assert.equal(back.prepare('SELECT x FROM t').get().x, 42);
  back.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the compose file trusts exactly the tunnel’s fixed address', () => {
  const compose = fs.readFileSync(new URL('../deploy/docker-compose.yml', import.meta.url), 'utf8');
  const trusted = compose.match(/FF_TRUSTED_PROXIES=(\S+)/)[1];
  const tunnel = compose.match(/cloudflared:[\s\S]*?ipv4_address: (\S+)/)[1];
  assert.deepEqual(parseTrustedProxies(trusted), [tunnel]);
  // Containers without a fixed address are kept out of the tunnel's.
  assert.match(compose, /ip_range: 172\.30\.71\.128\/25/);
  assert.match(compose, /profiles: \[tunnel\]/);
});

test('the live stream pings well inside Cloudflare’s idle timeout', () => {
  assert.ok(HEARTBEAT_MS <= 60_000);
});
