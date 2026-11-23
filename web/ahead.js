import { api, h, whereLink } from './dom.js';

const WEATHER_ICON = { sun: '☀️', partly: '⛅', cloud: '☁️', rain: '🌧️', snow: '🌨️', storm: '⛈️' };
const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dayName = (date, opts) => new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { ...opts, timeZone: 'UTC' });

/** The Coming up cards: days to go, then what. Kids see their own birthday as "You turn 9". */
export async function comingUp(ctx, { limit = 6 } = {}) {
  const { items } = await api('/upcoming').catch(() => ({ items: [] }));
  if (!items.length) return null;
  const me = ctx.state.member;
  const label = (i) => {
    if (i.kind === 'birthday') return i.memberId === me.id ? (i.age ? `🎂 You turn ${i.age}` : '🎂 Your birthday') : `🎂 ${i.title}`;
    if (i.kind === 'dayoff') return i.date === i.endDate ? i.title : `${i.title} · to ${dayName(i.endDate, { month: 'short', day: 'numeric' })}`;
    return i.title;
  };
  return h('div', { class: 'coming-up', role: 'list', 'aria-label': 'Coming up' },
    items.slice(0, limit).map((i) => h('div', { class: 'soon', role: 'listitem' },
      h('span', { class: 'soon-n' }, i.daysAway === 0 ? 'Today' : String(i.daysAway), i.daysAway > 0 && h('small', {}, i.daysAway === 1 ? 'day' : 'days')),
      h('b', {}, label(i)))));
}

// Earlier events and done tasks fold away; these remember which ones were opened.
const openEarlier = new Set();

/** A day's label: its note if it has one, else school, holiday or weekend. A missed school day stands out. */
export function typeLabel(day) {
  const shared = day.overrides.find((o) => !o.memberId);
  const types = shared?.types ?? day.defaultTypes;
  const off = day.defaultTypes.includes('school') && !types.includes('school');
  const text = shared?.note || (types.includes('school') ? 'School' : types.includes('holiday') ? 'Holiday' : types.includes('weekend') ? 'Weekend' : off ? 'No school' : 'Day off');
  return { text, off };
}

/**
 * The next seven days side by side, today twice as wide. Each day starts with
 * its weather; events show where they are, since that's where someone drives.
 * `onlyFor` limits events to one person plus the whole family. `plain` keeps
 * locations as text, for the shared screen.
 */
export async function weekStrip(ctx, { onlyFor = null, plain = false } = {}) {
  const today = ctx.tasks.today;
  const to = addDays(today, 6);
  const tz = ctx.state.household.timezone;
  const [{ occurrences }, weather, { days }] = await Promise.all([
    api(`/events?from=${today}&to=${to}`),
    api('/weather').catch(() => ({ days: {} })),
    api(`/days?from=${today}&to=${to}`).catch(() => ({ days: [] })),
  ]);
  const time = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: tz });
  const colorOf = (o) => (o.source === 'feed' ? o.color : ctx.state.members.find((m) => m.id === o.memberIds[0])?.color ?? 'var(--accent)');
  const mine = (o) => !onlyFor || o.source === 'feed' || !o.memberIds.length || o.memberIds.includes(onlyFor);
  const now = Date.now();

  const column = (date, i) => {
    const isToday = i === 0;
    const w = weather.days?.[date];
    const day = days.find((d) => d.date === date);
    const type = day && typeLabel(day);
    const events = occurrences.filter((o) => o.startDate <= date && o.endDate >= date && mine(o))
      .sort((a, b) => Number(b.allDay) - Number(a.allDay) || (a.start ?? '').localeCompare(b.start ?? ''));
    const past = isToday ? events.filter((o) => !o.allDay && Date.parse(o.end) < now) : [];
    const shown = isToday && !openEarlier.has(date) ? events.filter((o) => !past.includes(o)) : events;
    const row = (o) => h('div', { class: `ahead-event${isToday ? ' big' : ''}` },
      h('span', { class: 'ahead-dot', style: `background:${colorOf(o)}`, 'aria-hidden': 'true' }),
      h('span', { class: 'ahead-text' },
        h('span', { class: 'ahead-title' }, o.allDay ? o.title : `${time(o.start)} ${o.title}`),
        whereLink(o.location, { plain, cls: 'ahead-where' })));
    return h('section', { class: `ahead-day${isToday ? ' today' : ''}`, 'aria-label': isToday ? 'Today' : dayName(date, { weekday: 'long' }) },
      h('b', { class: 'ahead-name' }, isToday ? 'Today' : dayName(date, { weekday: 'short', day: 'numeric' })),
      w && h('div', { class: 'ahead-weather' },
        h('span', { class: 'ahead-icon', 'aria-hidden': 'true' }, WEATHER_ICON[w.kind] ?? '·'),
        h('b', {}, `${w.hi}° / ${w.lo}°`),
        h('span', {}, isToday && weather.wear ? weather.wear.title : w.text)),
      type && h('span', { class: `ahead-type${type.off ? ' off' : ''}` }, type.text),
      past.length > 0 && h('button', {
        class: 'fold', type: 'button',
        onclick: () => { if (openEarlier.has(date)) openEarlier.delete(date); else openEarlier.add(date); ctx.rerender(); },
      }, openEarlier.has(date) ? `↑ ${past.length} earlier · hide` : `↑ ${past.length} earlier · show`),
      shown.map(row),
      !events.length && h('span', { class: 'muted small' }, 'Nothing planned'));
  };

  return h('div', { class: 'ahead' }, Array.from({ length: 7 }, (_, i) => column(addDays(today, i), i)));
}

