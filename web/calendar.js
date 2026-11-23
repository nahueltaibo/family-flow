import { api, h, timeAgo } from './dom.js';
import { weekGrid } from './weekgrid.js';

const WEATHER_ICON = { sun: '☀️', partly: '⛅', cloud: '☁️', rain: '🌧️', snow: '🌨️', storm: '⛈️' };
const WEEKDAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekday = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();
const mondayOf = (date) => addDays(date, -((weekday(date) + 6) % 7));
const dayLabel = (date, opts = { weekday: 'short', month: 'short', day: 'numeric' }) => new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { ...opts, timeZone: 'UTC' });

// What the calendar shows survives redraws, like a live update or the 15 s tick.
const view = { mode: 'week', anchor: null, selected: null };

// What a new event starts with, from a dragged time slot or a day's name.
let draft = null;
export function startEvent(values) { draft = values; }
const wide = (ctx) => ctx.layout === 'laptop' || ctx.layout === 'wide';

let fieldCount = 0;
function field(label, input) {
  if (!input.matches('input, select, textarea')) return h('div', { class: 'field' }, h('span', {}, label), input);
  input.id = `cal-field-${++fieldCount}`;
  return h('div', { class: 'field' }, h('label', { htmlFor: input.id }, label), input);
}

const errorLine = () => h('p', { class: 'error', role: 'alert', hidden: true });
const showError = (line, err) => { line.textContent = err.message; line.hidden = false; };
const isParent = (ctx) => ['admin', 'parent'].includes(ctx.state.member.role);

// --- Weather ----------------------------------------------------------------------

export async function weatherCard(ctx) {
  const weather = await api('/weather');
  const today = ctx.tasks.today;
  const day = weather.days?.[today];
  if (!day) {
    if (ctx.state.member.role !== 'admin') return null;
    return h('section', { class: 'panel' }, h('h2', {}, 'Weather'), ctx.form === 'location' ? locationForm(ctx) : [
      h('p', { class: 'muted' }, weather.location ? `Waiting for the forecast for ${weather.location}.` : 'Set your town to see the weather and what to wear.'),
      h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm('location') }, weather.location ? 'Change town' : 'Set your town'),
    ]);
  }
  return h('section', { class: 'panel weather' },
    h('div', { class: 'row' },
      h('span', { class: 'weather-icon', 'aria-hidden': 'true' }, WEATHER_ICON[day.kind]),
      h('div', { class: 'grow' },
        h('b', { class: 'big' }, `${day.hi}° / ${day.lo}°`),
        h('span', { class: 'muted small block' }, `${day.text} · ${weather.location}`))),
    weather.wear && h('div', {}, h('b', {}, weather.wear.title), h('span', { class: 'muted small block' }, weather.wear.detail)),
    weather.alert && h('p', { class: 'alert' }, h('b', {}, weather.alert.title), ` · ${weather.alert.detail}`),
    ctx.state.member.role === 'admin' && (ctx.form === 'location' ? locationForm(ctx)
      : h('button', { class: 'btn btn-ghost small', type: 'button', onclick: () => ctx.openForm('location') }, 'Change town')));
}

function locationForm(ctx) {
  const query = h('input', { required: true, minLength: 2, maxLength: 80, placeholder: 'Toronto', autocomplete: 'address-level2' });
  const results = h('div');
  const error = errorLine();
  const pick = (place) => async () => {
    try {
      await api('/household/location', { method: 'PUT', body: { name: place.name, latitude: place.latitude, longitude: place.longitude, countryCode: place.countryCode, admin1: place.admin1 } });
      ctx.closeForm();
      await ctx.refresh();
    } catch (err) {
      showError(error, err);
    }
  };
  return h('form', {
    class: 'subform',
    onsubmit: async (event) => {
      event.preventDefault();
      error.hidden = true;
      try {
        const { places } = await api(`/places?q=${encodeURIComponent(query.value.trim())}`);
        results.replaceChildren(...(places.length
          ? places.map((p) => h('button', { class: 'btn place', type: 'button', onclick: pick(p) }, p.name))
          : [h('p', { class: 'muted small' }, 'No town by that name.')]));
      } catch (err) {
        showError(error, err);
      }
    },
  },
  field('Town or city', query),
  h('p', { class: 'muted small' }, 'The town is sent to Open-Meteo to get the forecast.'),
  h('div', { class: 'row' }, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Search'), h('button', { class: 'btn', type: 'button', onclick: () => { ctx.closeForm(); ctx.refresh(); } }, 'Cancel')),
  results, error);
}

// --- The calendar -----------------------------------------------------------------

function range(today) {
  view.anchor ??= today;
  view.selected ??= today;
  if (view.mode === 'week') {
    const from = mondayOf(view.anchor);
    return { from, to: addDays(from, 6) };
  }
  const first = `${view.anchor.slice(0, 7)}-01`;
  const next = addDays(first, 32).slice(0, 7);
  const last = addDays(`${next}-01`, -1);
  const from = mondayOf(first);
  return { from, to: addDays(mondayOf(last), 6) };
}

function timeText(o, tz) {
  if (o.allDay) return o.startDate === o.endDate ? 'All day' : `All day, until ${dayLabel(o.endDate)}`;
  const t = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: tz });
  return `${t(o.start)}–${t(o.end)}`;
}

