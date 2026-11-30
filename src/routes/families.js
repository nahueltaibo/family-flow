import { recordAudit } from '../audit.js';
import { transaction } from '../db/index.js';

const deleteBody = {
  type: 'object',
  required: ['name'],
  additionalProperties: false,
  properties: { name: { type: 'string', maxLength: 120 } },
};

/** Every family on the server, for the server owner only. They see names and counts, never what's inside. */
export default async function familyRoutes(app) {
  const { db } = app;

  app.get('/api/v1/families', { config: { access: 'server.families' } }, async (request) => {
    const rows = db.prepare(`SELECT h.id, h.name, h.created_at,
        (SELECT COUNT(*) FROM members m WHERE m.household_id = h.id) AS members,
        (SELECT COUNT(*) FROM members m WHERE m.household_id = h.id AND m.super_admin = 1) AS owners
      FROM households h ORDER BY h.created_at, h.rowid`).all();
    return {
      families: rows.map((r) => ({
        id: r.id, name: r.name, createdAt: r.created_at, members: r.members,
        yours: r.id === request.member.household_id, hasOwner: r.owners > 0,
      })),
    };
  });

  // The body repeats the family's name, so a stray request or a wrong id can't delete one.
  app.delete('/api/v1/families/:id', { config: { access: 'server.families' }, schema: { body: deleteBody } }, async (request, reply) => {
    const { member } = request;
    const household = db.prepare('SELECT id, name FROM households WHERE id = ?').get(request.params.id);
    if (!household) return reply.code(404).send({ error: 'That family doesn’t exist.' });
    if (household.id === member.household_id) return reply.code(409).send({ error: 'You can’t delete your own family from here.' });
    if (db.prepare('SELECT 1 FROM members WHERE household_id = ? AND super_admin = 1').get(household.id)) {
      return reply.code(409).send({ error: 'That family has the server owner in it, so it stays.' });
    }
    if (request.body.name.trim() !== household.name) return reply.code(400).send({ error: 'Type the family’s name exactly to delete it.' });

    const counts = db.prepare('SELECT (SELECT COUNT(*) FROM members WHERE household_id = ?) AS members, (SELECT COUNT(*) FROM devices WHERE household_id = ?) AS devices')
      .get(household.id, household.id);
    // Every other table hangs off households or members with ON DELETE CASCADE. Invites have no
    // foreign key, so the one that made this family keeps its row but no longer points at it.
    transaction(db, () => {
      db.prepare('UPDATE household_invites SET household_id = NULL WHERE household_id = ?').run(household.id);
      db.prepare('DELETE FROM households WHERE id = ?').run(household.id);
    });
    recordAudit(app, member.household_id, {
      member, action: 'household.deleted', target: { type: 'household', id: household.id, name: household.name }, detail: counts,
    });
    request.log.info({ householdId: household.id }, 'family deleted');
    return reply.code(204).send();
  });
}
