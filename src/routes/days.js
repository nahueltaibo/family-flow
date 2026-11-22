import { randomUUID } from 'node:crypto';
import { recordAudit } from '../audit.js';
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
  },
};
const memberQuery = { type: 'object', additionalProperties: false, properties: { memberId: { type: 'string', maxLength: 64 } } };

const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export default async function dayRoutes(app) {
  const { db } = app;
  const afterChange = (householdId, date) => {
    if (date === todayFor(app, householdId)) {
      rematerialize(app, householdId, date);
      settleDay(app, householdId, date);
    }
    app.events.publish('tasks.changed', { householdId });
  };

  // Each date's default types plus any overrides, for the household and per member.
  app.get('/api/v1/days', { config: { access: 'days.read' }, schema: { querystring: rangeQuery } }, async (request, reply) => {
    const { from, to } = request.query;
    if (!isRealDate(from) || !isRealDate(to) || to < from) return reply.code(400).send({ error: 'Give a real from and to, in order.' });
    const span = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (span > MAX_RANGE_DAYS) return reply.code(400).send({ error: `At most ${MAX_RANGE_DAYS} days at a time.` });
    const overrides = db.prepare('SELECT * FROM day_overrides WHERE household_id = ? AND date BETWEEN ? AND ? ORDER BY date')
      .all(request.member.household_id, from, to);
    const days = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      days.push({
        date: d,
        defaultTypes: defaultDayTypes(d),
        overrides: overrides.filter((o) => o.date === d)
          .map((o) => ({ id: o.id, memberId: o.member_id, types: JSON.parse(o.types), note: o.note })),
      });
    }
    return { days };
  });

  app.put('/api/v1/days/:date', { config: { access: 'days.manage' }, schema: { body: overrideBody } }, async (request, reply) => {
    const householdId = request.member.household_id;
    const { date } = request.params;
    if (!isRealDate(date)) return reply.code(400).send({ error: 'Not a real date.' });
    const memberId = request.body.memberId ?? null;
    const member = memberId && db.prepare('SELECT id, name FROM members WHERE id = ? AND household_id = ?').get(memberId, householdId);
    if (memberId && !member) return reply.code(404).send({ error: 'No such member.' });
    const types = JSON.stringify(request.body.types);
    const note = request.body.note?.trim() || null;
    db.prepare(`INSERT INTO day_overrides (id, household_id, date, member_id, types, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (household_id, date, IFNULL(member_id, '')) DO UPDATE SET types = excluded.types, note = excluded.note`)
      .run(randomUUID(), householdId, date, memberId, types, note, app.nowIso());
    recordAudit(app, householdId, {
      member: request.member, action: 'day.changed', target: { type: 'day', id: date, name: date },
      detail: { for: member?.name ?? 'everyone', types: request.body.types },
    });
    afterChange(householdId, date);
    return { date, memberId, types: request.body.types, note };
  });

  app.delete('/api/v1/days/:date', { config: { access: 'days.manage' }, schema: { querystring: memberQuery } }, async (request, reply) => {
    const householdId = request.member.household_id;
    const { date } = request.params;
    const memberId = request.query.memberId ?? null;
    const removed = db.prepare("DELETE FROM day_overrides WHERE household_id = ? AND date = ? AND IFNULL(member_id, '') = ?")
      .run(householdId, date, memberId ?? '').changes;
    if (!removed) return reply.code(404).send({ error: 'Nothing changed on that day.' });
    const member = memberId && db.prepare('SELECT name FROM members WHERE id = ?').get(memberId);
    recordAudit(app, householdId, {
      member: request.member, action: 'day.reset', target: { type: 'day', id: date, name: date },
      detail: { for: member?.name ?? 'everyone' },
    });
    afterChange(householdId, date);
    return reply.code(204).send();
  });
}
