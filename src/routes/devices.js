import { recordAudit } from '../audit.js';
import { notify } from '../notify.js';
import { checkPin, createDevice } from '../auth.js';
import { PIN_PATTERN } from '../pin.js';
import { isClaimable } from './session.js';

const MAX_PENDING = 10;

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

  // A device asks to be used by one member. An admin approves it, or the first admin claims it with a PIN.
  app.post('/api/v1/devices/request', { config: { access: 'public' }, schema: { body: requestBody } }, async (request, reply) => {
    const { memberId, pin } = request.body;
    const member = db.prepare('SELECT * FROM members WHERE id = ?').get(memberId);
    if (!member || (request.device && request.device.household_id !== member.household_id)) {
      return reply.code(404).send({ error: 'No such member.' });
    }
    const householdId = member.household_id;
    const target = { type: 'member', id: member.id, name: member.name };

    const existing = request.device && db.prepare('SELECT status FROM device_members WHERE device_id = ? AND member_id = ?').get(request.device.id, member.id);
    if (existing?.status === 'approved') return { status: 'approved' };

    const claiming = member.role === 'admin' && pin && isClaimable(db, householdId);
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

  // A device asks to be the family's shared screen. Only one family per server for now.
  app.post('/api/v1/devices/request-shared', { config: { access: 'public' }, schema: { body: sharedBody } }, async (request, reply) => {
    const household = request.device
      ? db.prepare('SELECT id FROM households WHERE id = ?').get(request.device.household_id)
      : db.prepare('SELECT id FROM households ORDER BY created_at LIMIT 1').get();
    if (!household) return reply.code(404).send({ error: 'Set up Family Flow first.' });
    if (request.device?.shared_status === 'approved') return { status: 'approved' };
    const pending = db.prepare(`SELECT (SELECT COUNT(*) FROM device_members dm JOIN devices d ON d.id = dm.device_id WHERE d.household_id = ? AND dm.status = 'pending')
      + (SELECT COUNT(*) FROM devices WHERE household_id = ? AND shared_status = 'pending' AND revoked_at IS NULL) AS n`).get(household.id, household.id).n;
    if (request.device?.shared_status !== 'pending' && pending >= MAX_PENDING) {
      return reply.code(429).send({ error: 'Too many requests are waiting. Ask an admin to clear them.' });
    }
    const device = request.device ?? createDevice(app, request, reply, household.id, request.body.deviceName.trim());
    db.prepare("UPDATE devices SET shared_status = 'pending', shared_requested_at = ? WHERE id = ?").run(app.nowIso(), device.id);
    recordAudit(app, household.id, { device, action: 'screen.requested', target: { type: 'device', id: device.id, name: device.name } });
    notify(app, { householdId: household.id, to: 'admins', kind: 'device', title: `“${device.name}” wants to be the family screen`, body: 'Approve or reject it in Family Flow.' });
    changed(household.id, device.id);
    return reply.code(202).send({ status: 'pending' });
  });

  app.post('/api/v1/devices/:deviceId/shared', { config: { access: 'devices.manage' }, schema: { body: decisionBody } }, async (request, reply) => {
    const device = db.prepare("SELECT * FROM devices WHERE id = ? AND household_id = ? AND revoked_at IS NULL AND shared_status IS NOT NULL")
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
    const devices = db.prepare('SELECT id, name, theme, created_at, last_seen_at, shared_status, shared_requested_at FROM devices WHERE household_id = ? AND revoked_at IS NULL ORDER BY created_at')
      .all(request.member.household_id);
    const links = db.prepare(`SELECT dm.device_id, dm.member_id, dm.status, dm.requested_at FROM device_members dm
      JOIN devices d ON d.id = dm.device_id WHERE d.household_id = ? AND d.revoked_at IS NULL`).all(request.member.household_id);
    return {
      devices: devices.map((d) => ({
        id: d.id,
        name: d.name,
        theme: d.theme,
        createdAt: d.created_at,
        lastSeenAt: d.last_seen_at,
        current: d.id === request.device.id,
        shared: d.shared_status,
        sharedRequestedAt: d.shared_requested_at,
        members: links.filter((l) => l.device_id === d.id).map((l) => ({ memberId: l.member_id, status: l.status, requestedAt: l.requested_at })),
      })),
    };
  });

  app.post('/api/v1/devices/:deviceId/members/:memberId', { config: { access: 'devices.manage' }, schema: { body: decisionBody } }, async (request, reply) => {
    const { deviceId, memberId } = request.params;
    const approve = request.body.decision === 'approve';
    const device = db.prepare("SELECT id, name, shared_status FROM devices WHERE id = ? AND household_id = ? AND revoked_at IS NULL")
      .get(deviceId, request.member.household_id);
    const member = db.prepare('SELECT id, name FROM members WHERE id = ? AND household_id = ?').get(memberId, request.member.household_id);
    const link = device && member && db.prepare('SELECT status FROM device_members WHERE device_id = ? AND member_id = ?').get(deviceId, memberId);
    // Approving someone who never asked gives them the device; turning off needs an existing link.
    if (!device || !member || (!link && !approve)) return reply.code(404).send({ error: 'No such request.' });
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
