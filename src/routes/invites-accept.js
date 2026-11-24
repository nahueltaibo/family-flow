import { findInvite, useInvite } from '../invites.js';
import { createFamily, setupBody } from './setup.js';

const tokenParams = {
  type: 'object',
  required: ['token'],
  properties: { token: { type: 'string', minLength: 1, maxLength: 128 } },
};
const DEAD = 'This invite link has expired or was already used. Ask whoever sent it for a new one.';

/** A friend opens an invite link and sets up their own family on this server. */
export default async function inviteAcceptRoutes(app) {
  const { db } = app;

  // Anyone with the link may look, so it says only whether it still works and its label.
  app.get('/api/v1/invites/:token', { config: { access: 'public', rateLimit: 'inviteLink' }, schema: { params: tokenParams } }, async (request) => {
    const invite = findInvite(db, request.params.token, app.nowIso());
    return invite ? { live: true, label: invite.label } : { live: false };
  });

  app.post('/api/v1/invites/:token/accept', { config: { access: 'public', rateLimit: 'inviteLink' }, schema: { params: tokenParams, body: setupBody } }, async (request, reply) => {
    if (request.device) return reply.code(409).send({ error: 'This device already belongs to a family. Open the link on a device that isn’t set up yet.' });
    const { token } = request.params;
    if (!findInvite(db, token, app.nowIso())) return reply.code(410).send({ error: DEAD });

    // The invite is checked and used inside the write, so two people racing one link can't both win.
    const result = await createFamily(app, request, reply, request.body, {
      guard: (householdId) => {
        const now = app.nowIso();
        const invite = findInvite(db, token, now);
        return Boolean(invite) && useInvite(db, invite.id, householdId, now);
      },
    });
    if (result.refused) return reply.code(410).send({ error: DEAD });
    if (result.error) return reply.code(result.status).send({ error: result.error });
    // A code this device was showing is no use now it belongs to a family.
    if (request.join) db.prepare('DELETE FROM device_joins WHERE id = ?').run(request.join.id);
    return reply.code(result.status).send(result.body);
  });
}
