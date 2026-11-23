import { randomUUID } from 'node:crypto';
import ICAL from 'ical.js';
import { recordAudit } from '../audit.js';
import { downloadFeed, expandEvent, feedOccurrences, normalizeFeedUrl, refreshFeed } from '../calendar.js';
import { DATE_PATTERN, isRealDate, TIME_PATTERN } from '../time.js';

const MAX_RANGE_DAYS = 62;
const FREQS = { daily: 'DAILY', weekly: 'WEEKLY', monthly: 'MONTHLY', yearly: 'YEARLY' };
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

const repeatSchema = {
  type: ['object', 'null'],
  required: ['freq'],
  additionalProperties: false,
  properties: {
    freq: { enum: Object.keys(FREQS) },
    interval: { type: 'integer', minimum: 1, maximum: 30 },
    byday: { type: 'array', uniqueItems: true, minItems: 1, items: { enum: WEEKDAYS } },
    until: { type: ['string', 'null'], pattern: DATE_PATTERN },
  },
};
const fields = {
  title: { type: 'string', minLength: 1, maxLength: 80 },
  location: { type: ['string', 'null'], maxLength: 120 },
  notes: { type: ['string', 'null'], maxLength: 500 },
  memberIds: { type: 'array', maxItems: 20, uniqueItems: true, items: { type: 'string', maxLength: 64 } },
  allDay: { type: 'boolean' },
  startDate: { type: 'string', pattern: DATE_PATTERN },
  startTime: { type: ['string', 'null'], pattern: TIME_PATTERN },
  endDate: { type: 'string', pattern: DATE_PATTERN },
  endTime: { type: ['string', 'null'], pattern: TIME_PATTERN },
  repeat: repeatSchema,
  countdown: { type: 'boolean' },
};
const createBody = { type: 'object', required: ['title', 'allDay', 'startDate', 'endDate'], additionalProperties: false, properties: fields };
const updateBody = { type: 'object', minProperties: 1, additionalProperties: false, properties: fields };
const rangeQuery = {
  type: 'object', required: ['from', 'to'], additionalProperties: false,
  properties: { from: { type: 'string', pattern: DATE_PATTERN }, to: { type: 'string', pattern: DATE_PATTERN } },
};
const deleteQuery = { type: 'object', additionalProperties: false, properties: { date: { type: 'string', pattern: DATE_PATTERN } } };
const feedBody = {
  type: 'object', required: ['name', 'url'], additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 60 },
    url: { type: 'string', minLength: 8, maxLength: 2000 },
    memberId: { type: ['string', 'null'], maxLength: 64 },
    color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' },
  },
};

export function toRrule(repeat) {
  if (!repeat) return null;
  const parts = [`FREQ=${FREQS[repeat.freq]}`];
  if (repeat.interval && repeat.interval > 1) parts.push(`INTERVAL=${repeat.interval}`);
  if (repeat.freq === 'weekly' && repeat.byday) parts.push(`BYDAY=${repeat.byday.join(',')}`);
  if (repeat.until) parts.push(`UNTIL=${repeat.until.replaceAll('-', '')}`);
  return parts.join(';');
}

export function fromRrule(rrule) {
  if (!rrule) return null;
  const r = ICAL.Recur.fromString(rrule);
  const freq = Object.keys(FREQS).find((k) => FREQS[k] === r.freq);
  return {
    freq,
    interval: r.interval || 1,
    byday: r.parts.BYDAY ?? null,
    until: r.until ? r.until.toString().slice(0, 10) : null,
  };
}

function publicEvent(e, memberIds) {
  return {
    id: e.id, title: e.title, location: e.location, notes: e.notes, memberIds,
    allDay: !e.start_time, startDate: e.start_date, startTime: e.start_time, endDate: e.end_date, endTime: e.end_time,
    repeat: fromRrule(e.rrule), skipped: JSON.parse(e.exdates), countdown: Boolean(e.countdown),
  };
}

/** The shape checks JSON Schema can't do: real dates, end after start, times only when timed. */
function invalid(e) {
  if (!isRealDate(e.startDate) || !isRealDate(e.endDate)) return 'Not a real date.';
  if (e.endDate < e.startDate) return 'It can’t end before it starts.';
  if (e.allDay) return null;
  if (!e.startTime || !e.endTime) return 'Give a start and end time, or make it all day.';
  if (e.endDate === e.startDate && e.endTime <= e.startTime) return 'It must end after it starts.';
  if (e.repeat?.until && e.repeat.until < e.startDate) return 'The repeat must end after the first one.';
  return null;
}

