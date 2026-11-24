import { checkPin, isSharedScreen } from '../auth.js';
import { recordAudit } from '../audit.js';
import { PIN_PATTERN } from '../pin.js';
import { takeJob } from '../jobs.js';
import { balance } from '../rewards.js';
import { completeTask, reviewTask } from './tasks.js';

/** After a right PIN, the same person ticks on without it for this long. */
export const TICK_GRANT_MS = 10_000;

const pinFields = {
  memberId: { type: 'string', maxLength: 64 },
  pin: { type: 'string', pattern: PIN_PATTERN.source },
};
const takeBody = { type: 'object', required: ['memberId'], additionalProperties: false, properties: pinFields };
const actBody = {
  type: 'object',
  required: ['memberId', 'action'],
  additionalProperties: false,
  properties: {
    ...pinFields,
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

  /** Checks the PIN, or a grant from a moment ago. Returns the member, or null after replying. */
  async function whoActs(request, reply) {
    const { device } = request;
    if (!isSharedScreen(device)) {
      reply.code(403).send({ error: 'Only the family screen can do that.' });
      return null;
    }
    const { memberId, pin } = request.body;
    const member = db.prepare('SELECT * FROM members WHERE id = ? AND household_id = ?').get(memberId, device.household_id);
    if (!member) {
      reply.code(404).send({ error: 'No such member.' });
      return null;
    }
    const grant = grants.get(device.id);
    const granted = grant && grant.memberId === member.id && grant.until > app.now();
    if (pin) {
      const result = await checkPin(app, member, pin);
      if (!result.ok) {
        if (result.locked) recordAudit(app, device.household_id, { device, action: 'member.locked', target: { type: 'member', id: member.id, name: member.name } });
        reply.code(result.status).send(result.body);
        return null;
      }
    } else if (!granted) {
      reply.code(401).send({ error: 'PIN needed.', pinNeeded: true });
      return null;
    }
    grants.set(device.id, { memberId: member.id, until: app.now() + TICK_GRANT_MS });
    return member;
  }

  app.post('/api/v1/screen/tasks/:id', { config: { access: 'device', rateLimit: 'signin' }, schema: { body: actBody } }, async (request, reply) => {
    const task = isSharedScreen(request.device) && db.prepare('SELECT * FROM tasks WHERE id = ? AND household_id = ?').get(request.params.id, request.device.household_id);
    if (isSharedScreen(request.device) && !task) return reply.code(404).send({ error: 'No such task.' });
    const member = await whoActs(request, reply);
    if (!member) return reply;
    const { action } = request.body;
    const { code, body } = action === 'complete' ? completeTask(app, task, member) : reviewTask(app, task, member, action === 'approve');
    return reply.code(code).send(body);
  });

  // Each kid's stars, the same balances the wall display shows. Parents' stay private.
  app.get('/api/v1/screen/stars', { config: { access: 'device' } }, async (request, reply) => {
    if (!isSharedScreen(request.device)) return reply.code(403).send({ error: 'Only the family screen can do that.' });
    const kids = db.prepare("SELECT id FROM members WHERE household_id = ? AND role = 'kid' ORDER BY created_at").all(request.device.household_id);
    return { members: kids.map((m) => ({ memberId: m.id, points: balance(db, m.id) })) };
  });

  // Taking a job from the screen works like ticking: the kid's PIN names who takes it.
  app.post('/api/v1/screen/jobs/:id', { config: { access: 'device', rateLimit: 'signin' }, schema: { body: takeBody } }, async (request, reply) => {
    const routine = isSharedScreen(request.device)
      && db.prepare("SELECT * FROM routines WHERE id = ? AND household_id = ? AND kind = 'optional'").get(request.params.id, request.device.household_id);
    if (isSharedScreen(request.device) && !routine) return reply.code(404).send({ error: 'No such job today.' });
    const member = await whoActs(request, reply);
    if (!member) return reply;
    const { code, body } = takeJob(app, routine, member, completeTask);
    return reply.code(code).send(body);
  });
}
