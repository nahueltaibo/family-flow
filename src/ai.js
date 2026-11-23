import { randomUUID } from 'node:crypto';
import { dateIn } from './time.js';

export const CREDENTIAL_PREFIX = { subscription: 'sk-ant-oat', api_key: 'sk-ant-api' };

// A token copied from a wrapped terminal line picks up breaks or spaces, and
// Claude Code then ignores it and reports "Not logged in". Tokens hold none.
export const cleanSecret = (s) => s.replace(/\s+/g, '');
export const SECRET_CHARS = /^[A-Za-z0-9_-]+$/;

const monthOf = (app, householdId) => {
  const { timezone } = app.db.prepare('SELECT timezone FROM households WHERE id = ?').get(householdId);
  return dateIn(timezone, app.now()).slice(0, 7);
};

/** The family's own credential, decrypted, or null to use the server's. */
export function credentialFor(app, householdId) {
  const h = app.db.prepare('SELECT ai_credential_kind, ai_credential_enc FROM households WHERE id = ?').get(householdId);
  if (!h?.ai_credential_enc) return null;
  return { kind: h.ai_credential_kind, secret: cleanSecret(app.secrets.decrypt(h.ai_credential_enc)) };
}

export function recordUsage(app, { householdId, memberId = null, source, refId = null, answer, credential }) {
  const u = answer.usage ?? {};
  app.db.prepare(`INSERT INTO ai_usage (id, household_id, member_id, source, ref_id, month, model, input_tokens, output_tokens,
    cache_read_tokens, cache_write_tokens, cost_usd, credential, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    randomUUID(), householdId, memberId, source, refId, monthOf(app, householdId), answer.model ?? null,
    u.input_tokens ?? 0, u.output_tokens ?? 0, u.cache_read_input_tokens ?? 0, u.cache_creation_input_tokens ?? 0,
    answer.costUsd ?? null, credential ? 'household' : 'server', app.nowIso(),
  );
}

export function monthUsage(app, householdId, month = monthOf(app, householdId)) {
  const sum = `COUNT(*) AS requests, IFNULL(SUM(input_tokens + cache_read_tokens + cache_write_tokens), 0) AS inputTokens,
    IFNULL(SUM(output_tokens), 0) AS outputTokens, ROUND(IFNULL(SUM(cost_usd), 0), 4) AS costUsd`;
  const total = app.db.prepare(`SELECT ${sum} FROM ai_usage WHERE household_id = ? AND month = ?`).get(householdId, month);
  const byMember = app.db.prepare(`SELECT member_id AS memberId, ${sum} FROM ai_usage WHERE household_id = ? AND month = ? GROUP BY member_id ORDER BY costUsd DESC`)
    .all(householdId, month);
  const byCredential = app.db.prepare(`SELECT credential, ${sum} FROM ai_usage WHERE household_id = ? AND month = ? GROUP BY credential`).all(householdId, month);
  return { month, total: { ...total }, byMember: byMember.map((r) => ({ ...r })), byCredential: byCredential.map((r) => ({ ...r })) };
}

/** True when this month's tokens have reached the family's cap. */
export function overLimit(app, householdId) {
  const { ai_monthly_token_limit: limit } = app.db.prepare('SELECT ai_monthly_token_limit FROM households WHERE id = ?').get(householdId);
  if (limit == null) return false;
  const { total } = monthUsage(app, householdId);
  return total.inputTokens + total.outputTokens >= limit;
}
