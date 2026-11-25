// The wall display: shows the family's day, takes no input, and keeps itself current.
// It runs for days on a Pi Zero W, so it redraws once a minute or when the family changes something.
import { avatarText, h, useMembers } from './dom.js';

const STAGE = { width: 1422, height: 800 };
const DEVICE_NAME = 'Wall display';
// The stream says when something changed; the poll catches the weather and a missed notice.
const POLL_MS = 5 * 60_000;
const JOIN_POLL_MS = 4000;
const RETRY_MS = 30_000;
// A burst of changes, like ticking three tasks, becomes one fetch.
const SETTLE_MS = 1500;
const EVENTS_SHOWN = 5;
const JOBS_SHOWN = 3;
const DAY_EVENTS = 3;
const NEXT_SOON_MIN = 180;
// Reloads at this hour for new code and a clean page, but only when the server answers.
const RELOAD_HOUR = 3;

const stage = document.getElementById('stage');
const view = {
  mode: 'boot', session: null, data: null, lastOk: null, down: false,
  stream: null, pollTimer: null, waitTimer: null, settleTimer: null,
};

function fit() {
  const scale = Math.min(window.innerWidth / STAGE.width, window.innerHeight / STAGE.height);
  document.documentElement.style.setProperty('--fit', String(Math.round(scale * 1000) / 1000));
}

async function getJson(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api/v1${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? `Request failed (${res.status})`), { status: res.status });
  return data;
}

// --- Time, in the family's zone --------------------------------------------------

const zone = () => view.data?.household.timezone ?? view.session?.household?.timezone ?? undefined;
const hhmm = (ms, tz = zone()) => new Date(ms).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** 07:30 shows as 7:30, like the design. */
const clockText = (ms = Date.now()) => hhmm(ms).replace(/^0(\d)/, '$1');
const dateIn = (ms, tz = zone()) => new Date(ms).toLocaleDateString('en-CA', { timeZone: tz });
const longDate = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' });
const shortDay = (date) => {
  const d = new Date(`${date}T12:00:00Z`);
  return `${d.toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short' })} ${d.getUTCDate()}`;
};
const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const deg = (n) => `${Math.round(n)}°`.replace('-', '−');

/** True between the family's night start and night end. */
function isNight(now = Date.now()) {
  const { nightStart: start, nightEnd: end } = view.data.household;
  const t = hhmm(now);
  return start <= end ? t >= start && t < end : t >= start || t < end;
}

/** The admin's per-device theme wins; otherwise day is light and night is dark. */
function applyTheme(night) {
  const pick = view.session?.device?.theme;
  document.documentElement.dataset.theme = pick === 'light' || pick === 'dark' ? pick : night ? 'dark' : 'light';
}

// --- Small pieces ----------------------------------------------------------------------

const membersById = () => new Map(view.data.members.map((m) => [m.id, m]));
const avatar = (m, label = true) => h('span', { class: 'avatar', style: `background:${m.color}`, ...(label ? { role: 'img', 'aria-label': m.name } : { 'aria-hidden': 'true' }) }, avatarText(m));

function dots(memberIds, color) {
  const byId = membersById();
  const colors = memberIds.map((id) => byId.get(id)?.color).filter(Boolean);
  // Nobody's and no colour of its own: the family's colour, as the app shows it.
  if (!colors.length) colors.push(color ?? 'var(--accent)');
  return h('span', { class: 'dots', 'aria-hidden': 'true' }, colors.slice(0, 4).map((c) => h('span', { style: `background:${c}` })));
}

