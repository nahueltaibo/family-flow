import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as webpush from 'web-push';

const MAX_KEPT = 200;
export const ARCHIVE_AFTER_MS = 24 * 3600_000;
export const DELETE_AFTER_MS = 30 * 24 * 3600_000;

/**
 * Moves notices older than a day to the archive and deletes archived ones a
 * month after that. Safe to run any number of times.
 */
export function sweepNotifications(app) {
  const now = app.now();
  const archiveBefore = new Date(now - ARCHIVE_AFTER_MS).toISOString();
  const deleteBefore = new Date(now - ARCHIVE_AFTER_MS - DELETE_AFTER_MS).toISOString();
  const touched = app.db.prepare('SELECT DISTINCT household_id FROM notifications WHERE archived_at IS NULL AND created_at <= ?').all(archiveBefore);
  app.db.prepare('UPDATE notifications SET archived_at = ? WHERE archived_at IS NULL AND created_at <= ?').run(app.nowIso(), archiveBefore);
  app.db.prepare('DELETE FROM notifications WHERE created_at <= ?').run(deleteBefore);
  for (const { household_id: householdId } of touched) app.events.publish('notifications.changed', { householdId });
  return touched.length;
}

/**
 * The server's VAPID keys for Web Push, from FF_VAPID_PUBLIC_KEY and
 * FF_VAPID_PRIVATE_KEY, or made once in the data folder.
 */
export function loadVapidKeys(env, dataDir) {
  if (env.FF_VAPID_PUBLIC_KEY && env.FF_VAPID_PRIVATE_KEY) return { publicKey: env.FF_VAPID_PUBLIC_KEY, privateKey: env.FF_VAPID_PRIVATE_KEY };
  const file = path.join(dataDir, 'vapid.json');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(webpush.generateVAPIDKeys()), { mode: 0o600 });
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Sends one Web Push message. Resolves to 'ok', or 'gone' when the browser dropped the subscription. */
export function webPushSender(keys, subject) {
  return async (sub, payload) => {
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), {
        vapidDetails: { subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
        TTL: 12 * 3600,
      });
      return 'ok';
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) return 'gone';
      throw err;
    }
  };
}

/** Who gets a household-wide notice: 'parents' means admins and parents. */
export function membersOf(db, householdId, who) {
  if (Array.isArray(who)) return who;
  const roles = who === 'parents' ? ['admin', 'parent'] : who === 'admins' ? ['admin'] : [who];
  return db.prepare(`SELECT id FROM members WHERE household_id = ? AND role IN (${roles.map(() => '?').join(',')})`)
    .all(householdId, ...roles).map((m) => m.id);
}

/**
 * Tells people something: a line in their bell, a live update, and a push to
 * each phone they turned it on for. Pushing is best effort and never blocks.
 */
export function notify(app, { householdId, to, kind, title, body = null, except = null }) {
  const ids = membersOf(app.db, householdId, to).filter((id) => id !== except);
  const now = app.nowIso();
  for (const memberId of ids) {
    app.db.prepare('INSERT INTO notifications (id, household_id, member_id, kind, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(randomUUID(), householdId, memberId, kind, title, body, now);
    // Old ones go, so the bell never grows without end.
    app.db.prepare(`DELETE FROM notifications WHERE member_id = ? AND id NOT IN
      (SELECT id FROM notifications WHERE member_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ${MAX_KEPT})`).run(memberId, memberId);
  }
  if (!ids.length) return [];
  app.events.publish('notifications.changed', { householdId });
  if (app.push) {
    const subs = app.db.prepare(`SELECT * FROM push_subscriptions WHERE member_id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    const pending = subs.map(async (sub) => {
      try {
        const result = await app.push(sub, { title, body, kind });
        if (result === 'gone') app.db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(sub.id);
        else app.db.prepare('UPDATE push_subscriptions SET last_ok_at = ? WHERE id = ?').run(app.nowIso(), sub.id);
      } catch (err) {
        app.log.warn({ err: err.message }, 'push failed');
      }
    });
    app.pendingPushes = Promise.all(pending);
  }
  return ids;
}
