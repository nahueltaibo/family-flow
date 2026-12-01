import { recordAudit } from '../audit.js';
import { checkPin, endSession, isDisplay, isReadOnly, publicMember, startSession, WALL_LOCK_MS, WALL_SLACK_S } from '../auth.js';
import { isLocalAddress } from '../net.js';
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

/** The server owner's family: the first one set up. Families hosted by invite come later. */
export const hostHousehold = (db) => db.prepare('SELECT id, name, timezone FROM households ORDER BY created_at, rowid LIMIT 1').get() ?? null;

/**
 * The PIN-only claim is a recovery for an admin locked out of every device. It works only from the
 * home network or Tailscale, so nobody on the internet can see an admin's name or guess their PIN.
 * That network is the server owner's, so only their family can claim; a hosted family never shows.
 */
export const canClaim = (db, request, householdId) => isLocalAddress(request.ip)
  && hostHousehold(db)?.id === householdId && isClaimable(db, householdId);

export const joinView = (join) => (join ? { code: join.code, name: join.name, expiresAt: join.expires_at } : null);

/** The household's settings for shared screens: night, screens off, and how long a kid's session lasts. */
export const screensOf = (db, householdId) => {
  const h = db.prepare('SELECT night_start, night_end, screens_off_start, screens_off_end, wall_idle_seconds, timezone FROM households WHERE id = ?').get(householdId);
  return { nightStart: h.night_start, nightEnd: h.night_end, offStart: h.screens_off_start, offEnd: h.screens_off_end, idleSeconds: h.wall_idle_seconds, timezone: h.timezone };
};

export default async function sessionRoutes(app) {
  const { db } = app;

  // Everything the page needs to pick its first screen.
  app.get('/api/v1/session', { config: { access: 'public' } }, async (request) => {
    const host = hostHousehold(db);
    if (!host) return { setupNeeded: true };

    const { device, member } = request;
    if (!device) {
      // A device no admin approved learns no names: it asks to join and shows a code.
      // The one exception is the claim, from home, while the host family has no admin device.
      const claim = canClaim(db, request, host.id) ? host : null;
      const admins = claim ? db.prepare("SELECT * FROM members WHERE household_id = ? AND role = 'admin' ORDER BY created_at").all(claim.id) : [];
      return {
        setupNeeded: false, household: claim, device: null, member: null,
        members: admins.map((m) => ({ ...publicMember(m), access: 'none' })), claimable: Boolean(claim), join: joinView(request.join),
      };
    }
    const household = db.prepare('SELECT id, name, timezone FROM households WHERE id = ?').get(device.household_id);

    const links = new Map(db.prepare('SELECT member_id, status FROM device_members WHERE device_id = ?').all(device.id).map((l) => [l.member_id, l.status]));
    const members = db.prepare('SELECT * FROM members WHERE household_id = ? ORDER BY created_at').all(household.id)
      .map((m) => ({ ...publicMember(m), access: links.get(m.id) ?? 'none' }));

    return {
      setupNeeded: false,
      household,
      device: { id: device.id, name: device.name, display: isDisplay(device), readOnly: isReadOnly(device), theme: device.theme },
      member: member && !member.display ? { ...publicMember(member), superAdmin: member.super_admin === 1 } : null,
      wall: isDisplay(device) ? screensOf(db, household.id) : null,
      // Parents' Today turns to Tonight at the household's night start; admins set the screens' times.
      ...(member && member.role !== 'kid' && !member.display
        ? (({ nightStart, nightEnd, offStart, offEnd, idleSeconds }) => ({ nightStart, nightEnd, offStart, offEnd, wallIdleSeconds: idleSeconds }))(screensOf(db, household.id)) : {}),
      members,
      // Only an admin runs the setup wizard; everyone else sees the app.
      setupStep: member?.role === 'admin' ? db.prepare('SELECT setup_step FROM households WHERE id = ?').get(household.id).setup_step : null,
      claimable: canClaim(db, request, household.id),
      join: null,
    };
  });

  app.post('/api/v1/session', { config: { access: 'device', rateLimit: 'signin' }, schema: { body: signInBody } }, async (request, reply) => {
    const { memberId, pin } = request.body;
    const { device } = request;
    const member = db.prepare('SELECT * FROM members WHERE id = ? AND household_id = ?').get(memberId, device.household_id);
    const link = member && db.prepare('SELECT status FROM device_members WHERE device_id = ? AND member_id = ?').get(device.id, member.id);
    const shared = isDisplay(device);
    // A read-only screen checks no PIN at all; on a touch one only kids sign in, since parents use their phones.
    if (isReadOnly(device)) return reply.code(403).send({ error: 'This screen is read-only. Nobody signs in there.' });
    if (shared && member && member.role !== 'kid') return reply.code(403).send({ error: 'Only kids sign in on a shared screen. Parents use their phones.' });
    // The PIN is checked only on approved devices, so a stranger's device can't guess or lock anyone out.
    if (!member || (!shared && link?.status !== 'approved')) return reply.code(403).send({ error: 'This device isn’t approved for you yet.' });

    const result = await checkPin(app, member, pin, shared ? { lockMs: WALL_LOCK_MS } : {});
    if (!result.ok) {
      if (result.locked) recordAudit(app, device.household_id, { device, action: 'member.locked', target: { type: 'member', id: member.id, name: member.name } });
      return reply.code(result.status).send(result.body);
    }
    const idle = shared ? screensOf(db, device.household_id).idleSeconds : null;
    // One kid at a time on a shared screen: whoever was there before is signed out.
    if (shared) db.prepare('DELETE FROM sessions WHERE device_id = ?').run(device.id);
    startSession(app, request, reply, device.id, member.id, { idleSeconds: shared ? idle + WALL_SLACK_S : null });
    return { member: publicMember(member), idleSeconds: idle };
  });

  // A touch on a shared screen: keeps the person's view open for another idle period.
  app.post('/api/v1/session/touch', { config: { access: 'session.own' } }, async (request, reply) => reply.code(204).send());

  app.delete('/api/v1/session', { config: { access: 'session.own' } }, async (request, reply) => {
    endSession(app, request, reply);
    return reply.code(204).send();
  });
}
