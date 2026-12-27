import { randomUUID } from 'node:crypto';
import { recordAudit } from './audit.js';
import { syncTablet } from './tablets.js';
import { dateIn, zonedToUtc } from './time.js';

/** Rewards a new family starts with, so stars buy screen time and money from day one. */
export const STARTER_CATALOG = [['Screen time, 15 min', '📱', 15], ['$1 to spend', '💵', 100]];

export function seedCatalog(app, householdId) {
  for (const [title, icon, cost] of STARTER_CATALOG) {
    app.db.prepare('INSERT INTO catalog (id, household_id, title, icon, cost, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(randomUUID(), householdId, title, icon, cost, app.nowIso());
  }
}
const STREAK_LOOKBACK_DAYS = 400;
export const BONUS_LOOKBACK_DAYS = 7;

const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function insert(app, row) {
  app.db.prepare(`INSERT INTO ledger (household_id, member_id, kind, amount, reason, task_id, bonus_date, redemption_id, note, created_at, created_by)
    VALUES (?, ?, 'points', ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    row.householdId, row.memberId, row.amount, row.reason,
    row.taskId ?? null, row.bonusDate ?? null, row.redemptionId ?? null, row.note ?? null, app.nowIso(), row.by ?? null,
  );
}

export function balance(db, memberId) {
  return db.prepare('SELECT IFNULL(SUM(amount), 0) AS n FROM ledger WHERE member_id = ?').get(memberId).n;
}

/** Points not yet promised to a request waiting for a parent. */
export function availablePoints(db, memberId) {
  const held = db.prepare("SELECT IFNULL(SUM(cost), 0) AS n FROM redemptions WHERE member_id = ? AND status = 'pending'").get(memberId).n;
  return balance(db, memberId) - held;
}

/** A task pays once done and, if it needs one, approved. Only tasks from before due times went away can be done late. */
function earns(task) {
  if (!task.done_at || task.done_late) return false;
  return task.needs_approval ? task.review === 'approved' : true;
}

/**
 * Brings the ledger in line with a task's current state by adding the difference.
 * Ticks, undos, approvals and send-backs all end here, so they can't double-pay.
 */
export function settleTask(app, task, by) {
  const want = earns(task) ? task.reward_amount : 0;
  const have = app.db.prepare("SELECT IFNULL(SUM(amount), 0) AS n FROM ledger WHERE task_id = ? AND reason = 'task'").get(task.id).n;
  if (want === have) return false;
  insert(app, {
    householdId: task.household_id, memberId: task.member_id, amount: want - have,
    reason: 'task', taskId: task.id, note: task.title, by,
  });
  return true;
}

/**
 * The all-done bonus for one member and a day that has ended: every required task of
 * the day earned its reward. Optional jobs never count, so an untaken one can't block it.
 * Today and later are left alone, since routines can still add tasks before midnight.
 */
export function settleBonus(app, householdId, memberId, date, by) {
  const { db } = app;
  const household = db.prepare('SELECT bonus_points, timezone FROM households WHERE id = ?').get(householdId);
  const member = db.prepare('SELECT id, name FROM members WHERE id = ? AND household_id = ?').get(memberId, householdId);
  if (!household || !member || date >= dateIn(household.timezone, app.now())) return false;
  const tasks = db.prepare("SELECT * FROM tasks WHERE member_id = ? AND date = ? AND kind = 'required'").all(memberId, date);
  const have = db.prepare("SELECT IFNULL(SUM(amount), 0) AS n FROM ledger WHERE member_id = ? AND bonus_date = ? AND reason = 'bonus'").get(memberId, date).n;
  // A day's bonus keeps the value it was earned at, even if the setting changes later.
  const want = tasks.length > 0 && tasks.every(earns) ? (have > 0 ? have : household.bonus_points) : 0;
  if (want === have) return false;
  insert(app, { householdId, memberId, amount: want - have, reason: 'bonus', bonusDate: date, note: 'All done', by });
  if (have === 0 || want === 0) {
    recordAudit(app, householdId, {
      action: want > 0 ? 'bonus.earned' : 'bonus.taken_back',
      target: { type: 'member', id: member.id, name: member.name },
      detail: { date, amount: want > 0 ? want : have },
    });
  }
  return true;
}

/** Settles every member's bonus for a day, after tasks were added, removed or rebuilt. */
export function settleDay(app, householdId, date, by) {
  let changed = false;
  for (const { id } of app.db.prepare('SELECT id FROM members WHERE household_id = ?').all(householdId)) {
    changed = settleBonus(app, householdId, id, date, by) || changed;
  }
  if (changed) app.events.publish('rewards.changed', { householdId });
  return changed;
}

/** Settles one task and its day, and tells open pages when money or points moved. */
export function settleAfterTaskChange(app, task, by) {
  const fresh = app.db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
  const paid = fresh ? settleTask(app, fresh, by) : false;
  const bonus = settleBonus(app, task.household_id, task.member_id, task.date, by);
  // Once a kid asked for their tablet minutes today, new stars add to them and a taken-back tick takes its own.
  if (paid) syncTablet(app, task.member_id, by);
  if (paid || bonus) app.events.publish('rewards.changed', { householdId: task.household_id, id: task.member_id });
}

/**
 * Settles every day that ended since the last pass, at most a week back, so a missed
 * midnight is paid after a restart. A day changed later is settled by that change.
 */
export function settleEndedDays(app, householdId) {
  const { db } = app;
  const household = db.prepare('SELECT timezone, bonus_settled_through FROM households WHERE id = ?').get(householdId);
  const yesterday = addDays(dateIn(household.timezone, app.now()), -1);
  const floor = addDays(yesterday, 1 - BONUS_LOOKBACK_DAYS);
  // With no cursor yet, only yesterday: older days were settled under the old rule, maybe at another value.
  const cursor = household.bonus_settled_through ?? addDays(yesterday, -1);
  const from = cursor >= floor ? addDays(cursor, 1) : floor;
  if (from > yesterday) return false;
  let changed = false;
  for (let d = from; d <= yesterday; d = addDays(d, 1)) changed = settleDay(app, householdId, d) || changed;
  db.prepare('UPDATE households SET bonus_settled_through = ? WHERE id = ?').run(yesterday, householdId);
  return changed;
}

/**
 * Today's required tasks for a member, how many earn so far, the bonus they'd bring at
 * midnight, and what's already paid for today (only before bonuses waited for midnight).
 */
export function todayBonus(db, member, today) {
  const tasks = db.prepare("SELECT * FROM tasks WHERE member_id = ? AND date = ? AND kind = 'required'").all(member.id, today);
  const { bonus_points: bonusPoints } = db.prepare('SELECT bonus_points FROM households WHERE id = ?').get(member.household_id);
  const paid = db.prepare("SELECT IFNULL(SUM(amount), 0) AS n FROM ledger WHERE member_id = ? AND bonus_date = ? AND reason = 'bonus'").get(member.id, today).n;
  return { required: tasks.length, earned: tasks.filter(earns).length, bonusPoints, paid };
}

/**
 * Paid all-done days in a row, counting back from yesterday: today can't be paid yet.
 * A past day with tasks and no bonus breaks the run; days with no tasks are skipped.
 */
export function streak(db, memberId, today) {
  const bonusDays = new Set(db.prepare("SELECT bonus_date FROM ledger WHERE member_id = ? AND reason = 'bonus' GROUP BY bonus_date HAVING SUM(amount) > 0")
    .all(memberId).map((r) => r.bonus_date));
  const taskDays = new Set(db.prepare("SELECT DISTINCT date FROM tasks WHERE member_id = ? AND date < ? AND kind = 'required'").all(memberId, today).map((r) => r.date));
  let n = 0;
  for (let i = 0, d = addDays(today, -1); i < STREAK_LOOKBACK_DAYS; i++, d = addDays(d, -1)) {
    if (bonusDays.has(d)) n++;
    else if (taskDays.has(d)) break;
  }
  return n;
}

/** How a member's stars moved since Monday began in the family's timezone: earned, spent, taken and corrected. */
export function weekChange(app, memberId, householdId, today) {
  const { timezone } = app.db.prepare('SELECT timezone FROM households WHERE id = ?').get(householdId);
  const from = new Date(zonedToUtc(weekStart(today), '00:00', timezone)).toISOString();
  return app.db.prepare('SELECT IFNULL(SUM(amount), 0) AS n FROM ledger WHERE member_id = ? AND created_at >= ?').get(memberId, from).n;
}

export function memberRewards(app, member, today) {
  return {
    memberId: member.id,
    points: balance(app.db, member.id),
    availablePoints: availablePoints(app.db, member.id),
    streak: streak(app.db, member.id, today),
  };
}

/** Monday of the week that holds `date`. */
export const weekStart = (date) => addDays(date, -((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7));

export function weekSummary(app, householdId, start) {
  const { db } = app;
  const { timezone } = db.prepare('SELECT timezone FROM households WHERE id = ?').get(householdId);
  const end = addDays(start, 6);
  const fromIso = new Date(zonedToUtc(start, '00:00', timezone)).toISOString();
  const toIso = new Date(zonedToUtc(addDays(end, 1), '00:00', timezone)).toISOString();
  const today = dateIn(timezone, app.now());
  const now = app.now();
  const members = db.prepare('SELECT * FROM members WHERE household_id = ? ORDER BY created_at').all(householdId);
  return {
    start,
    end,
    members: members.map((m) => {
      const all = db.prepare('SELECT * FROM tasks WHERE member_id = ? AND date BETWEEN ? AND ?').all(m.id, start, end);
      // Jobs add to what was earned, but a job not done is never missed.
      const tasks = all.filter((t) => t.kind === 'required');
      const jobs = all.filter((t) => t.kind === 'optional' && earns(t)).length;
      let earned = 0;
      for (const r of db.prepare(`SELECT l.amount FROM ledger l LEFT JOIN tasks t ON t.id = l.task_id
        WHERE l.member_id = ? AND ((l.reason = 'task' AND t.date BETWEEN ? AND ?) OR (l.reason = 'bonus' AND l.bonus_date BETWEEN ? AND ?))`)
        .all(m.id, start, end, start, end)) earned += r.amount;
      let spent = 0;
      for (const r of db.prepare("SELECT amount FROM ledger WHERE member_id = ? AND reason IN ('redeem', 'payout', 'tablet') AND created_at >= ? AND created_at < ?")
        .all(m.id, fromIso, toIso)) spent -= r.amount;
      const taken = -db.prepare("SELECT IFNULL(SUM(amount), 0) AS n FROM ledger WHERE member_id = ? AND reason = 'penalty' AND created_at >= ? AND created_at < ?")
        .get(m.id, fromIso, toIso).n;
      const bonusDays = db.prepare("SELECT COUNT(*) AS n FROM (SELECT bonus_date FROM ledger WHERE member_id = ? AND reason = 'bonus' AND bonus_date BETWEEN ? AND ? GROUP BY bonus_date HAVING SUM(amount) > 0)")
        .get(m.id, start, end).n;
      return {
        memberId: m.id,
        tasks: tasks.length,
        done: tasks.filter(earns).length,
        waiting: all.filter((t) => t.review === 'pending').length,
        jobs,
        missed: tasks.filter((t) => !t.done_at && Date.parse(t.expires_at) <= now).length,
        allDoneDays: bonusDays,
        earned,
        spent,
        taken,
        streak: streak(db, m.id, today),
      };
    }).filter((s) => s.tasks > 0 || members.find((m) => m.id === s.memberId).role === 'kid'),
  };
}
