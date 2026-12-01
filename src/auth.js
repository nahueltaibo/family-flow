import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { resolveAgent } from './agent.js';
import { allowed, isKnownAccess } from './permissions.js';
import { verifyPin } from './pin.js';

export const DEVICE_COOKIE = 'ff_device';
export const SESSION_COOKIE = 'ff_session';
const DEVICE_MAX_AGE_S = 2 * 365 * 24 * 3600;
const SESSION_MAX_AGE_S = 30 * 24 * 3600;
const TOUCH_EVERY_MS = 60_000;

export const MAX_PIN_ATTEMPTS = 5;
export const LOCK_MS = 60_000;
/** On a shared screen, 5 wrong PINs lock that kid for less, so the next try comes soon. */
export const WALL_LOCK_MS = 30_000;
/** The touch screen counts the idle time itself; the server only adds this much slack for touches it throttles. */
export const WALL_SLACK_S = 15;
export const WALL_IDLE_CHOICES = [10, 15, 30, 60];

export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token) => createHash('sha256').update(token).digest('hex');

export function parseCookies(header = '') {
  const cookies = {};
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) cookies[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  return cookies;
}

function setCookie(request, reply, name, value, maxAge) {
  // Secure only over HTTPS: the LAN address is plain HTTP, and a Secure cookie would never come back.
  const secure = request.protocol === 'https' ? '; Secure' : '';
  reply.header('set-cookie', `${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`);
}

export const publicMember = (m) => ({ id: m.id, name: m.name, role: m.role, color: m.color, avatar: m.avatar, birthday: m.birthday ?? null });

/** Sets a new device cookie and returns its token's hash. */
export function issueDeviceToken(request, reply) {
  const token = newToken();
  setCookie(request, reply, DEVICE_COOKIE, token, DEVICE_MAX_AGE_S);
  return hashToken(token);
}

