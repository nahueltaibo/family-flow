import ICAL from 'ical.js';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { dateIn, zonedToUtc } from './time.js';
import { fetchForecast } from './weather.js';

export const FEED_PAST_DAYS = 31;
export const FEED_FUTURE_DAYS = 400;
const MAX_OCCURRENCES = 2000;
const MAX_FEED_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 3;

export const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);

function isValidZone(tz) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// --- Family events --------------------------------------------------------------

/** The dates a family event starts on inside [from, to], honouring its repeat rule and skipped dates. */
function startDates(event, from, to) {
  const span = daysBetween(event.start_date, event.end_date);
  // An event that started before the window can still overlap it.
  const earliest = addDays(from, -span);
  if (!event.rrule) return event.start_date >= earliest && event.start_date <= to ? [event.start_date] : [];
  const skipped = new Set(JSON.parse(event.exdates));
  const [y, m, d] = event.start_date.split('-').map(Number);
  const it = ICAL.Recur.fromString(event.rrule).iterator(ICAL.Time.fromData({ year: y, month: m, day: d, isDate: true }));
  const out = [];
  for (let i = 0, next = it.next(); next && i < MAX_OCCURRENCES; i++, next = it.next()) {
    const date = next.toString().slice(0, 10);
    if (date > to) break;
    if (date >= earliest && !skipped.has(date)) out.push(date);
  }
  return out;
}

/** Every occurrence of a family event that overlaps [from, to], as the API shows them. */
export function expandEvent(event, memberIds, from, to, tz) {
  const span = daysBetween(event.start_date, event.end_date);
  return startDates(event, from, to).map((date) => {
    const endDate = addDays(date, span);
    const allDay = !event.start_time;
    const start = allDay ? null : new Date(zonedToUtc(date, event.start_time, tz)).toISOString();
    const end = allDay ? null : new Date(zonedToUtc(endDate, event.end_time, tz)).toISOString();
    return {
      key: `${event.id}:${date}`, eventId: event.id, source: 'family', title: event.title,
      location: event.location, notes: event.notes, allDay, start, end,
      startDate: date, endDate, memberIds, repeats: Boolean(event.rrule), occurrenceDate: date,
    };
  });
}

// --- Calendar feeds (ICS) ---------------------------------------------------------

/**
 * An ICS time as a UTC instant. Uses the event's own TZID through the platform's
 * time zone data, so feeds without VTIMEZONE blocks still land right; floating
 * times are read in the family's zone.
 */
function instant(time, householdTz) {
  const tzid = time.timezone || time.zone?.tzid;
  const wall = { date: time.toString().slice(0, 10), clock: `${String(time.hour).padStart(2, '0')}:${String(time.minute).padStart(2, '0')}` };
  if (tzid === 'UTC' || tzid === 'Z' || time.zone === ICAL.Timezone.utcTimezone) {
    return Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute, time.second);
  }
  const zone = tzid && isValidZone(tzid) ? tzid : householdTz;
  return zonedToUtc(wall.date, wall.clock, zone) + time.second * 1000;
}

function occurrence(uid, item, startTime, endTime, householdTz) {
  const title = item.summary?.trim() || 'Busy';
  if (startTime.isDate) {
    const start = startTime.toString().slice(0, 10);
    const end = endTime ? endTime.toString().slice(0, 10) : addDays(start, 1);
    return { uid, title, location: item.location || null, allDay: true, start, end: end > start ? end : addDays(start, 1) };
  }
  const start = instant(startTime, householdTz);
  const end = endTime ? instant(endTime, householdTz) : start;
  return { uid, title, location: item.location || null, allDay: false, start: new Date(start).toISOString(), end: new Date(Math.max(end, start)).toISOString() };
}

