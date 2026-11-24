import { isDisplay, publicMember } from '../auth.js';
import { addDays, expandEvent, feedOccurrences } from '../calendar.js';
import { balance } from '../rewards.js';
import { dayTypesFor, materialize, taskState, todayFor } from '../tasks.js';
import { upcoming } from '../upcoming.js';
import { summarize } from '../weather.js';

/** Today and the next five days: the wall display's week strip. */
export const DISPLAY_DAYS = 6;
const SHOPPING_PREVIEW = 3;
const COUNTDOWNS = 2;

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
    const own = tasks.filter((t) => t.member_id === m.id).map((t) => ({ title: t.title, state: taskState(t, now) }));
    return {
      memberId: m.id,
      done: own.filter((t) => t.state === 'done').length,
      missed: own.filter((t) => t.state === 'missed').length,
      total: own.length,
      next: own.find((t) => t.state === 'open')?.title ?? null,
      points: balance(db, m.id),
    };
  });

  const shopping = db.prepare("SELECT id FROM lists WHERE household_id = ? AND kind = 'shopping' ORDER BY position LIMIT 1").get(householdId);
  const items = shopping
    ? db.prepare('SELECT name FROM list_items WHERE list_id = ? AND household_id = ? AND done_at IS NULL ORDER BY created_at').all(shopping.id, householdId)
    : [];

  const row = db.prepare('SELECT data, fetched_at FROM weather WHERE household_id = ?').get(householdId);
  let weather = null;
  if (row) {
    const raw = JSON.parse(row.data);
    weather = { location: household.location_name, updatedAt: row.fetched_at, current: raw.current?.temperature_2m ?? null, ...summarize(raw, today) };
  }

  return {
    now: new Date(now).toISOString(),
    today,
    household: { name: household.name, timezone: household.timezone, nightStart: household.night_start, nightEnd: household.night_end },
    dayTypes: dayTypesFor(db, householdId, today, null),
    members: members.map(publicMember),
    events,
    kids,
    shopping: shopping ? { count: items.length, first: items.slice(0, SHOPPING_PREVIEW).map((i) => i.name) } : null,
    countdowns: upcoming(app, householdId, today).filter((i) => i.daysAway > 0).slice(0, COUNTDOWNS)
      .map((i) => ({ title: i.title, kind: i.kind, daysAway: i.daysAway })),
    weather,
  };
}

export default async function displayRoutes(app) {
  app.get('/api/v1/display', { config: { access: 'device' } }, async (request, reply) => {
    if (!isDisplay(request.device)) return reply.code(403).send({ error: 'Only a wall display shows this.' });
    return displaySummary(app, request.device.household_id);
  });
}
