import { randomUUID } from 'node:crypto';
import { recordAudit } from '../audit.js';
import { notify } from '../notify.js';
import { settleAfterTaskChange, settleDay } from '../rewards.js';
import { householdOf, materialize, publicTask, REWARD_KINDS, taskState, todayFor, UNDO_MS, dayTypesFor } from '../tasks.js';
import { DATE_PATTERN, isRealDate, TIME_PATTERN, zonedToUtc } from '../time.js';

export const rewardSchema = {
  type: 'object',
  required: ['kind', 'amount'],
  additionalProperties: false,
  properties: {
    kind: { enum: REWARD_KINDS },
    amount: { type: 'integer', minimum: 0, maximum: 100000 },
  },
};

export const timeFields = {
  showAt: { type: 'string', pattern: TIME_PATTERN },
  dueAt: { type: 'string', pattern: TIME_PATTERN },
  expiresAt: { type: 'string', pattern: TIME_PATTERN },
};

/** Shows, due and expires must come in that order, within one day. */
export const timesInOrder = ({ showAt, dueAt, expiresAt }) => showAt <= dueAt && dueAt <= expiresAt;

const createBody = {
  type: 'object',
  required: ['memberId', 'date', 'title', 'showAt', 'dueAt', 'expiresAt', 'reward'],
  additionalProperties: false,
  properties: {
    memberId: { type: 'string', maxLength: 64 },
    date: { type: 'string', pattern: DATE_PATTERN },
    title: { type: 'string', minLength: 1, maxLength: 60 },
    icon: { type: ['string', 'null'], maxLength: 8 },
    ...timeFields,
    reward: rewardSchema,
    needsApproval: { type: 'boolean' },
  },
};
const listQuery = {
  type: 'object',
  additionalProperties: false,
  properties: { date: { type: 'string', pattern: DATE_PATTERN } },
};
const reviewBody = { type: 'object', required: ['decision'], additionalProperties: false, properties: { decision: { enum: ['approve', 'reject'] } } };

const isParent = (member) => member.role === 'admin' || member.role === 'parent';
const targetOf = (task) => ({ type: 'task', id: task.id, name: task.title });
const findTask = (db, id) => db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);

/** `actor` ticks `task`: their own, or a kid's as a parent, which is the approval too. Returns { code, body }. */
export function completeTask(app, task, actor) {
  const { db } = app;
  const forKid = task.member_id !== actor.id;
  if (forKid && !isParent(actor)) return { code: 403, body: { error: 'You can only tick your own tasks.' } };
  const now = app.now();
  const state = taskState(task, now);
  if (state === 'done') return { code: 409, body: { error: 'Already done.' } };
  if (state === 'upcoming') return { code: 409, body: { error: 'This one isn’t open yet.' } };
  if (state === 'missed') return { code: 409, body: { error: 'Too late, this one expired.' } };

  const late = now > Date.parse(task.due_at) ? 1 : 0;
  const review = !task.needs_approval ? null : forKid ? 'approved' : 'pending';
  const nowIso = new Date(now).toISOString();
  db.prepare('UPDATE tasks SET done_at = ?, done_by = ?, done_late = ?, review = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?')
    .run(nowIso, actor.id, late, review, forKid && review ? actor.id : null, forKid && review ? nowIso : null, task.id);
  const forName = forKid && db.prepare('SELECT name FROM members WHERE id = ?').get(task.member_id)?.name;
  const detail = { ...(late ? { late: true } : {}), ...(forKid ? { for: forName } : {}) };
  recordAudit(app, task.household_id, { member: actor, action: 'task.completed', target: targetOf(task), detail: Object.keys(detail).length ? detail : null });
  if (forKid) notify(app, { householdId: task.household_id, to: [task.member_id], kind: 'review', title: `${actor.name} marked “${task.title}” done`, body: late ? 'It was late, so no reward.' : null });
  if (review === 'pending') notify(app, { householdId: task.household_id, to: 'parents', except: actor.id, kind: 'approval', title: `${actor.name} did “${task.title}”`, body: 'Waiting for your OK.' });
  settleAfterTaskChange(app, task, actor.id);
  app.events.publish('tasks.changed', { householdId: task.household_id, id: task.id });
  return { code: 200, body: { task: publicTask(findTask(db, task.id), now) } };
}

