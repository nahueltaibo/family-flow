import { boardFor, giveBack, takeJob } from '../jobs.js';
import { completeTask } from './tasks.js';

const boardQuery = {
  type: 'object',
  required: ['memberId'],
  additionalProperties: false,
  properties: { memberId: { type: 'string', maxLength: 64 } },
};

export default async function jobRoutes(app) {
  const { db } = app;

  // A kid sees their own board; parents and the family screen see anyone's.
  app.get('/api/v1/jobs', { config: { access: 'tasks.read' }, schema: { querystring: boardQuery } }, async (request, reply) => {
    const me = request.member;
    const member = db.prepare('SELECT * FROM members WHERE id = ? AND household_id = ?').get(request.query.memberId, me.household_id);
    if (!member || (me.role === 'kid' && member.id !== me.id)) return reply.code(404).send({ error: 'No such member.' });
    return boardFor(app, member);
  });

  app.post('/api/v1/jobs/:id/take', { config: { access: 'tasks.complete' } }, async (request, reply) => {
    const routine = db.prepare("SELECT * FROM routines WHERE id = ? AND household_id = ? AND kind = 'optional'").get(request.params.id, request.member.household_id);
    if (!routine) return reply.code(404).send({ error: 'No such job today.' });
    const { code, body } = takeJob(app, routine, request.member, completeTask);
    return reply.code(code).send(body);
  });

  app.post('/api/v1/tasks/:id/give-back', { config: { access: 'tasks.complete' } }, async (request, reply) => {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND household_id = ?').get(request.params.id, request.member.household_id);
    if (!task) return reply.code(404).send({ error: 'No such task.' });
    const { code, body } = giveBack(app, task, request.member);
    return body ? reply.code(code).send(body) : reply.code(code).send();
  });
}
