import { recordAudit } from './audit.js';
import { notify } from './notify.js';
import { availablePoints } from './rewards.js';
import { dateIn, zonedToUtc } from './time.js';

/** The app checks in every 20 s while the screen is on, so a report older than this isn't "now". */
export const FRESH_MS = 90_000;
/** A tablet that was on and has said nothing for this long: parents are told once. */
export const QUIET_MS = 10 * 60_000;
export const DEFAULT_LIMIT = 60;

const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const zoneOf = (db, householdId) => db.prepare('SELECT timezone FROM households WHERE id = ?').get(householdId).timezone;
const EMPTY_DAY = { asked: 0, claimed: 0, extra: 0, used_seconds: 0 };

export const tabletOf = (db, memberId) => db.prepare('SELECT * FROM tablets WHERE member_id = ?').get(memberId) ?? null;

/** The kid's tablet settings for this device, only while the kid may still use the device. */
export const tabletForDevice = (db, deviceId) => db.prepare(`SELECT t.* FROM tablets t
  JOIN device_members dm ON dm.device_id = t.device_id AND dm.member_id = t.member_id AND dm.status = 'approved'
  JOIN devices d ON d.id = t.device_id AND d.revoked_at IS NULL
  WHERE t.device_id = ? AND t.enabled = 1`).get(deviceId) ?? null;

const dayOf = (db, memberId, date) => db.prepare('SELECT * FROM tablet_days WHERE member_id = ? AND date = ?').get(memberId, date) ?? { ...EMPTY_DAY };

function changeDay(db, memberId, date, changes) {
  const d = { ...dayOf(db, memberId, date), ...changes };
  db.prepare(`INSERT INTO tablet_days (member_id, date, asked, claimed, extra, used_seconds) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (member_id, date) DO UPDATE SET asked = excluded.asked, claimed = excluded.claimed, extra = excluded.extra, used_seconds = excluded.used_seconds`)
    .run(memberId, date, d.asked, d.claimed, d.extra, d.used_seconds);
}

/**
 * Stars today's ticks and approvals paid. Each task counts on its own and never below 0,
 * so undoing something from an earlier day doesn't take today's minutes.
 */
function earnedToday(db, memberId, date, tz) {
  const from = new Date(zonedToUtc(date, '00:00', tz)).toISOString();
  return db.prepare(`SELECT IFNULL(SUM(n), 0) AS n FROM (SELECT MAX(0, SUM(amount)) AS n FROM ledger
    WHERE member_id = ? AND reason = 'task' AND created_at >= ? GROUP BY task_id)`).get(memberId, from).n;
}

/** The bedtime going on now, or the next one, as { from, to } in epoch ms. Null with no bedtime set. */
export function bedtimeWindow(tablet, tz, now) {
  if (!tablet.bed_start || !tablet.bed_end) return null;
  const overnight = tablet.bed_end <= tablet.bed_start;
  for (let i = -1, d = addDays(dateIn(tz, now), -1); i <= 2; i++, d = addDays(d, 1)) {
    const to = zonedToUtc(overnight ? addDays(d, 1) : d, tablet.bed_end, tz);
    if (to > now) return { from: zonedToUtc(d, tablet.bed_start, tz), to };
  }
  return null;
}

/** Everything about one kid's tablet right now: the bar, the time left, and what locks it. */
export function tabletState(app, tablet) {
  const { db } = app;
  const now = app.now();
  const tz = zoneOf(db, tablet.household_id);
  const date = dateIn(tz, now);
  const day = dayOf(db, tablet.member_id, date);
  const earned = Math.min(tablet.daily_limit, earnedToday(db, tablet.member_id, date, tz));
  // Stars already spent in the shop, or promised to a request, can't be minutes too.
  const claimable = Math.max(0, Math.min(earned - day.claimed, availablePoints(db, tablet.member_id)));
  const granted = (day.claimed + day.extra) * 60;
  const remaining = Math.max(0, granted - day.used_seconds);
  const bedtime = bedtimeWindow(tablet, tz, now);
  const inBed = Boolean(bedtime && bedtime.from <= now);
  const lock = inBed ? 'bedtime' : tablet.parent_locked ? 'parent' : remaining === 0 ? 'empty' : null;
  const fresh = Boolean(tablet.reported_at) && now - Date.parse(tablet.reported_at) < FRESH_MS;
  return {
    date, day, earned, claimable, granted, remaining, bedtime, lock,
    dayEndsAt: zonedToUtc(addDays(date, 1), '00:00', tz),
    counting: !lock && fresh && tablet.counting === 1,
  };
}

function moveStars(app, tablet, minutes, by) {
  app.db.prepare(`INSERT INTO ledger (household_id, member_id, kind, amount, reason, note, created_at, created_by) VALUES (?, ?, 'points', ?, 'tablet', ?, ?, ?)`)
    .run(tablet.household_id, tablet.member_id, -minutes, 'Tablet time', app.nowIso(), by ?? null);
}

/** Turns the bar's stars into minutes. Returns how many, or 0 when there's nothing to turn. */
export function claimMinutes(app, tablet, by) {
  const { date, day, claimable } = tabletState(app, tablet);
  if (claimable <= 0) return 0;
  moveStars(app, tablet, claimable, by);
  changeDay(app.db, tablet.member_id, date, { asked: 1, claimed: day.claimed + claimable });
  return claimable;
}

/**
 * Once the kid asked today, keeps their minutes in line with their stars: new stars add on, and a
 * tick taken back takes its minutes from the time left, never minutes already used.
 */
