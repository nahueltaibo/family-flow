import { randomUUID } from 'node:crypto';
import { recordAudit } from './audit.js';
import { householdOf, publicTask, routineMemberIds, runsOn, todayFor } from './tasks.js';
import { zonedToUtc } from './time.js';

const isParent = (m) => m.role === 'admin' || m.role === 'parent';

/** A job's window on `date`, as UTC instants. */
function windowOf(db, routine, date) {
  const { timezone } = householdOf(db, routine.household_id);
  const at = (time) => Date.parse(new Date(zonedToUtc(date, time, timezone)).toISOString());
  return { show: at(routine.show_at), due: at(routine.due_at), expires: at(routine.expires_at) };
}

/** Required tasks of the day that are open now and not done. They keep the board closed. */
export function requiredLeft(db, memberId, date, now) {
  return db.prepare("SELECT show_at, expires_at FROM tasks WHERE member_id = ? AND date = ? AND kind = 'required' AND done_at IS NULL")
    .all(memberId, date).filter((t) => Date.parse(t.show_at) <= now && now < Date.parse(t.expires_at)).length;
}

/** A taken job still counts while it's done, or not done and its hold hasn't ended. */
const active = (t, now) => Boolean(t.done_at) || now < Date.parse(t.expires_at);

/** The `one` job a member holds now and hasn't done, if any. */
export function heldJob(db, memberId, date, now) {
  return db.prepare("SELECT * FROM tasks WHERE member_id = ? AND date = ? AND kind = 'optional' AND claim = 'one' AND done_at IS NULL")
    .all(memberId, date).find((t) => now < Date.parse(t.expires_at)) ?? null;
}

/**
 * Where one job stands for one member today: 'open', 'later', 'mine', 'waiting',
 * 'done', 'taken' (by someone else), 'locked' (required tasks first) or 'busy'
 * (they hold another job). Null when it's not theirs today or its window closed.
 */
function jobFor(db, routine, member, date, now, ctx) {
  if (!ctx.memberIds.includes(member.id) || !runsOn(db, routine, date, member.id)) return null;
  const win = ctx.window;
  if (now >= win.expires) return null;
  const rows = ctx.rows.filter((t) => active(t, now));
  const mine = rows.find((t) => t.member_id === member.id);
  const other = routine.claim === 'one' ? rows.find((t) => t.member_id !== member.id) : null;
  let status = 'open';
  if (mine) status = !mine.done_at ? 'mine' : mine.review === 'pending' ? 'waiting' : 'done';
  else if (other) status = 'taken';
  else if (now < win.show) status = 'later';
  else if (routine.required_first && ctx.requiredLeft > 0) status = 'locked';
  else if (routine.claim === 'one' && ctx.held) status = 'busy';
  return {
    id: routine.id,
    title: routine.title,
    icon: routine.icon,
    reward: { amount: routine.reward_amount },
    claim: routine.claim,
    needsApproval: Boolean(routine.needs_approval),
    requiredFirst: Boolean(routine.required_first),
    showAt: new Date(win.show).toISOString(),
    dueAt: new Date(win.due).toISOString(),
    expiresAt: new Date(win.expires).toISOString(),
    status,
    task: mine ? publicTask(mine, now) : null,
    takenBy: other?.member_id ?? null,
  };
}

/** One member's job board for today. */
export function boardFor(app, member) {
  const { db } = app;
  const now = app.now();
  const date = todayFor(app, member.household_id);
  const left = requiredLeft(db, member.id, date, now);
  const held = heldJob(db, member.id, date, now);
  const jobs = [];
  for (const routine of db.prepare("SELECT * FROM routines WHERE household_id = ? AND kind = 'optional' ORDER BY reward_amount DESC, title").all(member.household_id)) {
    const job = jobFor(db, routine, member, date, now, {
      memberIds: routineMemberIds(db, routine),
      window: windowOf(db, routine, date),
      rows: db.prepare('SELECT * FROM tasks WHERE routine_id = ? AND date = ?').all(routine.id, date),
      requiredLeft: left,
      held,
    });
    if (job) jobs.push(job);
  }
  return { memberId: member.id, date, now: new Date(now).toISOString(), requiredLeft: left, holding: held?.id ?? null, jobs };
}

const REFUSAL = {
  later: [409, 'This job isn’t open yet.'],
  taken: [409, 'Someone else took this job.'],
  locked: [409, 'Finish your tasks first. Then the job board opens.'],
  busy: [409, 'You already have a job. Finish it or give it back first.'],
  mine: [409, 'You already took this job.'],
  waiting: [409, 'Already done.'],
  done: [409, 'Already done.'],
};

/**
 * `member` takes an optional task for today. A `one` job is held until its due
 * time (or its expiry, if taken later); an `each` job is done on the spot.
 * Returns { code, body }.
 */
export function takeJob(app, routine, member, complete) {
  const { db } = app;
  const now = app.now();
  const date = todayFor(app, member.household_id);
  const win = windowOf(db, routine, date);
  const job = jobFor(db, routine, member, date, now, {
    memberIds: routineMemberIds(db, routine),
    window: win,
    rows: db.prepare('SELECT * FROM tasks WHERE routine_id = ? AND date = ?').all(routine.id, date),
    requiredLeft: requiredLeft(db, member.id, date, now),
    held: heldJob(db, member.id, date, now),
  });
  if (!job) return { code: 404, body: { error: 'No such job today.' } };
  if (job.status !== 'open') {
    const [code, error] = REFUSAL[job.status];
    return { code, body: { error } };
  }
  // The hold ends at the due time; taken after it, at the expiry. A job is never late.
  const until = new Date(now < win.due ? win.due : win.expires).toISOString();
  // An earlier hold of theirs that ran out never paid, so it makes way.
  db.prepare('DELETE FROM tasks WHERE routine_id = ? AND member_id = ? AND date = ? AND done_at IS NULL').run(routine.id, member.id, date);
  const id = randomUUID();
  db.prepare(`INSERT INTO tasks (id, household_id, member_id, routine_id, date, title, icon, show_at, due_at, expires_at,
    reward_kind, reward_amount, needs_approval, kind, claim, created_at, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'points', ?, ?, 'optional', ?, ?, ?)`)
    .run(id, member.household_id, member.id, routine.id, date, routine.title, routine.icon, new Date(now).toISOString(), until, until,
      routine.reward_amount, routine.needs_approval, routine.claim, app.nowIso(), member.id);
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  if (routine.claim === 'each') return complete(app, task, member);
  recordAudit(app, member.household_id, { member, action: 'job.taken', target: { type: 'task', id, name: routine.title } });
  app.events.publish('tasks.changed', { householdId: member.household_id, id });
  return { code: 201, body: { task: publicTask(task, now) } };
}

/** Puts a held `one` job back on the board. Its taker or a parent can. Returns { code, body }. */
export function giveBack(app, task, actor) {
  if (task.kind !== 'optional' || task.claim !== 'one') return { code: 409, body: { error: 'Only a taken job can go back on the board.' } };
  if (task.member_id !== actor.id && !isParent(actor)) return { code: 403, body: { error: 'Only whoever took it, or a parent, can give it back.' } };
  if (task.done_at) return { code: 409, body: { error: 'Already done. Undo it first.' } };
  app.db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id);
  recordAudit(app, task.household_id, { member: actor, action: 'job.given_back', target: { type: 'task', id: task.id, name: task.title } });
  app.events.publish('tasks.changed', { householdId: task.household_id, id: task.id });
  return { code: 204, body: null };
}
