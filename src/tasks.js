import { randomUUID } from 'node:crypto';
import { dateIn, weekdayOf, zonedToUtc } from './time.js';

export const DAY_TYPES = ['school', 'work', 'weekend', 'holiday'];
export const REWARD_KINDS = ['points', 'minutes', 'cents'];
/** How long the person who ticked a task can take it back. Parents can undo any time. */
export const UNDO_MS = 10_000;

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

/** Each routine and member a day runs, by day types and weekdays. */
export function plannedRoutines(db, householdId, date) {
  const weekday = weekdayOf(date);
  const out = [];
  for (const r of db.prepare('SELECT * FROM routines WHERE household_id = ? ORDER BY show_at').all(householdId)) {
    const weekdays = r.weekdays ? JSON.parse(r.weekdays) : null;
    if (weekdays && !weekdays.includes(weekday)) continue;
    const wanted = JSON.parse(r.day_types);
    for (const { member_id: memberId } of db.prepare('SELECT member_id FROM routine_members WHERE routine_id = ?').all(r.id)) {
      const types = dayTypesFor(db, householdId, date, memberId);
      if (wanted.some((t) => types.includes(t))) out.push({ routine: r, memberId });
    }
  }
  return out;
}

/** Creates the day's tasks from routines. Safe to run any number of times. */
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
      at(r.show_at), at(r.due_at), at(r.expires_at), r.reward_kind, r.reward_amount, r.needs_approval, app.nowIso()).changes);
  }
  return created;
}

/**
 * Rebuilds a day after a routine or day type changes. Ticked tasks stay as they
 * were; untouched ones are recreated, or vanish if they no longer apply.
 */
export function rematerialize(app, householdId, date) {
  app.db.prepare('DELETE FROM tasks WHERE household_id = ? AND date = ? AND routine_id IS NOT NULL AND done_at IS NULL').run(householdId, date);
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
    dueAt: task.due_at,
    expiresAt: task.expires_at,
    reward: { kind: task.reward_kind, amount: task.reward_amount },
    needsApproval: Boolean(task.needs_approval),
    state: taskState(task, now),
    doneAt: task.done_at,
    late: task.done_at ? Boolean(task.done_late) : null,
    review: task.review,
  };
}
