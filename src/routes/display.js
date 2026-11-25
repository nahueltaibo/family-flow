import { isDisplay, publicMember } from '../auth.js';
import { addDays, expandEvent, feedOccurrences } from '../calendar.js';
import { balance } from '../rewards.js';
import { boardFor } from '../jobs.js';
import { dayTypesFor, defaultDayTypes, materialize, taskState, todayFor } from '../tasks.js';
import { upcoming } from '../upcoming.js';
import { summarize } from '../weather.js';

/** Today and the next five days: the wall display's week strip. */
export const DISPLAY_DAYS = 6;
const COUNTDOWNS = 2;

/** A day's label, as the app's day cards write it: the family's own note first, else what kind of day it is. */
function dayLabel(db, householdId, date) {
  const shared = db.prepare('SELECT types, note FROM day_overrides WHERE household_id = ? AND date = ? AND member_id IS NULL').get(householdId, date);
  const types = shared ? JSON.parse(shared.types) : defaultDayTypes(date);
  const off = defaultDayTypes(date).includes('school') && !types.includes('school');
  const text = shared?.note || (types.includes('school') ? 'School' : types.includes('holiday') ? 'Holiday' : types.includes('weekend') ? 'Weekend' : off ? 'No school' : 'Day off');
  return { date, text, off };
}

/**
 * Every kid's job board merged into one list, the way the family screen shows it: each job once,
 * who holds it, and which kids could take it now. Taken ones name only the holder.
 */
function jobBoard(app, kidRows) {
  const jobs = new Map();
  for (const kid of kidRows) {
    for (const job of boardFor(app, kid).jobs) {
      const seen = jobs.get(job.id) ?? { title: job.title, reward: job.reward.amount, claim: job.claim, expiresAt: job.expiresAt, holderId: null, takerIds: [] };
      if (['mine', 'waiting', 'done'].includes(job.status) && job.claim === 'one') seen.holderId = kid.id;
      if (job.takenBy) seen.holderId = job.takenBy;
      if (job.status === 'open') seen.takerIds.push(kid.id);
      jobs.set(job.id, seen);
    }
  }
  return [...jobs.values()].map((j) => (j.holderId ? { ...j, takerIds: [] } : j));
}

/** Everything a wall display shows, in one read, so a slow device makes one request per change. */
export function displaySummary(app, householdId) {
  const { db } = app;
  const household = db.prepare('SELECT name, timezone, night_start, night_end, location_name FROM households WHERE id = ?').get(householdId);
  const today = todayFor(app, householdId);
  const to = addDays(today, DISPLAY_DAYS - 1);
  const now = app.now();
  materialize(app, householdId, today);

  const members = db.prepare('SELECT * FROM members WHERE household_id = ? ORDER BY created_at').all(householdId);
  const membersOf = (id) => db.prepare('SELECT member_id FROM event_members WHERE event_id = ?').all(id).map((r) => r.member_id);
  const events = [
    ...db.prepare('SELECT * FROM events WHERE household_id = ? AND start_date <= ?').all(householdId, to)
      .flatMap((e) => expandEvent(e, membersOf(e.id), today, to, household.timezone)),
    ...feedOccurrences(db, householdId, today, to, household.timezone),
  ]
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || Number(b.allDay) - Number(a.allDay) || (a.start ?? '').localeCompare(b.start ?? '') || a.title.localeCompare(b.title))
    .map((o) => ({
      key: o.key, title: o.title, location: o.location ?? null, allDay: o.allDay, start: o.start, end: o.end,
      startDate: o.startDate, endDate: o.endDate, memberIds: o.memberIds, color: o.color ?? null,
    }));

  const tasks = db.prepare('SELECT * FROM tasks WHERE household_id = ? AND date = ? ORDER BY show_at, title').all(householdId, today);
  const kids = members.filter((m) => m.role === 'kid').map((m) => {
    const own = tasks.filter((t) => t.member_id === m.id).map((t) => ({
      title: t.title, kind: t.kind, state: taskState(t, now), waiting: t.review === 'pending',
      showAt: t.show_at, expiresAt: t.expires_at,
    }));
    // A taken job is in the lane, but like the app's rings the counts leave jobs out.
    const counted = own.filter((t) => t.kind !== 'optional');
    return {
      memberId: m.id,
      done: counted.filter((t) => t.state === 'done').length,
      missed: counted.filter((t) => t.state === 'missed').length,
      upcoming: own.filter((t) => t.state === 'upcoming').length,
      total: counted.length,
      next: own.find((t) => t.state === 'open')?.title ?? null,
      points: balance(db, m.id),
      tasks: own,
    };
  });

  const row = db.prepare('SELECT data, fetched_at FROM weather WHERE household_id = ?').get(householdId);
  let weather = null;
  if (row) {
    const raw = JSON.parse(row.data);
    weather = { location: household.location_name, updatedAt: row.fetched_at, ...summarize(raw, today) };
  }

  return {
    now: new Date(now).toISOString(),
    today,
    household: { name: household.name, timezone: household.timezone, nightStart: household.night_start, nightEnd: household.night_end },
    dayTypes: dayTypesFor(db, householdId, today, null),
    days: Array.from({ length: DISPLAY_DAYS }, (_, i) => dayLabel(db, householdId, addDays(today, i))),
    members: members.map(publicMember),
    events,
    kids,
    countdowns: upcoming(app, householdId, today).filter((i) => i.daysAway > 0).slice(0, COUNTDOWNS)
      .map((i) => ({ title: i.title, kind: i.kind, daysAway: i.daysAway })),
    weather,
    jobs: jobBoard(app, members.filter((m) => m.role === 'kid')),
  };
}

export default async function displayRoutes(app) {
  app.get('/api/v1/display', { config: { access: 'device' } }, async (request, reply) => {
    if (!isDisplay(request.device)) return reply.code(403).send({ error: 'Only a wall display shows this.' });
    return displaySummary(app, request.device.household_id);
  });
}
