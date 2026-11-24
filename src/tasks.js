import { randomUUID } from 'node:crypto';
import { dateIn, weekdayOf, zonedToUtc } from './time.js';

export const DAY_TYPES = ['school', 'work', 'weekend', 'holiday'];
/** How long the person who ticked a task can take it back. Parents can undo any time. */
export const UNDO_MS = 10_000;
/** How many days back a parent can still mark a missed task done: today and yesterday. */
export const LATE_MARK_DAYS = 1;

export function householdOf(db, householdId) {
  return db.prepare('SELECT id, timezone FROM households WHERE id = ?').get(householdId);
}

export function todayFor(app, householdId) {
  return dateIn(householdOf(app.db, householdId).timezone, app.now());
}

export const defaultDayTypes = (date) => ([1, 2, 3, 4, 5].includes(weekdayOf(date)) ? ['school', 'work'] : ['weekend']);

/** A member's override wins over the household's, which wins over the default week. */
export function dayTypesFor(db, householdId, date, memberId) {
  const rows = db.prepare('SELECT member_id, types FROM day_overrides WHERE household_id = ? AND date = ? AND (member_id IS NULL OR member_id = ?)')
    .all(householdId, date, memberId ?? '');
  const own = rows.find((r) => r.member_id === memberId && memberId);
  const shared = rows.find((r) => r.member_id === null);
  const chosen = own ?? shared;
  return chosen ? JSON.parse(chosen.types) : defaultDayTypes(date);
}

/** Who a routine is for: every kid when it's for any kid, else the members picked. */
export function routineMemberIds(db, routine) {
  if (routine.any_kid) return db.prepare("SELECT id FROM members WHERE household_id = ? AND role = 'kid' ORDER BY created_at").all(routine.household_id).map((m) => m.id);
  return db.prepare('SELECT member_id FROM routine_members WHERE routine_id = ?').all(routine.id).map((r) => r.member_id);
}

/** Whether a routine runs on `date` for one member: its one date, or its day types and weekdays. */
export function runsOn(db, routine, date, memberId) {
  if (routine.once_date) return routine.once_date === date;
  const weekdays = routine.weekdays ? JSON.parse(routine.weekdays) : null;
  if (weekdays && !weekdays.includes(weekdayOf(date))) return false;
  const types = dayTypesFor(db, routine.household_id, date, memberId);
  return JSON.parse(routine.day_types).some((t) => types.includes(t));
}

/** Each routine and member a day runs. Optional routines only when `kind` asks for them. */
export function plannedRoutines(db, householdId, date, kind = 'required') {
  const out = [];
  for (const r of db.prepare('SELECT * FROM routines WHERE household_id = ? AND kind = ? ORDER BY show_at').all(householdId, kind)) {
    for (const memberId of routineMemberIds(db, r)) {
      if (runsOn(db, r, date, memberId)) out.push({ routine: r, memberId });
    }
  }
  return out;
}

/** Creates the day's required tasks from routines. Optional ones wait for a kid to take them. */
export function materialize(app, householdId, date) {
  const { db } = app;
  const { timezone } = householdOf(db, householdId);
  const insert = db.prepare(`INSERT OR IGNORE INTO tasks
    (id, household_id, member_id, routine_id, date, title, icon, show_at, due_at, expires_at, reward_kind, reward_amount, needs_approval, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  let created = 0;
  for (const { routine: r, memberId } of plannedRoutines(db, householdId, date)) {
    const at = (time) => new Date(zonedToUtc(date, time, timezone)).toISOString();
    created += Number(insert.run(randomUUID(), householdId, memberId, r.id, date, r.title, r.icon,
      at(r.show_at), at(r.expires_at), at(r.expires_at), r.reward_kind, r.reward_amount, r.needs_approval, app.nowIso()).changes);
  }
  return created;
}

/**
 * Rebuilds a day after a routine or day type changes. Ticked tasks stay as they
 * were; untouched ones are recreated, or vanish if they no longer apply.
 */
export function rematerialize(app, householdId, date) {
  app.db.prepare("DELETE FROM tasks WHERE household_id = ? AND date = ? AND routine_id IS NOT NULL AND done_at IS NULL AND kind = 'required'").run(householdId, date);
  return materialize(app, householdId, date);
}

export function taskState(task, now) {
  if (task.done_at) return 'done';
  if (now < Date.parse(task.show_at)) return 'upcoming';
  if (now >= Date.parse(task.expires_at)) return 'missed';
  return 'open';
}

export function publicTask(task, now) {
  return {
    id: task.id,
    memberId: task.member_id,
    routineId: task.routine_id,
    date: task.date,
    title: task.title,
    icon: task.icon,
    showAt: task.show_at,
    expiresAt: task.expires_at,
    reward: { amount: task.reward_amount },
    needsApproval: Boolean(task.needs_approval),
    kind: task.kind ?? 'required',
    claim: task.claim ?? null,
    state: taskState(task, now),
    doneAt: task.done_at,
    afterGoneAt: Boolean(task.done_at && task.done_at >= task.expires_at),
    review: task.review,
  };
}