const svg = (paths, size = 24, cls = '') => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  el.setAttribute('width', size);
  el.setAttribute('height', size);
  el.setAttribute('viewBox', '0 0 24 24');
  el.setAttribute('aria-hidden', 'true');
  el.setAttribute('class', `icon ${cls}`);
  el.innerHTML = paths;
  return el;
};
const ICONS = {
  sun: '<circle cx="12" cy="12" r="4.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  cloud: '<path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M7 18h10a4 4 0 0 0 .5-8 6 6 0 0 0-11.4 1.5A3.3 3.3 0 0 0 7 18z"/>',
  rain: '<path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M7 15h10a4 4 0 0 0 .5-8 6 6 0 0 0-11.4 1.5A3.3 3.3 0 0 0 7 15z"/><path stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M8 18l-1 3M12 18l-1 3M16 18l-1 3"/>',
  snow: '<path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M7 15h10a4 4 0 0 0 .5-8 6 6 0 0 0-11.4 1.5A3.3 3.3 0 0 0 7 15z"/><path stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M8 19v.01M12 20v.01M16 19v.01"/>',
  alert: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M12 3l10 18H2z"/><path stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M12 10v5M12 18v.01"/>',
  pin: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5" fill="currentColor"/>',
  offline: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M2 8.5a15 15 0 0 1 20 0M5.5 12a10 10 0 0 1 13 0M9 15.5a5 5 0 0 1 6 0M3 3l18 18"/><circle cx="12" cy="19" r="1" fill="currentColor"/>',
};
// The app's state icons, so a lane reads like the family screen's.
const STATE_PATHS = {
  done: 'M5 12.5l4.5 4.5L19 7.5',
  waiting: 'M7 3h10M7 21h10M8 3v3l4 6-4 6v3M16 3v3l-4 6 4 6v3',
  later: 'M12 3a9 9 0 110 18 9 9 0 010-18zM12 7v5l3 2',
  missed: 'M6 6l12 12M18 6L6 18',
};
/** A state's icon beside its words. The words still say the state. */
const stateLine = (kind, text, cls) => h('span', { class: `state-line ${cls}${kind ? ` is-${kind}` : ''}` },
  kind && svg(`<path d="${STATE_PATHS[kind]}"/>`, 18, 'state-icon'), text);
const weatherIcon = (kind) => ICONS[{ clear: 'sun', sun: 'sun', rain: 'rain', storm: 'rain', snow: 'snow' }[kind] ?? 'cloud'];

const onDay = (date) => view.data.events.filter((e) => e.startDate <= date && e.endDate >= date);
/** "5:30 PM" in the family's zone, as the family screen writes an event's time. */
const eventClock = (ms) => new Date(ms).toLocaleTimeString('en-US', { timeZone: zone(), hour: 'numeric', minute: '2-digit' });
const timeOf = (e, date) => (e.allDay || e.startDate !== date ? 'All day' : eventClock(Date.parse(e.start)));
const minutesAgo = (ms) => Math.max(0, Math.round((Date.now() - ms) / 60_000));

// --- Day: the family screen's grid, read-only ------------------------------------------

const greeting = (now) => {
  const hour = Number(hhmm(now).slice(0, 2));
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
};
/** "In 2 h 50 min", the family screen's chip on the next event. */
const inText = (min) => (min < 60 ? `In ${min} min` : `In ${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`);
/** "Closes in 9 h 20 min", as the family screen writes a task's or job's time left. */
const closesIn = (iso, now) => {
  const m = Math.max(1, Math.ceil((Date.parse(iso) - now) / 60_000));
  // No break inside "9 h 8 min": it wraps whole.
  return `Closes in ${m >= 60 ? `${Math.floor(m / 60)}\u00a0h\u00a0${m % 60}\u00a0min` : `${m}\u00a0min`}`;
};

function well(now) {
  const { today, weather, jobs, days } = view.data;
  const forecast = weather?.days?.[today];
  const label = days.find((d) => d.date === today);
  return h('aside', { class: 'well', 'aria-label': 'Now' },
    h('div', {},
      h('div', { class: 'display-font num clock', 'data-clock': '' }, clockText(now)),
      h('div', { class: 'date' }, longDate(today)),
      label && h('span', { class: `chip${label.off ? '' : ' chip-accent'}` }, label.text === 'School' ? 'School day' : label.text)),
    forecast && h('div', { class: 'card weather' },
      svg(weatherIcon(forecast.kind), 40),
      h('div', {},
        h('div', { class: 'display-font num temp' }, deg(weather.current ?? forecast.hi)),
        h('div', { class: 'muted small' }, `${forecast.text} · high ${deg(forecast.hi)}, low ${deg(forecast.lo)}`))),
    weather?.wear && h('div', { class: 'card' },
      h('div', { class: 'eyebrow' }, 'What to wear'),
      h('div', { class: 'wear' }, weather.wear.title),
      h('div', { class: 'muted small' }, weather.wear.detail)),
    weather?.alert && h('div', { class: 'alert', role: 'note' },
      svg(ICONS.alert, 22, 'alert-icon'),
      h('div', {}, h('div', { class: 'alert-title' }, weather.alert.title), h('div', { class: 'small' }, weather.alert.detail))),
    jobs.length > 0 && jobBoard(now));
}

