import { isDisplay, publicMember } from '../auth.js';
import { isRealDate } from '../time.js';
import { addDays, expandEvent, feedOccurrences } from '../calendar.js';
import { balance, streak } from '../rewards.js';
import { boardFor } from '../jobs.js';
import { dayTypesFor, defaultDayTypes, materialize, taskState, todayFor } from '../tasks.js';
import { upcoming } from '../upcoming.js';
import { summarize } from '../weather.js';
import { placeLink } from '../../web/place.js';

/** Today and the next five days: the wall display's week strip. */
export const DISPLAY_DAYS = 6;
const COUNTDOWNS = 2;
// The calendar's month view reads six weeks at once.
const MAX_RANGE_DAYS = 62;
const rangeQuery = {
  type: 'object', required: ['from', 'to'], additionalProperties: false,
  properties: { from: { type: 'string', maxLength: 10 }, to: { type: 'string', maxLength: 10 } },
};
// The screen reads a 12-hour clock, like the rest of the app: "Opens at 3:30 PM".
const clock = (iso, tz) => new Date(iso).toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s/g, ' ');

/** A day's label, as the app's day cards write it: the family's own note first, else what kind of day it is. */
function dayLabel(db, householdId, date) {
  const shared = db.prepare('SELECT types, note FROM day_overrides WHERE household_id = ? AND date = ? AND member_id IS NULL').get(householdId, date);
  const types = shared ? JSON.parse(shared.types) : defaultDayTypes(date);
  const off = defaultDayTypes(date).includes('school') && !types.includes('school');
  const text = shared?.note || (types.includes('school') ? 'School' : types.includes('holiday') ? 'Holiday' : types.includes('weekend') ? 'Weekend' : off ? 'No school' : 'Day off');
  return { date, text, off };
}

/** Why a kid can't take a job yet, in the words the "Who's taking it?" sheet shows under their name. */
function reasonFor(job, board, tz) {
  switch (job.status) {
    case 'open': return null;
    case 'later': return `Opens at ${clock(job.showAt, tz)}`;
    case 'locked': return `Finish your tasks first · ${board.requiredLeft} left`;
    case 'busy': return 'Finish your other job first';
    case 'taken': return 'Someone else has it';
    default: return 'Already has it';
  }
}

/**
 * Every kid's job board merged into one list: each job once, who holds it, which kids could
 * take it now, and why each other kid can't yet. Taken ones name only the holder.
 */
function jobBoard(app, kidRows, tz) {
  const jobs = new Map();
  for (const kid of kidRows) {
    const board = boardFor(app, kid);
    for (const job of board.jobs) {
      const seen = jobs.get(job.id) ?? {
        id: job.id, title: job.title, icon: job.icon, reward: job.reward.amount, claim: job.claim, expiresAt: job.expiresAt, holderId: null, takerIds: [], kids: [],
      };
      if (['mine', 'waiting', 'done'].includes(job.status) && job.claim === 'one') seen.holderId = kid.id;
      if (job.takenBy) seen.holderId = job.takenBy;
      if (job.status === 'open') seen.takerIds.push(kid.id);
      seen.kids.push({ memberId: kid.id, reason: reasonFor(job, board, tz) });
      jobs.set(job.id, seen);
    }
  }
  return [...jobs.values()].map((j) => (j.holderId ? { ...j, takerIds: [] } : j));
}

/** Where an event is, for the wall. A link to join stays off the screen, also one typed in the location. */
function wallPlace({ location, link }) {
  const kind = placeLink(location, link)?.kind;
  if (kind !== 'url') return { location: location ?? null, online: kind === 'online' };
  const name = (location ?? '').replace(/https?:\/\/\S+/gi, '').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N})]+$/gu, '');
  return { location: name || 'Online', online: true };
}

