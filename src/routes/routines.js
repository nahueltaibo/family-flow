import { randomUUID } from 'node:crypto';
import { recordAudit } from '../audit.js';
import { settleDay } from '../rewards.js';
import { DAY_TYPES, rematerialize, todayFor } from '../tasks.js';
import { DATE_PATTERN, isRealDate } from '../time.js';
import { dropDueAt, ICON_ERROR, iconSchema, isIcon, rewardSchema, timeFields, TIMES_ERROR, timesInOrder } from './tasks.js';

const fields = {
  title: { type: 'string', minLength: 1, maxLength: 60 },
  icon: iconSchema,
  kind: { enum: ['required', 'optional'] },
  claim: { enum: ['one', 'each', null] },
  anyKid: { type: 'boolean' },
  memberIds: { type: 'array', maxItems: 20, uniqueItems: true, items: { type: 'string', maxLength: 64 } },
  date: { type: ['string', 'null'], pattern: DATE_PATTERN },
  dayTypes: { type: 'array', uniqueItems: true, items: { enum: DAY_TYPES } },
  weekdays: { type: ['array', 'null'], minItems: 1, uniqueItems: true, items: { type: 'integer', minimum: 0, maximum: 6 } },
  ...timeFields,
  reward: rewardSchema,
  needsApproval: { type: 'boolean' },
  requiredFirst: { type: 'boolean' },
};
const createBody = {
  type: 'object',
  required: ['title', 'showAt', 'expiresAt', 'reward'],
  additionalProperties: false,
  properties: fields,
};
const updateBody = { type: 'object', minProperties: 1, additionalProperties: false, properties: fields };

function publicRoutine(r, memberIds) {
  return {
    id: r.id,
    title: r.title,
    icon: r.icon,
    kind: r.kind,
    claim: r.claim,
    anyKid: Boolean(r.any_kid),
    memberIds,
    date: r.once_date,
    dayTypes: JSON.parse(r.day_types),
    weekdays: r.weekdays ? JSON.parse(r.weekdays) : null,
    showAt: r.show_at,
    expiresAt: r.expires_at,
    reward: { amount: r.reward_amount },
    needsApproval: Boolean(r.needs_approval),
    requiredFirst: Boolean(r.required_first),
  };
}

/** What's wrong with a routine as a whole, or null. Covers what the schema can't. */
function problem(next) {
  if (!next.title) return 'The title can’t be blank.';
  if (!timesInOrder(next)) return TIMES_ERROR;
  if (!next.anyKid && !next.memberIds.length) return 'Pick who it’s for.';
  if (next.date && !isRealDate(next.date)) return 'Not a real date.';
  if (!next.date && !next.dayTypes.length) return 'Pick a date, or at least one day type.';
  if (next.kind === 'optional' && !next.claim) return 'Pick whether one kid takes it or each kid can do it.';
  return null;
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
  const columns = (next) => [
    next.title, next.icon || null, next.kind, next.kind === 'optional' ? next.claim : null, next.anyKid ? 1 : 0, next.date || null,
    JSON.stringify(next.dayTypes), next.weekdays ? JSON.stringify(next.weekdays) : null,
    next.showAt, next.expiresAt, next.expiresAt, 'points', next.reward.amount, next.needsApproval ? 1 : 0, next.requiredFirst ? 1 : 0,
  ];
  // Today's untouched required tasks follow the change at once; ticked and taken ones keep what they were.
  const applyToday = (householdId, id) => {
    const today = todayFor(app, householdId);
    rematerialize(app, householdId, today);
    settleDay(app, householdId, today);
    app.events.publish('tasks.changed', { householdId, id });
  };
  const show = (r) => publicRoutine(r, r.any_kid ? [] : membersOf(r.id));
  // Only a sent icon is checked, so an edit never trips on one saved before the check.
  const checked = (next, body) => {
    if (!isIcon(body.icon)) return ICON_ERROR;
    next.title = next.title.trim();
    if (next.anyKid) next.memberIds = [];
    return problem(next);
  };

  app.get('/api/v1/routines', { config: { access: 'routines.manage' } }, async (request) => ({
    routines: db.prepare('SELECT * FROM routines WHERE household_id = ? ORDER BY show_at, title').all(request.member.household_id).map(show),
  }));

  app.post('/api/v1/routines', { config: { access: 'routines.manage' }, preValidation: dropDueAt, schema: { body: createBody } }, async (request, reply) => {
    const householdId = request.member.household_id;
    const next = {
      kind: 'required', claim: null, anyKid: false, memberIds: [], date: null, dayTypes: [], weekdays: null, needsApproval: false, requiredFirst: true,
      ...request.body,
    };
    const bad = checked(next, request.body);
    if (bad) return reply.code(400).send({ error: bad });
    if (unknownMember(householdId, next.memberIds)) return reply.code(404).send({ error: 'No such member.' });
    const id = randomUUID();
    db.prepare(`INSERT INTO routines (id, household_id, title, icon, kind, claim, any_kid, once_date, day_types, weekdays, show_at, due_at, expires_at,
      reward_kind, reward_amount, needs_approval, required_first, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, householdId, ...columns(next), app.nowIso());
    setMembers(id, next.memberIds);
    recordAudit(app, householdId, { member: request.member, action: 'routine.created', target: { type: 'routine', id, name: next.title }, detail: { kind: next.kind } });
    applyToday(householdId, id);
    return reply.code(201).send({ routine: show(db.prepare('SELECT * FROM routines WHERE id = ?').get(id)) });
  });

  app.patch('/api/v1/routines/:id', { config: { access: 'routines.manage' }, preValidation: dropDueAt, schema: { body: updateBody } }, async (request, reply) => {
    const routine = find(request);
    if (!routine) return reply.code(404).send({ error: 'No such routine.' });
    const next = { ...show(routine), ...request.body };
    const bad = checked(next, request.body);
    if (bad) return reply.code(400).send({ error: bad });
    if (unknownMember(routine.household_id, next.memberIds)) return reply.code(404).send({ error: 'No such member.' });
    db.prepare(`UPDATE routines SET title = ?, icon = ?, kind = ?, claim = ?, any_kid = ?, once_date = ?, day_types = ?, weekdays = ?,
      show_at = ?, due_at = ?, expires_at = ?, reward_kind = ?, reward_amount = ?, needs_approval = ?, required_first = ? WHERE id = ?`)
      .run(...columns(next), routine.id);
    setMembers(routine.id, next.memberIds);
    recordAudit(app, routine.household_id, {
      member: request.member, action: 'routine.updated', target: { type: 'routine', id: routine.id, name: next.title },
      detail: Object.fromEntries(Object.keys(request.body).map((k) => [k, true])),
    });
    applyToday(routine.household_id, routine.id);
    return { routine: show(find(request)) };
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