function who(ctx, o) {
  if (o.source === 'feed') return o.feedName;
  if (!o.memberIds.length) return 'Everyone';
  return o.memberIds.map((id) => ctx.state.members.find((m) => m.id === id)?.name).filter(Boolean).join(', ');
}

function dots(ctx, o) {
  const colors = o.source === 'feed' ? [o.color] : o.memberIds.length
    ? o.memberIds.map((id) => ctx.state.members.find((m) => m.id === id)?.color).filter(Boolean)
    : ['var(--accent)'];
  return h('span', { class: 'dots', 'aria-hidden': 'true' }, colors.map((c) => h('span', { class: 'dot-sm', style: `background:${c}` })));
}

function eventRow(ctx, o, date) {
  const tz = ctx.state.household.timezone;
  const editable = isParent(ctx) && o.source === 'family';
  return h('div', { class: 'event' },
    dots(ctx, o),
    h('div', { class: 'grow' },
      h('b', {}, o.title, o.repeats ? h('span', { class: 'muted small', title: 'Repeats' }, ' ↻') : null),
      h('span', { class: 'muted small block' }, [timeText(o, tz), who(ctx, o), o.location].filter(Boolean).join(' · ')),
      o.notes && h('span', { class: 'small block' }, o.notes)),
    editable && h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm(`event:${o.eventId}:${date}`) }, 'Edit'));
}

const onDay = (occurrences, date) => occurrences.filter((o) => o.startDate <= date && o.endDate >= date);