/** Adds a device the household trusts. Only setup, a claim or an admin's code approval may call this. */
export function insertDevice(app, householdId, name, tokenHash, kind = null) {
  const now = app.nowIso();
  const device = { id: randomUUID(), household_id: householdId, name, kind };
  app.db.prepare('INSERT INTO devices (id, household_id, name, token_hash, created_at, last_seen_at, kind) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(device.id, householdId, name, tokenHash, now, now, kind);
  return device;
}

/** Phone, tablet or laptop from a browser's user agent; null when it can't tell. An iPad asking for the desktop site reads as a laptop. */
export function deviceKind(userAgent = '') {
  if (/iPad|Tablet|Kindle|Silk/.test(userAgent)) return 'tablet';
  if (/Android/.test(userAgent)) return /Mobile/.test(userAgent) ? 'phone' : 'tablet';
  if (/iPhone|iPod|Mobile/.test(userAgent)) return 'phone';
  if (/Windows|Macintosh|CrOS|X11|Linux/.test(userAgent)) return 'laptop';
  return null;
}

export function createDevice(app, request, reply, householdId, name) {
  return insertDevice(app, householdId, name, issueDeviceToken(request, reply), deviceKind(request.headers['user-agent']));
}

export function startSession(app, request, reply, deviceId, memberId, { idleSeconds = null } = {}) {
  const token = newToken();
  const life = idleSeconds ?? SESSION_MAX_AGE_S;
  const expires = new Date(app.now() + life * 1000).toISOString();
  app.db.prepare('INSERT INTO sessions (id, token_hash, device_id, member_id, created_at, expires_at, idle_seconds) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(randomUUID(), hashToken(token), deviceId, memberId, app.nowIso(), expires, idleSeconds);
  setCookie(request, reply, SESSION_COOKIE, token, SESSION_MAX_AGE_S);
}

/** A shared screen: it shows the family's dashboard, and a kid opens their own view there with a PIN. */
export const isDisplay = (device) => Boolean(device?.display);
/** A shared screen nobody touches: no PIN, no session. */
export const isReadOnly = (device) => isDisplay(device) && Boolean(device.read_only);

/** A shared screen with nobody signed in: reads the family's day and nothing else. */
const displayIdentity = (device) => ({ id: `display:${device.id}`, household_id: device.household_id, name: device.name, role: 'display', display: true });

export function endSession(app, request, reply) {
  if (request.sessionId) app.db.prepare('DELETE FROM sessions WHERE id = ?').run(request.sessionId);
  setCookie(request, reply, SESSION_COOKIE, '', 0);
}

/**
 * Checks a PIN and keeps the lockout count. Returns { ok: true }, or
 * { ok: false, status, body } ready to send.
 */
export async function checkPin(app, member, pin, { lockMs = LOCK_MS } = {}) {
  const now = app.now();
  if (member.locked_until && Date.parse(member.locked_until) > now) {
    const retryAfter = Math.ceil((Date.parse(member.locked_until) - now) / 1000);
    return { ok: false, status: 429, body: { error: `Too many wrong PINs. Try again in ${retryAfter} s.`, retryAfter } };
  }
  if (await verifyPin(pin, member.pin_hash)) {
    app.db.prepare('UPDATE members SET failed_pin_attempts = 0, locked_until = NULL WHERE id = ?').run(member.id);
    return { ok: true };
  }
  const attempts = member.failed_pin_attempts + 1;
  if (attempts >= MAX_PIN_ATTEMPTS) {
    app.db.prepare('UPDATE members SET failed_pin_attempts = 0, locked_until = ? WHERE id = ?')
      .run(new Date(now + lockMs).toISOString(), member.id);
    return { ok: false, locked: true, status: 429, body: { error: `Too many wrong PINs. Try again in ${lockMs / 1000} s.`, retryAfter: lockMs / 1000 } };
  }
  app.db.prepare('UPDATE members SET failed_pin_attempts = ? WHERE id = ?').run(attempts, member.id);
  return { ok: false, status: 401, body: { error: 'Wrong PIN.', attemptsLeft: MAX_PIN_ATTEMPTS - attempts } };
}

function resolveIdentity(app, request) {
  const agent = resolveAgent(app, request);
  if (agent) {
    request.member = agent;
    return;
  }
  const cookies = parseCookies(request.headers.cookie);
  const deviceToken = cookies[DEVICE_COOKIE];
  if (!deviceToken) return;
  const device = app.db.prepare('SELECT * FROM devices WHERE token_hash = ? AND revoked_at IS NULL').get(hashToken(deviceToken));
  if (!device) {
    // Not approved yet: it may be waiting with a code, and knows nothing else.
    request.join = app.db.prepare('SELECT * FROM device_joins WHERE token_hash = ? AND expires_at > ?').get(hashToken(deviceToken), app.nowIso()) ?? null;
    return;
  }
  request.device = device;
  if (app.now() - Date.parse(device.last_seen_at) > TOUCH_EVERY_MS) {
    app.db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(app.nowIso(), device.id);
  }

  // On a shared screen only a kid signs in, with a PIN, and never on a read-only one.
  const shared = isDisplay(device);
  if (isReadOnly(device)) {
    request.member = displayIdentity(device);
    return;
  }
  const sessionToken = cookies[SESSION_COOKIE];
  // The approval is re-checked on every call, so rejecting a device signs it out at once.
  // On a shared screen the family approval covers its kids, and the PIN is the check.
  const row = sessionToken && app.db.prepare(`
    SELECT s.id AS session_id, s.idle_seconds, m.*
    FROM sessions s
    JOIN members m ON m.id = s.member_id AND m.household_id = ?
    LEFT JOIN device_members dm ON dm.device_id = s.device_id AND dm.member_id = s.member_id AND dm.status = 'approved'
    WHERE s.token_hash = ? AND s.device_id = ? AND s.expires_at > ? AND (dm.member_id IS NOT NULL OR (? AND m.role = 'kid'))`)
    .get(device.household_id, hashToken(sessionToken), device.id, app.nowIso(), shared ? 1 : 0);
  if (!row) {
    if (shared) request.member = displayIdentity(device);
    return;
  }
  // On a shared screen a change or a touch pushes the idle end out; background reads don't,
  // so a page that refreshes itself can't hold someone's view open.
  if (row.idle_seconds && request.method !== 'GET') {
    app.db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').run(new Date(app.now() + row.idle_seconds * 1000).toISOString(), row.session_id);
  }
  request.sessionId = row.session_id;
  const { session_id: _s, idle_seconds: _i, ...member } = row;
  request.member = member;
}

/** Resolves who is calling, and enforces each route's access level. */
export function registerAuth(app) {
  app.decorateRequest('device', null);
  app.decorateRequest('join', null);
  app.decorateRequest('member', null);
  app.decorateRequest('sessionId', null);

  // A new API route without an access level fails at startup, never open by accident.
  app.addHook('onRoute', (route) => {
    if (route.url.startsWith('/api/') && !isKnownAccess(route.config?.access)) {
      throw new Error(`Route ${route.method} ${route.url} has no valid config.access`);
    }
  });

  app.addHook('onRequest', async (request) => {
    if (request.url.startsWith('/api/')) resolveIdentity(app, request);
  });

  // Before body validation, so a caller who may not do something learns that, not what the body lacks.
  app.addHook('preValidation', async (request, reply) => {
    const access = request.routeOptions.config?.access;
    if (!access || access === 'public') return;
    if (request.member?.agent) {
      if (access === 'device' || !allowed(request.member, access)) return reply.code(403).send({ error: 'Claude isn’t allowed to do that.' });
      return;
    }
    if (request.headers.authorization) return reply.code(401).send({ error: 'That token isn’t valid any more.' });
    if (!request.device) return reply.code(401).send({ error: 'This device isn’t known yet.' });
    if (access === 'device') return;
    if (!request.member) return reply.code(401).send({ error: 'Sign in first.' });
    if (!allowed(request.member, access)) return reply.code(403).send({ error: 'You’re not allowed to do that.' });
  });
}
