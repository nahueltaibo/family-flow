import { dateIn, zonedToUtc } from './time.js';

export const KINDS = ['points', 'minutes', 'cents'];

export function formatAmount(kind, n) {
  if (kind === 'cents') return `${n < 0 ? '−' : ''}$${(Math.abs(n) / 100).toFixed(2)}`;
  if (kind === 'minutes') return `${n} min`;
  return `${n} points`;
}
const STREAK_LOOKBACK_DAYS = 400;

const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function insert(app, row) {
  app.db.prepare(`INSERT INTO ledger (household_id, member_id, kind, amount, reason, task_id, bonus_date, redemption_id, note, created_at, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    row.householdId, row.memberId, row.kind, row.amount, row.reason,
    row.taskId ?? null, row.bonusDate ?? null, row.redemptionId ?? null, row.note ?? null, app.nowIso(), row.by ?? null,
  );
}

export function balances(db, memberId) {
  const rows = db.prepare('SELECT kind, SUM(amount) AS total FROM ledger WHERE member_id = ? GROUP BY kind').all(memberId);
  const out = { points: 0, minutes: 0, cents: 0 };
  for (const r of rows) out[r.kind] = r.total;
  return out;
}

/** Points not yet promised to a request waiting for a parent. */
export function availablePoints(db, memberId) {
  const held = db.prepare("SELECT IFNULL(SUM(cost), 0) AS n FROM redemptions WHERE member_id = ? AND status = 'pending'").get(memberId).n;
  return balances(db, memberId).points - held;
}

/** A task pays only when it was done before due and, if it needs one, approved. */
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
    householdId: task.household_id, memberId: task.member_id, kind: task.reward_kind, amount: want - have,
    reason: 'task', taskId: task.id, note: task.title, by,
  });
  return true;
}

/** The all-done bonus for one member and day: every task of the day earned its reward. */
export function settleBonus(app, householdId, memberId, date, by) {
  const tasks = app.db.prepare('SELECT * FROM tasks WHERE member_id = ? AND date = ?').all(memberId, date);
  const { bonus_points: bonus } = app.db.prepare('SELECT bonus_points FROM households WHERE id = ?').get(householdId);
  const have = app.db.prepare("SELECT IFNULL(SUM(amount), 0) AS n FROM ledger WHERE member_id = ? AND bonus_date = ? AND reason = 'bonus'").get(memberId, date).n;
  // A day's bonus keeps the value it was earned at, even if the setting changes later.
  const want = tasks.length > 0 && tasks.every(earns) ? (have > 0 ? have : bonus) : 0;
  if (want === have) return false;
  insert(app, { householdId, memberId, kind: 'points', amount: want - have, reason: 'bonus', bonusDate: date, note: 'All done on time', by });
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
  if (paid || bonus) app.events.publish('rewards.changed', { householdId: task.household_id, id: task.member_id });
}

/**
 * All-done days in a row, counting back from today. Today only counts once it's
 * earned, and days with no tasks neither count nor break the run.
 */
export function streak(db, memberId, today) {
  const bonusDays = new Set(db.prepare("SELECT bonus_date FROM ledger WHERE member_id = ? AND reason = 'bonus' GROUP BY bonus_date HAVING SUM(amount) > 0")
    .all(memberId).map((r) => r.bonus_date));
  const taskDays = new Set(db.prepare('SELECT DISTINCT date FROM tasks WHERE member_id = ? AND date <= ?').all(memberId, today).map((r) => r.date));
  let n = 0;
  for (let i = 0, d = today; i < STREAK_LOOKBACK_DAYS; i++, d = addDays(d, -1)) {
    if (bonusDays.has(d)) n++;
    else if (d !== today && taskDays.has(d)) break;
  }
  return n;
}

export function memberRewards(app, member, today) {
  return {
    memberId: member.id,
    balances: balances(app.db, member.id),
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
      const tasks = db.prepare('SELECT * FROM tasks WHERE member_id = ? AND date BETWEEN ? AND ?').all(m.id, start, end);
      const earned = { points: 0, minutes: 0, cents: 0 };
      for (const r of db.prepare(`SELECT l.kind, l.amount FROM ledger l LEFT JOIN tasks t ON t.id = l.task_id
        WHERE l.member_id = ? AND ((l.reason = 'task' AND t.date BETWEEN ? AND ?) OR (l.reason = 'bonus' AND l.bonus_date BETWEEN ? AND ?))`)
        .all(m.id, start, end, start, end)) earned[r.kind] += r.amount;
      const spent = { points: 0, minutes: 0, cents: 0 };
      for (const r of db.prepare("SELECT kind, amount FROM ledger WHERE member_id = ? AND reason IN ('redeem', 'payout') AND created_at >= ? AND created_at < ?")
        .all(m.id, fromIso, toIso)) spent[r.kind] -= r.amount;
      const bonusDays = db.prepare("SELECT COUNT(*) AS n FROM (SELECT bonus_date FROM ledger WHERE member_id = ? AND reason = 'bonus' AND bonus_date BETWEEN ? AND ? GROUP BY bonus_date HAVING SUM(amount) > 0)")
        .get(m.id, start, end).n;
      return {
        memberId: m.id,
        tasks: tasks.length,
        onTime: tasks.filter(earns).length,
        waiting: tasks.filter((t) => t.review === 'pending').length,
        late: tasks.filter((t) => t.done_at && t.done_late).length,
        missed: tasks.filter((t) => !t.done_at && Date.parse(t.expires_at) <= now).length,
        allDoneDays: bonusDays,
        earned,
        spent,
        streak: streak(db, m.id, today),
      };
    }).filter((s) => s.tasks > 0 || members.find((m) => m.id === s.memberId).role === 'kid'),
  };
}