export async function calendarPanel(ctx) {
  const today = ctx.tasks.today;
  const { from, to } = range(today);
  const [{ occurrences }, weather] = await Promise.all([api(`/events?from=${from}&to=${to}`), api('/weather').catch(() => ({ days: {} }))]);
  const parent = isParent(ctx);
  const move = (dir) => () => {
    view.anchor = view.mode === 'week' ? addDays(view.anchor, dir * 7) : addDays(`${view.anchor.slice(0, 7)}-15`, dir * 30);
    // The selected day, which new events start on, stays inside what's on screen.
    const showsToday = view.mode === 'week' ? mondayOf(view.anchor) === mondayOf(today) : view.anchor.slice(0, 7) === today.slice(0, 7);
    view.selected = showsToday ? today : view.mode === 'week' ? mondayOf(view.anchor) : `${view.anchor.slice(0, 7)}-01`;
    ctx.rerender();
  };
  const setMode = (mode) => () => { view.mode = mode; view.anchor = view.selected; ctx.rerender(); };
  const title = view.mode === 'week'
    ? (from.slice(0, 7) === to.slice(0, 7)
      ? `${dayLabel(from, { month: 'short', day: 'numeric' })}–${Number(to.slice(8))}`
      : `${dayLabel(from, { month: 'short', day: 'numeric' })} – ${dayLabel(to, { month: 'short', day: 'numeric' })}`)
    : dayLabel(`${view.anchor.slice(0, 7)}-15`, { month: 'long', year: 'numeric' });

  const formFor = ctx.form?.startsWith('event:') ? ctx.form : null;
  let editing = null;
  if (formFor && formFor !== 'event:new') {
    const [, id, date] = formFor.split(':');
    editing = { event: (await api(`/events/${id}`)).event, date };
  }

  const header = h('div', { class: 'row' },
    h('h2', { class: 'grow' }, 'Calendar'),
    h('div', { class: 'seg', role: 'group', 'aria-label': 'View' },
      h('button', { type: 'button', 'aria-pressed': String(view.mode === 'week'), onclick: setMode('week') }, 'Week'),
      h('button', { type: 'button', 'aria-pressed': String(view.mode === 'month'), onclick: setMode('month') }, 'Month')));
  const nav = h('div', { class: 'row' },
    h('button', { class: 'btn', type: 'button', 'aria-label': `Previous ${view.mode}`, onclick: move(-1) }, '‹'),
    h('b', { class: 'grow center-text nowrap' }, title),
    !(from <= today && today <= to) && h('button', { class: 'btn', type: 'button', onclick: () => { view.anchor = today; view.selected = today; ctx.rerender(); } }, 'Today'),
    h('button', { class: 'btn', type: 'button', 'aria-label': `Next ${view.mode}`, onclick: move(1) }, '›'));

  const dayHead = (date) => {
    const w = weather.days?.[date];
    return h('div', { class: `day-head${date === today ? ' today' : ''}` },
      h('b', {}, dayLabel(date)),
      w && h('span', { class: 'muted small', title: w.text }, `${WEATHER_ICON[w.kind]} ${w.hi}°`));
  };

  let body;
  if (view.mode === 'week' && wide(ctx)) {
    body = gridFor(ctx, from, today, occurrences, { onSlot: parent && ((slot) => { startEvent(slot); ctx.openForm('event:new'); }) });
  } else if (view.mode === 'week') {
    body = h('div', { class: 'week' }, Array.from({ length: 7 }, (_, i) => addDays(from, i)).map((date) => {
      const items = onDay(occurrences, date);
      return h('div', { class: 'week-day' }, dayHead(date),
        items.length ? items.map((o) => eventRow(ctx, o, date)) : h('span', { class: 'muted small' }, 'Nothing planned'));
    }));
  } else {
    const days = [];
    for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
    const month = view.anchor.slice(0, 7);
    body = [
      h('div', { class: 'month', role: 'grid', 'aria-label': title },
        ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => h('span', { class: 'month-head', role: 'columnheader' }, d)),
        days.map((date) => {
          const items = onDay(occurrences, date);
          return h('button', {
            type: 'button',
            class: `month-day${date.slice(0, 7) === month ? '' : ' other'}${date === today ? ' today' : ''}`,
            'aria-pressed': String(date === view.selected),
            'aria-label': `${dayLabel(date, { weekday: 'long', month: 'long', day: 'numeric' })}, ${items.length} ${items.length === 1 ? 'event' : 'events'}`,
            onclick: () => { view.selected = date; ctx.rerender(); },
          }, h('span', {}, String(Number(date.slice(8)))), h('span', { class: 'dots' }, items.slice(0, 4).map((o) => dots(ctx, o).firstChild)));
        })),
      h('div', { class: 'week-day' }, dayHead(view.selected),
        onDay(occurrences, view.selected).map((o) => eventRow(ctx, o, view.selected)),
        !onDay(occurrences, view.selected).length && h('span', { class: 'muted small' }, 'Nothing planned')),
    ];
  }

  return h('section', { class: 'panel' },
    header, nav,
    parent && (formFor === 'event:new' ? eventForm(ctx, null, view.selected)
      : ctx.form === 'feed:new' ? feedForm(ctx)
        : !editing && h('div', { class: 'row' },
          h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm('event:new') }, 'Add an event'),
          h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm('feed:new') }, 'Add a calendar'))),
    editing && eventForm(ctx, editing.event, editing.date),
    body,
    parent && await feedsSection(ctx));
}

const occurrenceDate = (o) => o.occurrenceDate ?? o.startDate;

function colorsOf(ctx, o) {
  if (o.source === 'feed') return [o.color];
  const colors = o.memberIds.map((id) => ctx.state.members.find((m) => m.id === id)?.color).filter(Boolean);
  return colors.length ? colors : ['var(--accent-soft, #dceef1)'];
}

function gridFor(ctx, from, today, occurrences, { onSlot, hourPx }) {
  const tz = ctx.state.household.timezone;
  return weekGrid({
    from, today, occurrences, tz, hourPx,
    colorsOf: (o) => colorsOf(ctx, o),
    labelOf: (o) => [o.title, timeText(o, tz), who(ctx, o)].filter(Boolean).join(', '),
    timeOf: (o) => timeText(o, tz),
    startOf: (o) => new Date(o.start).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: tz }),
    dayName: (date, long) => dayLabel(date, long ? { weekday: 'long', month: 'long', day: 'numeric' } : { weekday: 'short', day: 'numeric' }),
    onSlot: onSlot || null,
    onEvent: isParent(ctx) ? (o) => ctx.openForm(`event:${o.eventId}:${occurrenceDate(o)}`) : null,
  });
}