/** A parent approves a done task, or sends it back to open. Returns { code, body }. */
export function reviewTask(app, task, actor, approve) {
  const { db } = app;
  if (!isParent(actor)) return { code: 403, body: { error: 'Only a parent can do that.' } };
  if (task.review !== 'pending') return { code: 409, body: { error: 'Nothing to review here.' } };
  const now = app.nowIso();
  // A rejected task goes back to open, so it can be done properly before it expires.
  if (approve) db.prepare("UPDATE tasks SET review = 'approved', reviewed_by = ?, reviewed_at = ? WHERE id = ?").run(actor.id, now, task.id);
  else db.prepare("UPDATE tasks SET done_at = NULL, done_by = NULL, done_late = NULL, review = 'rejected', reviewed_by = ?, reviewed_at = ? WHERE id = ?").run(actor.id, now, task.id);
  recordAudit(app, task.household_id, { member: actor, action: approve ? 'task.approved' : 'task.rejected', target: targetOf(task) });
  notify(app, { householdId: task.household_id, to: [task.member_id], kind: 'review', title: approve ? `“${task.title}” is approved` : `“${task.title}” was sent back`, body: approve ? null : 'Do it again before it expires.' });
  settleAfterTaskChange(app, task, actor.id);
  app.events.publish('tasks.changed', { householdId: task.household_id, id: task.id });
  return { code: 200, body: { task: publicTask(findTask(db, task.id), app.now()) } };
}

