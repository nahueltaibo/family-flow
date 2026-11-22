import { randomUUID } from 'node:crypto';
import { recordAudit } from '../audit.js';
import { hashToken, newToken, publicMember } from '../auth.js';
import { allowed } from '../permissions.js';
import { dateIn } from '../time.js';

const tokenBody = {
  type: 'object', required: ['name'], additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 40 },
    // True makes a token for Claude on its own, as for mail with no verified sender.
    onItsOwn: { type: 'boolean' },
  },
};

/** The catalog as the caller may use it: name, description, method, path and schemas. */
export function actionsFor(app, member) {
  return app.actions.filter((a) => allowed(member, a.access));
}

export default async function agentRoutes(app) {
  const { db } = app;
  const isAdmin = (m) => m.role === 'admin';

  app.get('/api/v1/actions', { config: { access: 'actions.read' } }, async (request) => ({
    actions: actionsFor(app, request.member).map(({ access, ...rest }) => rest),
  }));

  app.get('/api/v1/agent/me', { config: { access: 'actions.read' } }, async (request) => {
    const m = request.member;
    const h = db.prepare('SELECT name, timezone FROM households WHERE id = ?').get(m.household_id);
    const now = app.now();
    return {
      actingFor: m.agent?.memberId ? publicMember(m) : null,
      onItsOwn: Boolean(m.agent && !m.agent.memberId),
      household: { name: h.name, timezone: h.timezone },
      today: dateIn(h.timezone, now),
      now: new Date(now).toISOString(),
      rules: [
        'Times are HH:MM in the family’s time zone, dates are YYYY-MM-DD.',
        'Claude never ticks tasks, approves anything, or changes rewards, people or devices.',
        'Ask before deleting anything, and say what you changed.',
      ],
    };
  });

  const publicToken = (t) => ({
    id: t.id, name: t.name, onItsOwn: !t.member_id, memberId: t.member_id,
    createdAt: t.created_at, lastUsedAt: t.last_used_at,
  });

  // Parents see their own tokens; an admin also sees Claude's own ones.
  app.get('/api/v1/agent/tokens', { config: { access: 'agent.tokens' } }, async (request) => {
    const m = request.member;
    const rows = db.prepare(`SELECT * FROM agent_tokens WHERE household_id = ? AND revoked_at IS NULL
      AND (member_id = ? OR (member_id IS NULL AND ?)) ORDER BY created_at`).all(m.household_id, m.id, isAdmin(m) ? 1 : 0);
    return { tokens: rows.map(publicToken) };
  });

  app.post('/api/v1/agent/tokens', { config: { access: 'agent.tokens' }, schema: { body: tokenBody } }, async (request, reply) => {
    const m = request.member;
    const name = request.body.name.trim();
    if (!name) return reply.code(400).send({ error: 'Give it a name, like “Nahuel’s laptop”.' });
    const onItsOwn = Boolean(request.body.onItsOwn);
    if (onItsOwn && !isAdmin(m)) return reply.code(403).send({ error: 'Only an admin can let Claude act on its own.' });
    const token = `ff_${newToken()}`;
    const id = randomUUID();
    db.prepare('INSERT INTO agent_tokens (id, household_id, member_id, name, token_hash, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, m.household_id, onItsOwn ? null : m.id, name, hashToken(token), m.id, app.nowIso());
    recordAudit(app, m.household_id, { member: m, action: 'agent.connected', target: { type: 'token', id, name }, detail: { onItsOwn } });
    // The only time the token is shown.
    return reply.code(201).send({ token, ...publicToken(db.prepare('SELECT * FROM agent_tokens WHERE id = ?').get(id)) });
  });

  app.delete('/api/v1/agent/tokens/:id', { config: { access: 'agent.tokens' } }, async (request, reply) => {
    const m = request.member;
    const t = db.prepare('SELECT * FROM agent_tokens WHERE id = ? AND household_id = ? AND revoked_at IS NULL').get(request.params.id, m.household_id);
    if (!t || (t.member_id !== m.id && !(t.member_id === null && isAdmin(m)))) return reply.code(404).send({ error: 'No such connection.' });
    db.prepare('UPDATE agent_tokens SET revoked_at = ? WHERE id = ?').run(app.nowIso(), t.id);
    recordAudit(app, m.household_id, { member: m, action: 'agent.disconnected', target: { type: 'token', id: t.id, name: t.name } });
    return reply.code(204).send();
  });
}