/** Events and calendar-link events from `from` to `to`, with only what a shared screen shows. */
function eventsBetween(db, householdId, from, to, tz) {
  const membersOf = (id) => db.prepare('SELECT member_id FROM event_members WHERE event_id = ?').all(id).map((r) => r.member_id);
  return [
    ...db.prepare('SELECT * FROM events WHERE household_id = ? AND start_date <= ?').all(householdId, to)
      .flatMap((e) => expandEvent(e, membersOf(e.id), from, to, tz)),
    ...feedOccurrences(db, householdId, from, to, tz),
  ]
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || Number(b.allDay) - Number(a.allDay) || (a.start ?? '').localeCompare(b.start ?? '') || a.title.localeCompare(b.title))
    .map((o) => ({
      key: o.key, title: o.title,
      ...wallPlace(o),
      notes: o.notes ?? o.description ?? null, allDay: o.allDay, start: o.start, end: o.end,
      startDate: o.startDate, endDate: o.endDate, memberIds: o.memberIds, color: o.color ?? null,
    }));
}

/** Everything a wall display shows, in one read, so a slow device makes one request per change. */
export function displaySummary(app, householdId) {
  const { db } = app;
  const household = db.prepare('SELECT * FROM households WHERE id = ?').get(householdId);
  const today = todayFor(app, householdId);
  const to = addDays(today, DISPLAY_DAYS - 1);
  const now = app.now();
  materialize(app, householdId, today);

  const members = db.prepare('SELECT * FROM members WHERE household_id = ? ORDER BY created_at').all(householdId);
  const events = eventsBetween(db, householdId, today, to, household.timezone);

  const tasks = db.prepare('SELECT * FROM tasks WHERE household_id = ? AND date = ? ORDER BY show_at, title').all(householdId, today);
  const kids = members.filter((m) => m.role === 'kid').map((m) => {
    const own = tasks.filter((t) => t.member_id === m.id).map((t) => ({
      id: t.id, title: t.title, icon: t.icon, kind: t.kind, state: taskState(t, now), waiting: t.review === 'pending',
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
      streak: streak(db, m.id, today),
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
    household: {
      name: household.name, timezone: household.timezone, nightStart: household.night_start, nightEnd: household.night_end,
      offStart: household.screens_off_start, offEnd: household.screens_off_end, idleSeconds: household.wall_idle_seconds,
    },
    dayTypes: dayTypesFor(db, householdId, today, null),
    days: Array.from({ length: DISPLAY_DAYS }, (_, i) => dayLabel(db, householdId, addDays(today, i))),
    members: members.map(publicMember),
    events,
    kids,
    countdowns: upcoming(app, householdId, today).filter((i) => i.daysAway > 0).slice(0, COUNTDOWNS)
      .map((i) => ({ title: i.title, kind: i.kind, daysAway: i.daysAway })),
    weather,
    jobs: jobBoard(app, members.filter((m) => m.role === 'kid'), household.timezone),
  };
}

const notDisplay = 'Only a shared screen shows this.';

export default async function displayRoutes(app) {
  app.get('/api/v1/display', { config: { access: 'device' } }, async (request, reply) => {
    if (!isDisplay(request.device)) return reply.code(403).send({ error: notDisplay });
    return displaySummary(app, request.device.household_id);
  });

  // The calendar a shared screen opens with no PIN: the family's events, read-only.
  app.get('/api/v1/display/events', { config: { access: 'device' }, schema: { querystring: rangeQuery } }, async (request, reply) => {
    if (!isDisplay(request.device)) return reply.code(403).send({ error: notDisplay });
    const { from, to } = request.query;
    if (!isRealDate(from) || !isRealDate(to) || to < from) return reply.code(400).send({ error: 'Give a real from and to, in order.' });
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_RANGE_DAYS) return reply.code(400).send({ error: `At most ${MAX_RANGE_DAYS} days at a time.` });
    const householdId = request.device.household_id;
    const { timezone } = app.db.prepare('SELECT timezone FROM households WHERE id = ?').get(householdId);
    return { from, to, events: eventsBetween(app.db, householdId, from, to, timezone) };
  });
}