function eventForm(ctx, event, date) {
  const error = errorLine();
  const start = event ? null : draft;
  draft = null;
  date = start?.date ?? date;
  const title = h('input', { required: true, maxLength: 80, value: event?.title ?? start?.title ?? '', placeholder: 'Swim lesson', 'data-focus-key': 'event-title' });
  const people = h('div', { class: 'checks', role: 'group', 'aria-label': 'Who' },
    ctx.state.members.map((m) => h('label', { class: 'check' }, h('input', { type: 'checkbox', value: m.id, checked: event?.memberIds.includes(m.id) ?? false }), m.name)));
  const allDay = h('input', { type: 'checkbox', checked: event?.allDay ?? false });
  const startDate = h('input', { type: 'date', required: true, value: event?.startDate ?? date });
  const startTime = h('input', { type: 'time', value: event?.startTime ?? start?.startTime ?? '16:00' });
  const endDate = h('input', { type: 'date', required: true, value: event?.endDate ?? date });
  const endTime = h('input', { type: 'time', value: event?.endTime ?? start?.endTime ?? '17:00' });
  const freq = h('select', {}, [['', 'Doesn’t repeat'], ['daily', 'Every day'], ['weekly', 'Every week'], ['monthly', 'Every month'], ['yearly', 'Every year']]
    .map(([v, l]) => h('option', { value: v, selected: (event?.repeat?.freq ?? '') === v }, l)));
  const byday = h('div', { class: 'checks', role: 'group', 'aria-label': 'On' },
    [1, 2, 3, 4, 5, 6, 0].map((d) => h('label', { class: 'check' },
      h('input', { type: 'checkbox', value: WEEKDAY_CODES[d], checked: event?.repeat?.byday?.includes(WEEKDAY_CODES[d]) ?? false }), WEEKDAY_SHORT[d])));
  const until = h('input', { type: 'date', value: event?.repeat?.until ?? '' });
  const location = h('input', { maxLength: 120, value: event?.location ?? '' });
  const notes = h('textarea', { maxLength: 500, rows: 2 }, event?.notes ?? '');
  const countdown = h('input', { type: 'checkbox', checked: event?.countdown ?? false });
  const times = h('div', { class: 'times two' }, field('Starts', startTime), field('Ends', endTime));
  const weekly = field('On these days (none ticked means the start’s weekday)', byday);
  const untilField = field('Repeat until (optional)', until);
  const sync = () => {
    times.hidden = allDay.checked;
    weekly.hidden = freq.value !== 'weekly';
    untilField.hidden = !freq.value;
  };
  allDay.addEventListener('change', sync);
  freq.addEventListener('change', sync);
  // Moving the start date moves the end date with it, keeping the length.
  startDate.addEventListener('change', () => { if (endDate.value < startDate.value) endDate.value = startDate.value; });
  sync();

  const close = () => { ctx.closeForm(); return ctx.refresh(); };
  const run = (fn) => async () => {
    try {
      await fn();
      await close();
    } catch (err) {
      showError(error, err);
    }
  };
  return h('form', {
    class: 'subform',
    onsubmit: async (e) => {
      e.preventDefault();
      error.hidden = true;
      const days = [...byday.querySelectorAll('input:checked')].map((i) => i.value);
      const body = {
        title: title.value,
        memberIds: [...people.querySelectorAll('input:checked')].map((i) => i.value),
        allDay: allDay.checked,
        startDate: startDate.value,
        endDate: endDate.value,
        startTime: allDay.checked ? null : startTime.value,
        endTime: allDay.checked ? null : endTime.value,
        location: location.value || null,
        notes: notes.value || null,
        countdown: countdown.checked,
        repeat: freq.value ? { freq: freq.value, byday: freq.value === 'weekly' && days.length ? days : undefined, until: until.value || null } : null,
      };
      if (body.repeat && !body.repeat.byday) delete body.repeat.byday;
      try {
        await api(event ? `/events/${event.id}` : '/events', { method: event ? 'PATCH' : 'POST', body });
        await close();
      } catch (err) {
        showError(error, err);
      }
    },
  },
  h('b', {}, event ? (event.repeat ? 'Edit every time this repeats' : 'Edit event') : 'New event'),
  field('What', title), field('Who (none ticked means everyone)', people),
  h('label', { class: 'check' }, allDay, 'All day'),
  h('div', { class: 'times two' }, field('From', startDate), field('To', endDate)),
  times,
  field('Repeats', freq), weekly, untilField,
  field('Where', location), field('Notes', notes),
  h('label', { class: 'check' }, countdown, 'Count down to it on Today, like a birthday or a trip'),
  error,
  h('div', { class: 'row' },
    h('button', { class: 'btn btn-primary', type: 'submit' }, event ? 'Save' : 'Add'),
    h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'),
    event?.repeat && h('button', {
      class: 'btn btn-danger', type: 'button',
      onclick: () => confirm(`Remove “${event.title}” on ${dayLabel(date)} only?`) && run(() => api(`/events/${event.id}?date=${date}`, { method: 'DELETE' }))(),
    }, 'Delete this day'),
    event && h('button', {
      class: 'btn btn-danger', type: 'button',
      onclick: () => confirm(event.repeat ? `Delete every “${event.title}”?` : `Delete “${event.title}”?`) && run(() => api(`/events/${event.id}`, { method: 'DELETE' }))(),
    }, event.repeat ? 'Delete all' : 'Delete')));
}

