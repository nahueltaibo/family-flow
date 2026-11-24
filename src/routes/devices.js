import { randomInt, randomUUID } from 'node:crypto';
import { recordAudit } from '../audit.js';
import { notify } from '../notify.js';
import { checkPin, createDevice, deviceKind, insertDevice, isDisplay, issueDeviceToken } from '../auth.js';
import { transaction } from '../db/index.js';
import { PIN_PATTERN } from '../pin.js';
import { canClaim, joinView } from './session.js';

const MAX_PENDING = 10;
// Devices waiting with a code, across the server, so nobody can fill the table.
const MAX_JOINS = 20;
export const JOIN_TTL_MS = 15 * 60_000;
const displayOnly = 'That’s a wall display. Nobody signs in there.';

const joinBody = {
  type: 'object',
  additionalProperties: false,
  properties: { deviceName: { type: 'string', minLength: 1, maxLength: 40 } },
};
const pairBody = {
  type: 'object',
  required: ['code'],
  additionalProperties: false,
  properties: {
    code: { type: 'string', pattern: '^\\d{6}$' },
    memberIds: { type: 'array', maxItems: 20, uniqueItems: true, items: { type: 'string', maxLength: 64 } },
    shared: { type: 'boolean' },
    display: { type: 'boolean' },
  },
};

const requestBody = {
  type: 'object',
  required: ['memberId'],
  additionalProperties: false,
  properties: {
    memberId: { type: 'string', maxLength: 64 },
    deviceName: { type: 'string', minLength: 1, maxLength: 40 },
    pin: { type: 'string', pattern: PIN_PATTERN.source },
  },
};
const sharedBody = {
  type: 'object',
  required: ['deviceName'],
  additionalProperties: false,
  properties: { deviceName: { type: 'string', minLength: 1, maxLength: 40 } },
};
const deviceBody = {
  type: 'object',
  minProperties: 1,
  additionalProperties: false,
  properties: { name: { type: 'string', minLength: 1, maxLength: 40 }, theme: { enum: ['system', 'light', 'dark'] } },
};
const decisionBody = {
  type: 'object',
  required: ['decision'],
  additionalProperties: false,
  properties: { decision: { enum: ['approve', 'reject'] } },
};

