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

export const publicMember = (m) => ({ id: m.id, name: m.name, role: m.role, color: m.color, avatar: m.avatar });

export function createDevice(app, request, reply, householdId, name) {
  const token = newToken();
  const now = app.nowIso();
  const device = { id: randomUUID(), household_id: householdId, name };
  app.db.prepare('INSERT INTO devices (id, household_id, name, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(device.id, householdId, name, hashToken(token), now, now);
  setCookie(request, reply, DEVICE_COOKIE, token, DEVICE_MAX_AGE_S);
  return device;
}

export function startSession(app, request, reply, deviceId, memberId) {
  const token = newToken();
  const expires = new Date(app.now() + SESSION_MAX_AGE_S * 1000).toISOString();
  app.db.prepare('INSERT INTO sessions (id, token_hash, device_id, member_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(randomUUID(), hashToken(token), deviceId, memberId, app.nowIso(), expires);
  setCookie(request, reply, SESSION_COOKIE, token, SESSION_MAX_AGE_S);
}

export function endSession(app, request, reply) {
  if (request.sessionId) app.db.prepare('DELETE FROM sessions WHERE id = ?').run(request.sessionId);
  setCookie(request, reply, SESSION_COOKIE, '', 0);
}

/**
 * Checks a PIN and keeps the lockout count. Returns { ok: true }, or
 * { ok: false, status, body } ready to send.
 */
export async function checkPin(app, member, pin) {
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
      .run(new Date(now + LOCK_MS).toISOString(), member.id);
    return { ok: false, locked: true, status: 429, body: { error: 'Too many wrong PINs. Try again in 60 s.', retryAfter: LOCK_MS / 1000 } };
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
  if (!device) return;
  request.device = device;
  if (app.now() - Date.parse(device.last_seen_at) > TOUCH_EVERY_MS) {
    app.db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(app.nowIso(), device.id);
  }

  const sessionToken = cookies[SESSION_COOKIE];
  if (!sessionToken) return;
  // The approval is re-checked on every call, so rejecting a device signs it out at once.
  const row = app.db.prepare(`
    SELECT s.id AS session_id, m.*
    FROM sessions s
    JOIN members m ON m.id = s.member_id
    JOIN device_members dm ON dm.device_id = s.device_id AND dm.member_id = s.member_id AND dm.status = 'approved'
    WHERE s.token_hash = ? AND s.device_id = ? AND s.expires_at > ?`).get(hashToken(sessionToken), device.id, app.nowIso());
  if (!row) return;
  request.sessionId = row.session_id;
  request.member = row;
}

/** Resolves who is calling, and enforces each route's access level. */
export function registerAuth(app) {
  app.decorateRequest('device', null);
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