export default async function eventRoutes(app) {
  const { db } = app;
  const tzOf = (householdId) => db.prepare('SELECT timezone FROM households WHERE id = ?').get(householdId).timezone;
  const membersOf = (id) => db.prepare('SELECT member_id FROM event_members WHERE event_id = ?').all(id).map((r) => r.member_id);
  const find = (request) => db.prepare('SELECT * FROM events WHERE id = ? AND household_id = ?').get(request.params.id, request.member.household_id);
  const unknownMember = (householdId, ids) => ids.find((id) => !db.prepare('SELECT 1 FROM members WHERE id = ? AND household_id = ?').get(id, householdId));
  const setMembers = (eventId, ids) => {
    db.prepare('DELETE FROM event_members WHERE event_id = ?').run(eventId);
    for (const id of ids) db.prepare('INSERT INTO event_members (event_id, member_id) VALUES (?, ?)').run(eventId, id);
  };
  const changed = (householdId, id) => app.events.publish('events.changed', { householdId, id });
  const target = (e, title) => ({ type: 'event', id: e.id, name: title ?? e.title });

  app.get('/api/v1/events', { config: { access: 'events.read' }, schema: { querystring: rangeQuery } }, async (request, reply) => {
    const { from, to } = request.query;
    if (!isRealDate(from) || !isRealDate(to) || to < from) return reply.code(400).send({ error: 'Give a real from and to, in order.' });
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_RANGE_DAYS) return reply.code(400).send({ error: `At most ${MAX_RANGE_DAYS} days at a time.` });
    const householdId = request.member.household_id;
    const tz = tzOf(householdId);
    const own = db.prepare('SELECT * FROM events WHERE household_id = ? AND start_date <= ?').all(householdId, to)
      .flatMap((e) => expandEvent(e, membersOf(e.id), from, to, tz));
    const occurrences = [...own, ...feedOccurrences(db, householdId, from, to, tz)]
      .sort((a, b) => a.startDate.localeCompare(b.startDate) || Number(b.allDay) - Number(a.allDay) || (a.start ?? '').localeCompare(b.start ?? '') || a.title.localeCompare(b.title));
    return { from, to, occurrences };
  });

  app.get('/api/v1/events/:id', { config: { access: 'events.read' } }, async (request, reply) => {
    const event = find(request);
    if (!event) return reply.code(404).send({ error: 'No such event.' });
    return { event: publicEvent(event, membersOf(event.id)) };
  });

  app.post('/api/v1/events', { config: { access: 'events.manage' }, schema: { body: createBody } }, async (request, reply) => {
    const householdId = request.member.household_id;
    const b = { ...request.body, title: request.body.title.trim(), memberIds: request.body.memberIds ?? [] };
    if (!b.title) return reply.code(400).send({ error: 'The title can’t be blank.' });
    const problem = invalid(b);
    if (problem) return reply.code(400).send({ error: problem });
    if (unknownMember(householdId, b.memberIds)) return reply.code(404).send({ error: 'No such member.' });
    const id = randomUUID();
    db.prepare(`INSERT INTO events (id, household_id, title, location, notes, start_date, start_time, end_date, end_time, rrule, countdown, created_at, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, householdId, b.title, b.location?.trim() || null, b.notes?.trim() || null, b.startDate, b.allDay ? null : b.startTime,
      b.endDate, b.allDay ? null : b.endTime, toRrule(b.repeat), b.countdown ? 1 : 0, app.nowIso(), request.member.id,
    );
    setMembers(id, b.memberIds);
    const event = db.prepare('SELECT * FROM events WHERE id = ?').get(id);
    recordAudit(app, householdId, { member: request.member, action: 'event.created', target: target(event), detail: { date: b.startDate } });
    changed(householdId, id);
    return reply.code(201).send({ event: publicEvent(event, b.memberIds) });
  });

  app.patch('/api/v1/events/:id', { config: { access: 'events.manage' }, schema: { body: updateBody } }, async (request, reply) => {
    const event = find(request);
    if (!event) return reply.code(404).send({ error: 'No such event.' });
    const next = { ...publicEvent(event, membersOf(event.id)), ...request.body };
    next.title = next.title.trim();
    if (!next.title) return reply.code(400).send({ error: 'The title can’t be blank.' });
    const problem = invalid(next);
    if (problem) return reply.code(400).send({ error: problem });
    if (unknownMember(event.household_id, next.memberIds)) return reply.code(404).send({ error: 'No such member.' });
    db.prepare(`UPDATE events SET title = ?, location = ?, notes = ?, start_date = ?, start_time = ?, end_date = ?, end_time = ?, rrule = ?, countdown = ? WHERE id = ?`).run(
      next.title, next.location?.trim() || null, next.notes?.trim() || null, next.startDate, next.allDay ? null : next.startTime,
      next.endDate, next.allDay ? null : next.endTime, toRrule(next.repeat), next.countdown ? 1 : 0, event.id,
    );
    setMembers(event.id, next.memberIds);
    recordAudit(app, event.household_id, { member: request.member, action: 'event.updated', target: target(event, next.title) });
    changed(event.household_id, event.id);
    return { event: publicEvent(db.prepare('SELECT * FROM events WHERE id = ?').get(event.id), next.memberIds) };
  });

  // With ?date= on a repeating event, only that day goes; otherwise the whole event.
  app.delete('/api/v1/events/:id', { config: { access: 'events.manage' }, schema: { querystring: deleteQuery } }, async (request, reply) => {
    const event = find(request);
    if (!event) return reply.code(404).send({ error: 'No such event.' });
    const { date } = request.query;
    if (date && event.rrule) {
      const skipped = new Set(JSON.parse(event.exdates)).add(date);
      db.prepare('UPDATE events SET exdates = ? WHERE id = ?').run(JSON.stringify([...skipped].sort()), event.id);
      recordAudit(app, event.household_id, { member: request.member, action: 'event.skipped', target: target(event), detail: { date } });
    } else {
      db.prepare('DELETE FROM events WHERE id = ?').run(event.id);
      recordAudit(app, event.household_id, { member: request.member, action: 'event.deleted', target: target(event) });
    }
    changed(event.household_id, event.id);
    return reply.code(204).send();
  });

  // --- Calendar feeds -------------------------------------------------------------

  const publicFeed = (f) => ({
    id: f.id, name: f.name, url: f.url, memberId: f.member_id, color: f.color,
    lastFetchedAt: f.last_fetched_at, lastOkAt: f.last_ok_at, error: f.last_error,
    count: db.prepare('SELECT COUNT(*) AS n FROM feed_events WHERE feed_id = ?').get(f.id).n,
  });

  app.get('/api/v1/feeds', { config: { access: 'feeds.manage' } }, async (request) => ({
    feeds: db.prepare('SELECT * FROM feeds WHERE household_id = ? ORDER BY created_at').all(request.member.household_id).map(publicFeed),
  }));

  // Checks the link works before saving it, so a typo fails here and not silently later.
  app.post('/api/v1/feeds', { config: { access: 'feeds.manage' }, schema: { body: feedBody } }, async (request, reply) => {
    const householdId = request.member.household_id;
    const url = normalizeFeedUrl(request.body.url);
    if (!url) return reply.code(400).send({ error: 'That isn’t a web address.' });
    const memberId = request.body.memberId ?? null;
    if (memberId && unknownMember(householdId, [memberId])) return reply.code(404).send({ error: 'No such member.' });
    try {
      await downloadFeed(app, url.href);
    } catch (err) {
      return reply.code(400).send({ error: err.message });
    }
    const id = randomUUID();
    const name = request.body.name.trim() || 'Calendar';
    db.prepare('INSERT INTO feeds (id, household_id, name, url, member_id, color, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, householdId, name, url.href, memberId, request.body.color ?? '#9aa6aa', app.nowIso());
    const feed = db.prepare('SELECT * FROM feeds WHERE id = ?').get(id);
    await refreshFeed(app, feed);
    recordAudit(app, householdId, { member: request.member, action: 'feed.added', target: { type: 'feed', id, name } });
    return reply.code(201).send({ feed: publicFeed(db.prepare('SELECT * FROM feeds WHERE id = ?').get(id)) });
  });

  app.post('/api/v1/feeds/:id/refresh', { config: { access: 'feeds.manage' } }, async (request, reply) => {
    const feed = db.prepare('SELECT * FROM feeds WHERE id = ? AND household_id = ?').get(request.params.id, request.member.household_id);
    if (!feed) return reply.code(404).send({ error: 'No such calendar.' });
    const result = await refreshFeed(app, feed);
    const fresh = publicFeed(db.prepare('SELECT * FROM feeds WHERE id = ?').get(feed.id));
    return result.ok ? { feed: fresh } : reply.code(502).send({ error: result.error, feed: fresh });
  });

  app.delete('/api/v1/feeds/:id', { config: { access: 'feeds.manage' } }, async (request, reply) => {
    const feed = db.prepare('SELECT * FROM feeds WHERE id = ? AND household_id = ?').get(request.params.id, request.member.household_id);
    if (!feed) return reply.code(404).send({ error: 'No such calendar.' });
    db.prepare('DELETE FROM feeds WHERE id = ?').run(feed.id);
    recordAudit(app, feed.household_id, { member: request.member, action: 'feed.removed', target: { type: 'feed', id: feed.id, name: feed.name } });
    changed(feed.household_id, feed.id);
    return reply.code(204).send();
  });
}