export default async function deviceRoutes(app) {
  const { db } = app;
  const changed = (householdId, id) => app.events.publish('device.changed', { householdId, id });

  // A new device asks to join and gets a code to show. It has no household and sees no names until an admin types the code in.
  app.post('/api/v1/devices/join', { config: { access: 'public', rateLimit: 'join' }, schema: { body: joinBody } }, async (request, reply) => {
    if (request.device) return reply.code(409).send({ error: 'This device is already set up.' });
    if (!db.prepare('SELECT 1 FROM households LIMIT 1').get()) return reply.code(404).send({ error: 'Set up Family Flow first.' });
    if (request.join) return reply.code(202).send({ join: joinView(request.join) });
    const now = app.now();
    const name = request.body?.deviceName?.trim() || 'New device';
    const join = transaction(db, () => {
      db.prepare('DELETE FROM device_joins WHERE expires_at <= ?').run(new Date(now).toISOString());
      if (db.prepare('SELECT COUNT(*) AS n FROM device_joins').get().n >= MAX_JOINS) return null;
      // Unique among live codes, so the code an admin types picks out one device.
      let code;
      do code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      while (db.prepare('SELECT 1 FROM device_joins WHERE code = ?').get(code));
      const row = { id: randomUUID(), name, code, created_at: new Date(now).toISOString(), expires_at: new Date(now + JOIN_TTL_MS).toISOString() };
      db.prepare('INSERT INTO device_joins (id, token_hash, name, code, created_at, expires_at, kind) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(row.id, issueDeviceToken(request, reply), row.name, row.code, row.created_at, row.expires_at, deviceKind(request.headers['user-agent']));
      return row;
    });
    if (!join) return reply.code(429).send({ error: 'Too many devices are waiting. Try again in a few minutes.' });
    return reply.code(202).send({ join: joinView(join) });
  });

  // An admin types in the code a new device shows, and says who it's for: people, the family screen, or a wall display.
  app.post('/api/v1/devices/pair', { config: { access: 'devices.manage', rateLimit: 'pair' }, schema: { body: pairBody } }, async (request, reply) => {
    const householdId = request.member.household_id;
    const { code, memberIds = [], shared = false, display = false } = request.body;
    if ([shared, display, memberIds.length > 0].filter(Boolean).length !== 1) {
      return reply.code(400).send({ error: 'Pick who uses it, or make it the family screen or a wall display.' });
    }
    const members = memberIds.map((id) => db.prepare('SELECT id, name FROM members WHERE id = ? AND household_id = ?').get(id, householdId));
    if (members.some((m) => !m)) return reply.code(404).send({ error: 'No such member.' });
    const join = db.prepare('SELECT * FROM device_joins WHERE code = ? AND expires_at > ?').get(code, app.nowIso());
    if (!join) return reply.code(404).send({ error: 'No device is showing that code. Check it, or ask for a new one.' });

    const now = app.nowIso();
    const device = transaction(db, () => {
      db.prepare('DELETE FROM device_joins WHERE id = ?').run(join.id);
      const added = insertDevice(app, householdId, join.name, join.token_hash, join.kind);
      if (shared) db.prepare("UPDATE devices SET shared_status = 'approved', shared_requested_at = ? WHERE id = ?").run(now, added.id);
      if (display) db.prepare('UPDATE devices SET display = 1 WHERE id = ?').run(added.id);
      for (const m of members) {
        db.prepare("INSERT INTO device_members (device_id, member_id, status, requested_at, decided_at, decided_by) VALUES (?, ?, 'approved', ?, ?, ?)")
          .run(added.id, m.id, now, now, request.member.id);
      }
      return added;
    });
    recordAudit(app, householdId, {
      member: request.member, action: 'device.paired', target: { type: 'device', id: device.id, name: device.name },
      detail: { for: shared ? 'the family screen' : display ? 'a wall display' : members.map((m) => m.name).join(', ') },
    });
    changed(householdId, device.id);
    return reply.code(201).send({ device: { id: device.id, name: device.name } });
  });

  // An approved device asks for one more member. With no device, only the first admin's claim from home works.
  app.post('/api/v1/devices/request', { config: { access: 'public', rateLimit: 'join' }, schema: { body: requestBody } }, async (request, reply) => {
    const { memberId, pin } = request.body;
    const member = db.prepare('SELECT * FROM members WHERE id = ?').get(memberId);
    const claiming = Boolean(!request.device && member?.role === 'admin' && pin && canClaim(db, request, member.household_id));
    if (!request.device && !claiming) return reply.code(401).send({ error: 'This device isn’t known yet. Ask to join with a code.' });
    if (isDisplay(request.device)) return reply.code(409).send({ error: displayOnly });
    if (!member || (request.device && request.device.household_id !== member.household_id)) {
      return reply.code(404).send({ error: 'No such member.' });
    }
    const householdId = member.household_id;
    const target = { type: 'member', id: member.id, name: member.name };

    const existing = request.device && db.prepare('SELECT status FROM device_members WHERE device_id = ? AND member_id = ?').get(request.device.id, member.id);
    if (existing?.status === 'approved') return { status: 'approved' };

    if (claiming) {
      const result = await checkPin(app, member, pin);
      if (!result.ok) return reply.code(result.status).send(result.body);
    } else if (!existing || existing.status !== 'pending') {
      const pending = db.prepare(`SELECT COUNT(*) AS n FROM device_members dm JOIN devices d ON d.id = dm.device_id
        WHERE d.household_id = ? AND dm.status = 'pending'`).get(householdId).n;
      if (pending >= MAX_PENDING) return reply.code(429).send({ error: 'Too many requests are waiting. Ask an admin to clear them.' });
    }

    const device = request.device ?? createDevice(app, request, reply, householdId, request.body.deviceName?.trim() || 'New device');
    const status = claiming ? 'approved' : 'pending';
    const now = app.nowIso();
    db.prepare(`INSERT INTO device_members (device_id, member_id, status, requested_at, decided_at, decided_by) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (device_id, member_id) DO UPDATE SET status = excluded.status, requested_at = excluded.requested_at,
        decided_at = excluded.decided_at, decided_by = excluded.decided_by`)
      .run(device.id, member.id, status, now, claiming ? now : null, claiming ? member.id : null);
    recordAudit(app, householdId, { device, action: claiming ? 'device.claimed' : 'device.requested', target });
    if (!claiming) notify(app, { householdId, to: 'admins', kind: 'device', title: `“${device.name}” asks for access for ${member.name}`, body: 'Approve or reject it in Family Flow.' });
    changed(householdId, device.id);
    return reply.code(claiming ? 200 : 202).send({ status });
  });

  // An approved device asks to become the family's shared screen. A new one joins with a code instead.
  app.post('/api/v1/devices/request-shared', { config: { access: 'device', rateLimit: 'join' }, schema: { body: sharedBody } }, async (request, reply) => {
    const household = { id: request.device.household_id };
    if (isDisplay(request.device)) return reply.code(409).send({ error: displayOnly });
    if (request.device.shared_status === 'approved') return { status: 'approved' };
    const pending = db.prepare(`SELECT (SELECT COUNT(*) FROM device_members dm JOIN devices d ON d.id = dm.device_id WHERE d.household_id = ? AND dm.status = 'pending')
      + (SELECT COUNT(*) FROM devices WHERE household_id = ? AND shared_status = 'pending' AND revoked_at IS NULL) AS n`).get(household.id, household.id).n;
    if (request.device.shared_status !== 'pending' && pending >= MAX_PENDING) {
      return reply.code(429).send({ error: 'Too many requests are waiting. Ask an admin to clear them.' });
    }
    const { device } = request;
    db.prepare("UPDATE devices SET shared_status = 'pending', shared_requested_at = ? WHERE id = ?").run(app.nowIso(), device.id);
    recordAudit(app, household.id, { device, action: 'screen.requested', target: { type: 'device', id: device.id, name: device.name } });
    notify(app, { householdId: household.id, to: 'admins', kind: 'device', title: `“${device.name}” wants to be the family screen`, body: 'Approve or reject it in Family Flow.' });
    changed(household.id, device.id);
    return reply.code(202).send({ status: 'pending' });
  });

  app.post('/api/v1/devices/:deviceId/shared', { config: { access: 'devices.manage' }, schema: { body: decisionBody } }, async (request, reply) => {
    const device = db.prepare("SELECT * FROM devices WHERE id = ? AND household_id = ? AND revoked_at IS NULL AND shared_status IS NOT NULL AND display = 0")
      .get(request.params.deviceId, request.member.household_id);
    if (!device) return reply.code(404).send({ error: 'No such request.' });
    const approve = request.body.decision === 'approve';
    db.prepare('UPDATE devices SET shared_status = ? WHERE id = ?').run(approve ? 'approved' : 'rejected', device.id);
    // Anyone signed in on it goes, so a rejected screen holds no one's session.
    if (!approve) db.prepare('DELETE FROM sessions WHERE device_id = ?').run(device.id);
    recordAudit(app, device.household_id, {
      member: request.member, action: approve ? 'screen.approved' : 'screen.rejected', target: { type: 'device', id: device.id, name: device.name },
    });
    changed(device.household_id, device.id);
    return { status: approve ? 'approved' : 'rejected' };
  });

  app.get('/api/v1/devices', { config: { access: 'devices.manage' } }, async (request) => {
    const devices = db.prepare('SELECT id, name, theme, kind, created_at, last_seen_at, shared_status, shared_requested_at, display FROM devices WHERE household_id = ? AND revoked_at IS NULL ORDER BY created_at')
      .all(request.member.household_id);
    const links = db.prepare(`SELECT dm.device_id, dm.member_id, dm.status, dm.requested_at FROM device_members dm
      JOIN devices d ON d.id = dm.device_id WHERE d.household_id = ? AND d.revoked_at IS NULL`).all(request.member.household_id);
    return {
      devices: devices.map((d) => ({
        id: d.id,
        name: d.name,
        theme: d.theme,
        kind: d.kind,
        createdAt: d.created_at,
        lastSeenAt: d.last_seen_at,
        current: d.id === request.device.id,
        shared: d.shared_status,
        sharedRequestedAt: d.shared_requested_at,
        display: Boolean(d.display),
        members: links.filter((l) => l.device_id === d.id).map((l) => ({ memberId: l.member_id, status: l.status, requestedAt: l.requested_at })),
      })),
    };
  });

  app.post('/api/v1/devices/:deviceId/members/:memberId', { config: { access: 'devices.manage' }, schema: { body: decisionBody } }, async (request, reply) => {
    const { deviceId, memberId } = request.params;
    const approve = request.body.decision === 'approve';
    const device = db.prepare("SELECT id, name, shared_status, display FROM devices WHERE id = ? AND household_id = ? AND revoked_at IS NULL")
      .get(deviceId, request.member.household_id);
    const member = db.prepare('SELECT id, name FROM members WHERE id = ? AND household_id = ?').get(memberId, request.member.household_id);
    const link = device && member && db.prepare('SELECT status FROM device_members WHERE device_id = ? AND member_id = ?').get(deviceId, memberId);
    // Approving someone who never asked gives them the device; turning off needs an existing link.
    if (!device || !member || (!link && !approve)) return reply.code(404).send({ error: 'No such request.' });
    if (approve && device.display) return reply.code(409).send({ error: displayOnly });
    if (!link && device.shared_status === 'approved') return reply.code(409).send({ error: 'That’s the family screen. Anyone signs in there with their PIN.' });
    if (!approve && deviceId === request.device.id && memberId === request.member.id) {
      return reply.code(409).send({ error: 'You’re using this device right now.' });
    }
    const now = app.nowIso();
    db.prepare(`INSERT INTO device_members (device_id, member_id, status, requested_at, decided_at, decided_by) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (device_id, member_id) DO UPDATE SET status = excluded.status, decided_at = excluded.decided_at, decided_by = excluded.decided_by`)
      .run(deviceId, memberId, approve ? 'approved' : 'rejected', now, now, request.member.id);
    const row = { device_name: device.name, member_name: member.name };
    if (!approve) db.prepare('DELETE FROM sessions WHERE device_id = ? AND member_id = ?').run(deviceId, memberId);
    recordAudit(app, request.member.household_id, {
      member: request.member,
      action: approve ? 'device.approved' : 'device.rejected',
      target: { type: 'device', id: deviceId, name: row.device_name },
      detail: { for: row.member_name },
    });
    changed(request.member.household_id, deviceId);
    return { status: approve ? 'approved' : 'rejected' };
  });

  // Renames a device, or sets its theme; only an admin changes either.
  app.patch('/api/v1/devices/:deviceId', { config: { access: 'devices.manage' }, schema: { body: deviceBody } }, async (request, reply) => {
    const device = db.prepare('SELECT id, name, theme FROM devices WHERE id = ? AND household_id = ? AND revoked_at IS NULL').get(request.params.deviceId, request.member.household_id);
    if (!device) return reply.code(404).send({ error: 'No such device.' });
    const name = request.body.name?.trim() ?? device.name;
    if (!name) return reply.code(400).send({ error: 'Give the device a name.' });
    const theme = request.body.theme ?? device.theme;
    db.prepare('UPDATE devices SET name = ?, theme = ? WHERE id = ?').run(name, theme, device.id);
    const target = { type: 'device', id: device.id, name };
    if (name !== device.name) recordAudit(app, request.member.household_id, { member: request.member, action: 'device.renamed', target, detail: { from: device.name } });
    if (theme !== device.theme) recordAudit(app, request.member.household_id, { member: request.member, action: 'device.theme', target, detail: { theme } });
    changed(request.member.household_id, device.id);
    return { id: device.id, name, theme };
  });

  app.delete('/api/v1/devices/:deviceId', { config: { access: 'devices.manage' } }, async (request, reply) => {
    const device = db.prepare('SELECT id, name FROM devices WHERE id = ? AND household_id = ? AND revoked_at IS NULL').get(request.params.deviceId, request.member.household_id);
    if (!device) return reply.code(404).send({ error: 'No such device.' });
    if (device.id === request.device.id) return reply.code(409).send({ error: 'You’re using this device right now.' });
    db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').run(app.nowIso(), device.id);
    db.prepare('DELETE FROM sessions WHERE device_id = ?').run(device.id);
    recordAudit(app, request.member.household_id, { member: request.member, action: 'device.revoked', target: { type: 'device', id: device.id, name: device.name } });
    changed(request.member.household_id, device.id);
    return reply.code(204).send();
  });
}
