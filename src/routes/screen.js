import { checkPin, isSharedScreen } from '../auth.js';
import { recordAudit } from '../audit.js';
import { PIN_PATTERN } from '../pin.js';
import { completeTask, reviewTask } from './tasks.js';

/** After a right PIN, the same person ticks on without it for this long. */
export const TICK_GRANT_MS = 10_000;

const actBody = {
  type: 'object',
  required: ['memberId', 'action'],
  additionalProperties: false,
  properties: {
    memberId: { type: 'string', maxLength: 64 },
    pin: { type: 'string', pattern: PIN_PATTERN.source },
    action: { enum: ['complete', 'approve', 'reject'] },
  },
};

/**
 * Ticking from the family view on a shared screen, with no one signed in.
 * The PIN names who acts; it's remembered per screen for a few seconds, and
 * only for that one person.
 */
export default async function screenRoutes(app) {
  const { db } = app;
  // In memory on purpose: a restart only means typing the PIN once more.
  const grants = new Map();

  app.post('/api/v1/screen/tasks/:id', { config: { access: 'device' }, schema: { body: actBody } }, async (request, reply) => {
    const { device } = request;
    if (!isSharedScreen(device)) return reply.code(403).send({ error: 'Only the family screen can do that.' });
    const { memberId, pin, action } = request.body;
    const member = db.prepare('SELECT * FROM members WHERE id = ? AND household_id = ?').get(memberId, device.household_id);
    const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND household_id = ?').get(request.params.id, device.household_id);
    if (!member || !task) return reply.code(404).send({ error: 'No such task.' });

    const grant = grants.get(device.id);
    const granted = grant && grant.memberId === member.id && grant.until > app.now();
    if (pin) {
      const result = await checkPin(app, member, pin);
      if (!result.ok) {
        if (result.locked) recordAudit(app, device.household_id, { device, action: 'member.locked', target: { type: 'member', id: member.id, name: member.name } });
        return reply.code(result.status).send(result.body);
      }
    } else if (!granted) {
      return reply.code(401).send({ error: 'PIN needed.', pinNeeded: true });
    }
    grants.set(device.id, { memberId: member.id, until: app.now() + TICK_GRANT_MS });

    const { code, body } = action === 'complete' ? completeTask(app, task, member) : reviewTask(app, task, member, action === 'approve');
    return reply.code(code).send(body);
  });
}
