import { recordAudit } from '../audit.js';
import { createInvite, inviteStatus } from '../invites.js';

// Links waiting at once, so a stolen session can't fill the table.
const MAX_WAITING = 20;

const inviteBody = {
  type: 'object',
  required: ['label'],
  additionalProperties: false,
  properties: { label: { type: 'string', minLength: 1, maxLength: 80 } },
};

function view(row, nowIso) {
  return {
    id: row.id,
    label: row.label,
    status: inviteStatus(row, nowIso),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    usedAt: row.used_at,
    revokedAt: row.revoked_at,
    family: row.household_id ? { id: row.household_id, name: row.family_name ?? null } : null,
  };
}

/** Invite links for other families, server-wide and for the server owner only. The token is shown once. */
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
    const label = request.body.label.trim();
    if (!label) return reply.code(400).send({ error: 'Name the family the link is for.' });
    const now = app.nowIso();
    const waiting = db.prepare('SELECT COUNT(*) AS n FROM household_invites WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > ?').get(now).n;
    if (waiting >= MAX_WAITING) return reply.code(409).send({ error: `${MAX_WAITING} links are already waiting. Revoke one first.` });
    const { member } = request;
    const invite = createInvite(db, { label, createdBy: member.id, nowIso: now });
    recordAudit(app, member.household_id, { member, action: 'invite.created', target: { type: 'invite', id: invite.id, name: label } });
    return reply.code(201).send({
      invite: view({ id: invite.id, label, created_at: now, expires_at: invite.expiresAt, used_at: null, revoked_at: null, household_id: null }, now),
      token: invite.token,
      path: `/#/invite/${invite.token}`,
    });
  });

  app.delete('/api/v1/invites/:id', { config: { access: 'server.invites' } }, async (request, reply) => {
    const row = db.prepare('SELECT * FROM household_invites WHERE id = ?').get(request.params.id);
    if (!row) return reply.code(404).send({ error: 'That invite doesn’t exist.' });
    const now = app.nowIso();
    const status = inviteStatus(row, now);
    if (status === 'used') return reply.code(409).send({ error: 'That link was already used. The family it made stays.' });
    if (status !== 'waiting') return reply.code(409).send({ error: `That link has already ${status === 'expired' ? 'expired' : 'been revoked'}.` });
    db.prepare('UPDATE household_invites SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL').run(now, row.id);
    const { member } = request;
    recordAudit(app, member.household_id, { member, action: 'invite.revoked', target: { type: 'invite', id: row.id, name: row.label } });
    return reply.code(204).send();
  });
}
