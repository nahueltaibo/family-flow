import { dateIn } from './time.js';
import { notify, sweepNotifications, tellAboutNewTasks } from './notify.js';
import { settleEndedDays } from './rewards.js';
import { sendSummaries } from './summary.js';
import { syncSummaries, trackSummaries } from './summaries.js';
import { watchTablets } from './tablets.js';
import { materialize } from './tasks.js';

/**
 * One pass: makes sure each household has today's tasks, pays the all-done bonus
 * of days that ended, and tells open pages when a task appeared or expired.
 */
export function tick(app, since) {
  const now = app.now();
  const fromIso = new Date(since).toISOString();
  const toIso = new Date(now).toISOString();
  for (const h of app.db.prepare('SELECT id, timezone FROM households').all()) {
    const created = materialize(app, h.id, dateIn(h.timezone, now));
    settleEndedDays(app, h.id);
    watchTablets(app, h.id);
    const crossed = app.db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE household_id = ? AND (
      (show_at > ? AND show_at <= ?) OR (expires_at > ? AND expires_at <= ?))`)
      .get(h.id, fromIso, toIso, fromIso, toIso).n;
    if (created || crossed) app.events.publish('tasks.changed', { householdId: h.id });
    // A task that existed before it showed; one added after its show time was told about when it was added.
    const shown = app.db.prepare(`SELECT member_id, title, reward_amount FROM tasks WHERE household_id = ? AND kind = 'required' AND done_at IS NULL
      AND show_at > ? AND show_at <= ? AND expires_at > ? AND created_at < show_at ORDER BY show_at, title`).all(h.id, fromIso, toIso, toIso);
    tellAboutNewTasks(app, h.id, shown);
    const missed = app.db.prepare(`SELECT t.title, m.id AS member_id, m.name FROM tasks t JOIN members m ON m.id = t.member_id
      WHERE t.household_id = ? AND t.kind = 'required' AND t.done_at IS NULL AND t.expires_at > ? AND t.expires_at <= ? ORDER BY m.name, t.expires_at`).all(h.id, fromIso, toIso);
    for (const name of new Set(missed.map((t) => t.name))) {
      const theirs = missed.filter((t) => t.name === name);
      notify(app, {
        householdId: h.id, to: 'parents', except: theirs[0].member_id, kind: 'missed',
        title: theirs.length === 1 ? `${name} missed “${theirs[0].title}”` : `${name} missed ${theirs.length} tasks`,
        body: theirs.length === 1 ? null : theirs.map((t) => t.title).join(', '),
      });
    }
    sendSummaries(app, h.id);
    // Tasks open and close with the clock, so a kid's summary can change with no one doing anything.
    trackSummaries(app, syncSummaries(app, h.id));
  }
  sweepNotifications(app);
  return now;
}

export function startScheduler(app, everyMs = 30_000) {
  let last = app.now();
  const pass = (since) => {
    try {
      last = tick(app, since);
    } catch (err) {
      app.log.error(err, 'scheduler pass failed');
    }
  };
  pass(last);
  const timer = setInterval(() => pass(last), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