/** Today's weather in one big line, with what to wear. */
export async function wearCard(ctx) {
  const weather = await api('/weather').catch(() => ({ days: {} }));
  const w = weather.days?.[ctx.tasks.today];
  if (!w) return null;
  return h('section', { class: 'panel wear-card' },
    h('span', { class: 'wear-icon', 'aria-hidden': 'true' }, WEATHER_ICON[w.kind] ?? '·'),
    h('span', {}, h('b', { class: 'big block' }, `${w.hi}° / ${w.lo}°`), h('span', { class: 'block' }, weather.wear?.title ?? w.text)));
}

/**
 * Today's events on a phone: earlier ones fold away, each shows where it is,
 * and the calendar is one tap away.
 */
export async function todayCard(ctx, { title = 'Today', onlyFor = null, weather = true, onAdd = null } = {}) {
  const today = ctx.tasks.today;
  const tz = ctx.state.household.timezone;
  const [{ occurrences }, forecast] = await Promise.all([
    api(`/events?from=${today}&to=${today}`),
    weather ? api('/weather').catch(() => ({ days: {} })) : { days: {} },
  ]);
  const time = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: tz });
  const colorOf = (o) => (o.source === 'feed' ? o.color : ctx.state.members.find((m) => m.id === o.memberIds[0])?.color ?? 'var(--accent)');
  const events = occurrences.filter((o) => !onlyFor || o.source === 'feed' || !o.memberIds.length || o.memberIds.includes(onlyFor))
    .sort((a, b) => Number(b.allDay) - Number(a.allDay) || (a.start ?? '').localeCompare(b.start ?? ''));
  const past = events.filter((o) => !o.allDay && Date.parse(o.end) < Date.now());
  const shown = openEarlier.has(today) ? events : events.filter((o) => !past.includes(o));
  const w = forecast.days?.[today];
  return h('section', { class: 'panel today-card' },
    h('h2', {}, title),
    h('div', { class: 'row' },
      h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => ctx.goSection('calendar') }, 'Calendar ›'),
      onAdd && h('button', { class: 'btn', type: 'button', onclick: onAdd }, 'Add an event')),
    w && h('div', { class: 'ahead-weather' },
      h('span', { class: 'ahead-icon', 'aria-hidden': 'true' }, WEATHER_ICON[w.kind] ?? '·'),
      h('b', {}, `${w.hi}° / ${w.lo}°`),
      h('span', {}, forecast.wear?.title ?? w.text)),
    past.length > 0 && h('button', {
      class: 'fold', type: 'button',
      onclick: () => { if (openEarlier.has(today)) openEarlier.delete(today); else openEarlier.add(today); ctx.rerender(); },
    }, `↑ ${past.length} earlier · ${openEarlier.has(today) ? 'hide' : 'show'}`),
    shown.map((o) => h('div', { class: 'ahead-event big' },
      h('span', { class: 'ahead-dot', style: `background:${colorOf(o)}`, 'aria-hidden': 'true' }),
      h('span', { class: 'ahead-text' },
        h('span', { class: 'ahead-title' }, o.allDay ? o.title : `${time(o.start)} ${o.title}`),
        whereLink(o.location, { cls: 'ahead-where' })))),
    !events.length && h('p', { class: 'muted' }, 'Nothing planned today.'));
}
