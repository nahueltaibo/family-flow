import { randomUUID } from 'node:crypto';
import { recordAudit } from '../audit.js';
import { syncFeedDays } from '../calendar.js';
import { settleDay } from '../rewards.js';
import { DAY_TYPES, defaultDayTypes, rematerialize, todayFor } from '../tasks.js';
import { DATE_PATTERN, isRealDate } from '../time.js';

const MAX_RANGE_DAYS = 62;

const rangeQuery = {
  type: 'object',
  required: ['from', 'to'],
  additionalProperties: false,
  properties: { from: { type: 'string', pattern: DATE_PATTERN }, to: { type: 'string', pattern: DATE_PATTERN } },
};
const overrideBody = {
  type: 'object',
  required: ['types'],
  additionalProperties: false,
  properties: {
    memberId: { type: ['string', 'null'], maxLength: 64 },
    types: { type: 'array', uniqueItems: true, items: { enum: DAY_TYPES } },
    note: { type: ['string', 'null'], maxLength: 80 },
    // The last date of a run, like a break: every weekday through it changes, weekends stay.
    until: { type: 'string', pattern: DATE_PATTERN },
  },
};
const memberQuery = {
  type: 'object',
  additionalProperties: false,
  properties: { memberId: { type: 'string', maxLength: 64 }, until: { type: 'string', pattern: DATE_PATTERN } },
};

const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** One date, or each weekday from date through until. */
function datesFor(date, until) {
  if (!until) return [date];
  const out = [];
  for (let d = date; d <= until; d = addDays(d, 1)) if (defaultDayTypes(d).includes('school')) out.push(d);
  return out;
}

function badRun(date, until) {
  if (!isRealDate(date) || (until && !isRealDate(until))) return 'Not a real date.';
  if (until && until < date) return 'The last day must be on or after the first.';
  if (until && (Date.parse(until) - Date.parse(date)) / 86_400_000 > MAX_RANGE_DAYS) return `At most ${MAX_RANGE_DAYS} days at a time.`;
  return null;
}

export default async function dayRoutes(app) {
  const { db } = app;
  const afterChange = (householdId, dates) => {
    const today = todayFor(app, householdId);
    if (dates.includes(today)) {
      rematerialize(app, householdId, today);
      settleDay(app, householdId, today);
    }
    app.events.publish('tasks.changed', { householdId });
  };
  const runName = (date, until) => (until ? `${date} to ${until}` : date);

  // Each date's default types plus any overrides, for the household and per member.
  app.get('/api/v1/days', { config: { access: 'days.read' }, schema: { querystring: rangeQuery } }, async (request, reply) => {
    const { from, to } = request.query;
    if (!isRealDate(from) || !isRealDate(to) || to < from) return reply.code(400).send({ error: 'Give a real from and to, in order.' });
    const span = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (span > MAX_RANGE_DAYS) return reply.code(400).send({ error: `At most ${MAX_RANGE_DAYS} days at a time.` });
    const overrides = db.prepare(`SELECT o.*, f.name AS feed_name FROM day_overrides o LEFT JOIN feeds f ON f.id = o.source_feed_id
      WHERE o.household_id = ? AND o.date BETWEEN ? AND ? ORDER BY o.date`).all(request.member.household_id, from, to);
    const days = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      days.push({
        date: d,
        defaultTypes: defaultDayTypes(d),
        overrides: overrides.filter((o) => o.date === d)
          .map((o) => ({ id: o.id, memberId: o.member_id, types: JSON.parse(o.types), note: o.note, fromCalendar: o.feed_name ?? null })),
      });
    }
    return { days };
  });

  // A person's change takes the day from any calendar that set it, for good.
  app.put('/api/v1/days/:date', { config: { access: 'days.manage' }, schema: { body: overrideBody } }, async (request, reply) => {
    const householdId = request.member.household_id;
    const { date } = request.params;
    const { until } = request.body;
    const problem = badRun(date, until);
    if (problem) return reply.code(400).send({ error: problem });
    const memberId = request.body.memberId ?? null;
    const member = memberId && db.prepare('SELECT id, name FROM members WHERE id = ? AND household_id = ?').get(memberId, householdId);
    if (memberId && !member) return reply.code(404).send({ error: 'No such member.' });
    const types = JSON.stringify(request.body.types);
    const note = request.body.note?.trim() || null;
    const dates = datesFor(date, until);
    const upsert = db.prepare(`INSERT INTO day_overrides (id, household_id, date, member_id, types, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (household_id, date, IFNULL(member_id, '')) DO UPDATE SET types = excluded.types, note = excluded.note, source_feed_id = NULL, source_uid = NULL`);
    for (const d of dates) upsert.run(randomUUID(), householdId, d, memberId, types, note, app.nowIso());
    recordAudit(app, householdId, {
      member: request.member, action: 'day.changed', target: { type: 'day', id: date, name: runName(date, until) },
      detail: { for: member?.name ?? 'everyone', types: request.body.types, ...(until ? { days: dates.length } : {}) },
    });
    afterChange(householdId, dates);
    return { date, ...(until ? { until, dates } : {}), memberId, types: request.body.types, note };
  });

  app.delete('/api/v1/days/:date', { config: { access: 'days.manage' }, schema: { querystring: memberQuery } }, async (request, reply) => {
    const householdId = request.member.household_id;
    const { date } = request.params;
    const { until } = request.query;
    const problem = badRun(date, until);
    if (problem) return reply.code(400).send({ error: problem });
    const memberId = request.query.memberId ?? null;
    const dates = datesFor(date, until);
    const remove = db.prepare("DELETE FROM day_overrides WHERE household_id = ? AND date = ? AND IFNULL(member_id, '') = ?");
    const removed = dates.reduce((n, d) => n + remove.run(householdId, d, memberId ?? '').changes, 0);
    if (!removed) return reply.code(404).send({ error: 'Nothing changed on that day.' });
    const member = memberId && db.prepare('SELECT name FROM members WHERE id = ? AND household_id = ?').get(memberId, householdId);
    recordAudit(app, householdId, {
      member: request.member, action: 'day.reset', target: { type: 'day', id: date, name: runName(date, until) },
      detail: { for: member?.name ?? 'everyone' },
    });
    // Back to normal means back to what the family's calendars say.
    for (const f of db.prepare('SELECT id FROM feeds WHERE household_id = ? AND enabled = 1').all(householdId)) syncFeedDays(app, f.id);
    afterChange(householdId, dates);
    return reply.code(204).send();
  });
}
