import { randomUUID } from 'node:crypto';
import { recordAudit } from '../audit.js';
import { settleDay } from '../rewards.js';
import { DAY_TYPES, effectiveSchedules, rematerialize, schedulesOf, todayFor } from '../tasks.js';
import { DATE_PATTERN, isRealDate } from '../time.js';
import { dropDueAt, ICON_ERROR, iconSchema, isIcon, rewardSchema, timeFields, TIMES_ERROR, timesInOrder } from './tasks.js';

const weekdaysField = { type: ['array', 'null'], minItems: 1, uniqueItems: true, items: { type: 'integer', minimum: 0, maximum: 6 } };
const scheduleDays = { dayTypes: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: DAY_TYPES } }, weekdays: weekdaysField, ...timeFields };
const kidSchedule = {
  type: 'object',
  required: ['memberId', 'dayTypes', 'showAt', 'expiresAt'],
  additionalProperties: false,
  properties: { memberId: { type: 'string', maxLength: 64 }, ...scheduleDays },
};
const schedule = {
  type: 'object',
  required: ['dayTypes', 'showAt', 'expiresAt'],
  additionalProperties: false,
  properties: { ...scheduleDays, kids: { type: 'array', items: kidSchedule } },
};
const fields = {
  title: { type: 'string', minLength: 1, maxLength: 60 },
  icon: iconSchema,
  kind: { enum: ['required', 'optional'] },
  claim: { enum: ['one', 'each', null] },
  anyKid: { type: 'boolean' },
  memberIds: { type: 'array', maxItems: 20, uniqueItems: true, items: { type: 'string', maxLength: 64 } },
  date: { type: ['string', 'null'], pattern: DATE_PATTERN },
  dayTypes: { type: 'array', uniqueItems: true, items: { enum: DAY_TYPES } },
  weekdays: weekdaysField,
  ...timeFields,
  schedules: { type: 'array', minItems: 1, items: schedule },
  reward: rewardSchema,
  needsApproval: { type: 'boolean' },
  requiredFirst: { type: 'boolean' },
};
const createBody = {
  type: 'object',
  required: ['title', 'reward'],
  additionalProperties: false,
  properties: fields,
};
const updateBody = { type: 'object', minProperties: 1, additionalProperties: false, properties: fields };

const LABEL = { school: 'School', work: 'Work', weekend: 'Weekend', holiday: 'Holiday' };
const daysOnly = ({ dayTypes, weekdays, showAt, expiresAt }) => ({ dayTypes, weekdays: weekdays ?? null, showAt, expiresAt });

function publicRoutine(r, memberIds, schedules) {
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
    schedules: schedules.map((s) => ({ ...daysOnly(s), kids: s.kids.map((k) => ({ memberId: k.memberId, ...daysOnly(k) })) })),
    reward: { amount: r.reward_amount },
    needsApproval: Boolean(r.needs_approval),
    requiredFirst: Boolean(r.required_first),
  };
}

/** Two schedules clash when they share a day type and weekdays don't tell them apart. */
function clash(a, b) {
  const shared = a.dayTypes.find((t) => b.dayTypes.includes(t));
  if (!shared) return null;
  if (a.weekdays && b.weekdays) return a.weekdays.some((d) => b.weekdays.includes(d)) ? shared : null;
  return a.weekdays || b.weekdays ? null : shared;
}

/** The first clash among the schedules that apply to anyone, or null. */
function overlap(schedules) {
  const kidIds = [...new Set(schedules.flatMap((s) => s.kids.map((k) => k.memberId)))];
  for (const memberId of [null, ...kidIds]) {
    const set = effectiveSchedules(schedules, memberId);
    for (let i = 0; i < set.length; i++) {
      for (let j = i + 1; j < set.length; j++) {
        const type = clash(set[i], set[j]);
        if (type) return `${LABEL[type]} is in two schedules. Move it to one, or pick weekdays to split it.`;
      }
    }
  }
  return null;
}

