import { randomUUID } from 'node:crypto';
import { addDays, expandEvent, feedOccurrences } from '../calendar.js';

// What the mail agent knows besides the email: the calendar it adds to, and facts earlier emails taught it.

/** How far ahead Claude sees the calendar, and how many lines at most, nearest first. */
const CALENDAR_DAYS = 366;
const CALENDAR_LINES = 200;
/** A family's remembered facts, at most, and how long one may be. */
export const MAX_FACTS = 100;
export const FACT_LENGTH = 200;
/** Two timed events further apart than this are different events, whatever their titles. */
const SAME_TIME_MS = 60 * 60_000;

const membersOf = (db, eventId) => db.prepare('SELECT member_id FROM event_members WHERE event_id = ?').all(eventId).map((r) => r.member_id);

/** Every event on `date`, the family's and calendar links', as occurrences. */
export function occurrencesOn(db, household, date) {
  return [
    ...db.prepare('SELECT * FROM events WHERE household_id = ? AND start_date <= ?').all(household.id, date)
      .flatMap((e) => expandEvent(e, membersOf(db, e.id), date, date, household.timezone)),
    ...feedOccurrences(db, household.id, date, date, household.timezone),
  ];
}

const clock = (iso, tz) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/**
 * The calendar from `today`, one line per event for Claude: a family event by its id, so it
 * can be changed; a repeating one once, with its rule; a calendar link's as read-only.
 */
export function calendarLines(db, household, today, members) {
  const to = addDays(today, CALENDAR_DAYS);
  const name = (id) => members.find((m) => m.id === id)?.name;
  const people = (ids) => (ids.length ? ids.map(name).filter(Boolean).join(' and ') : 'everyone');
  const lines = [];
  for (const e of db.prepare('SELECT * FROM events WHERE household_id = ? AND start_date <= ? AND (rrule IS NOT NULL OR end_date >= ?)').all(household.id, to, today)) {
    const next = expandEvent(e, membersOf(db, e.id), today, to, household.timezone)[0];
    if (!next) continue;
    const rule = e.rrule ? `, repeats (${e.rrule.replace(/^RRULE:/, '')})` : '';
    lines.push([next.startDate, `- ${e.id}, ${next.startDate}${next.allDay ? '' : ` ${e.start_time}–${e.end_time}`}, ${e.title}${e.location ? `, at ${e.location}` : ''}${e.link ? `, online link ${e.link}` : ''}, for ${people(next.memberIds)}${rule}`]);
  }
  for (const o of feedOccurrences(db, household.id, today, to, household.timezone)) {
    lines.push([o.startDate, `- calendar link, ${o.startDate}${o.allDay ? '' : ` ${clock(o.start, household.timezone)}`}, ${o.title}${o.location ? `, at ${o.location}` : ''}${o.link ? ', has an online link' : ''}`]);
  }
  return lines.sort((a, b) => a[0].localeCompare(b[0])).slice(0, CALENDAR_LINES).map(([, line]) => line);
}

// Words that say nothing about which event it is.
const FILLER = new Set(['a', 'an', 'the', 'and', 'of', 'for', 'with', 'at', 'to', 'in', 'on', 'de', 'la', 'el', 'los', 'las', 'del', 'y', 'con', 'en']);
const words = (title) => new Set(title.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w && !FILLER.has(w)));
const within = (small, big) => small.size > 0 && [...small].every((w) => big.has(w));

/**
 * An event already on the calendar that `args` (add_event's) would repeat: the same day, a title
 * that's the same or holds the other's words, the same kind of day or a start within an hour,
 * and people in common. Claude is told to check too; this catches what it misses.
 */
export function duplicateOf(db, household, args) {
  const mine = words(args.title ?? '');
  const allDay = Boolean(args.allDay);
  const start = allDay || !args.startTime ? null : Date.parse(`${args.startDate}T${args.startTime}:00Z`);
  for (const o of occurrencesOn(db, household, args.startDate)) {
    if (o.startDate !== args.startDate || o.allDay !== allDay) continue;
    const theirs = words(o.title);
    if (!within(mine, theirs) && !within(theirs, mine)) continue;
    if (!allDay) {
      const wall = clock(o.start, household.timezone);
      if (Math.abs(Date.parse(`${args.startDate}T${wall}:00Z`) - start) > SAME_TIME_MS) continue;
    }
    const want = args.memberIds ?? [];
    if (want.length && o.memberIds.length && !want.some((id) => o.memberIds.includes(id))) continue;
    return o;
  }
  return null;
}

// --- Facts ------------------------------------------------------------------------

export const factsOf = (db, householdId) => db.prepare('SELECT * FROM mail_facts WHERE household_id = ? ORDER BY created_at, rowid').all(householdId);

/** Keeps a fact unless the family already has it or is full. Returns its row, or why not. */
export function rememberFact(app, householdId, text, { memberId = null, mailId = null, id = randomUUID(), createdAt = app.nowIso() } = {}) {
  const fact = text.replace(/\s+/g, ' ').trim().slice(0, FACT_LENGTH);
  if (!fact) return { skipped: 'empty' };
  const known = factsOf(app.db, householdId);
  if (known.some((f) => f.text.toLowerCase() === fact.toLowerCase())) return { skipped: 'known' };
  if (known.length >= MAX_FACTS) return { skipped: 'full' };
  app.db.prepare('INSERT INTO mail_facts (id, household_id, text, member_id, mail_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, householdId, fact, memberId, mailId, createdAt);
  return { fact: { id, text: fact, created_at: createdAt } };
}

/** Removes one of the family's facts. Returns its row, or null when the family has no such fact. */
export function forgetFact(db, householdId, id) {
  const row = db.prepare('SELECT * FROM mail_facts WHERE id = ? AND household_id = ?').get(id, householdId);
  if (row) db.prepare('DELETE FROM mail_facts WHERE id = ?').run(id);
  return row ?? null;
}