/** The jobs on offer today. A wall can't take one, so it only says who can and who has it. */
function jobBoard(now) {
  const { jobs } = view.data;
  const byId = membersById();
  const name = (id) => byId.get(id)?.name ?? 'Someone';
  const open = jobs.filter((j) => !j.holderId);
  const who = (j) => (j.holderId ? `${name(j.holderId)} has it` : j.takerIds.length === 1 ? `For ${name(j.takerIds[0])}` : j.claim === 'each' ? 'Each kid' : 'Any kid');
  const shown = jobs.length > JOBS_SHOWN ? jobs.slice(0, JOBS_SHOWN - 1) : jobs;
  return h('section', { class: 'card jobs', 'aria-label': 'Job board' },
    h('div', { class: 'eyebrow' }, `Job board · ${open.length} open`),
    shown.map((j) => h('div', { class: 'job', 'data-taken': j.holderId ? 'true' : null },
      h('span', { class: 'job-text' },
        h('b', { class: 'clip' }, j.title),
        h('small', {}, [who(j), closesIn(j.expiresAt, now), !j.holderId && !j.takerIds.length && 'tasks first'].filter(Boolean).join(' · '))),
      h('span', { class: 'points' }, `★ ${j.reward}`))),
    jobs.length > shown.length && h('div', { class: 'muted small' }, `+${jobs.length - shown.length} more`));
}

function offlineBanner() {
  return h('div', { class: 'offline', role: 'status' },
    svg(ICONS.offline, 26, 'warn'),
    h('span', { class: 'offline-body' },
      h('span', { class: 'offline-title' }, `Can’t reach Family Flow since ${clockText(view.lastOk)}`),
      h('span', { class: 'muted small' }, 'Showing what it knew then. It reconnects by itself.')),
    h('span', { class: 'display-font num offline-age' }, `${Math.max(1, minutesAgo(view.lastOk))} min old`));
}

function head(now) {
  const { household, countdowns } = view.data;
  return h('header', { class: 'head' },
    h('div', { class: 'hello' }, h('span', { class: 'muted small' }, household.name), h('h1', {}, greeting(now))),
    view.down ? offlineBanner() : [
      countdowns.length > 0 && h('div', { class: 'counts', role: 'list', 'aria-label': 'Coming up' }, countdowns.map((c) => h('div', { class: 'count', role: 'listitem' },
        h('b', { class: 'num' }, String(c.daysAway)),
        h('span', {}, `${c.daysAway === 1 ? 'day' : 'days'} to`, h('br'), c.title)))),
      h('span', { class: 'live', role: 'status' }, `Updated ${clockText(view.lastOk)}`),
    ]);
}

const asOf = () => view.down && h('span', { class: 'as-of' }, ` as of ${clockText(view.lastOk)}`);