/** What's wrong with a routine as a whole, or null. Covers what the schema can't. */
function problem(next) {
  if (!next.title) return 'The title can’t be blank.';
  if (!next.anyKid && !next.memberIds.length) return 'Pick who it’s for.';
  if (next.date && !isRealDate(next.date)) return 'Not a real date.';
  if (next.date && (!next.showAt || !next.expiresAt)) return 'Pick when it shows and when it’s gone.';
  if (next.date && !timesInOrder(next)) return TIMES_ERROR;
  if (!next.date) {
    if (!next.schedules.length || !next.schedules[0].dayTypes?.length) return 'Pick a date, or at least one day type.';
    for (const s of next.schedules) {
      if (!s.showAt || !s.expiresAt) return 'Pick when it shows and when it’s gone.';
      if ([s, ...s.kids].some((x) => !timesInOrder(x))) return TIMES_ERROR;
      if (new Set(s.kids.map((k) => k.memberId)).size < s.kids.length) return 'A kid can have only one own schedule per card.';
    }
    const clashing = overlap(next.schedules);
    if (clashing) return clashing;
  }
  if (next.kind === 'optional' && !next.claim) return 'Pick whether one kid takes it or each kid can do it.';
  return null;
}

/**
 * Settles `next.schedules` from the body. Without `schedules`, the old single-schedule
 * fields change the first one. The routine row's own day fields mirror that first schedule.
 * Returns an error, or null.
 */
function settleSchedules(next, body) {
  if (next.date) {
    if (body.schedules) return 'A once task has one date and time. Schedules are for repeating tasks.';
    next.schedules = [];
    return null;
  }
  const flat = ['dayTypes', 'weekdays', 'showAt', 'expiresAt'];
  if (body.schedules) {
    next.schedules = body.schedules.map((s) => ({ ...daysOnly(s), kids: (s.kids ?? []).map((k) => ({ memberId: k.memberId, ...daysOnly(k) })) }));
  } else if (!next.schedules.length) {
    next.schedules = [{ ...daysOnly(next), kids: [] }];
  } else if (flat.some((k) => k in body)) {
    next.schedules = [{ ...next.schedules[0], ...daysOnly(next) }, ...next.schedules.slice(1)];
  }
  Object.assign(next, daysOnly(next.schedules[0]));
  return null;
}