/** Parses an ICS file into occurrences overlapping [from, to], expanding repeats and their exceptions. */
export function parseIcs(text, from, to, householdTz) {
  const root = new ICAL.Component(ICAL.parse(text));
  const vevents = root.getAllSubcomponents('vevent');
  const masters = new Map();
  const exceptions = [];
  for (const v of vevents) {
    const event = new ICAL.Event(v);
    if (event.isRecurrenceException()) exceptions.push(event);
    else masters.set(event.uid, event);
  }
  for (const ex of exceptions) masters.get(ex.uid)?.relateException(ex);

  const out = [];
  const inWindow = (o) => (o.allDay ? o.end > from && o.start <= to : o.end.slice(0, 10) >= addDays(from, -1) && o.start.slice(0, 10) <= addDays(to, 1));
  for (const [uid, event] of masters) {
    if (!event.startDate) continue;
    if (!event.isRecurring()) {
      const o = occurrence(uid, event, event.startDate, event.endDate, householdTz);
      if (inWindow(o)) out.push(o);
      continue;
    }
    const it = event.iterator();
    for (let i = 0, next = it.next(); next && i < MAX_OCCURRENCES; i++, next = it.next()) {
      if (next.toString().slice(0, 10) > to) break;
      const details = event.getOccurrenceDetails(next);
      // A cancelled instance is an exception with STATUS:CANCELLED.
      if (details.item.component.getFirstPropertyValue('status') === 'CANCELLED') continue;
      const o = occurrence(uid, details.item, details.startDate, details.endDate, householdTz);
      if (inWindow(o)) out.push(o);
    }
  }
  return out;
}

const PRIVATE_V4 = ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16'];
const v4 = (ip) => ip.split('.').reduce((n, part) => ((n << 8) >>> 0) + Number(part), 0) >>> 0;

/** Loopback, private, link-local and carrier-grade NAT (Tailscale) addresses. */
export function isPrivateAddress(address) {
  if (isIP(address) === 6) {
    const a = address.toLowerCase();
    const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return a === '::1' || a === '::' || /^f[cd]/.test(a) || /^fe[89ab]/.test(a);
  }
  return PRIVATE_V4.some((cidr) => {
    const [base, bits] = cidr.split('/');
    const mask = (~0 << (32 - Number(bits))) >>> 0;
    return (v4(address) & mask) === (v4(base) & mask);
  });
}

/** webcal:// becomes https://. Anything that isn't http(s) is refused. */
export function normalizeFeedUrl(raw) {
  let url;
  try {
    url = new URL(raw.trim().replace(/^webcal:\/\//i, 'https://'));
  } catch {
    return null;
  }
  return ['http:', 'https:'].includes(url.protocol) ? url : null;
}

/**
 * Feeds come from parents, but the server sits on the home network: a feed
 * must not be a way to reach the router or other home machines.
 */
export async function assertPublicHost(url, resolve = lookup) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : (await resolve(host, { all: true })).map((r) => r.address);
  if (!addresses.length || host === 'localhost' || addresses.some(isPrivateAddress)) {
    throw new Error('That address is on a private network. Use a public calendar link.');
  }
}

export async function downloadFeed(app, rawUrl) {
  let url = normalizeFeedUrl(rawUrl);
  if (!url) throw new Error('That isn’t a web address.');
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicHost(url, app.net.lookup);
    const res = await app.net.fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20_000), headers: { accept: 'text/calendar, */*' } });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location'), url);
      continue;
    }
    if (!res.ok) throw new Error(`The calendar answered ${res.status}.`);
    const text = await res.text();
    if (text.length > MAX_FEED_BYTES) throw new Error('That calendar is too big.');
    if (!text.includes('BEGIN:VCALENDAR')) throw new Error('That link isn’t a calendar (ICS) file.');
    return text;
  }
  throw new Error('Too many redirects.');
}