function todayPanel(now) {
  const { today } = view.data;
  const all = onDay(today);
  const past = (e) => !e.allDay && Date.parse(e.end) <= now;
  const next = all.find((e) => !e.allDay && e.startDate === today && Date.parse(e.start) > now);
  // Too many to fit: the earliest finished ones go first.
  let shown = all;
  while (shown.length > EVENTS_SHOWN && shown.some(past)) shown = shown.filter((e) => e !== shown.find(past));
  const hidden = shown.length > EVENTS_SHOWN ? shown.length - (EVENTS_SHOWN - 1) : 0;
  if (hidden) shown = shown.slice(0, EVENTS_SHOWN - 1);
  const soon = next && Math.round((Date.parse(next.start) - now) / 60_000);
  return h('section', { class: 'panel', 'aria-label': 'Today' },
    h('h2', {}, 'Today', asOf()),
    all.length === 0 && h('p', { class: 'empty' }, 'Nothing on the calendar today.'),
    shown.map((e) => h('div', { class: 'ev', 'data-past': past(e) ? 'true' : null, 'data-next': e === next && !view.down ? 'true' : null },
      h('span', { class: 'ev-time' }, timeOf(e, today)),
      h('span', { class: 'ev-body' },
        h('span', { class: 'ev-title' }, dots(e.memberIds, e.color), h('span', { class: 'wrap2' }, e.title)),
        e.location && h('span', { class: 'ev-meta' }, svg(ICONS.pin, 14), h('span', { class: 'clip' }, e.location))),
      e === next && !view.down && soon <= NEXT_SOON_MIN ? h('span', { class: 'chip chip-accent' }, inText(soon)) : h('span'))),
    hidden > 0 && h('p', { class: 'more' }, `+${hidden} more`));
}

/** One task in a lane: what's left to tick, waiting for a parent, or missed. */
function taskRow(t, now) {
  const s = t.state === 'done' ? 'wait' : t.state;
  const when = s === 'wait' ? ['waiting', 'Waiting for a parent'] : s === 'missed' ? ['missed', 'Missed'] : [null, closesIn(t.expiresAt, now)];
  return h('div', { class: 'tk', 'data-s': s },
    h('span', { class: 'tk-title wrap2' }, t.kind === 'optional' ? `Job: ${t.title}` : t.title),
    stateLine(when[0], when[1], 'tk-when'));
}

const ORDER = ['open', 'wait', 'missed'];

/** A kid's lane: their open tasks first, then a count of what comes later and what's done. */
function lane(k, m, now) {
  const later = k.tasks.filter((t) => t.state === 'upcoming');
  const done = k.tasks.filter((t) => t.state === 'done' && !t.waiting);
  const rank = (t) => ORDER.indexOf(t.waiting ? 'wait' : t.state);
  const rest = k.tasks.filter((t) => !later.includes(t) && !done.includes(t)).sort((a, b) => rank(a) - rank(b));
  const pct = k.total ? Math.round((k.done / k.total) * 100) : 0;
  return h('section', { class: 'lane', 'aria-label': m.name, 'data-member': m.id },
    h('header', { class: 'lane-head' },
      h('span', { class: 'ring', style: `--p:${pct}` }, avatar(m, false)),
      // In a narrow lane the count wraps under the name instead of cutting it.
      h('span', { class: 'lane-who' }, h('b', { class: 'lane-name' }, m.name), k.total > 0 && h('b', { class: 'lane-count' }, `${k.done} of ${k.total}`)),
      h('span', { class: 'points' }, `★ ${k.points}`)),
    rest.map((t) => taskRow(t, now)),
    // A wall can't be tapped: what comes later and what's done are counts, not folds.
    (later.length > 0 || done.length > 0) && h('div', { class: 'tallies' },
      later.length > 0 && stateLine('later', `${later.length} upcoming`, 'tally'),
      done.length > 0 && stateLine('done', `${done.length} completed`, 'tally good')),
    !k.tasks.length && h('p', { class: 'muted small' }, 'Nothing today.'));
}

/** Up to three lanes across; past that, two rows. */
const laneCols = (n) => (n <= 3 ? Math.max(n, 1) : Math.min(3, Math.ceil(n / 2)));

function tasksPanel(now) {
  const byId = membersById();
  const kids = view.data.kids.filter((k) => byId.has(k.memberId));
  return h('section', { class: 'panel tasks', 'aria-label': 'Tasks' },
    h('h2', {}, 'Tasks', asOf()),
    kids.length === 0 && h('p', { class: 'empty' }, 'No kids’ tasks today.'),
    kids.length > 0 && h('div', { class: 'lanes', style: `--cols:${laneCols(kids.length)}` }, kids.map((k) => lane(k, byId.get(k.memberId), now))));
}

