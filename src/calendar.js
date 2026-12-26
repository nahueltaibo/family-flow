import ICAL from 'ical.js';
import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { holidaySource, HOLIDAY_COLOR, regionFromPlaceName } from './holidays.js';
import { defaultDayTypes, rematerialize } from './tasks.js';
import { dateIn, zonedToUtc } from './time.js';
import { fetchForecast } from './weather.js';
import { isOnlineName, webLink } from '../web/place.js';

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
      location: event.location, link: event.link, notes: event.notes, allDay, start, end,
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

// Where calendars put the link to a call: the standard property, then Google's and Microsoft's own.
const CALL_PROPERTIES = ['conference', 'x-google-conference', 'x-microsoft-skypeteamsmeetingurl', 'x-microsoft-onlinemeetingexternallink'];

/**
 * An ICS event's online link. Google adds a call to in-person events too, so
 * one with a real place keeps its place, and its directions.
 */
function callLink(item) {
  if (item.location?.trim() && !isOnlineName(item.location)) return null;
  const links = CALL_PROPERTIES.flatMap((name) => item.component.getAllProperties(name)).map((p) => webLink(p.getFirstValue()));
  return links.find((link) => link && link.length <= 2000) ?? null;
}

function occurrence(uid, item, startTime, endTime, householdTz) {
  const title = item.summary?.trim() || 'Busy';
  const description = item.description || null;
  const link = callLink(item);
  if (startTime.isDate) {
    const start = startTime.toString().slice(0, 10);
    const end = endTime ? endTime.toString().slice(0, 10) : addDays(start, 1);
    return { uid, title, description, location: item.location || null, link, allDay: true, start, end: end > start ? end : addDays(start, 1) };
  }
  const start = instant(startTime, householdTz);
  const end = endTime ? instant(endTime, householdTz) : start;
  return { uid, title, description, location: item.location || null, link, allDay: false, start: new Date(start).toISOString(), end: new Date(Math.max(end, start)).toISOString() };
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
  const { timezone, holiday_region: region } = db.prepare('SELECT timezone, holiday_region FROM households WHERE id = ?').get(feed.household_id);
  const today = dateIn(timezone, app.now());
  const now = app.nowIso();
  try {
    const text = await downloadFeed(app, feed.url);
    let items = parseIcs(text, addDays(today, -FEED_PAST_DAYS), addDays(today, FEED_FUTURE_DAYS), timezone);
    if (feed.kind === 'holidays') items = items.filter((o) => o.allDay && holidaySource(region)?.keep(o));
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM feed_events WHERE feed_id = ?').run(feed.id);
      const insert = db.prepare('INSERT INTO feed_events (feed_id, uid, title, location, link, all_day, start, end) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      for (const o of items) insert.run(feed.id, o.uid, o.title, o.location, o.link, o.allDay ? 1 : 0, o.start, o.end);
      db.prepare('UPDATE feeds SET last_fetched_at = ?, last_ok_at = ?, last_error = NULL WHERE id = ?').run(now, now, feed.id);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    app.events.publish('events.changed', { householdId: feed.household_id, id: feed.id });
    syncFeedDays(app, feed.id);
    return { ok: true, count: items.length };
  } catch (err) {
    db.prepare('UPDATE feeds SET last_fetched_at = ?, last_error = ? WHERE id = ?').run(now, String(err.message).slice(0, 200), feed.id);
    return { ok: false, error: err.message };
  }
}

// --- Days off from feeds ------------------------------------------------------------

const DAY_OFF = /\b(PA|PD)[ -]?days?\b|\bprofessional (activity|development) days?\b|\bno school\b|\bschools? (is |are )?closed\b/i;
const BREAK = /\bbreak\b/i;
const MAX_BREAK_DAYS = 31;

/** What an all-day school event means for the days: 'dayOff', 'break', or null for an ordinary event. */
export function dayOffKind(title) {
  if (DAY_OFF.test(title)) return 'dayOff';
  if (BREAK.test(title)) return 'break';
  return null;
}

/** Puts today's tasks right after a day change, and tells open pages. */
function daysChanged(app, householdId, dates) {
  if (!dates.size) return;
  const { timezone } = app.db.prepare('SELECT timezone FROM households WHERE id = ?').get(householdId);
  const today = dateIn(timezone, app.now());
  if (dates.has(today)) rematerialize(app, householdId, today);
  app.events.publish('tasks.changed', { householdId });
}

/**
 * Makes the days this feed changes match its events, from today on. A day a
 * person changed is theirs: the feed never writes over it. Past days stay.
 */
export function syncFeedDays(app, feedId) {
  const { db } = app;
  const feed = db.prepare('SELECT * FROM feeds WHERE id = ?').get(feedId);
  if (!feed) return;
  const { timezone } = db.prepare('SELECT timezone FROM households WHERE id = ?').get(feed.household_id);
  const today = dateIn(timezone, app.now());
  const holidays = feed.kind === 'holidays';
  const members = db.prepare('SELECT * FROM feed_members WHERE feed_id = ?').all(feed.id);

  const wanted = new Map();
  if (feed.enabled && (holidays || feed.marks_days_off)) {
    for (const e of db.prepare('SELECT * FROM feed_events WHERE feed_id = ? AND all_day = 1 AND end > ? ORDER BY start').all(feed.id, today)) {
      const kind = holidays ? 'holiday' : dayOffKind(e.title);
      if (!kind) continue;
      const who = holidays ? [null] : members.filter((m) => (kind === 'break' ? m.breaks : m.pa_days)).map((m) => m.member_id);
      for (let d = e.start, n = 0; d < e.end && n < MAX_BREAK_DAYS; d = addDays(d, 1), n++) {
        // Weekends keep their own routines, even inside a break.
        if (d < today || !defaultDayTypes(d).includes('school')) continue;
        for (const memberId of who) {
          const key = `${d}|${memberId ?? ''}`;
          if (!wanted.has(key)) wanted.set(key, { date: d, memberId, uid: e.uid, note: e.title.slice(0, 80) });
        }
      }
    }
  }

  const changed = new Set();
  const types = JSON.stringify(['holiday']);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of db.prepare('SELECT * FROM day_overrides WHERE source_feed_id = ? AND date >= ?').all(feed.id, today)) {
      if (wanted.has(`${row.date}|${row.member_id ?? ''}`)) continue;
      db.prepare('DELETE FROM day_overrides WHERE id = ?').run(row.id);
      changed.add(row.date);
    }
    for (const w of wanted.values()) {
      const row = db.prepare("SELECT * FROM day_overrides WHERE household_id = ? AND date = ? AND IFNULL(member_id, '') = ?")
        .get(feed.household_id, w.date, w.memberId ?? '');
      if (!row) {
        db.prepare(`INSERT INTO day_overrides (id, household_id, date, member_id, types, note, created_at, source_feed_id, source_uid)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(randomUUID(), feed.household_id, w.date, w.memberId, types, w.note, app.nowIso(), feed.id, w.uid);
        changed.add(w.date);
      } else if (row.source_feed_id === feed.id && (row.note !== w.note || row.source_uid !== w.uid || row.types !== types)) {
        db.prepare('UPDATE day_overrides SET types = ?, note = ?, source_uid = ? WHERE id = ?').run(types, w.note, w.uid, row.id);
        changed.add(w.date);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  daysChanged(app, feed.household_id, changed);
}

/** Removes a feed and the days it changed from today on. Past days keep their type, as if a person set it. */
export function removeFeed(app, feed) {
  const { db } = app;
  const { timezone } = db.prepare('SELECT timezone FROM households WHERE id = ?').get(feed.household_id);
  const today = dateIn(timezone, app.now());
  const dates = new Set(db.prepare('SELECT date FROM day_overrides WHERE source_feed_id = ? AND date >= ?').all(feed.id, today).map((r) => r.date));
  db.prepare('DELETE FROM day_overrides WHERE source_feed_id = ? AND date >= ?').run(feed.id, today);
  db.prepare('UPDATE day_overrides SET source_feed_id = NULL, source_uid = NULL WHERE source_feed_id = ?').run(feed.id);
  db.prepare('DELETE FROM feeds WHERE id = ?').run(feed.id);
  daysChanged(app, feed.household_id, dates);
  app.events.publish('events.changed', { householdId: feed.household_id, id: feed.id });
}

/** Sets where the family's holidays come from, and swaps the holiday feed to match. */
export async function setHolidayRegion(app, householdId, region) {
  const { db } = app;
  const source = holidaySource(region);
  db.prepare('UPDATE households SET holiday_region = ? WHERE id = ?').run(source ? region : 'off', householdId);
  const old = db.prepare("SELECT * FROM feeds WHERE household_id = ? AND kind = 'holidays'").get(householdId);
  if (old && (!source || old.url !== source.url || old.name !== source.name)) removeFeed(app, old);
  if (!source) return { ok: true };
  let feed = db.prepare("SELECT * FROM feeds WHERE household_id = ? AND kind = 'holidays'").get(householdId);
  if (!feed) {
    const id = randomUUID();
    db.prepare(`INSERT INTO feeds (id, household_id, name, url, member_id, color, created_at, kind, marks_days_off)
      VALUES (?, ?, ?, ?, NULL, ?, ?, 'holidays', 1)`).run(id, householdId, source.name, source.url, HOLIDAY_COLOR, app.nowIso());
    feed = db.prepare('SELECT * FROM feeds WHERE id = ?').get(id);
  }
  return refreshFeed(app, feed);
}

/** Feed occurrences overlapping [from, to], in the API's shape. */
export function feedOccurrences(db, householdId, from, to, tz) {
  const rows = db.prepare(`SELECT fe.*, f.name AS feed_name, f.color, f.member_id FROM feed_events fe JOIN feeds f ON f.id = fe.feed_id
    WHERE f.household_id = ? AND f.enabled = 1`).all(householdId);
  const out = [];
  for (const r of rows) {
    const allDay = Boolean(r.all_day);
    const startDate = allDay ? r.start : dateIn(tz, Date.parse(r.start));
    const endDate = allDay ? addDays(r.end, -1) : dateIn(tz, Math.max(Date.parse(r.start), Date.parse(r.end) - 1));
    if (endDate < from || startDate > to) continue;
    out.push({
      key: `${r.feed_id}:${r.uid}:${r.start}`, feedId: r.feed_id, source: 'feed', feedName: r.feed_name, color: r.color,
      title: r.title, location: r.location, link: r.link, notes: null, allDay,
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
  // A family that picked its town before holidays existed gets its region from that town once.
  for (const h of app.db.prepare('SELECT id, location_name FROM households WHERE holiday_region IS NULL AND location_name IS NOT NULL').all()) {
    await setHolidayRegion(app, h.id, regionFromPlaceName(h.location_name));
  }
  for (const feed of app.db.prepare('SELECT * FROM feeds WHERE enabled = 1').all()) {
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