/** Fetches one feed and replaces its stored occurrences. Keeps the old ones if it fails. */
export async function refreshFeed(app, feed) {
  const { db } = app;
  const { timezone } = db.prepare('SELECT timezone FROM households WHERE id = ?').get(feed.household_id);
  const today = dateIn(timezone, app.now());
  const now = app.nowIso();
  try {
    const text = await downloadFeed(app, feed.url);
    const items = parseIcs(text, addDays(today, -FEED_PAST_DAYS), addDays(today, FEED_FUTURE_DAYS), timezone);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM feed_events WHERE feed_id = ?').run(feed.id);
      const insert = db.prepare('INSERT INTO feed_events (feed_id, uid, title, location, all_day, start, end) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const o of items) insert.run(feed.id, o.uid, o.title, o.location, o.allDay ? 1 : 0, o.start, o.end);
      db.prepare('UPDATE feeds SET last_fetched_at = ?, last_ok_at = ?, last_error = NULL WHERE id = ?').run(now, now, feed.id);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    app.events.publish('events.changed', { householdId: feed.household_id, id: feed.id });
    return { ok: true, count: items.length };
  } catch (err) {
    db.prepare('UPDATE feeds SET last_fetched_at = ?, last_error = ? WHERE id = ?').run(now, String(err.message).slice(0, 200), feed.id);
    return { ok: false, error: err.message };
  }
}

/** Feed occurrences overlapping [from, to], in the API's shape. */
export function feedOccurrences(db, householdId, from, to, tz) {
  const rows = db.prepare(`SELECT fe.*, f.name AS feed_name, f.color, f.member_id FROM feed_events fe JOIN feeds f ON f.id = fe.feed_id
    WHERE f.household_id = ?`).all(householdId);
  const out = [];
  for (const r of rows) {
    const allDay = Boolean(r.all_day);
    const startDate = allDay ? r.start : dateIn(tz, Date.parse(r.start));
    const endDate = allDay ? addDays(r.end, -1) : dateIn(tz, Math.max(Date.parse(r.start), Date.parse(r.end) - 1));
    if (endDate < from || startDate > to) continue;
    out.push({
      key: `${r.feed_id}:${r.uid}:${r.start}`, feedId: r.feed_id, source: 'feed', feedName: r.feed_name, color: r.color,
      title: r.title, location: r.location, notes: null, allDay,
      start: allDay ? null : r.start, end: allDay ? null : r.end,
      startDate, endDate, memberIds: r.member_id ? [r.member_id] : [], repeats: false,
    });
  }
  return out;
}

// --- Weather ----------------------------------------------------------------------

export async function refreshWeather(app, household) {
  if (household.latitude == null || household.longitude == null) return { ok: false, error: 'No location' };
  try {
    const raw = await fetchForecast(app.net.fetch, household);
    app.db.prepare(`INSERT INTO weather (household_id, fetched_at, data) VALUES (?, ?, ?)
      ON CONFLICT (household_id) DO UPDATE SET fetched_at = excluded.fetched_at, data = excluded.data`)
      .run(household.id, app.nowIso(), JSON.stringify(raw));
    app.events.publish('weather.changed', { householdId: household.id });
    return { ok: true };
  } catch (err) {
    app.log.warn({ err: err.message, household: household.id }, 'weather refresh failed');
    return { ok: false, error: err.message };
  }
}

const FEED_EVERY_MS = 15 * 60_000;
const WEATHER_EVERY_MS = 30 * 60_000;

/** One pass of outside refreshes: stale feeds and stale forecasts. */
export async function refreshOutside(app) {
  const now = app.now();
  const stale = (iso, every) => !iso || now - Date.parse(iso) >= every;
  for (const feed of app.db.prepare('SELECT * FROM feeds').all()) {
    if (stale(feed.last_fetched_at, FEED_EVERY_MS)) await refreshFeed(app, feed);
  }
  for (const h of app.db.prepare('SELECT h.*, w.fetched_at FROM households h LEFT JOIN weather w ON w.household_id = h.id WHERE h.latitude IS NOT NULL').all()) {
    if (stale(h.fetched_at, WEATHER_EVERY_MS)) await refreshWeather(app, h);
  }
}

export function startOutsideRefresher(app, everyMs = 60_000) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await refreshOutside(app);
    } catch (err) {
      app.log.error(err, 'outside refresh failed');
    } finally {
      running = false;
    }
  };
  run();
  const timer = setInterval(run, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
