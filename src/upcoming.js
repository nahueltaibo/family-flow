import { expandEvent } from './calendar.js';
import { defaultDayTypes } from './tasks.js';

const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);

/** The next time a birthday falls on or after `today`; 29 February lands on the 28th in other years. */
export function nextBirthday(birthday, today) {
  const [, m, d] = birthday.split('-');
  const on = (year) => {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return `${year}-${m}-${m === '02' && d === '29' && !leap ? '28' : d}`;
  };
  const year = Number(today.slice(0, 4));
  return on(year) >= today ? on(year) : on(year + 1);
}

/**
 * Days with no school that would normally have it, from the family's own day
 * changes, run together across weekends: "PD day", or "Winter break" for a stretch.
 */
export function daysOff(overrides, from, to) {
  const off = overrides
    .filter((o) => !o.member_id && o.date >= from && o.date <= to)
    .filter((o) => defaultDayTypes(o.date).includes('school') && !JSON.parse(o.types).includes('school'))
    .sort((a, b) => a.date.localeCompare(b.date));
  const runs = [];
  for (const o of off) {
    const last = runs.at(-1);
    // A gap of only a weekend still counts as the same break.
    if (last && daysBetween(last.endDate, o.date) <= 3 && [...Array(daysBetween(last.endDate, o.date) - 1).keys()]
      .every((i) => !defaultDayTypes(addDays(last.endDate, i + 1)).includes('school'))) {
      last.endDate = o.date;
      last.title ??= o.note;
    } else {
      runs.push({ date: o.date, endDate: o.date, title: o.note || null });
    }
  }
  return runs.map((r) => ({ kind: 'dayoff', title: r.title || (r.date === r.endDate ? 'No school' : 'No school for a while'), date: r.date, endDate: r.endDate }));
}

/**
 * What's coming in the next `days` days: birthdays, events marked to count
 * down to, and days off school. Soonest first.
 */
export function upcoming(app, householdId, today, days = 60) {
  const { db } = app;
  const to = addDays(today, days);
  const { timezone } = db.prepare('SELECT timezone FROM households WHERE id = ?').get(householdId);
  const items = [];

  for (const m of db.prepare('SELECT id, name, birthday FROM members WHERE household_id = ? AND birthday IS NOT NULL').all(householdId)) {
    const date = nextBirthday(m.birthday, today);
    if (date > to) continue;
    const age = Number(date.slice(0, 4)) - Number(m.birthday.slice(0, 4));
    items.push({ kind: 'birthday', title: `${m.name}’s birthday`, date, memberId: m.id, age: age > 0 && age < 130 ? age : null });
  }

  for (const e of db.prepare('SELECT * FROM events WHERE household_id = ? AND countdown = 1 AND start_date <= ?').all(householdId, to)) {
    const first = expandEvent(e, [], today, to, timezone)[0];
    if (first) items.push({ kind: 'event', title: e.title, date: first.startDate, endDate: first.endDate, eventId: e.id });
  }

  const overrides = db.prepare('SELECT * FROM day_overrides WHERE household_id = ? AND date BETWEEN ? AND ?').all(householdId, today, to);
  items.push(...daysOff(overrides, today, to));

  return items
    .map((i) => ({ ...i, daysAway: daysBetween(today, i.date) }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
}
