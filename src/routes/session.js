import { recordAudit } from '../audit.js';
import { checkPin, endSession, isSharedScreen, publicMember, SCREEN_IDLE_S, startSession } from '../auth.js';
import { PIN_PATTERN } from '../pin.js';

const signInBody = {
  type: 'object',
  required: ['memberId', 'pin'],
  additionalProperties: false,
  properties: {
    memberId: { type: 'string', maxLength: 64 },
    pin: { type: 'string', pattern: PIN_PATTERN.source },
  },
};

/** True while no admin can sign in anywhere, so an admin may claim a device with their PIN alone. */
export function isClaimable(db, householdId) {
  return db.prepare(`
    SELECT COUNT(*) AS n FROM device_members dm
    JOIN members m ON m.id = dm.member_id
    JOIN devices d ON d.id = dm.device_id
    WHERE m.household_id = ? AND m.role = 'admin' AND dm.status = 'approved' AND d.revoked_at IS NULL`).get(householdId).n === 0;
}

const nightOf = (db, householdId) => {
  const h = db.prepare('SELECT night_start, night_end, timezone FROM households WHERE id = ?').get(householdId);
  return { nightStart: h.night_start, nightEnd: h.night_end, timezone: h.timezone };
};

export default async function sessionRoutes(app) {
  const { db } = app;

  // Everything the page needs to pick its first screen.
  app.get('/api/v1/session', { config: { access: 'public' } }, async (request) => {
    const households = db.prepare('SELECT id, name, timezone FROM households LIMIT 2').all();
    if (households.length === 0) return { setupNeeded: true };

    const { device, member } = request;
    // An unknown device may list members only while the server hosts a single family.
    const household = device
      ? db.prepare('SELECT id, name, timezone FROM households WHERE id = ?').get(device.household_id)
      : households.length === 1 ? households[0] : null;
    if (!household) return { setupNeeded: false, household: null, device: null, member: null, members: [], claimable: false };

    const links = new Map(
      device ? db.prepare('SELECT member_id, status FROM device_members WHERE device_id = ?').all(device.id).map((l) => [l.member_id, l.status]) : [],
    );
    const members = db.prepare('SELECT * FROM members WHERE household_id = ? ORDER BY created_at').all(household.id)
      .map((m) => ({ ...publicMember(m), access: links.get(m.id) ?? 'none' }));

    return {
      setupNeeded: false,
      household,
      device: device ? { id: device.id, name: device.name, shared: isSharedScreen(device), sharedStatus: device.shared_status, theme: device.theme } : null,
      member: member && !member.screen ? publicMember(member) : null,
      screen: isSharedScreen(device) ? { idleSeconds: SCREEN_IDLE_S, ...nightOf(db, household.id) } : null,
      ...(member?.role === 'admin' ? (({ nightStart, nightEnd }) => ({ nightStart, nightEnd }))(nightOf(db, household.id)) : {}),
      members,
      claimable: isClaimable(db, household.id),
    };
  });

  app.post('/api/v1/session', { config: { access: 'device' }, schema: { body: signInBody } }, async (request, reply) => {
    const { memberId, pin } = request.body;
    const { device } = request;
    const member = db.prepare('SELECT * FROM members WHERE id = ? AND household_id = ?').get(memberId, device.household_id);
    const link = member && db.prepare('SELECT status FROM device_members WHERE device_id = ? AND member_id = ?').get(device.id, member.id);
    const shared = isSharedScreen(device);
    // The PIN is checked only on approved devices, so a stranger's device can't guess or lock anyone out.
    if (!member || (!shared && link?.status !== 'approved')) return reply.code(403).send({ error: 'This device isn’t approved for you yet.' });

    const result = await checkPin(app, member, pin);
    if (!result.ok) {
      if (result.locked) recordAudit(app, device.household_id, { device, action: 'member.locked', target: { type: 'member', id: member.id, name: member.name } });
      return reply.code(result.status).send(result.body);
    }
    startSession(app, request, reply, device.id, member.id, { idleSeconds: shared ? SCREEN_IDLE_S : null });
    return { member: publicMember(member), idleSeconds: shared ? SCREEN_IDLE_S : null };
  });

  // A touch on a shared screen: keeps the person's view open for another idle period.
  app.post('/api/v1/session/touch', { config: { access: 'session.own' } }, async (request, reply) => reply.code(204).send());

  app.delete('/api/v1/session', { config: { access: 'session.own' } }, async (request, reply) => {
    endSession(app, request, reply);
    return reply.code(204).send();
  });
}
