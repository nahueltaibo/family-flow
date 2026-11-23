import { CREDENTIAL_PREFIX, SECRET_CHARS, cleanSecret, monthUsage } from '../ai.js';
import { recordAudit } from '../audit.js';

const monthQuery = { type: 'object', additionalProperties: false, properties: { month: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$' } } };
const limitBody = { type: 'object', required: ['tokens'], additionalProperties: false, properties: { tokens: { type: ['integer', 'null'], minimum: 1000, maximum: 1_000_000_000 } } };
const credentialBody = {
  type: 'object', required: ['kind', 'secret'], additionalProperties: false,
  properties: { kind: { enum: Object.keys(CREDENTIAL_PREFIX) }, secret: { type: 'string', minLength: 20, maxLength: 400 } },
};

export default async function aiRoutes(app) {
  const { db } = app;
  const household = (request) => db.prepare('SELECT * FROM households WHERE id = ?').get(request.member.household_id);

  // What Claude used for this family in a month, by person and by whose credential paid.
  app.get('/api/v1/ai/usage', { config: { access: 'ai.usage' }, schema: { querystring: monthQuery } }, async (request) => {
    const h = household(request);
    const usage = monthUsage(app, h.id, request.query.month);
    const names = Object.fromEntries(db.prepare('SELECT id, name FROM members WHERE household_id = ?').all(h.id).map((m) => [m.id, m.name]));
    return {
      ...usage,
      byMember: usage.byMember.map((r) => ({ ...r, name: names[r.memberId] ?? 'Someone' })),
      limitTokens: h.ai_monthly_token_limit,
      credential: h.ai_credential_kind ? { kind: h.ai_credential_kind, hint: h.ai_credential_hint, setAt: h.ai_credential_set_at } : null,
    };
  });

  app.put('/api/v1/ai/limit', { config: { access: 'ai.manage' }, schema: { body: limitBody } }, async (request) => {
    db.prepare('UPDATE households SET ai_monthly_token_limit = ? WHERE id = ?').run(request.body.tokens, request.member.household_id);
    recordAudit(app, request.member.household_id, { member: request.member, action: 'ai.limit', target: null, detail: { tokens: request.body.tokens } });
    return { limitTokens: request.body.tokens };
  });

  // The secret goes in encrypted and never comes back out; only its last 4 characters show.
  app.put('/api/v1/ai/credential', { config: { access: 'ai.manage' }, schema: { body: credentialBody } }, async (request, reply) => {
    const { kind } = request.body;
    const secret = cleanSecret(request.body.secret);
    if (!secret.startsWith(CREDENTIAL_PREFIX[kind])) {
      return reply.code(400).send({ error: kind === 'subscription' ? 'A subscription token starts with sk-ant-oat. Make one with “claude setup-token”.' : 'An API key starts with sk-ant-api.' });
    }
    if (!SECRET_CHARS.test(secret)) {
      return reply.code(400).send({ error: 'That has characters a token can’t contain. Copy it again, as one line.' });
    }
    db.prepare('UPDATE households SET ai_credential_kind = ?, ai_credential_enc = ?, ai_credential_hint = ?, ai_credential_set_at = ? WHERE id = ?')
      .run(kind, app.secrets.encrypt(secret), secret.slice(-4), app.nowIso(), request.member.household_id);
    recordAudit(app, request.member.household_id, { member: request.member, action: 'ai.credential.set', target: null, detail: { kind } });
    return { credential: { kind, hint: secret.slice(-4), setAt: app.nowIso() } };
  });

  app.delete('/api/v1/ai/credential', { config: { access: 'ai.manage' } }, async (request, reply) => {
    db.prepare('UPDATE households SET ai_credential_kind = NULL, ai_credential_enc = NULL, ai_credential_hint = NULL, ai_credential_set_at = NULL WHERE id = ?')
      .run(request.member.household_id);
    recordAudit(app, request.member.household_id, { member: request.member, action: 'ai.credential.removed', target: null });
    return reply.code(204).send();
  });
}
