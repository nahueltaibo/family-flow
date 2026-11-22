import { randomUUID } from 'node:crypto';
import { recordAudit } from '../audit.js';
import { settleDay } from '../rewards.js';
import { DAY_TYPES, rematerialize, todayFor } from '../tasks.js';
import { rewardSchema, timeFields, timesInOrder } from './tasks.js';

const fields = {
  title: { type: 'string', minLength: 1, maxLength: 60 },
  icon: { type: ['string', 'null'], maxLength: 8 },
  memberIds: { type: 'array', minItems: 1, maxItems: 20, uniqueItems: true, items: { type: 'string', maxLength: 64 } },
  dayTypes: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: DAY_TYPES } },
  weekdays: { type: ['array', 'null'], minItems: 1, uniqueItems: true, items: { type: 'integer', minimum: 0, maximum: 6 } },
  ...timeFields,
  reward: rewardSchema,
  needsApproval: { type: 'boolean' },
};
const createBody = {
  type: 'object',
  required: ['title', 'memberIds', 'dayTypes', 'showAt', 'dueAt', 'expiresAt', 'reward'],
  additionalProperties: false,
  properties: fields,
};
const updateBody = { type: 'object', minProperties: 1, additionalProperties: false, properties: fields };

function publicRoutine(r, memberIds) {
  return {
    id: r.id,
    title: r.title,
    icon: r.icon,
    memberIds,
    dayTypes: JSON.parse(r.day_types),
    weekdays: r.weekdays ? JSON.parse(r.weekdays) : null,
    showAt: r.show_at,
    dueAt: r.due_at,
    expiresAt: r.expires_at,
    reward: { kind: r.reward_kind, amount: r.reward_amount },
    needsApproval: Boolean(r.needs_approval),
  };
}

export default async function routineRoutes(app) {
  const { db } = app;
  const membersOf = (id) => db.prepare('SELECT member_id FROM routine_members WHERE routine_id = ?').all(id).map((r) => r.member_id);
  const find = (request) => db.prepare('SELECT * FROM routines WHERE id = ? AND household_id = ?').get(request.params.id, request.member.household_id);
  const unknownMember = (householdId, ids) => ids.find((id) => !db.prepare('SELECT 1 FROM members WHERE id = ? AND household_id = ?').get(id, householdId));
  const setMembers = (routineId, ids) => {
    db.prepare('DELETE FROM routine_members WHERE routine_id = ?').run(routineId);
    for (const id of ids) db.prepare('INSERT INTO routine_members (routine_id, member_id) VALUES (?, ?)').run(routineId, id);
  };
  // Today's untouched tasks follow the change at once; ticked ones keep what they were.
  const applyToday = (householdId, id) => {
    const today = todayFor(app, householdId);
    rematerialize(app, householdId, today);
    settleDay(app, householdId, today);
    app.events.publish('tasks.changed', { householdId, id });
  };

  app.get('/api/v1/routines', { config: { access: 'routines.manage' } }, async (request) => ({
    routines: db.prepare('SELECT * FROM routines WHERE household_id = ? ORDER BY show_at, title').all(request.member.household_id)
      .map((r) => publicRoutine(r, membersOf(r.id))),
  }));

  app.post('/api/v1/routines', { config: { access: 'routines.manage' }, schema: { body: createBody } }, async (request, reply) => {
    const householdId = request.member.household_id;
    const b = request.body;
    const title = b.title.trim();
    if (!title) return reply.code(400).send({ error: 'The title can’t be blank.' });
    if (!timesInOrder(b)) return reply.code(400).send({ error: 'Times must go shows, then due, then expires.' });
    if (unknownMember(householdId, b.memberIds)) return reply.code(404).send({ error: 'No such member.' });
    const id = randomUUID();
    db.prepare(`INSERT INTO routines (id, household_id, title, icon, day_types, weekdays, show_at, due_at, expires_at,
      reward_kind, reward_amount, needs_approval, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, householdId, title, b.icon || null, JSON.stringify(b.dayTypes), b.weekdays ? JSON.stringify(b.weekdays) : null,
        b.showAt, b.dueAt, b.expiresAt, b.reward.kind, b.reward.amount, b.needsApproval ? 1 : 0, app.nowIso());
    setMembers(id, b.memberIds);
    recordAudit(app, householdId, { member: request.member, action: 'routine.created', target: { type: 'routine', id, name: title } });
    applyToday(householdId, id);
    const created = db.prepare('SELECT * FROM routines WHERE id = ?').get(id);
    return reply.code(201).send({ routine: publicRoutine(created, b.memberIds) });
  });

  app.patch('/api/v1/routines/:id', { config: { access: 'routines.manage' }, schema: { body: updateBody } }, async (request, reply) => {
    const routine = find(request);
    if (!routine) return reply.code(404).send({ error: 'No such routine.' });
    const current = publicRoutine(routine, membersOf(routine.id));
    const next = { ...current, ...request.body };
    next.title = next.title.trim();
    if (!next.title) return reply.code(400).send({ error: 'The title can’t be blank.' });
    if (!timesInOrder(next)) return reply.code(400).send({ error: 'Times must go shows, then due, then expires.' });
    if (unknownMember(routine.household_id, next.memberIds)) return reply.code(404).send({ error: 'No such member.' });
    db.prepare(`UPDATE routines SET title = ?, icon = ?, day_types = ?, weekdays = ?, show_at = ?, due_at = ?, expires_at = ?,
      reward_kind = ?, reward_amount = ?, needs_approval = ? WHERE id = ?`)
      .run(next.title, next.icon || null, JSON.stringify(next.dayTypes), next.weekdays ? JSON.stringify(next.weekdays) : null,
        next.showAt, next.dueAt, next.expiresAt, next.reward.kind, next.reward.amount, next.needsApproval ? 1 : 0, routine.id);
    setMembers(routine.id, next.memberIds);
    recordAudit(app, routine.household_id, {
      member: request.member, action: 'routine.updated', target: { type: 'routine', id: routine.id, name: next.title },
      detail: Object.fromEntries(Object.keys(request.body).map((k) => [k, true])),
    });
    applyToday(routine.household_id, routine.id);
    return { routine: publicRoutine(find(request), next.memberIds) };
  });

  app.delete('/api/v1/routines/:id', { config: { access: 'routines.manage' } }, async (request, reply) => {
    const routine = find(request);
    if (!routine) return reply.code(404).send({ error: 'No such routine.' });
    // Before the routine goes, or its tasks lose the link that finds them.
    db.prepare('DELETE FROM tasks WHERE routine_id = ? AND done_at IS NULL').run(routine.id);
    db.prepare('DELETE FROM routines WHERE id = ?').run(routine.id);
    recordAudit(app, routine.household_id, { member: request.member, action: 'routine.deleted', target: { type: 'routine', id: routine.id, name: routine.title } });
    applyToday(routine.household_id, routine.id);
    return reply.code(204).send();
  });
}
