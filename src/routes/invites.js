import { recordAudit } from '../audit.js';
import { createInvite, INVITE_DAYS, inviteStatus } from '../invites.js';

// Links waiting at once, so a stolen session can't fill the table.
const MAX_WAITING = 20;

const inviteBody = {
  type: 'object',
  required: ['email'],
  additionalProperties: false,
  properties: { email: { type: 'string', format: 'email', maxLength: 120 } },
};

function view(row, nowIso) {
  return {
    id: row.id,
    email: row.email ?? null,
    label: row.label,
    status: inviteStatus(row, nowIso),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    usedAt: row.used_at,
    revokedAt: row.revoked_at,
    family: row.household_id ? { id: row.household_id, name: row.family_name ?? null } : null,
  };
}

/** Email invites for other families, server-wide and for the server owner only. The link goes only to that inbox. */
export default async function inviteRoutes(app) {
  const { db } = app;

  app.get('/api/v1/invites', { config: { access: 'server.invites' } }, async () => {
    const rows = db.prepare(`SELECT i.*, h.name AS family_name FROM household_invites i
      LEFT JOIN households h ON h.id = i.household_id
      ORDER BY i.created_at DESC, i.rowid DESC`).all();
    const now = app.nowIso();
    return { invites: rows.map((r) => view(r, now)) };
  });

  app.post('/api/v1/invites', { config: { access: 'server.invites', rateLimit: 'invites' }, schema: { body: inviteBody } }, async (request, reply) => {
    if (!app.mailAddress || !app.mailer) return reply.code(503).send({ error: 'Email isn’t set up on the server, so invites can’t be sent.' });
    const email = request.body.email.trim().toLowerCase();
    const now = app.nowIso();
    const { member } = request;
    // A new invite to the same address replaces the one still waiting, so only the latest link works.
    const replaced = db.prepare('SELECT id FROM household_invites WHERE email = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?').all(email, now);
    const waiting = db.prepare('SELECT COUNT(*) AS n FROM household_invites WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > ?').get(now).n;
    if (waiting - replaced.length >= MAX_WAITING) return reply.code(409).send({ error: `${MAX_WAITING} invites are already waiting. Revoke one first.` });

    const invite = createInvite(db, { email, createdBy: member.id, nowIso: now });
    const link = `${request.protocol}://${request.host}/#/invite/${invite.token}`;
    try {
      // A reply goes to the inviter, when they've confirmed an address.
      const replyTo = member.email && member.email_verified_at ? member.email : undefined;
      await app.mailer({
        to: email,
        replyTo,
        subject: `${member.name} invited you to Family Flow`,
        text: `${member.name} invited you to set up your family on their Family Flow.

${link}

The link works once, for ${INVITE_DAYS} days. When you open it, we’ll send a code to this address to check it’s you. Your family’s people, tasks and events stay yours: nobody else on the server sees them.

If you weren’t expecting this, ignore this email.`,
      });
    } catch (err) {
      db.prepare('DELETE FROM household_invites WHERE id = ?').run(invite.id);
      request.log.warn({ err: err.message }, 'invite email failed');
      return reply.code(502).send({ error: 'Couldn’t send the invite. Check the address and try again.' });
    }
    for (const old of replaced) db.prepare('UPDATE household_invites SET revoked_at = ? WHERE id = ?').run(now, old.id);
    recordAudit(app, member.household_id, { member, action: 'invite.created', target: { type: 'invite', id: invite.id, name: email } });
    return reply.code(201).send({
      invite: view({ id: invite.id, email, label: email, created_at: now, expires_at: invite.expiresAt, used_at: null, revoked_at: null, household_id: null }, now),
    });
  });

  app.delete('/api/v1/invites/:id', { config: { access: 'server.invites' } }, async (request, reply) => {
    const row = db.prepare('SELECT * FROM household_invites WHERE id = ?').get(request.params.id);
    if (!row) return reply.code(404).send({ error: 'That invite doesn’t exist.' });
    const now = app.nowIso();
    const status = inviteStatus(row, now);
    if (status === 'used') return reply.code(409).send({ error: 'That invite was already used. The family it made stays.' });
    if (status !== 'waiting') return reply.code(409).send({ error: `That invite has already ${status === 'expired' ? 'expired' : 'been revoked'}.` });
    db.prepare('UPDATE household_invites SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL').run(now, row.id);
    const { member } = request;
    recordAudit(app, member.household_id, { member, action: 'invite.revoked', target: { type: 'invite', id: row.id, name: row.label } });
    return reply.code(204).send();
  });
}