/**
 * A wall can't scroll, so a lane too full for its box drops its last task rows
 * for a count. Measured after layout, once per draw.
 */
function fitLanes() {
  for (const el of stage.querySelectorAll('.lane')) {
    const rows = [...el.querySelectorAll('.tk')];
    if (el.scrollHeight <= el.clientHeight + 1 || !rows.length) continue;
    // Open ones go first, from the bottom: a missed task or one waiting for a parent stays in sight.
    const open = rows.filter((r) => r.dataset.s === 'open');
    const rest = rows.filter((r) => r.dataset.s !== 'open');
    const more = h('p', { class: 'more' });
    rows.at(-1).after(more);
    let cut = 0;
    while (el.scrollHeight > el.clientHeight + 1 && (open.length || rest.length)) {
      (open.length ? open.pop() : rest.pop()).remove();
      cut += 1;
      more.textContent = `+${cut} more`;
    }
  }
}

function dayCard(date) {
  const { weather, days } = view.data;
  const w = weather?.days?.[date];
  const label = days.find((d) => d.date === date);
  const events = onDay(date);
  const room = events.length > DAY_EVENTS ? DAY_EVENTS - 1 : DAY_EVENTS;
  const note = [label && (label.off || label.text !== 'School') && label.text, w?.text].filter(Boolean).join(' · ');
  return h('section', { class: 'day-card', 'aria-label': longDate(date).split(',')[0] },
    h('header', {}, h('b', {}, shortDay(date)), w && h('span', { class: 'muted small num' }, `${deg(w.hi)} / ${deg(w.lo)}`)),
    note && h('span', { class: 'day-note' }, w && svg(weatherIcon(w.kind), 16), h('span', { class: 'clip' }, note)),
    events.slice(0, room).map((e) => h('span', { class: 'day-ev' },
      dots(e.memberIds, e.color),
      h('span', { class: 'clip' }, e.allDay || e.startDate !== date ? e.title : `${e.title} · ${timeOf(e, date)}`))),
    events.length > room && h('span', { class: 'muted small' }, `+${events.length - room} more`),
    !events.length && h('span', { class: 'muted small' }, 'Nothing planned'));
}

const dayView = (now) => h('div', { class: 'day' }, well(now),
  h('main', { class: 'main' }, head(now),
    h('div', { class: 'mid' }, todayPanel(now), tasksPanel(now)),
    h('div', { class: 'days' }, [1, 2, 3, 4, 5].map((n) => dayCard(addDays(view.data.today, n))))));

// --- Night -------------------------------------------------------------------------

function nightView(now) {
  const { today, weather, kids } = view.data;
  const byId = membersById();
  const tomorrow = addDays(today, 1);
  const w = weather?.days?.[tomorrow];
  const events = onDay(tomorrow);
  const now0 = weather?.current;
  return h('div', { class: 'night' },
    h('section', { class: 'night-left' },
      h('div', {},
        h('div', { class: 'display-font num night-clock', 'data-clock': '' }, clockText(now)),
        h('div', { class: 'muted night-date' }, [longDate(today), now0 != null && `${deg(now0)} now`].filter(Boolean).join(' · ')),
        view.down && h('div', { class: 'night-status', role: 'status' }, `Can’t reach Family Flow since ${clockText(view.lastOk)}. It reconnects by itself.`)),
      kids.length > 0 && h('div', { style: 'display:flex;flex-direction:column;gap:14px' },
        h('div', { class: 'eyebrow' }, 'Today, done'),
        h('div', { class: 'night-kids' }, kids.filter((k) => byId.has(k.memberId)).map((k) => {
          const m = byId.get(k.memberId);
          const allDone = k.total > 0 && k.done === k.total;
          return h('div', { class: 'panel night-kid' }, avatar(m, false),
            h('span', { style: 'display:flex;flex-direction:column;min-width:0' },
              h('span', { style: 'font-size:18px;font-weight:600' }, allDone ? `${m.name}, all ${k.total} done` : `${m.name}, ${k.done} of ${k.total}`),
              h('span', { class: 'small', style: allDone ? 'color:var(--good)' : 'color:var(--ink-muted)' },
                [`★ ${k.points}`, k.missed ? `${k.missed} missed` : null].filter(Boolean).join(' · '))));
        })))),
    h('aside', { class: 'night-right' },
      h('section', { class: 'panel section', style: 'flex:1', 'aria-label': 'Tomorrow' },
        h('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:12px' },
          h('h2', {}, 'Tomorrow'),
          w && h('span', { class: 'muted num small clip' }, `${w.text} · ${deg(w.hi)} / ${deg(w.lo)}`)),
        events.length === 0 && h('p', { class: 'empty' }, 'Nothing on the calendar.'),
        events.slice(0, EVENTS_SHOWN).map((e) => h('div', { class: 'event' },
          h('span', { class: 'event-time' }, timeOf(e, tomorrow)),
          h('span', { style: 'min-width:0' }, h('span', { class: 'event-title' }, h('span', { class: 'clip' }, e.title)),
            (e.memberIds.length > 0 || e.location) && h('span', { class: 'event-meta' }, dots(e.memberIds, e.color), e.location && h('span', { class: 'clip' }, e.location))))),
        events.length > EVENTS_SHOWN && h('p', { class: 'more' }, `+${events.length - EVENTS_SHOWN} more`))));
}

