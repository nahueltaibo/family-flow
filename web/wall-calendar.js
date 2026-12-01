// The calendar on a shared screen, opened with no PIN: a week of rows, or a month with the picked day beside it.
import { h } from './dom.js';

const WEEK_CARDS = 5;
const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dayOf = (date) => new Date(`${date}T12:00:00Z`);
const fmt = (date, options) => dayOf(date).toLocaleDateString('en-US', { timeZone: 'UTC', ...options });
const deg = (n) => `${Math.round(n)}°`.replace('-', '−');
/** The Monday on or before `date`. */
const monday = (date) => addDays(date, -((dayOf(date).getUTCDay() + 6) % 7));
const firstOfMonth = (date) => `${date.slice(0, 7)}-01`;
const shiftMonth = (date, n) => {
  const d = dayOf(firstOfMonth(date));
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
};

/** The dates a view reads: one week, or the six weeks a month grid shows. */
export function rangeOf(kind, anchor) {
  const from = kind === 'week' ? monday(anchor) : monday(firstOfMonth(anchor));
  return { from, to: addDays(from, kind === 'week' ? 6 : 41) };
}

// The last range each view read. Offline, the calendar still opens what it knew.
const known = new Map();

/** Reads a range's events, or the last ones it knew for that range when the server is away. */
export async function loadRange(getJson, from, to) {
  const key = `${from}:${to}`;
  try {
    const { events } = await getJson(`/display/events?from=${from}&to=${to}`);
    known.set(key, events);
    return { events, failed: false };
  } catch {
    return { events: known.get(key) ?? null, failed: true };
  }
}

const onDay = (events, date) => (events ?? []).filter((e) => e.startDate <= date && e.endDate >= date);

function weatherLine(weather, date) {
  const w = weather?.days?.[date];
  return w ? `${w.text} · ${deg(w.hi)} / ${deg(w.lo)}` : '';
}

/** Who and where, as one muted line under an event's title. */
function whoWhere(e, members) {
  const who = e.memberIds.map((id) => members.get(id)?.name).filter(Boolean);
  const color = members.get(e.memberIds[0])?.color ?? e.color ?? 'var(--accent)';
  return h('span', { class: 'w' }, h('i', { style: `background:${color}` }), [who.length ? who.join(', ') : 'Everyone', e.location].filter(Boolean).join(' · '));
}

function header(cal, ctx, title) {
  const unit = cal.kind === 'week' ? 'week' : 'month';
  const step = (n) => (cal.kind === 'week' ? addDays(monday(cal.anchor), 7 * n) : shiftMonth(cal.anchor, n));
  return h('header', { class: 'cal-head' },
    h('button', { class: 'btn cal-back', type: 'button', onclick: ctx.onBack }, '‹ Dashboard'),
    h('h1', { class: 'display-font grow' }, title),
    h('nav', { class: 'vseg', 'aria-label': 'View' }, ['week', 'month'].map((k) => h('button', {
      type: 'button', 'aria-pressed': String(cal.kind === k), onclick: () => cal.kind !== k && ctx.onKind(k),
    }, k === 'week' ? 'Week' : 'Month'))),
    h('span', { class: 'cal-steps' },
      h('button', { class: 'wk', type: 'button', 'aria-label': `Last ${unit}`, onclick: () => ctx.onMove(step(-1)) }, '‹'),
      h('button', { class: 'wk', type: 'button', 'aria-label': `Next ${unit}`, onclick: () => ctx.onMove(step(1)) }, '›')),
    h('span', { class: 'left', 'data-left': '' }, `Back in ${ctx.left} s`));
}

function weekRows(cal, ctx) {
  const from = monday(cal.anchor);
  const rows = Array.from({ length: 7 }, (_, i) => addDays(from, i)).map((date) => {
    const events = onDay(cal.events, date);
    const today = date === ctx.today;
    const wx = [weatherLine(ctx.weather, date), today && 'today'].filter(Boolean).join(' · ');
    const card = (e) => {
      const past = !e.allDay && Date.parse(e.end) <= ctx.now;
      return h('div', { class: 'wev', 'data-past': past ? 'true' : null, 'data-start': e.allDay ? '' : e.start },
        h('span', { class: 't' }, e.allDay || e.startDate !== date ? 'All day' : ctx.clockText(Date.parse(e.start))),
        h('b', {}, e.title), whoWhere(e, ctx.members));
    };
    return h('section', { class: 'drow', 'aria-label': fmt(date, { weekday: 'long', month: 'long', day: 'numeric' }), 'data-today': today ? 'true' : null, 'data-empty': events.length ? null : 'true' },
      h('div', { class: 'dlab' }, h('b', {}, fmt(date, { weekday: 'short', day: 'numeric' }).replace(/(\d+) (\w+)/, '$2 $1')), wx && h('small', {}, wx),
        events.length > WEEK_CARDS && h('span', { class: 'morehint' }, `${events.length} events · swipe ›`)),
      events.length ? h('div', { class: 'evs' }, events.map(card)) : h('span', { class: 'none' }, 'Nothing planned'));
  });
  return h('main', { class: 'cal-week' }, rows);
}

