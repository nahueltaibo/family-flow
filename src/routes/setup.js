import { randomUUID } from 'node:crypto';
import { recordAudit } from '../audit.js';
import { createDevice, startSession } from '../auth.js';
import { transaction } from '../db/index.js';
import { hashPin, PIN_PATTERN } from '../pin.js';
import { seedCatalog } from '../rewards.js';

const DEFAULT_ADMIN_COLOR = '#6ca8ff';
// The setup wizard: 1 creates the family, then town, people, a routine, devices, and 6 says what's done.
const FIRST_WIZARD_STEP = 2;
const LAST_WIZARD_STEP = 6;
const wizardBody = {
  type: 'object',
  required: ['step'],
  additionalProperties: false,
  properties: { step: { type: ['integer', 'null'], minimum: FIRST_WIZARD_STEP, maximum: LAST_WIZARD_STEP } },
};
const timezoneBody = { type: 'object', required: ['timezone'], additionalProperties: false, properties: { timezone: { type: 'string', minLength: 1, maxLength: 64 } } };

export const setupBody = {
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

export function isTimeZone(tz) {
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
 * Creates a family from a setup form: the household, its admin and reward catalog, then approves
 * this device for the admin and signs them in. An `adminEmail` proven by a code counts as confirmed.
 * `guard(householdId)` runs inside the write transaction; when it returns false nothing is written and this returns { refused: true }.
 */
export async function createFamily(app, request, reply, body, { guard, superAdmin = false, adminEmail = null }) {
  const { household, admin } = body;
  const name = household.name.trim();
  const adminName = admin.name.trim();
  if (!name || !adminName) return { status: 400, error: 'Names can’t be blank.' };
  if (!isTimeZone(household.timezone)) return { status: 400, error: 'Unknown time zone.' };

  const pinHash = await hashPin(admin.pin);
  const now = app.nowIso();
  const householdId = randomUUID();
  const adminId = randomUUID();

  const created = transaction(app.db, () => {
    if (!guard(householdId)) return false;
    app.db.prepare('INSERT INTO households (id, name, timezone, created_at, setup_step) VALUES (?, ?, ?, ?, ?)')
      .run(householdId, name, household.timezone, now, FIRST_WIZARD_STEP);
    app.db.prepare('INSERT INTO members (id, household_id, name, role, color, pin_hash, created_at, super_admin, email, email_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(adminId, householdId, adminName, 'admin', admin.color ?? DEFAULT_ADMIN_COLOR, pinHash, now, superAdmin ? 1 : 0, adminEmail, adminEmail ? now : null);
    seedCatalog(app, householdId);
    return true;
  });
  if (!created) return { refused: true };

  const device = createDevice(app, request, reply, householdId, body.deviceName?.trim() || 'First device');
  app.db.prepare("INSERT INTO device_members (device_id, member_id, status, requested_at, decided_at, decided_by) VALUES (?, ?, 'approved', ?, ?, ?)")
    .run(device.id, adminId, now, now, adminId);
  startSession(app, request, reply, device.id, adminId);
  recordAudit(app, householdId, { device, action: 'household.created', target: { type: 'member', id: adminId, name: adminName } });
  return {
    status: 201,
    body: {
      household: { id: householdId, name, timezone: household.timezone },
      admin: { id: adminId, name: adminName, role: 'admin' },
    },
  };
}

/** First-run setup: creates the server owner's family. More families join with an invite. */
export default async function setupRoutes(app) {
  app.get('/api/v1/setup', { config: { access: 'public' } }, async () => ({ needed: setupNeeded(app.db) }));

  app.post('/api/v1/setup', { config: { access: 'public', rateLimit: 'setup' }, schema: { body: setupBody } }, async (request, reply) => {
    // Checked inside the write transaction, so two setups racing can't both win.
    const result = await createFamily(app, request, reply, request.body, { guard: () => setupNeeded(app.db), superAdmin: true });
    if (result.refused) return reply.code(409).send({ error: 'Family Flow is already set up.' });
    if (result.error) return reply.code(result.status).send({ error: result.error });
    return reply.code(result.status).send(result.body);
  });

  // The admin moves through the wizard, or leaves it with null. Once left, a stale tab can't reopen it.
  app.put('/api/v1/household/setup', { config: { access: 'household.manage' }, schema: { body: wizardBody } }, async (request, reply) => {
    const householdId = request.member.household_id;
    const { step } = request.body;
    const current = app.db.prepare('SELECT setup_step FROM households WHERE id = ?').get(householdId).setup_step;
    if (current === null) return reply.code(409).send({ error: 'Setup is already finished.' });
    app.db.prepare('UPDATE households SET setup_step = ? WHERE id = ?').run(step, householdId);
    if (step === null) recordAudit(app, householdId, { member: request.member, action: 'household.setup.done', target: null });
    return { step };
  });

  app.put('/api/v1/household/timezone', { config: { access: 'household.manage' }, schema: { body: timezoneBody } }, async (request, reply) => {
    const householdId = request.member.household_id;
    const { timezone } = request.body;
    if (!isTimeZone(timezone)) return reply.code(400).send({ error: 'Unknown time zone.' });
    app.db.prepare('UPDATE households SET timezone = ? WHERE id = ?').run(timezone, householdId);
    recordAudit(app, householdId, { member: request.member, action: 'household.timezone', target: null, detail: { timezone } });
    app.events.publish('device.changed', { householdId });
    return { timezone };
  });
}
