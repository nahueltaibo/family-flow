import { recordAudit } from '../audit.js';
import { claimMinutes, deviceTablet, giveMinutes, publicTablet, syncTablet, tabletForDevice, tabletOf, tabletState, takeReport } from '../tablets.js';
import { DATE_PATTERN, TIME_PATTERN } from '../time.js';

const time = { type: ['string', 'null'], pattern: TIME_PATTERN };
const settingsBody = {
  type: 'object',
  required: ['enabled', 'deviceId', 'limit', 'bedStart', 'bedEnd'],
  additionalProperties: false,
  properties: {
    enabled: { type: 'boolean' },
    deviceId: { type: ['string', 'null'], maxLength: 64 },
    limit: { type: 'integer', minimum: 5, maximum: 600 },
    bedStart: time,
    bedEnd: time,
  },
};
const lockBody = { type: 'object', required: ['locked'], additionalProperties: false, properties: { locked: { type: 'boolean' } } };
const minutesBody = { type: 'object', required: ['minutes'], additionalProperties: false, properties: { minutes: { type: 'integer', minimum: 1, maximum: 120 } } };
const reportBody = {
  type: 'object',
  required: ['usedSeconds', 'screenOn', 'counting', 'canLock'],
  additionalProperties: false,
  properties: {
    // Null before the tablet has its first answer.
    date: { type: ['string', 'null'], pattern: DATE_PATTERN },
    usedSeconds: { type: 'integer', minimum: 0, maximum: 86400 },
    screenOn: { type: 'boolean' },
    counting: { type: 'boolean' },
    canLock: { type: 'boolean' },
  },
};

