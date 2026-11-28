import { randomUUID } from 'node:crypto';
import { assertPublicHost } from '../calendar.js';
import { recordAudit } from '../audit.js';
import { sweepNotifications } from '../notify.js';
import { syncSummaries, trackSummaries } from '../summaries.js';

const subscriptionBody = {
  type: 'object', required: ['endpoint', 'keys'], additionalProperties: false,
  properties: {
    endpoint: { type: 'string', minLength: 10, maxLength: 1000 },
    keys: {
      type: 'object', required: ['p256dh', 'auth'], additionalProperties: false,
      properties: { p256dh: { type: 'string', maxLength: 200 }, auth: { type: 'string', maxLength: 100 } },
    },
    expirationTime: { type: ['number', 'null'] },
  },
};
const endpointQuery = { type: 'object', required: ['endpoint'], additionalProperties: false, properties: { endpoint: { type: 'string', maxLength: 1000 } } };
// An FCM registration token: letters, digits and a few separators, well under 4 kB.
const fcmToken = { type: 'string', minLength: 20, maxLength: 4096, pattern: '^[A-Za-z0-9_:\\-\\.]+$' };
const fcmBody = { type: 'object', required: ['token'], additionalProperties: false, properties: { token: fcmToken } };
const fcmQuery = { type: 'object', required: ['token'], additionalProperties: false, properties: { token: fcmToken } };
const prefsBody = { type: 'object', required: ['summaryEmail'], additionalProperties: false, properties: { summaryEmail: { type: 'boolean' } } };
const listQuery = { type: 'object', additionalProperties: false, properties: { archived: { type: 'boolean' } } };
const timeBody = { type: 'object', required: ['time'], additionalProperties: false, properties: { time: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' } } };

export default async function notificationRoutes(app) {
  const { db } = app;

  const publicNotice = (n) => ({ id: n.id, kind: n.kind, title: n.title, body: n.body, at: n.created_at, read: Boolean(n.read_at), archivedAt: n.archived_at });

  // New notices by default; ?archived=true gives the archive instead.
  app.get('/api/v1/notifications', { config: { access: 'session.own' }, schema: { querystring: listQuery } }, async (request) => {
    sweepNotifications(app);
    const id = request.member.id;
    const archived = request.query.archived === true;
    const rows = db.prepare(`SELECT * FROM notifications WHERE member_id = ? AND archived_at IS ${archived ? 'NOT NULL' : 'NULL'}
      ORDER BY created_at DESC, rowid DESC LIMIT 200`).all(id);
    return {
      unread: db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE member_id = ? AND read_at IS NULL AND archived_at IS NULL').get(id).n,
      archivedCount: db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE member_id = ? AND archived_at IS NOT NULL').get(id).n,
      notifications: rows.map(publicNotice),
      summaryEmail: Boolean(db.prepare('SELECT summary_email FROM members WHERE id = ?').get(request.member.id).summary_email),
      summaryTime: db.prepare('SELECT summary_time FROM households WHERE id = ?').get(request.member.household_id).summary_time,
    };
  });

  app.post('/api/v1/notifications/read', { config: { access: 'session.own' } }, async (request) => {
    db.prepare('UPDATE notifications SET read_at = ? WHERE member_id = ? AND read_at IS NULL').run(app.nowIso(), request.member.id);
    return { unread: 0 };
  });

  app.post('/api/v1/notifications/:id/archive', { config: { access: 'session.own' } }, async (request, reply) => {
    const now = app.nowIso();
    const { changes } = db.prepare('UPDATE notifications SET archived_at = ?, read_at = IFNULL(read_at, ?) WHERE id = ? AND member_id = ? AND archived_at IS NULL')
      .run(now, now, request.params.id, request.member.id);
    if (!changes) return reply.code(404).send({ error: 'No such notification.' });
    return { archivedAt: now };
  });

  app.put('/api/v1/notifications/preferences', { config: { access: 'session.own' }, schema: { body: prefsBody } }, async (request) => {
    db.prepare('UPDATE members SET summary_email = ? WHERE id = ?').run(request.body.summaryEmail ? 1 : 0, request.member.id);
    return { summaryEmail: request.body.summaryEmail };
  });

  // The public key a browser needs to subscribe; null when push is off on this server.
  app.get('/api/v1/push/key', { config: { access: 'session.own' } }, async () => ({ publicKey: app.vapidPublicKey ?? null, fcm: Boolean(app.fcm) }));

  app.post('/api/v1/push/subscriptions', { config: { access: 'session.own' }, schema: { body: subscriptionBody } }, async (request, reply) => {
    if (!app.push) return reply.code(503).send({ error: 'Phone notifications aren’t set up on this server.' });
    let url;
    try {
      url = new URL(request.body.endpoint);
      if (url.protocol !== 'https:') throw new Error('not https');
      // The endpoint is where the server will send requests, so it must be a public push service.
      await assertPublicHost(url, app.net.lookup);
    } catch {
      return reply.code(400).send({ error: 'That isn’t a push service address.' });
    }
    db.prepare(`INSERT INTO push_subscriptions (id, member_id, device_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (endpoint) DO UPDATE SET member_id = excluded.member_id, device_id = excluded.device_id, p256dh = excluded.p256dh, auth = excluded.auth`)
      .run(randomUUID(), request.member.id, request.device?.id ?? null, url.href, request.body.keys.p256dh, request.body.keys.auth, app.nowIso());
    return reply.code(201).send({ ok: true });
  });

  app.delete('/api/v1/push/subscriptions', { config: { access: 'session.own' }, schema: { querystring: endpointQuery } }, async (request, reply) => {
    db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND member_id = ?').run(request.query.endpoint, request.member.id);
    return reply.code(204).send();
  });

  // The Android app's token. Signing in as someone else on the same phone moves the token to them.
  app.post('/api/v1/push/fcm', { config: { access: 'session.own' }, schema: { body: fcmBody } }, async (request, reply) => {
    if (!app.fcm) return reply.code(503).send({ error: 'App notifications aren’t set up on this server.' });
    db.prepare(`INSERT INTO fcm_tokens (id, member_id, device_id, token, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (token) DO UPDATE SET member_id = excluded.member_id, device_id = excluded.device_id`)
      .run(randomUUID(), request.member.id, request.device?.id ?? null, request.body.token, app.nowIso());
    // The phone shows what's pending right away, not only after the next change.
    trackSummaries(app, syncSummaries(app, request.member.household_id, { fresh: { memberId: request.member.id, token: request.body.token } }));
    return reply.code(201).send({ ok: true });
  });

  app.delete('/api/v1/push/fcm', { config: { access: 'session.own' }, schema: { querystring: fcmQuery } }, async (request, reply) => {
    db.prepare('DELETE FROM fcm_tokens WHERE token = ? AND member_id = ?').run(request.query.token, request.member.id);
    return reply.code(204).send();
  });

  app.put('/api/v1/household/summary', { config: { access: 'household.manage' }, schema: { body: timeBody } }, async (request) => {
    db.prepare('UPDATE households SET summary_time = ? WHERE id = ?').run(request.body.time, request.member.household_id);
    recordAudit(app, request.member.household_id, { member: request.member, action: 'household.summary', target: null, detail: { time: request.body.time } });
    return { time: request.body.time };
  });
}