export default async function routineRoutes(app) {
  const { db } = app;
  const membersOf = (id) => db.prepare('SELECT member_id FROM routine_members WHERE routine_id = ?').all(id).map((r) => r.member_id);
  const find = (request) => db.prepare('SELECT * FROM routines WHERE id = ? AND household_id = ?').get(request.params.id, request.member.household_id);
  const inHousehold = (householdId, id) => db.prepare('SELECT role FROM members WHERE id = ? AND household_id = ?').get(id, householdId);
  const unknownMember = (householdId, ids) => ids.find((id) => !inHousehold(householdId, id));
  const setMembers = (routineId, ids) => {
    db.prepare('DELETE FROM routine_members WHERE routine_id = ?').run(routineId);
    for (const id of ids) db.prepare('INSERT INTO routine_members (routine_id, member_id) VALUES (?, ?)').run(routineId, id);
  };
  const setSchedules = (routineId, schedules) => {
    db.prepare('DELETE FROM routine_schedules WHERE routine_id = ?').run(routineId);
    const insert = db.prepare(`INSERT INTO routine_schedules (id, routine_id, parent_id, member_id, day_types, weekdays, show_at, expires_at, position)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const row = (s, parentId, memberId, position) => {
      const id = randomUUID();
      insert.run(id, routineId, parentId, memberId, JSON.stringify(s.dayTypes), s.weekdays ? JSON.stringify(s.weekdays) : null, s.showAt, s.expiresAt, position);
      return id;
    };
    schedules.forEach((s, i) => {
      const id = row(s, null, null, i);
      s.kids.forEach((k, j) => row(k, id, k.memberId, j));
    });
  };
  // A kid schedule must belong to someone the task is for. Returns [code, error] or null.
  const badKid = (householdId, next) => {
    for (const k of next.schedules.flatMap((s) => s.kids)) {
      const member = inHousehold(householdId, k.memberId);
      if (!member) return [404, 'No such member.'];
      if (next.anyKid ? member.role !== 'kid' : !next.memberIds.includes(k.memberId)) return [400, 'A kid’s own schedule needs that kid on the task.'];
    }
    return null;
  };
  const columns = (next) => [
    next.title, next.icon || null, next.kind, next.kind === 'optional' ? next.claim : null, next.anyKid ? 1 : 0, next.date || null,
    JSON.stringify(next.dayTypes ?? []), next.weekdays ? JSON.stringify(next.weekdays) : null,
    next.showAt, next.expiresAt, next.expiresAt, 'points', next.reward.amount, next.needsApproval ? 1 : 0, next.requiredFirst ? 1 : 0,
  ];
  // Today's untouched required tasks follow the change at once; ticked and taken ones keep what they were.
  const applyToday = (householdId, id) => {
    const today = todayFor(app, householdId);
    rematerialize(app, householdId, today);
    app.events.publish('tasks.changed', { householdId, id });
  };
  const show = (r) => publicRoutine(r, r.any_kid ? [] : membersOf(r.id), r.once_date ? [] : schedulesOf(db, r.id));
  // Only a sent icon is checked, so an edit never trips on one saved before the check.
  const checked = (next, body) => {
    if (!isIcon(body.icon)) return [400, ICON_ERROR];
    next.title = next.title.trim();
    if (next.anyKid) next.memberIds = [];
    const settled = settleSchedules(next, body);
    if (settled) return [400, settled];
    // An edit that takes a kid off the task drops their own schedules with them.
    if (!body.schedules) next.schedules.forEach((s) => { s.kids = s.kids.filter((k) => next.anyKid || next.memberIds.includes(k.memberId)); });
    const bad = problem(next);
    if (bad) return [400, bad];
    if (unknownMember(next.householdId, next.memberIds)) return [404, 'No such member.'];
    return badKid(next.householdId, next);
  };

  app.get('/api/v1/routines', { config: { access: 'routines.manage' } }, async (request) => ({
    routines: db.prepare('SELECT * FROM routines WHERE household_id = ? ORDER BY show_at, title').all(request.member.household_id).map(show),
  }));

  app.post('/api/v1/routines', { config: { access: 'routines.manage' }, preValidation: dropDueAt, schema: { body: createBody } }, async (request, reply) => {
    const householdId = request.member.household_id;
    const next = {
      kind: 'required', claim: null, anyKid: false, memberIds: [], date: null, dayTypes: [], weekdays: null, schedules: [], needsApproval: false, requiredFirst: true,
      ...request.body, householdId,
    };
    const bad = checked(next, request.body);
    if (bad) return reply.code(bad[0]).send({ error: bad[1] });
    const id = randomUUID();
    db.prepare(`INSERT INTO routines (id, household_id, title, icon, kind, claim, any_kid, once_date, day_types, weekdays, show_at, due_at, expires_at,
      reward_kind, reward_amount, needs_approval, required_first, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, householdId, ...columns(next), app.nowIso());
    setMembers(id, next.memberIds);
    setSchedules(id, next.schedules);
    recordAudit(app, householdId, {
      member: request.member, action: 'routine.created', target: { type: 'routine', id, name: next.title },
      detail: { kind: next.kind, ...(next.schedules.length > 1 && { schedules: next.schedules.length }) },
    });
    applyToday(householdId, id);
    return reply.code(201).send({ routine: show(db.prepare('SELECT * FROM routines WHERE id = ?').get(id)) });
  });

  app.patch('/api/v1/routines/:id', { config: { access: 'routines.manage' }, preValidation: dropDueAt, schema: { body: updateBody } }, async (request, reply) => {
    const routine = find(request);
    if (!routine) return reply.code(404).send({ error: 'No such routine.' });
    const next = { ...show(routine), ...request.body, householdId: routine.household_id };
    const bad = checked(next, request.body);
    if (bad) return reply.code(bad[0]).send({ error: bad[1] });
    db.prepare(`UPDATE routines SET title = ?, icon = ?, kind = ?, claim = ?, any_kid = ?, once_date = ?, day_types = ?, weekdays = ?,
      show_at = ?, due_at = ?, expires_at = ?, reward_kind = ?, reward_amount = ?, needs_approval = ?, required_first = ? WHERE id = ?`)
      .run(...columns(next), routine.id);
    setMembers(routine.id, next.memberIds);
    setSchedules(routine.id, next.schedules);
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
    const today = todayFor(app, routine.household_id);
    const pastDates = db.prepare('SELECT DISTINCT date FROM tasks WHERE routine_id = ? AND done_at IS NULL AND date < ?').all(routine.id, today).map((r) => r.date);
    db.prepare('DELETE FROM tasks WHERE routine_id = ? AND done_at IS NULL').run(routine.id);
    // A past day the scheduler already settled may be all done without those tasks.
    for (const date of pastDates) settleDay(app, routine.household_id, date, request.member.id);
    db.prepare('DELETE FROM routines WHERE id = ?').run(routine.id);
    recordAudit(app, routine.household_id, { member: request.member, action: 'routine.deleted', target: { type: 'routine', id: routine.id, name: routine.title } });
    applyToday(routine.household_id, routine.id);
    return reply.code(204).send();
  });
}