export default async function tabletRoutes(app) {
  const { db } = app;
  const isParent = (m) => m.role === 'admin' || m.role === 'parent';
  const changed = (householdId, id) => app.events.publish('rewards.changed', { householdId, id });
  const kidOf = (request) => db.prepare("SELECT * FROM members WHERE id = ? AND household_id = ? AND role = 'kid'").get(request.params.id, request.member.household_id);
  const devicesOf = (memberId) => db.prepare(`SELECT d.id, d.name FROM devices d JOIN device_members dm ON dm.device_id = d.id
    WHERE dm.member_id = ? AND dm.status = 'approved' AND d.revoked_at IS NULL AND d.display = 0 ORDER BY d.created_at`).all(memberId);
  const audit = (request, kid, action, detail) => recordAudit(app, kid.household_id, {
    member: request.member, action, target: { type: 'member', id: kid.id, name: kid.name }, detail,
  });

  // A kid gets their own; a parent gets every kid's, with the devices each could be on.
  app.get('/api/v1/tablets', { config: { access: 'rewards.read' } }, async (request) => {
    const me = request.member;
    if (!isParent(me)) return { tablets: me.role === 'kid' ? [publicTablet(app, me.id)] : [] };
    return {
      tablets: db.prepare("SELECT id FROM members WHERE household_id = ? AND role = 'kid' ORDER BY created_at").all(me.household_id)
        .map(({ id }) => ({ ...publicTablet(app, id), devices: devicesOf(id) })),
    };
  });

  app.put('/api/v1/tablets/:id', { config: { access: 'rewards.manage' }, schema: { body: settingsBody } }, async (request, reply) => {
    const kid = kidOf(request);
    if (!kid) return reply.code(404).send({ error: 'No such kid.' });
    const { enabled, deviceId, limit, bedStart, bedEnd } = request.body;
    if (Boolean(bedStart) !== Boolean(bedEnd)) return reply.code(400).send({ error: 'Set both bedtime hours, or neither.' });
    if (bedStart && bedStart === bedEnd) return reply.code(400).send({ error: 'Bedtime has to end at another time than it starts.' });
    if (enabled && !deviceId) return reply.code(400).send({ error: 'Pick which tablet to lock.' });
    if (deviceId && !devicesOf(kid.id).some((d) => d.id === deviceId)) return reply.code(404).send({ error: `${kid.name} doesn’t use that device.` });
    // With the lock off, the tablet is free for a sibling who uses it too.
    const taken = enabled && db.prepare('SELECT m.name FROM tablets t JOIN members m ON m.id = t.member_id WHERE t.device_id = ? AND t.member_id <> ?').get(deviceId, kid.id);
    if (taken) return reply.code(409).send({ error: `That’s already ${taken.name}’s tablet.` });
    const before = tabletOf(db, kid.id);
    db.prepare(`INSERT INTO tablets (member_id, household_id, enabled, device_id, daily_limit, bed_start, bed_end) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (member_id) DO UPDATE SET enabled = excluded.enabled, device_id = excluded.device_id, daily_limit = excluded.daily_limit,
        bed_start = excluded.bed_start, bed_end = excluded.bed_end`)
      .run(kid.id, kid.household_id, enabled ? 1 : 0, enabled ? deviceId : null, limit, bedStart || null, bedEnd || null);
    // Another tablet, or a lock just turned on, hasn't said anything yet.
    if (!enabled || before?.device_id !== deviceId || !before?.enabled) {
      db.prepare('UPDATE tablets SET reported_at = NULL, screen_on = 0, counting = 0, can_lock = NULL, quiet_told = 0, parent_locked = 0 WHERE member_id = ?').run(kid.id);
    }
    syncTablet(app, kid.id, request.member.id);
    audit(request, kid, 'tablet.settings', { enabled, limit, bedStart: bedStart || null, bedEnd: bedEnd || null });
    changed(kid.household_id, kid.id);
    return { tablet: publicTablet(app, kid.id) };
  });

  const lockable = (request, reply) => {
    const kid = kidOf(request);
    if (!kid) return void reply.code(404).send({ error: 'No such kid.' });
    const tablet = tabletOf(db, kid.id);
    if (!tablet?.enabled) return void reply.code(409).send({ error: `${kid.name}’s tablet lock is off.` });
    return { kid, tablet };
  };

  app.post('/api/v1/tablets/:id/lock', { config: { access: 'rewards.manage' }, schema: { body: lockBody } }, async (request, reply) => {
    const found = lockable(request, reply);
    if (!found) return reply;
    const { kid } = found;
    const { locked } = request.body;
    db.prepare('UPDATE tablets SET parent_locked = ? WHERE member_id = ?').run(locked ? 1 : 0, kid.id);
    audit(request, kid, locked ? 'tablet.locked' : 'tablet.unlocked');
    changed(kid.household_id, kid.id);
    return { tablet: publicTablet(app, kid.id) };
  });

  // Minutes a parent gives. They cost no stars and can go past the daily limit.
  app.post('/api/v1/tablets/:id/minutes', { config: { access: 'rewards.manage' }, schema: { body: minutesBody } }, async (request, reply) => {
    const found = lockable(request, reply);
    if (!found) return reply;
    const { kid, tablet } = found;
    if (tabletState(app, tablet).lock === 'bedtime') return reply.code(409).send({ error: 'It’s bedtime there. Change the bedtime hours first.' });
    giveMinutes(app, tablet, request.body.minutes);
    audit(request, kid, 'tablet.minutes', { minutes: request.body.minutes });
    changed(kid.household_id, kid.id);
    return { tablet: publicTablet(app, kid.id) };
  });

  /** Turns the bar into minutes, for the kid's page and for the button on the tablet's lock screen. */
  function claim(reply, tablet, by) {
    const kid = db.prepare('SELECT * FROM members WHERE id = ?').get(tablet.member_id);
    const { lock } = tabletState(app, tablet);
    if (lock === 'bedtime') return void reply.code(409).send({ error: 'It’s bedtime. The tablet is back in the morning.' });
    if (lock === 'parent') return void reply.code(409).send({ error: 'A parent locked the tablet. Ask them to unlock it.' });
    const minutes = claimMinutes(app, tablet, kid.id);
    if (minutes === 0) return void reply.code(409).send({ error: 'No minutes to use yet. Do a task to earn some.' });
    recordAudit(app, kid.household_id, { ...by(kid), action: 'tablet.asked', target: { type: 'member', id: kid.id, name: kid.name }, detail: { minutes } });
    changed(kid.household_id, kid.id);
    return minutes;
  }

  app.post('/api/v1/tablets/claim', { config: { access: 'rewards.request' } }, async (request, reply) => {
    const tablet = tabletOf(db, request.member.id);
    if (!tablet?.enabled) return reply.code(409).send({ error: 'Your tablet lock is off.' });
    const minutes = claim(reply, tablet, (kid) => ({ member: kid }));
    return minutes ? { minutes, tablet: publicTablet(app, request.member.id) } : reply;
  });

  // --- The lock on the tablet ------------------------------------------------------
  // It speaks as the device, not as whoever is signed in, so signing out never lifts the lock.

  app.post('/api/v1/tablets/device', { config: { access: 'device' }, schema: { body: reportBody } }, async (request) => {
    const tablet = tabletForDevice(db, request.device.id);
    if (!tablet) return { on: false };
    return deviceTablet(app, takeReport(app, tablet, request.body));
  });

  app.post('/api/v1/tablets/device/claim', { config: { access: 'device' } }, async (request, reply) => {
    const tablet = tabletForDevice(db, request.device.id);
    if (!tablet) return reply.code(409).send({ error: 'This tablet’s lock is off.' });
    const minutes = claim(reply, tablet, () => ({ device: request.device }));
    return minutes ? deviceTablet(app, tabletOf(db, tablet.member_id)) : reply;
  });
}