export function syncTablet(app, memberId, by) {
  const tablet = tabletOf(app.db, memberId);
  if (!tablet?.enabled) return false;
  const { date, day, earned, claimable, remaining } = tabletState(app, tablet);
  if (!day.asked) return false;
  if (claimable > 0) return claimMinutes(app, tablet, by) > 0;
  const back = Math.min(day.claimed - earned, Math.floor(remaining / 60));
  if (back <= 0) return false;
  moveStars(app, tablet, -back, by);
  changeDay(app.db, memberId, date, { claimed: day.claimed - back });
  return true;
}

export function giveMinutes(app, tablet, minutes) {
  const { date, day } = tabletState(app, tablet);
  changeDay(app.db, tablet.member_id, date, { extra: day.extra + minutes });
}

/** What the pages show. */
export function publicTablet(app, memberId) {
  const t = tabletOf(app.db, memberId);
  if (!t) {
    return { memberId, enabled: false, deviceId: null, limit: DEFAULT_LIMIT, bedStart: null, bedEnd: null };
  }
  const s = tabletState(app, t);
  return {
    memberId,
    enabled: t.enabled === 1,
    deviceId: t.device_id,
    limit: t.daily_limit,
    bedStart: t.bed_start,
    bedEnd: t.bed_end,
    asked: s.day.asked === 1,
    claimed: s.day.claimed,
    claimable: s.claimable,
    extra: s.day.extra,
    usedSeconds: s.day.used_seconds,
    remainingSeconds: s.remaining,
    lock: s.lock,
    // Bedtime hides a parent's lock in `lock`, and it still holds in the morning.
    parentLocked: t.parent_locked === 1,
    counting: s.counting,
    // Whether the lock itself is in place: 'waiting' until the app on the tablet first checks in.
    setup: !tabletForDevice(app.db, t.device_id) ? 'no-device' : t.can_lock === null ? 'waiting' : !t.can_lock ? 'not-allowed' : t.quiet_told ? 'quiet' : 'ok',
  };
}

/** What the lock on the tablet needs to keep going on its own, even offline. */
export function deviceTablet(app, tablet) {
  const s = tabletState(app, tablet);
  const { name } = app.db.prepare('SELECT name FROM members WHERE id = ?').get(tablet.member_id);
  return {
    on: true,
    name,
    now: app.now(),
    date: s.date,
    dayEndsAt: s.dayEndsAt,
    bedtime: s.bedtime,
    parentLocked: tablet.parent_locked === 1,
    grantedSeconds: s.granted,
    usedSeconds: s.day.used_seconds,
    limit: tablet.daily_limit,
    claimed: s.day.claimed,
    claimable: s.claimable,
  };
}

/** Takes the tablet's own count and state. Its count only goes up, so a repeat or a late report is harmless. */
export function takeReport(app, tablet, report) {
  const { db } = app;
  const before = tabletState(app, tablet);
  if (report.date === before.date && report.usedSeconds > before.day.used_seconds) {
    changeDay(db, tablet.member_id, before.date, { used_seconds: Math.min(report.usedSeconds, Math.max(before.granted, before.day.used_seconds)) });
  }
  db.prepare('UPDATE tablets SET reported_at = ?, screen_on = ?, counting = ?, can_lock = ?, quiet_told = 0 WHERE member_id = ?')
    .run(app.nowIso(), report.screenOn ? 1 : 0, report.counting ? 1 : 0, report.canLock ? 1 : 0, tablet.member_id);
  const synced = syncTablet(app, tablet.member_id);
  const fresh = tabletOf(db, tablet.member_id);
  const after = tabletState(app, fresh);
  if (tablet.can_lock === 1 && !report.canLock) {
    const { name } = db.prepare('SELECT name FROM members WHERE id = ?').get(tablet.member_id);
    recordAudit(app, tablet.household_id, { action: 'tablet.lock_off', target: { type: 'member', id: tablet.member_id, name } });
    notify(app, {
      householdId: tablet.household_id, to: 'parents', kind: 'tablet',
      title: `The lock on ${name}’s tablet was turned off`, body: `Open Family Flow on the tablet and tap Allow to turn it back on.`,
    });
  }
  // Reports come every few seconds; pages only hear about the ones that change what they show.
  if (synced || before.lock !== after.lock || before.counting !== after.counting || tablet.can_lock !== fresh.can_lock || tablet.quiet_told) {
    app.events.publish('rewards.changed', { householdId: tablet.household_id, id: tablet.member_id });
  }
  return fresh;
}

/** Tells parents once when a tablet that was on stopped checking in: it's offline, or the lock was stopped. */
export function watchTablets(app, householdId) {
  const before = new Date(app.now() - QUIET_MS).toISOString();
  const quiet = app.db.prepare(`SELECT t.member_id, m.name FROM tablets t JOIN members m ON m.id = t.member_id
    WHERE t.household_id = ? AND t.enabled = 1 AND t.device_id IS NOT NULL AND t.screen_on = 1 AND t.quiet_told = 0 AND t.reported_at < ?`).all(householdId, before);
  for (const { member_id: memberId, name } of quiet) {
    app.db.prepare('UPDATE tablets SET quiet_told = 1, counting = 0 WHERE member_id = ?').run(memberId);
    notify(app, {
      householdId, to: 'parents', kind: 'tablet',
      title: `${name}’s tablet stopped checking in`, body: 'It was on 10 minutes ago. It may be offline, or the lock may be off.',
    });
    app.events.publish('rewards.changed', { householdId, id: memberId });
  }
}
