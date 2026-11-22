import { dateIn } from './time.js';
import { materialize } from './tasks.js';

/**
 * One pass: makes sure each household has today's tasks, and tells open pages
 * when a task appeared, fell due or expired since the last pass.
 */
export function tick(app, since) {
  const now = app.now();
  const fromIso = new Date(since).toISOString();
  const toIso = new Date(now).toISOString();
  for (const h of app.db.prepare('SELECT id, timezone FROM households').all()) {
    const created = materialize(app, h.id, dateIn(h.timezone, now));
    const crossed = app.db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE household_id = ? AND (
      (show_at > ? AND show_at <= ?) OR (due_at > ? AND due_at <= ?) OR (expires_at > ? AND expires_at <= ?))`)
      .get(h.id, fromIso, toIso, fromIso, toIso, fromIso, toIso).n;
    if (created || crossed) app.events.publish('tasks.changed', { householdId: h.id });
  }
  return now;
}

export function startScheduler(app, everyMs = 30_000) {
  let last = tick(app, app.now());
  const timer = setInterval(() => {
    try {
      last = tick(app, last);
    } catch (err) {
      app.log.error(err, 'scheduler pass failed');
    }
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
