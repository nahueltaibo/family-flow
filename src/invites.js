import { createHash, randomInt, randomUUID } from 'node:crypto';
import { hashToken, newToken } from './auth.js';

export const INVITE_DAYS = 7;
export const CODE_MINUTES = 30;
export const MAX_CODE_ATTEMPTS = 5;
export const CODE_RESEND_S = 60;

/** Creates an invite for one email address and returns it with its token. The token is never stored. */
export function createInvite(db, { email, createdBy, nowIso }) {
  const id = randomUUID();
  const token = newToken();
  const expiresAt = new Date(Date.parse(nowIso) + INVITE_DAYS * 24 * 3600 * 1000).toISOString();
  db.prepare('INSERT INTO household_invites (id, token_hash, label, email, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, hashToken(token), email, email, createdBy, nowIso, expiresAt);
  return { id, token, email, createdAt: nowIso, expiresAt };
}

/** The live invite for a token: not used, not expired, not revoked. Otherwise null. */
export function findInvite(db, token, nowIso) {
  if (typeof token !== 'string' || !token) return null;
  return db.prepare(`SELECT * FROM household_invites
    WHERE token_hash = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`)
    .get(hashToken(token), nowIso) ?? null;
}

/** Marks a live invite used by the family it created. Returns false if it was no longer live. */
export function useInvite(db, id, householdId, nowIso) {
  const { changes } = db.prepare(`UPDATE household_invites SET used_at = ?, household_id = ?, code_hash = NULL
    WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`)
    .run(nowIso, householdId, id, nowIso);
  return changes === 1;
}

export function inviteStatus(invite, nowIso) {
  if (invite.used_at) return 'used';
  if (invite.revoked_at) return 'revoked';
  if (invite.expires_at <= nowIso) return 'expired';
  return 'waiting';
}

/** n•••@example.org: enough for the person to recognise their address, not enough to learn it. */
export function maskEmail(email) {
  const [user, domain] = email.split('@');
  return `${user.slice(0, 1)}•••@${domain}`;
}

// Salted with the invite's id, so a code hash is useless for any other invite.
const codeHash = (inviteId, code) => createHash('sha256').update(`${inviteId}:${code}`).digest('hex');

/** Starts a new 6-digit code for an invite and returns it. */
export function newInviteCode(db, invite, nowMs) {
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  db.prepare('UPDATE household_invites SET code_hash = ?, code_expires_at = ?, code_sent_at = ?, code_attempts = 0 WHERE id = ?')
    .run(codeHash(invite.id, code), new Date(nowMs + CODE_MINUTES * 60_000).toISOString(), new Date(nowMs).toISOString(), invite.id);
  return code;
}

/**
 * Checks a code against a live invite. Returns { ok: true } or { status, error }.
 * A wrong code counts a try; the last wrong try cancels the code.
 */
export function checkInviteCode(db, invite, code, nowIso) {
  if (!invite.code_hash) return { status: 409, error: 'Ask for a code first.' };
  if (invite.code_expires_at <= nowIso) return { status: 410, error: 'That code expired. Ask for a new one.' };
  if (codeHash(invite.id, code) === invite.code_hash) return { ok: true };
  const attempts = invite.code_attempts + 1;
  if (attempts >= MAX_CODE_ATTEMPTS) {
    db.prepare('UPDATE household_invites SET code_hash = NULL, code_expires_at = NULL, code_attempts = 0 WHERE id = ?').run(invite.id);
    return { status: 429, error: 'Too many wrong codes. Ask for a new one.' };
  }
  db.prepare('UPDATE household_invites SET code_attempts = ? WHERE id = ?').run(attempts, invite.id);
  const left = MAX_CODE_ATTEMPTS - attempts;
  return { status: 400, error: `Wrong code. ${left} ${left === 1 ? 'try' : 'tries'} left.` };
}