export default async function taskRoutes(app) {
  const { db } = app;
  const memberName = (id) => db.prepare('SELECT name FROM members WHERE id = ?').get(id)?.name;
  const find = (request) => db.prepare('SELECT * FROM tasks WHERE id = ? AND household_id = ?').get(request.params.id, request.member.household_id);
  const target = (task) => ({ type: 'task', id: task.id, name: task.title });
  const changed = (householdId, id) => app.events.publish('tasks.changed', { householdId, id });
  const reply404 = (reply) => reply.code(404).send({ error: 'No such task.' });

  app.get('/api/v1/tasks', { config: { access: 'tasks.read' }, schema: { querystring: listQuery } }, async (request, reply) => {
    const householdId = request.member.household_id;
    const today = todayFor(app, householdId);
    const date = request.query.date ?? today;
    if (!isRealDate(date)) return reply.code(400).send({ error: 'Not a real date.' });
    // Only today is built on read; later days get their tasks on the morning they start.
    if (date === today) materialize(app, householdId, date);
    const now = app.now();
    const members = db.prepare('SELECT id FROM members WHERE household_id = ?').all(householdId);
    const tasks = db.prepare('SELECT * FROM tasks WHERE household_id = ? AND date = ? ORDER BY show_at, due_at, title').all(householdId, date);
    return {
      now: new Date(now).toISOString(),
      today,
      date,
      dayTypes: Object.fromEntries(members.map((m) => [m.id, dayTypesFor(db, householdId, date, m.id)])),
      tasks: tasks.map((t) => publicTask(t, now)),
    };
  });

  app.post('/api/v1/tasks', { config: { access: 'tasks.manage' }, schema: { body: createBody } }, async (request, reply) => {
    const householdId = request.member.household_id;
    const body = request.body;
    const title = body.title.trim();
    if (!title) return reply.code(400).send({ error: 'The title can’t be blank.' });
    if (!isRealDate(body.date)) return reply.code(400).send({ error: 'Not a real date.' });
    if (!timesInOrder(body)) return reply.code(400).send({ error: 'Times must go shows, then due, then expires.' });
    if (request.member.agent && !request.member.agent.memberId && body.reward.amount > 0) {
      return reply.code(403).send({ error: 'On its own, Claude can only add tasks with no reward. A parent sets rewards.' });
    }
    const member = db.prepare('SELECT id, name FROM members WHERE id = ? AND household_id = ?').get(body.memberId, householdId);
    if (!member) return reply.code(404).send({ error: 'No such member.' });

    const { timezone } = householdOf(db, householdId);
    const at = (time) => new Date(zonedToUtc(body.date, time, timezone)).toISOString();
    const task = {
      id: randomUUID(), member_id: member.id, date: body.date, title, icon: body.icon || null,
      show_at: at(body.showAt), due_at: at(body.dueAt), expires_at: at(body.expiresAt),
      reward_kind: body.reward.kind, reward_amount: body.reward.amount, needs_approval: body.needsApproval ? 1 : 0,
    };
    db.prepare(`INSERT INTO tasks (id, household_id, member_id, date, title, icon, show_at, due_at, expires_at,
      reward_kind, reward_amount, needs_approval, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(task.id, householdId, task.member_id, task.date, title, task.icon, task.show_at, task.due_at, task.expires_at,
        task.reward_kind, task.reward_amount, task.needs_approval, app.nowIso(), request.member.id);
    recordAudit(app, householdId, { member: request.member, action: 'task.created', target: target(task), detail: { for: member.name, date: task.date } });
    // A new task can take back today's all-done bonus until it's done too.
    settleDay(app, householdId, task.date, request.member.id);
    changed(householdId, task.id);
    return reply.code(201).send({ task: publicTask(task, app.now()) });
  });

  app.delete('/api/v1/tasks/:id', { config: { access: 'tasks.manage' } }, async (request, reply) => {
    const task = find(request);
    if (!task) return reply404(reply);
    if (task.routine_id) return reply.code(409).send({ error: 'This comes from a routine. Change the routine or the day instead.' });
    db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id);
    recordAudit(app, task.household_id, { member: request.member, action: 'task.deleted', target: target(task) });
    settleAfterTaskChange(app, task, request.member.id);
    changed(task.household_id, task.id);
    return reply.code(204).send();
  });

  app.post('/api/v1/tasks/:id/complete', { config: { access: 'tasks.complete' } }, async (request, reply) => {
    const task = find(request);
    if (!task) return reply404(reply);
    const { code, body } = completeTask(app, task, request.member);
    return reply.code(code).send(body);
  });

  app.post('/api/v1/tasks/:id/undo', { config: { access: 'tasks.complete' } }, async (request, reply) => {
    const task = find(request);
    if (!task) return reply404(reply);
    if (!task.done_at) return reply.code(409).send({ error: 'This one isn’t done.' });
    // Once a parent approved it, only a parent can take it back.
    const own = task.member_id === request.member.id && task.review !== 'approved' && app.now() - Date.parse(task.done_at) <= UNDO_MS;
    if (!own && !isParent(request.member)) return reply.code(403).send({ error: 'Too late to undo. Ask a parent.' });
    db.prepare('UPDATE tasks SET done_at = NULL, done_by = NULL, done_late = NULL, review = NULL, reviewed_by = NULL, reviewed_at = NULL WHERE id = ?').run(task.id);
    recordAudit(app, task.household_id, { member: request.member, action: 'task.undone', target: target(task) });
    settleAfterTaskChange(app, task, request.member.id);
    changed(task.household_id, task.id);
    return { task: publicTask(find(request), app.now()) };
  });

  app.post('/api/v1/tasks/:id/review', { config: { access: 'tasks.review' }, schema: { body: reviewBody } }, async (request, reply) => {
    const task = find(request);
    if (!task) return reply404(reply);
    const { code, body } = reviewTask(app, task, request.member, request.body.decision === 'approve');
    return reply.code(code).send(body);
  });
}