// --- Pairing and messages ---------------------------------------------------------------

function frame(main, status) {
  return h('div', { class: 'pair' },
    h('header', { class: 'pair-head' },
      h('span', { class: 'display-font pair-brand' }, 'Family Flow'),
      h('span', { class: 'display-font num pair-clock', 'data-clock': '' }, clockText())),
    main,
    status && h('footer', { class: 'pair-status', role: 'status' }, h('span', { class: 'status-dot', 'data-down': view.down ? 'true' : null }), status));
}

function pairView(join) {
  const left = Math.max(1, Math.ceil((Date.parse(join.expiresAt) - Date.now()) / 60_000));
  return frame(h('main', { class: 'pair-main' },
    h('section', {},
      h('h1', { class: 'pair-title' }, 'Set up this display'),
      h('p', { class: 'pair-lead' }, 'It shows the family’s day and nothing else. An admin approves it once, from their phone.'),
      h('ol', { class: 'steps' },
        h('li', {}, h('span', { class: 'step-n' }, '1'), h('span', {}, 'On your phone, open ', h('b', {}, 'Settings › Devices'), '.')),
        h('li', {}, h('span', { class: 'step-n' }, '2'), h('span', {}, 'Tap ', h('b', {}, 'Add a device'), ', type the code and pick ', h('b', {}, 'A wall display'), '.')),
        h('li', {}, h('span', { class: 'step-n' }, '3'), h('span', {}, 'Approve it. This screen fills in by itself.')))),
    h('section', { class: 'panel code-card' },
      h('span', { class: 'code-label' }, 'Type this code'),
      h('span', { class: 'display-font num code', 'aria-label': `Code ${join.code.split('').join(' ')}` }, `${join.code.slice(0, 3)} ${join.code.slice(3)}`),
      h('span', { class: 'code-label' }, `A new code in ${left} min`))),
  view.down ? 'Can’t reach Family Flow. Trying again…' : 'Connected to Family Flow. Waiting for an admin to approve.');
}

const messageView = (title, lead, status) => frame(h('main', { class: 'pair-main solo' },
  h('section', {}, h('h1', { class: 'pair-title' }, title), h('p', { class: 'pair-lead' }, lead))), status);

// --- Drawing and refreshing ---------------------------------------------------------------

function draw() {
  const now = Date.now();
  if (view.mode === 'display' && view.data) {
    const night = isNight(now);
    applyTheme(night);
    stage.replaceChildren(night ? nightView(now) : dayView(now));
    if (!night) fitLanes();
    return;
  }
  applyTheme(false);
  if (view.mode === 'pair') stage.replaceChildren(pairView(view.session.join));
  else if (view.mode === 'setup') stage.replaceChildren(messageView('Family Flow isn’t set up yet', 'Set it up from a phone or laptop first. This screen checks again by itself.'));
  else if (view.mode === 'other') {
    stage.replaceChildren(messageView('This screen isn’t a display', `An admin approved “${view.session.device.name}” for people, not as a wall display. They can revoke it under Settings › Devices, and it asks again with a new code.`));
  } else if (view.down) stage.replaceChildren(messageView('Can’t reach Family Flow', 'This screen tries again by itself.', 'Trying again…'));
}

