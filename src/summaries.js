import { addDays } from './calendar.js';
import { todayFor } from './tasks.js';

// The Android app keeps one notification per group up to date instead of one per event:
// parents see what needs them, kids see what's left to do. Each disappears when it's empty.
// Browsers keep one push per notice: a web push must show something, so it can't clear one.

const WATCHED = new Set(['tasks.changed', 'rewards.changed', 'device.changed', 'member.changed']);
const PARENTS = new Set(['admin', 'parent']);

/** What needs a parent, oldest first: the same items as Needs you on Today. */
function needsFor(db, householdId, member, yesterday) {
  const items = [
    ...db.prepare(`SELECT t.id, t.title, t.done_at AS at, m.name FROM tasks t JOIN members m ON m.id = t.member_id
      WHERE t.household_id = ? AND t.review = 'pending' AND t.date >= ?`).all(householdId, yesterday)
      .map((t) => ({ id: `task:${t.id}`, at: t.at, line: `${t.name} did “${t.title}”` })),
    ...db.prepare(`SELECT r.id, r.title, r.requested_at AS at, m.name FROM redemptions r JOIN members m ON m.id = r.member_id
      WHERE r.household_id = ? AND r.status = 'pending'`).all(householdId)
      .map((r) => ({ id: `reward:${r.id}`, at: r.at, line: `${r.name} asks for “${r.title}”` })),
  ];
  if (member.role === 'admin') {
    items.push(
      ...db.prepare(`SELECT d.id, d.name AS device, dm.member_id, dm.requested_at AS at, m.name FROM device_members dm
        JOIN devices d ON d.id = dm.device_id JOIN members m ON m.id = dm.member_id
        WHERE d.household_id = ? AND d.revoked_at IS NULL AND dm.status = 'pending'`).all(householdId)
        .map((d) => ({ id: `device:${d.id}:${d.member_id}`, at: d.at, line: `“${d.device}” asks for access for ${d.name}` })),
      ...db.prepare(`SELECT id, name, shared_requested_at AS at FROM devices
        WHERE household_id = ? AND revoked_at IS NULL AND shared_status = 'pending'`).all(householdId)
        .map((d) => ({ id: `screen:${d.id}`, at: d.at, line: `“${d.name}” wants to be the family screen` })),
    );
  }
  return items.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

/** A kid's tasks that are open right now and not done, in the order they close. */
function tasksFor(db, member, nowIso) {
  return db.prepare(`SELECT id, title FROM tasks WHERE member_id = ? AND kind = 'required' AND done_at IS NULL
    AND show_at <= ? AND expires_at > ? ORDER BY expires_at, title`).all(member.id, nowIso, nowIso)
    .map((t) => ({ id: `task:${t.id}`, line: t.title }));
}

function message(channel, items, alert) {
  if (!items.length) return { type: 'clear', channel };
  const n = items.length;
  const [title, body] = channel === 'needs'
    ? [n === 1 ? 'Family needs you' : `Family needs you · ${n}`, items.map((i) => i.line).join('\n')]
    : [n === 1 ? '1 task to do' : `${n} tasks to do`, items.map((i) => i.line).join(', ')];
  return { type: 'summary', channel, title, body, count: n, alert: alert ? 1 : 0, open: 'today' };
}

function sendTo(app, rows, data) {
  return rows.map(async (row) => {
    try {
      const result = await app.fcm(row.token, data, { collapseKey: `summary-${data.channel}` });
      if (result === 'gone') app.db.prepare('DELETE FROM fcm_tokens WHERE id = ?').run(row.id);
    } catch (err) {
      app.log.warn({ err: err.message }, 'summary push failed');
    }
  });
}

/**
 * Brings each person's phone summaries in line with what's pending now. Sends
 * only what changed; buzzes only when something new arrived. With `fresh`, a
 * phone that just turned notifications on gets this member's current state.
 */
export function syncSummaries(app, householdId, { fresh = null } = {}) {
  if (!app.fcm) return Promise.resolve();
  const { db } = app;
  const nowIso = app.nowIso();
  const yesterday = addDays(todayFor(app, householdId), -1);
  const sends = [];
  for (const member of db.prepare('SELECT id, role FROM members WHERE household_id = ?').all(householdId)) {
    const channel = PARENTS.has(member.role) ? 'needs' : member.role === 'kid' ? 'tasks' : null;
    if (!channel) continue;
    const items = channel === 'needs' ? needsFor(db, householdId, member, yesterday) : tasksFor(db, member, nowIso);
    const ids = items.map((i) => i.id);
    const before = db.prepare('SELECT items FROM phone_summaries WHERE member_id = ? AND channel = ?').get(member.id, channel);
    const had = before ? JSON.parse(before.items) : [];
    const changed = ids.length !== had.length || ids.some((id, i) => id !== had[i]);
    if (changed) {
      db.prepare(`INSERT INTO phone_summaries (member_id, channel, items, sent_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (member_id, channel) DO UPDATE SET items = excluded.items, sent_at = excluded.sent_at`)
        .run(member.id, channel, JSON.stringify(ids), nowIso);
    }
    const tokens = changed ? db.prepare('SELECT id, token FROM fcm_tokens WHERE member_id = ?').all(member.id)
      : fresh && fresh.memberId === member.id ? db.prepare('SELECT id, token FROM fcm_tokens WHERE token = ?').all(fresh.token)
        : [];
    if (!tokens.length) continue;
    const added = ids.some((id) => !had.includes(id));
    sends.push(...sendTo(app, tokens, message(channel, items, changed && added)));
  }
  return Promise.all(sends);
}

/** Adds a sync to what `app.pendingSummaries` waits for, so tests can wait for all of them. */
export function trackSummaries(app, pending) {
  app.pendingSummaries = Promise.all([app.pendingSummaries, pending]).then(() => {});
  return pending;
}

/** Re-checks a family's summaries after each change that can move them, once per burst of changes. */
export function watchSummaries(app) {
  const queued = new Set();
  app.events.subscribe((notice) => {
    if (!WATCHED.has(notice.type) || !notice.householdId || queued.has(notice.householdId)) return;
    queued.add(notice.householdId);
    trackSummaries(app, new Promise((resolve) => setImmediate(resolve)).then(() => {
      queued.delete(notice.householdId);
      return syncSummaries(app, notice.householdId);
    }).catch((err) => app.log.warn({ err: err.message }, 'summary sync failed')));
  });
}
