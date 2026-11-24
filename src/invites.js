import { randomUUID } from 'node:crypto';
import { hashToken, newToken } from './auth.js';

export const INVITE_DAYS = 7;

/** Creates an invite and returns it with its token. The token is never stored or shown again. */
export function createInvite(db, { label, createdBy, nowIso }) {
  const id = randomUUID();
  const token = newToken();
  const expiresAt = new Date(Date.parse(nowIso) + INVITE_DAYS * 24 * 3600 * 1000).toISOString();
  db.prepare('INSERT INTO household_invites (id, token_hash, label, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, hashToken(token), label, createdBy, nowIso, expiresAt);
  return { id, token, label, createdAt: nowIso, expiresAt };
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
  const { changes } = db.prepare(`UPDATE household_invites SET used_at = ?, household_id = ?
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