function wait(fn, ms) {
  clearTimeout(view.waitTimer);
  view.waitTimer = setTimeout(fn, ms);
}

/** Works out what this device is, and asks to join when nobody has approved it yet. */
async function start() {
  const wasDown = view.down;
  try {
    view.session = await getJson('/session');
    view.down = false;
  } catch {
    view.down = true;
    draw();
    return wait(start, RETRY_MS);
  }
  const { session } = view;
  if (session.setupNeeded) {
    view.mode = 'setup';
    draw();
    return wait(start, RETRY_MS);
  }
  if (!session.device) {
    if (!session.join || Date.parse(session.join.expiresAt) <= Date.now()) {
      try {
        session.join = (await getJson('/devices/join', { method: 'POST', body: { deviceName: DEVICE_NAME } })).join;
      } catch {
        view.down = true;
        draw();
        return wait(start, RETRY_MS);
      }
    }
    // A waiting device has no stream, so it checks every few seconds whether an admin typed its code in.
    // It redraws only when the code changes; the minute tick moves the clock.
    const fresh = wasDown || view.mode !== 'pair' || view.shownCode !== session.join.code;
    view.mode = 'pair';
    view.shownCode = session.join.code;
    if (fresh) draw();
    return wait(start, JOIN_POLL_MS);
  }
  if (!session.device.display) {
    view.mode = 'other';
    draw();
    return wait(start, RETRY_MS);
  }
  view.mode = 'display';
  listen();
  await load();
}

async function load() {
  clearTimeout(view.settleTimer);
  try {
    view.data = await getJson('/display');
    useMembers(view.data.members);
    view.lastOk = Date.now();
    view.down = false;
  } catch (err) {
    // Revoked or turned into something else: start over, which shows a new code.
    if (err.status === 401 || err.status === 403) {
      stopListening();
      view.data = null;
      return start();
    }
    view.down = true;
    wait(load, RETRY_MS);
  }
  draw();
}

function listen() {
  if (view.stream) return;
  view.stream = new EventSource('/api/v1/stream');
  const changed = () => {
    clearTimeout(view.settleTimer);
    view.settleTimer = setTimeout(load, SETTLE_MS);
  };
  for (const type of ['member.changed', 'tasks.changed', 'rewards.changed', 'events.changed', 'weather.changed']) {
    view.stream.addEventListener(type, changed);
  }
  // A device changed, maybe this one's theme: read the session again, so it shows without a reload.
  view.stream.addEventListener('device.changed', () => {
    getJson('/session').then((session) => { if (session.device?.display) view.session = session; }).catch(() => {});
    changed();
  });
  // Back after a drop: whatever changed meanwhile was never announced.
  let dropped = false;
  view.stream.onerror = () => { dropped = true; };
  view.stream.onopen = () => {
    if (dropped) changed();
    dropped = false;
  };
  view.pollTimer = setInterval(load, POLL_MS);
}

function stopListening() {
  view.stream?.close();
  view.stream = null;
  clearInterval(view.pollTimer);
}

/** Once a minute, on the minute: the clock, relative times, the day turning, night falling. */
function tick() {
  const now = new Date();
  if (view.mode === 'display' && view.data && dateIn(now.getTime()) !== view.data.today && !view.down) load();
  else draw();
  if (now.getHours() === RELOAD_HOUR && now.getMinutes() === 0) {
    fetch('/healthz', { cache: 'no-store' }).then((r) => { if (r.ok) location.reload(); }).catch(() => {});
  }
  setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
}

fit();
window.addEventListener('resize', fit);
// Lanes are trimmed to fit after layout; a web font arriving later changes that layout.
document.fonts?.addEventListener('loadingdone', () => draw());
start();
setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
