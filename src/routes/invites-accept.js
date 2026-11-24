import { checkInviteCode, CODE_MINUTES, CODE_RESEND_S, findInvite, maskEmail, newInviteCode, useInvite } from '../invites.js';
import { createFamily, setupBody } from './setup.js';

const tokenParams = {
  type: 'object',
  required: ['token'],
  properties: { token: { type: 'string', minLength: 1, maxLength: 128 } },
};
const code = { type: 'string', pattern: '^\\d{6}$' };
const codeBody = { type: 'object', required: ['code'], additionalProperties: false, properties: { code } };
const acceptBody = { ...setupBody, required: [...setupBody.required, 'code'], properties: { ...setupBody.properties, code } };
const DEAD = 'This invite link has expired or was already used. Ask whoever sent it for a new one.';
const HAS_FAMILY = 'This device already belongs to a family. Open the link on a device that isn’t set up yet.';

/**
 * A friend opens the invite link from their email, proves they read that inbox with a code sent
 * there, and sets up their own family on this server.
 */
export default async function inviteAcceptRoutes(app) {
  const { db } = app;
  const config = { access: 'public', rateLimit: 'inviteLink' };
  const inviterName = (invite) => db.prepare('SELECT name FROM members WHERE id = ?').get(invite.created_by)?.name ?? null;

  // Anyone with the link may look, so it says only whether it works and a masked address.
  app.get('/api/v1/invites/:token', { config, schema: { params: tokenParams } }, async (request) => {
    const invite = findInvite(db, request.params.token, app.nowIso());
    return invite?.email ? { live: true, email: maskEmail(invite.email) } : { live: false };
  });

  app.post('/api/v1/invites/:token/code', { config, schema: { params: tokenParams } }, async (request, reply) => {
    if (request.device) return reply.code(409).send({ error: HAS_FAMILY });
    const invite = findInvite(db, request.params.token, app.nowIso());
    if (!invite?.email) return reply.code(410).send({ error: DEAD });
    if (!app.mailer) return reply.code(503).send({ error: 'Email isn’t set up on the server, so the code can’t be sent.' });
    const wait = invite.code_sent_at ? Math.ceil((Date.parse(invite.code_sent_at) + CODE_RESEND_S * 1000 - app.now()) / 1000) : 0;
    if (wait > 0) return reply.code(429).send({ error: `A code was just sent. Ask again in ${wait} s.`, retryAfter: wait });
    const sent = newInviteCode(db, invite, app.now());
    try {
      await app.mailer({
        to: invite.email,
        subject: `Your Family Flow code: ${sent}`,
        text: `${sent} is the code to set up your family on Family Flow. It works for ${CODE_MINUTES} minutes.\n\nIf you didn’t ask for this, ignore this email.`,
      });
    } catch (err) {
      db.prepare('UPDATE household_invites SET code_hash = NULL, code_sent_at = NULL WHERE id = ?').run(invite.id);
      request.log.warn({ err: err.message }, 'invite code email failed');
      return reply.code(502).send({ error: 'Couldn’t send the code. Try again in a minute.' });
    }
    return reply.code(202).send({ email: maskEmail(invite.email), minutes: CODE_MINUTES });
  });

  // Checks the code before the form, so the person knows it worked. Accept checks it again.
  app.post('/api/v1/invites/:token/verify', { config, schema: { params: tokenParams, body: codeBody } }, async (request, reply) => {
    const invite = findInvite(db, request.params.token, app.nowIso());
    if (!invite?.email) return reply.code(410).send({ error: DEAD });
    const result = checkInviteCode(db, invite, request.body.code, app.nowIso());
    if (!result.ok) return reply.code(result.status).send({ error: result.error });
    return { ok: true, invitedBy: inviterName(invite) };
  });

  app.post('/api/v1/invites/:token/accept', { config, schema: { params: tokenParams, body: acceptBody } }, async (request, reply) => {
    if (request.device) return reply.code(409).send({ error: HAS_FAMILY });
    const { token } = request.params;
    const invite = findInvite(db, token, app.nowIso());
    if (!invite?.email) return reply.code(410).send({ error: DEAD });
    const checked = checkInviteCode(db, invite, request.body.code, app.nowIso());
    if (!checked.ok) return reply.code(checked.status).send({ error: checked.error });

    const { code: _code, ...form } = request.body;
    // The invite is checked and used inside the write, so two people racing one link can't both win.
    const result = await createFamily(app, request, reply, form, {
      adminEmail: invite.email,
      guard: (householdId) => {
        const now = app.nowIso();
        const live = findInvite(db, token, now);
        return Boolean(live) && live.code_hash === invite.code_hash && useInvite(db, live.id, householdId, now);
      },
    });
    if (result.refused) return reply.code(410).send({ error: DEAD });
    if (result.error) return reply.code(result.status).send({ error: result.error });
    // A code this device was showing is no use now it belongs to a family.
    if (request.join) db.prepare('DELETE FROM device_joins WHERE id = ?').run(request.join.id);
    return reply.code(result.status).send(result.body);
  });
}
