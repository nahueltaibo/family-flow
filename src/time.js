const formatters = new Map();

function formatter(tz) {
  if (!formatters.has(tz)) {
    formatters.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  return formatters.get(tz);
}

function parts(ms, tz) {
  const p = Object.fromEntries(formatter(tz).formatToParts(ms).map(({ type, value }) => [type, Number(value)]));
  return { y: p.year, m: p.month, d: p.day, hh: p.hour, mm: p.minute, ss: p.second };
}

const pad = (n) => String(n).padStart(2, '0');

/** The calendar date at `ms` in the household's time zone, as YYYY-MM-DD. */
export function dateIn(tz, ms) {
  const p = parts(ms, tz);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
}

function offset(ms, tz) {
  const p = parts(ms, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss) - Math.floor(ms / 1000) * 1000;
}

/**
 * A wall-clock time on a date in `tz`, as epoch ms. Rechecks the offset once, so
 * times on a daylight-saving change land on the right side of it.
 */
export function zonedToUtc(date, time, tz) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const first = guess - offset(guess, tz);
  const second = guess - offset(first, tz);
  return second;
}

/** 0 is Sunday, as in Date#getDay. */
export const weekdayOf = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();

export const DATE_PATTERN = '^\\d{4}-\\d{2}-\\d{2}$';
export const TIME_PATTERN = '^([01]\\d|2[0-3]):[0-5]\\d$';

export function isRealDate(date) {
  const d = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === date;
}
