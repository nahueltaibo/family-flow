import { createSign, randomUUID } from 'node:crypto';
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

/** How long a push waits for a browser that's off before it's dropped: news older than this is stale. */
export const PUSH_TTL_S = 3 * 3600;

/**
 * Sends one Web Push message. Resolves to 'ok', or 'gone' when the browser
 * dropped the subscription. A topic keeps only the newest of its kind waiting
 * for a browser that's off, so it doesn't wake up to a queue.
 */
export function webPushSender(keys, subject) {
  return async (sub, payload, options = {}) => {
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), {
        vapidDetails: { subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
        TTL: PUSH_TTL_S,
        ...(options.topic ? { topic: options.topic } : {}),
      });
      return 'ok';
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) return 'gone';
      throw err;
    }
  };
}

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

/**
 * The Firebase service account the Android app's push goes through, from
 * FF_FCM_SERVICE_ACCOUNT (the key file's JSON). Null when it isn't set.
 */
export function loadFcmAccount(env) {
  if (!env.FF_FCM_SERVICE_ACCOUNT) return null;
  let account;
  try {
    account = JSON.parse(env.FF_FCM_SERVICE_ACCOUNT);
  } catch {
    throw new Error('FF_FCM_SERVICE_ACCOUNT must be the service account key file\'s JSON.');
  }
  if (!account.project_id || !account.client_email || !account.private_key) {
    throw new Error('FF_FCM_SERVICE_ACCOUNT needs project_id, client_email and private_key.');
  }
  return account;
}

const base64url = (value) => Buffer.from(value).toString('base64url');

/**
 * Sends one message to the Android app through Firebase Cloud Messaging.
 * Resolves to 'ok', or 'gone' when Firebase no longer knows the token.
 * Signs in with the service account itself, so there's no Firebase SDK, and
 * keeps the access token until shortly before it runs out.
 */
export function fcmSender(account, { fetch = globalThis.fetch, now = Date.now } = {}) {
  let access = null;
  const accessToken = async () => {
    if (access && now() < access.until) return access.token;
    const iat = Math.floor(now() / 1000);
    const claims = { iss: account.client_email, scope: FCM_SCOPE, aud: GOOGLE_TOKEN_URL, iat, exp: iat + 3600 };
    const unsigned = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(JSON.stringify(claims))}`;
    const signature = createSign('RSA-SHA256').update(unsigned).sign(account.private_key, 'base64url');
    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Google sign-in failed: ${res.status}`);
    const body = await res.json();
    access = { token: body.access_token, until: now() + (Number(body.expires_in ?? 3600) - 60) * 1000 };
    return access.token;
  };
  const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`;
  const send = async (token, payload, options, retried = false) => {
    // Data only, so the app always builds the notification itself, with its channel and where a tap goes.
    const data = Object.fromEntries(Object.entries(payload).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
    // A collapse key keeps only the newest of its kind waiting for a phone that's offline.
    const android = { priority: 'HIGH', ttl: '43200s', ...(options.collapseKey ? { collapse_key: options.collapseKey } : {}) };
    const res = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message: { token, data, android } }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return 'ok';
    if (res.status === 401 && !retried) {
      access = null;
      return send(token, payload, options, true);
    }
    const error = await res.json().catch(() => ({}));
    const code = error.error?.details?.find((d) => d.errorCode)?.errorCode;
    if (res.status === 404 || code === 'UNREGISTERED') return 'gone';
    throw new Error(`FCM ${res.status}${code ? ` ${code}` : ''}`);
  };
  return (token, payload, options = {}) => send(token, payload, options);
}

/** Notices the app's summaries stand for (see summaries.js), so the app gets no push of its own for them. */
export const SUMMARIZED = new Set(['approval', 'request', 'device', 'task']);

// Which group a notice lands in on Android, so people can mute one without the rest.
const NEEDS_YOU = new Set(['approval', 'request', 'device']);
const TASKS = new Set(['task', 'review']);
export const channelFor = (kind) => (NEEDS_YOU.has(kind) ? 'needs' : TASKS.has(kind) ? 'tasks' : 'other');
// Where a tap opens the app: Today holds Needs you and the kid's tasks.
const sectionFor = (kind) => (NEEDS_YOU.has(kind) || kind === 'task' ? 'today' : 'notifications');

/**
 * Tells each person about the tasks that just showed up for them: one notice
 * per person, however many arrived at once, so a morning routine buzzes once.
 * Rows need member_id, title and reward_amount.
 */
export function tellAboutNewTasks(app, householdId, rows) {
  for (const memberId of new Set(rows.map((t) => t.member_id))) {
    const theirs = rows.filter((t) => t.member_id === memberId);
    const [one] = theirs;
    notify(app, {
      householdId, to: [memberId], kind: 'task',
      title: theirs.length === 1 ? `New task: “${one.title}”` : `${theirs.length} new tasks`,
      body: theirs.length === 1 ? (one.reward_amount > 0 ? `★ ${one.reward_amount}` : null) : theirs.map((t) => t.title).join(', '),
    });
  }
}

/** The Web Push topic for a kind: up to 32 URL-safe characters, as the spec asks. */
export const pushTopic = (kind) => `ff-${String(kind).replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 32);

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
  const pending = [];
  if (app.push) {
    const subs = app.db.prepare(`SELECT * FROM push_subscriptions WHERE member_id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    pending.push(...subs.map(async (sub) => {
      try {
        const result = await app.push(sub, { title, body, kind, at: app.now() }, { topic: pushTopic(kind) });
        if (result === 'gone') app.db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(sub.id);
        else app.db.prepare('UPDATE push_subscriptions SET last_ok_at = ? WHERE id = ?').run(app.nowIso(), sub.id);
      } catch (err) {
        app.log.warn({ err: err.message }, 'push failed');
      }
    }));
  }
  if (app.fcm) {
    const tokens = SUMMARIZED.has(kind) ? [] : app.db.prepare(`SELECT * FROM fcm_tokens WHERE member_id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    const message = { title, body, kind, channel: channelFor(kind), open: sectionFor(kind) };
    pending.push(...tokens.map(async (row) => {
      try {
        const result = await app.fcm(row.token, message);
        if (result === 'gone') app.db.prepare('DELETE FROM fcm_tokens WHERE id = ?').run(row.id);
        else app.db.prepare('UPDATE fcm_tokens SET last_ok_at = ? WHERE id = ?').run(app.nowIso(), row.id);
      } catch (err) {
        app.log.warn({ err: err.message }, 'app push failed');
      }
    }));
  }
  if (pending.length) app.pendingPushes = Promise.all(pending);
  return ids;
}
