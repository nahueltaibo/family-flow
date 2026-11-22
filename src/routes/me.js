import { createHash, randomInt } from 'node:crypto';
import { recordAudit } from '../audit.js';

const CODE_MINUTES = 30;
const MAX_CODE_ATTEMPTS = 5;

const emailBody = {
  type: 'object', required: ['email'], additionalProperties: false,
  properties: { email: { type: 'string', format: 'email', maxLength: 120 } },
};
const codeBody = {
  type: 'object', required: ['code'], additionalProperties: false,
  properties: { code: { type: 'string', pattern: '^\\d{6}$' } },
};

// Salted with the member's id, so a code hash is useless for anyone else.
const codeHash = (memberId, code) => createHash('sha256').update(`${memberId}:${code}`).digest('hex');

/**
 * Each person adds the address they'll mail Claude from, and proves it's theirs:
 * a code goes to that address, and they type it in here while signed in.
 */
export default async function meRoutes(app) {
  const { db } = app;
  const load = (request) => db.prepare('SELECT * FROM members WHERE id = ?').get(request.member.id);
  const view = (m) => ({
    email: m.email,
    verified: Boolean(m.email && m.email_verified_at),
    pending: m.pending_email && Date.parse(m.email_code_expires_at) > app.now() ? m.pending_email : null,
    mailEnabled: Boolean(app.mailAddress && app.mailer),
    address: app.mailAddress ?? null,
  });

  app.get('/api/v1/me/email', { config: { access: 'session.own' } }, async (request) => view(load(request)));

  app.post('/api/v1/me/email', { config: { access: 'session.own' }, schema: { body: emailBody } }, async (request, reply) => {
    if (!app.mailAddress || !app.mailer) return reply.code(503).send({ error: 'Email isn’t set up on the server yet.' });
    const me = load(request);
    const email = request.body.email.trim().toLowerCase();
    const taken = db.prepare('SELECT 1 FROM members WHERE household_id = ? AND lower(email) = ? AND id != ?').get(me.household_id, email, me.id);
    if (taken) return reply.code(409).send({ error: 'Someone else in the family already uses that address.' });
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    try {
      await app.mailer({
        to: email,
        subject: `Your Family Flow code: ${code}`,
        text: `${code} is the code to confirm this address for ${me.name} in Family Flow. It works for ${CODE_MINUTES} minutes.\n\nIf you didn’t ask for this, ignore this email.`,
      });
    } catch (err) {
      request.log.warn({ err: err.message }, 'verification mail failed');
      return reply.code(502).send({ error: 'Couldn’t send the code. Check the address and try again.' });
    }
    db.prepare('UPDATE members SET pending_email = ?, email_code_hash = ?, email_code_expires_at = ?, email_code_attempts = 0 WHERE id = ?')
      .run(email, codeHash(me.id, code), new Date(app.now() + CODE_MINUTES * 60_000).toISOString(), me.id);
    return reply.code(202).send(view(load(request)));
  });

  app.post('/api/v1/me/email/verify', { config: { access: 'session.own' }, schema: { body: codeBody } }, async (request, reply) => {
    const me = load(request);
    if (!me.pending_email || Date.parse(me.email_code_expires_at) <= app.now()) {
      return reply.code(410).send({ error: 'That code expired. Ask for a new one.' });
    }
    if (codeHash(me.id, request.body.code) !== me.email_code_hash) {
      const attempts = me.email_code_attempts + 1;
      if (attempts >= MAX_CODE_ATTEMPTS) {
        db.prepare('UPDATE members SET pending_email = NULL, email_code_hash = NULL, email_code_expires_at = NULL, email_code_attempts = 0 WHERE id = ?').run(me.id);
        return reply.code(429).send({ error: 'Too many wrong codes. Ask for a new one.' });
      }
      db.prepare('UPDATE members SET email_code_attempts = ? WHERE id = ?').run(attempts, me.id);
      return reply.code(400).send({ error: `Wrong code. ${MAX_CODE_ATTEMPTS - attempts} ${MAX_CODE_ATTEMPTS - attempts === 1 ? 'try' : 'tries'} left.` });
    }
    // Checked again here: someone else may have confirmed the same address meanwhile.
    if (db.prepare('SELECT 1 FROM members WHERE household_id = ? AND lower(email) = ? AND id != ?').get(me.household_id, me.pending_email, me.id)) {
      return reply.code(409).send({ error: 'Someone else in the family already uses that address.' });
    }
    db.prepare(`UPDATE members SET email = pending_email, email_verified_at = ?, pending_email = NULL, email_code_hash = NULL,
      email_code_expires_at = NULL, email_code_attempts = 0 WHERE id = ?`).run(app.nowIso(), me.id);
    recordAudit(app, me.household_id, { member: request.member, action: 'email.verified', target: { type: 'member', id: me.id, name: me.name } });
    return view(load(request));
  });

  app.delete('/api/v1/me/email', { config: { access: 'session.own' } }, async (request, reply) => {
    const me = load(request);
    db.prepare(`UPDATE members SET email = NULL, email_verified_at = NULL, pending_email = NULL, email_code_hash = NULL,
      email_code_expires_at = NULL, email_code_attempts = 0 WHERE id = ?`).run(me.id);
    if (me.email) recordAudit(app, me.household_id, { member: request.member, action: 'email.removed', target: { type: 'member', id: me.id, name: me.name } });
    return reply.code(204).send();
  });
}