// --- Calendar links -------------------------------------------------------------------

let feedsOpen = false;

function holidaysLine(ctx, holidays, act) {
  const admin = ctx.state.member.role === 'admin';
  const status = holidays.region
    ? (holidays.error ? `Couldn’t update: ${holidays.error}` : `${holidays.count} holidays · they become holiday days for everyone`)
    : 'Off. Set your town in Weather, or pick a region.';
  const region = h('select', { 'aria-label': 'Holiday region', disabled: !admin },
    h('option', { value: '' }, 'No holidays'),
    holidays.regions.map((r) => h('option', { value: r.code, selected: r.code === holidays.region }, r.name)));
  region.onchange = act(() => api('/household/holidays', { method: 'PUT', body: { region: region.value || null } }), region);
  return h('div', { class: 'item' },
    h('span', { class: 'dot-sm', style: 'background:#e8a33d', 'aria-hidden': 'true' }),
    h('div', { class: 'grow' },
      h('b', {}, 'Public holidays'),
      h('span', { class: `small block${holidays.error ? ' error' : ' muted'}` }, status)),
    region);
}

async function feedsSection(ctx) {
  const [{ feeds }, holidays] = await Promise.all([api('/feeds'), api('/household/holidays')]);
  const error = errorLine();
  const who = (id) => ctx.state.members.find((m) => m.id === id)?.name;
  const act = (fn, control) => async (event) => {
    const el = control ?? event.currentTarget;
    el.disabled = true;
    try {
      await fn();
      await ctx.refresh();
    } catch (err) {
      showError(error, err);
      el.disabled = false;
    }
  };
  const details = (f) => [
    f.host,
    f.mine ? 'added by you' : f.addedBy && `added by ${who(f.addedBy) ?? 'someone'}`,
    f.onlyMe && 'only its owner sees it',
    f.marksDaysOff && f.affects.length && `days off for ${f.affects.map((a) => who(a.memberId)).filter(Boolean).join(', ')}`,
  ].filter(Boolean).join(' · ');
  const replace = (f) => () => {
    const link = prompt(`New link for “${f.name}”`);
    return link ? api(`/feeds/${f.id}`, { method: 'PATCH', body: { url: link.trim().replace(/^webcal:/i, 'https:') } }) : Promise.resolve();
  };
  return h('details', { class: 'history', open: feedsOpen, ontoggle: (e) => { feedsOpen = e.currentTarget.open; } },
    h('summary', {}, `Calendars (${feeds.length + (holidays.region ? 1 : 0)})`),
    holidaysLine(ctx, holidays, act),
    feeds.map((f) => h('div', { class: `item${f.enabled ? '' : ' muted'}` },
      h('span', { class: 'dot-sm', style: `background:${f.color}`, 'aria-hidden': 'true' }),
      h('div', { class: 'grow' },
        h('b', {}, f.enabled ? f.name : `${f.name} (off)`),
        h('span', { class: 'muted small block' }, details(f)),
        h('span', { class: `small block${f.error ? ' error' : ' muted'}` }, f.error
          ? `Couldn’t update: ${f.error}`
          : `${f.count} events · updated ${f.lastOkAt ? timeAgo(f.lastOkAt) : 'never'}`)),
      h('div', { class: 'row' },
        f.enabled && h('button', { class: 'btn', type: 'button', onclick: act(() => api(`/feeds/${f.id}/refresh`, { method: 'POST' })) }, 'Update now'),
        f.mine && h('button', { class: 'btn', type: 'button', onclick: act(replace(f)) }, 'Replace link'),
        f.canSwitch && h('button', { class: 'btn', type: 'button', onclick: act(() => api(`/feeds/${f.id}`, { method: 'PATCH', body: { enabled: !f.enabled } })) }, f.enabled ? 'Turn off' : 'Turn on'),
        f.canSwitch && h('button', { class: 'btn btn-danger', type: 'button', onclick: (e) => confirm(`Remove “${f.name}”?`) && act(() => api(`/feeds/${f.id}`, { method: 'DELETE' }))(e) }, 'Remove')))),
    error);
}