function monthGrid(cal, ctx) {
  const month = cal.anchor.slice(0, 7);
  const from = monday(firstOfMonth(cal.anchor));
  const picked = cal.picked?.startsWith(month) ? cal.picked : (ctx.today.startsWith(month) ? ctx.today : firstOfMonth(cal.anchor));
  const cells = Array.from({ length: 42 }, (_, i) => addDays(from, i)).map((date) => {
    const events = onDay(cal.events, date);
    return h('button', {
      class: 'cell', type: 'button', 'data-out': date.slice(0, 7) !== month ? 'true' : null, 'data-today': date === ctx.today ? 'true' : null,
      'aria-pressed': String(date === picked), 'aria-label': `${fmt(date, { weekday: 'long', month: 'long', day: 'numeric' })}, ${events.length} ${events.length === 1 ? 'event' : 'events'}`,
      onclick: () => ctx.onPick(date),
    }, h('span', { class: 'n' }, String(dayOf(date).getUTCDate())),
    events.slice(0, 2).map((e) => h('span', { class: 'l' }, h('i', { style: `background:${ctx.members.get(e.memberIds[0])?.color ?? e.color ?? 'var(--accent)'}` }), e.title)),
    events.length > 2 && h('span', { class: 'more' }, `+${events.length - 2} more`));
  });
  const events = onDay(cal.events, picked);
  const wx = [picked === ctx.today && 'Today', weatherLine(ctx.weather, picked)].filter(Boolean).join(' · ');
  return h('main', { class: 'cal-month' },
    h('div', { class: 'mgrid', role: 'group', 'aria-label': fmt(firstOfMonth(cal.anchor), { month: 'long', year: 'numeric' }) },
      ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => h('span', { class: 'wd', 'aria-hidden': 'true' }, d)),
      cells),
    h('aside', { class: 'panel picked', 'aria-label': 'Picked day' },
      h('div', {}, h('h2', { class: 'display-font' }, fmt(picked, { weekday: 'long', month: 'long', day: 'numeric' })), wx && h('span', { class: 'muted small' }, wx)),
      !events.length && h('p', { class: 'muted' }, 'Nothing planned.'),
      h('div', { class: 'devs' }, events.map((e) => h('div', { class: 'dev' },
        h('span', { class: 't' }, e.allDay || e.startDate !== picked ? 'All day' : ctx.clockText(Date.parse(e.start))),
        h('span', {}, h('b', {}, e.title), whoWhere(e, ctx.members), e.notes && h('p', {}, e.notes)))))));
}

/** "Nov 23 to 29", or "Nov 30 to Dec 6" across a month's end. */
function weekTitle(anchor) {
  const from = monday(anchor);
  const to = addDays(from, 6);
  const sameMonth = from.slice(0, 7) === to.slice(0, 7);
  return `${fmt(from, { month: 'short', day: 'numeric' })} to ${sameMonth ? dayOf(to).getUTCDate() : fmt(to, { month: 'short', day: 'numeric' })}`;
}

/** The whole calendar page. `ctx` carries the dashboard's data and what each control does. */
export function calendarPage(cal, ctx) {
  const title = cal.kind === 'week' ? weekTitle(cal.anchor) : fmt(firstOfMonth(cal.anchor), { month: 'long', year: 'numeric' });
  const body = !cal.events && cal.failed ? h('main', { class: 'cal-week' }, h('p', { class: 'muted' }, 'Can’t load the calendar right now. It shows what it last knew once it has been opened online.'))
    : !cal.events ? h('main', { class: 'cal-week' }, h('p', { class: 'muted' }, 'Loading…'))
      : cal.kind === 'week' ? weekRows(cal, ctx) : monthGrid(cal, ctx);
  const page = h('div', { class: 'cal' }, header(cal, ctx, title),
    cal.failed && cal.events && h('p', { class: 'cal-stale', role: 'status' }, 'Offline: this is what the screen last knew.'),
    body);
  // Today's cards open scrolled to the next event, so a busy day shows what's coming.
  if (cal.kind === 'week' && cal.events) {
    requestAnimationFrame(() => {
      const row = page.querySelector('.drow[data-today="true"] .evs');
      const next = row && [...row.querySelectorAll('.wev')].find((c) => c.dataset.start && Date.parse(c.dataset.start) > ctx.now);
      if (next) row.scrollLeft = next.offsetLeft - row.offsetLeft;
    });
  }
  return page;
}
