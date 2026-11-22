import { recordAudit } from '../audit.js';
import { undoThread } from '../mail/agent.js';

const settingsBody = {
  type: 'object', required: ['trustedSenders'], additionalProperties: false,
  properties: { trustedSenders: { type: 'array', maxItems: 50, uniqueItems: true, items: { type: 'string', format: 'email', maxLength: 120 } } },
};

export default async function mailRoutes(app) {
  const { db } = app;

  app.get('/api/v1/mail/settings', { config: { access: 'mail.read' } }, async (request) => ({
    address: app.mailAddress ?? null,
    enabled: Boolean(app.mailAddress),
    trustedSenders: JSON.parse(db.prepare('SELECT mail_trusted_senders FROM households WHERE id = ?').get(request.member.household_id).mail_trusted_senders),
  }));

  app.put('/api/v1/mail/settings', { config: { access: 'mail.manage' }, schema: { body: settingsBody } }, async (request) => {
    const senders = [...new Set(request.body.trustedSenders.map((s) => s.trim().toLowerCase()))];
    db.prepare('UPDATE households SET mail_trusted_senders = ? WHERE id = ?').run(JSON.stringify(senders), request.member.household_id);
    recordAudit(app, request.member.household_id, { member: request.member, action: 'mail.trusted', target: null, detail: { count: senders.length } });
    return { trustedSenders: senders };
  });

  app.get('/api/v1/mail', { config: { access: 'mail.read' } }, async (request) => {
    const rows = db.prepare("SELECT * FROM mail_log WHERE household_id = ? AND status != 'ignored' ORDER BY created_at DESC LIMIT 20").all(request.member.household_id);
    return {
      messages: rows.map((r) => {
        const steps = db.prepare('SELECT summary, undo_action, undone_at FROM mail_actions WHERE mail_id = ? ORDER BY created_at').all(r.id);
        return {
          id: r.id,
          from: r.from_address,
          fromMember: r.member_id ? db.prepare('SELECT name FROM members WHERE id = ?').get(r.member_id)?.name ?? null : null,
          subject: r.subject,
          status: r.status,
          at: r.created_at,
          steps: steps.map((s) => ({ summary: s.summary, undone: Boolean(s.undone_at) })),
          canUndo: steps.some((s) => s.undo_action && !s.undone_at),
          summary: steps.length ? null : r.summary,
        };
      }),
    };
  });

  // Takes back a message's thread as the parent asking, with their permissions.
  app.post('/api/v1/mail/:id/undo', { config: { access: 'mail.read' } }, async (request, reply) => {
    const row = db.prepare('SELECT * FROM mail_log WHERE id = ? AND household_id = ?').get(request.params.id, request.member.household_id);
    if (!row) return reply.code(404).send({ error: 'No such email.' });
    const lines = await undoThread(app, row.thread_key, { ...request.member });
    app.events.publish('mail.changed', { householdId: row.household_id, id: row.id });
    return { lines };
  });
}