// Google's own words for the steps, so a parent can follow them on the Google page.
const GOOGLE_STEPS = [
  'Open Google Calendar on a computer.',
  'Settings (the gear), then Settings.',
  'Under “Settings for my calendars”, pick your calendar.',
  'Open “Integrate calendar”.',
  'Copy “Secret address in iCal format” and paste it below.',
];

function feedForm(ctx) {
  const error = errorLine();
  const name = h('input', { required: true, maxLength: 60, placeholder: 'My Google calendar' });
  const url = h('input', { required: true, type: 'url', maxLength: 2000, placeholder: 'https://… or webcal://…' });
  const member = h('select', {}, h('option', { value: '' }, 'Everyone'), ctx.state.members.map((m) => h('option', { value: m.id, selected: m.id === ctx.state.member.id }, m.name)));
  const onlyMe = h('input', { type: 'checkbox' });
  const school = h('input', { type: 'checkbox' });
  const kids = ctx.state.members.filter((m) => m.role === 'kid');
  const affects = ctx.state.members.map((m) => ({
    member: m,
    pa: h('input', { type: 'checkbox', checked: m.role === 'kid', 'aria-label': `PA days for ${m.name}` }),
    breaks: h('input', { type: 'checkbox', checked: m.role === 'kid', 'aria-label': `Breaks for ${m.name}` }),
  }));
  const who = h('div', { class: 'field', hidden: true },
    h('span', {}, 'Whose days it changes'),
    affects.map((a) => h('div', { class: 'row' }, h('b', { class: 'grow' }, a.member.name),
      h('label', { class: 'check' }, a.pa, 'PA days'), h('label', { class: 'check' }, a.breaks, 'Breaks'))),
    h('p', { class: 'muted small' }, 'On those days they get a holiday, so school routines skip it. Weekends stay as they are. A day you change in the Days calendar always wins.'));
  school.onchange = () => {
    who.hidden = !school.checked;
    if (school.checked) {
      member.value = '';
      onlyMe.checked = false;
      if (!name.value) name.placeholder = 'School';
    }
  };
  const button = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Add');
  return h('form', {
    class: 'subform',
    onsubmit: async (e) => {
      e.preventDefault();
      error.hidden = true;
      button.disabled = true;
      button.textContent = 'Checking the link…';
      try {
        const chosen = ctx.state.members.find((m) => m.id === member.value);
        await api('/feeds', {
          method: 'POST',
          body: {
            name: name.value, url: url.value.replace(/^webcal:/i, 'https:'), memberId: member.value || null, color: chosen?.color ?? '#9aa6aa',
            onlyMe: onlyMe.checked, marksDaysOff: school.checked,
            affects: school.checked ? affects.filter((a) => a.pa.checked || a.breaks.checked).map((a) => ({ memberId: a.member.id, paDays: a.pa.checked, breaks: a.breaks.checked })) : [],
          },
        });
        feedsOpen = true;
        ctx.closeForm();
        await ctx.refresh();
      } catch (err) {
        showError(error, err);
        button.disabled = false;
        button.textContent = 'Add';
      }
    },
  },
  h('p', { class: 'muted small' }, 'Show another calendar here, read-only. Its link is kept private: nobody can see it again, you included.'),
  h('details', {}, h('summary', {}, 'Where’s my Google Calendar link?'), h('ol', { class: 'small' }, GOOGLE_STEPS.map((s) => h('li', {}, s)))),
  field('Name', name), field('Link', url), field('Whose calendar', member),
  h('label', { class: 'check' }, onlyMe, 'Only I can see its events'),
  kids.length > 0 && h('label', { class: 'check' }, school, 'It’s a school calendar: PA days and breaks change days'),
  who, error,
  h('div', { class: 'row' }, button, h('button', { class: 'btn', type: 'button', onclick: () => { ctx.closeForm(); ctx.refresh(); } }, 'Cancel')));
}
