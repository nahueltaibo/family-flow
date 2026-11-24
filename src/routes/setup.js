import { randomUUID } from 'node:crypto';
import { recordAudit } from '../audit.js';
import { createDevice, startSession } from '../auth.js';
import { transaction } from '../db/index.js';
import { hashPin, PIN_PATTERN } from '../pin.js';
import { seedCatalog } from '../rewards.js';

const DEFAULT_ADMIN_COLOR = '#6ca8ff';

const setupBody = {
  type: 'object',
  required: ['household', 'admin'],
  additionalProperties: false,
  properties: {
    deviceName: { type: 'string', minLength: 1, maxLength: 40 },
    household: {
      type: 'object',
      required: ['name', 'timezone'],
      additionalProperties: false,
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 80 },
        timezone: { type: 'string', minLength: 1, maxLength: 64 },
      },
    },
    admin: {
      type: 'object',
      required: ['name', 'pin'],
      additionalProperties: false,
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 40 },
        pin: { type: 'string', pattern: PIN_PATTERN.source },
        color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' },
      },
    },
  },
};

function isTimeZone(tz) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function setupNeeded(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM households').get().n === 0;
}

/**
 * First-run setup: creates the first household and its admin, who owns the server, and signs the admin in
 * on this device. Hosting more households comes with invites.
 */
export default async function setupRoutes(app) {
  app.get('/api/v1/setup', { config: { access: 'public' } }, async () => ({ needed: setupNeeded(app.db) }));

  app.post('/api/v1/setup', { config: { access: 'public', rateLimit: 'setup' }, schema: { body: setupBody } }, async (request, reply) => {
    const { household, admin } = request.body;
    const name = household.name.trim();
    const adminName = admin.name.trim();
    if (!name || !adminName) return reply.code(400).send({ error: 'Names can’t be blank.' });
    if (!isTimeZone(household.timezone)) return reply.code(400).send({ error: 'Unknown time zone.' });

    const pinHash = await hashPin(admin.pin);
    const now = app.nowIso();
    const householdId = randomUUID();
    const adminId = randomUUID();

    // Checked inside the write transaction, so two setups racing can't both win.
    const created = transaction(app.db, () => {
      if (!setupNeeded(app.db)) return false;
      app.db.prepare('INSERT INTO households (id, name, timezone, created_at) VALUES (?, ?, ?, ?)')
        .run(householdId, name, household.timezone, now);
      app.db.prepare('INSERT INTO members (id, household_id, name, role, color, pin_hash, created_at, super_admin) VALUES (?, ?, ?, ?, ?, ?, ?, 1)')
        .run(adminId, householdId, adminName, 'admin', admin.color ?? DEFAULT_ADMIN_COLOR, pinHash, now);
      seedCatalog(app, householdId);
      return true;
    });
    if (!created) return reply.code(409).send({ error: 'Family Flow is already set up.' });

    const device = createDevice(app, request, reply, householdId, request.body.deviceName?.trim() || 'First device');
    app.db.prepare("INSERT INTO device_members (device_id, member_id, status, requested_at, decided_at, decided_by) VALUES (?, ?, 'approved', ?, ?, ?)")
      .run(device.id, adminId, now, now, adminId);
    startSession(app, request, reply, device.id, adminId);
    recordAudit(app, householdId, { device, action: 'household.created', target: { type: 'member', id: adminId, name: adminName } });
    return reply.code(201).send({
      household: { id: householdId, name, timezone: household.timezone },
      admin: { id: adminId, name: adminName, role: 'admin' },
    });
  });
}
