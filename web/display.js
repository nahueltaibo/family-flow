// The shared screen: the family's day as a touch dashboard, or only shown on a read-only screen.
// It runs for days on a Pi Zero W, so it redraws once a minute or when the family changes something.
import { avatarText, clockFace, clockTime, h, useMembers } from './dom.js';
import { calendarPage, loadRange, rangeOf } from './wall-calendar.js';

const STAGE = { width: 1422, height: 800, tallest: 889 };
const DEVICE_NAME = 'Shared screen';
// The stream says when something changed; this full refresh catches the weather and a missed notice.
const REFRESH_MS = 15 * 60_000;
const JOIN_POLL_MS = 4000;
const RETRY_MS = 30_000;
// A burst of changes, like ticking three tasks, becomes one fetch.
const SETTLE_MS = 1500;
const EVENTS_SHOWN = 5;
const JOBS_SHOWN = 3;
const DAY_EVENTS = 3;
const NEXT_SOON_MIN = 180;
const SOON_MIN = 15;
// Reloads at this hour for new code and a clean page, but only when the server answers.
const RELOAD_HOUR = 3;
// Offline: nothing for a restart's worth of minutes, then stale, then only the clock.
const STALE_MS = 5 * 60_000;
const LONG_MS = 3 * 3600_000;
// Burn-in: a new offset and a new place for the tap cue every 10 minutes, never animated.
const MOVE_EVERY_MS = 10 * 60_000;
const DRIFT_PX = 8;
const WAKE_MS = 15_000;
const SHEET_MS = 15_000;

const stage = document.getElementById('stage');
const view = {
  // lastOk dates what's shown; downSince says how long the outage has lasted.
  mode: 'boot', session: null, data: null, lastOk: null, down: false, downSince: null,
  stream: null, refreshTimer: null, waitTimer: null, settleTimer: null,
  // What sits over the dashboard: a PIN pad, "Who's taking it?", or the offline sheet.
  overlay: null,
  // The calendar, when open: { kind: 'week' | 'month', anchor, picked }.
  calendar: null,
  idleUntil: 0, idleTimer: null, wokeUntil: 0, wakeTimer: null,
  // The open calendar is drawn again only when what it shows changes, so a swipe or scroll stays put.
  calendarDirty: false,
};

const readOnly = () => Boolean(view.session?.device?.readOnly);
const settings = () => view.data?.household ?? view.session?.wall ?? {};

function fit() {
  const scale = Math.min(window.innerWidth / STAGE.width, window.innerHeight / STAGE.height);
  // A 16:10 screen gets a taller stage instead of a letterbox.
  const height = Math.min(STAGE.tallest, Math.max(STAGE.height, Math.floor(window.innerHeight / scale)));
  document.documentElement.style.setProperty('--fit', String(Math.round(scale * 1000) / 1000));
  document.documentElement.style.setProperty('--stage-h', `${height}px`);
}

async function getJson(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw Object.assign(new Error('Can’t reach Family Flow.'), { offline: true });
  }
  const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? `Request failed (${res.status})`), { status: res.status, data });
  return data;
}

// --- Time, in the family's zone --------------------------------------------------

const zone = () => view.data?.household.timezone ?? view.session?.household?.timezone ?? undefined;
const hhmm = (ms, tz = zone()) => new Date(ms).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** 7:30 AM, on the family's 12-hour clock. */
const clockText = (ms = Date.now()) => clockTime(ms, zone());
const dateIn = (ms, tz = zone()) => new Date(ms).toLocaleDateString('en-CA', { timeZone: tz });
const longDate = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' });
const shortDay = (date) => {
  const d = new Date(`${date}T12:00:00Z`);
  return `${d.toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short' })} ${d.getUTCDate()}`;
};
const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const deg = (n) => `${Math.round(n)}°`.replace('-', '−');

/** True between `start` and `end` (HH:MM) in the family's zone; a range past midnight wraps. */
function inHours(start, end, now = Date.now()) {
  if (!start || !end || start === end) return false;
  const t = hhmm(now);
  return start <= end ? t >= start && t < end : t >= start || t < end;
}
const isNight = (now) => inHours(settings().nightStart, settings().nightEnd, now);
/** Screens off, unless a touch just woke a touch screen. */
const isOff = (now) => inHours(settings().offStart, settings().offEnd, now) && !(view.wokeUntil > now && !readOnly());

/** The admin's per-device theme wins; otherwise day is light and night is dark. */
function applyTheme(night) {
  const pick = view.session?.device?.theme;
  document.documentElement.dataset.theme = pick === 'light' || pick === 'dark' ? pick : night ? 'dark' : 'light';
}

/**
 * Where the offline warning stands, timed from when the outage began: nothing for 5 minutes,
 * then 'stale', then 'long' after 3 hours or once the day has turned since the last good read.
 */
function offlineStage(now = Date.now()) {
  if (!view.down || !view.lastOk || !view.downSince || now - view.downSince < STALE_MS) return null;
  return now - view.downSince >= LONG_MS || dateIn(now) !== dateIn(view.lastOk) ? 'long' : 'stale';
}

function wentDown() {
  view.down = true;
  view.downSince ??= Date.now();
}

function wentUp() {
  view.down = false;
  view.downSince = null;
}

/** The 10-minute block `now` is in: it picks the drift and where the tap cue sits. */
const block = (now) => Math.floor(now / MOVE_EVERY_MS);
const drift = (now) => {
  const n = block(now);
  return [((n * 7919) % (2 * DRIFT_PX + 1)) - DRIFT_PX, ((n * 104_729) % (2 * DRIFT_PX + 1)) - DRIFT_PX];
};

// --- Small pieces ----------------------------------------------------------------------

const membersById = () => new Map(view.data.members.map((m) => [m.id, m]));
const avatar = (m, cls = '') => h('span', { class: `avatar ${cls}`.trim(), style: `background:${m.color}`, 'aria-hidden': 'true' }, avatarText(m));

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
  video: '<rect x="2.5" y="6" width="13" height="12" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M15.5 11l6-3.5v9l-6-3.5z"/>',
  offline: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M2 8.5a15 15 0 0 1 20 0M5.5 12a10 10 0 0 1 13 0M9 15.5a5 5 0 0 1 6 0M3 3l18 18"/><circle cx="12" cy="19" r="1" fill="currentColor"/>',
  hand: '<path d="M9 11V5a1.5 1.5 0 0 1 3 0v5"/><path d="M12 10V8.5a1.5 1.5 0 0 1 3 0V11"/><path d="M15 10.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-2.7L3.6 14a1.5 1.5 0 0 1 2.5-1.7L9 15"/>',
};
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
/** "17:30" in the family's zone, as the design writes an event's time. */
const timeOf = (e, date) => (e.allDay || e.startDate !== date ? 'All day' : clockText(Date.parse(e.start)));
const minutesAgo = (ms) => Math.max(0, Math.round((Date.now() - ms) / 60_000));
/** "In 2 h 50 min", the chip on the next event. */
const inText = (min) => (min < 60 ? `In ${min} min` : `In ${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`);
const greeting = (now) => {
  const hour = Number(hhmm(now).slice(0, 2));
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
};

/** The tap cue: muted words and an outline hand. Never on a read-only screen. */
const tapCue = (text) => !readOnly() && h('span', { class: 'tapcue' }, svg(ICONS.hand, 18), text);
const chevron = () => !readOnly() && h('span', { class: 'chev', 'aria-hidden': 'true' }, '›');

/** A tap target that opens something, or on a read-only screen the same thing as plain text. */
function tap(onTap, props, ...children) {
  if (readOnly()) {
    const { 'aria-label': _label, ...rest } = props;
    return h('div', rest, ...children);
  }
  return h('button', { ...props, class: `${props.class} tgt`, type: 'button', onclick: onTap }, ...children);
}

/** A kid on the dashboard: the name row, their ★ and their task rows all open their PIN pad. */
const openKid = (m) => () => askPin(m);

// --- Day ------------------------------------------------------------------------------

function well(now, stale, cue) {
  const { today, weather, jobs, days } = view.data;
  const forecast = weather?.days?.[today];
  const label = days.find((d) => d.date === today);
  return h('aside', { class: 'well', 'aria-label': 'Now' },
    h('div', {},
      h('div', { class: 'display-font num clock' }, clockFace(now, zone())),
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
    jobs.length > 0 && jobBoard(stale, cue));
}

/** The jobs on offer today. An open one asks who takes it; a taken one says who has it. */
function jobBoard(stale, cue) {
  const { jobs } = view.data;
  const byId = membersById();
  const name = (id) => byId.get(id)?.name ?? 'Someone';
  const open = jobs.filter((j) => !j.holderId);
  const who = (j) => (j.holderId ? `${name(j.holderId)} has it` : j.takerIds.length === 1 ? `For ${name(j.takerIds[0])}` : j.claim === 'each' ? 'Each kid' : 'Any kid');
  const title = h('span', { class: 'eyebrow' }, `🧰 Job board · ${open.length} open`);
  const shown = jobs.length > JOBS_SHOWN ? jobs.slice(0, JOBS_SHOWN - 1) : jobs;
  const row = (j) => {
    const body = [
      h('span', { class: 'ic', 'aria-hidden': 'true' }, j.icon || '🧰'),
      h('span', { class: 'job-text' }, h('b', { class: 'clip' }, j.title),
        h('small', {}, [who(j), `until ${clockText(Date.parse(j.expiresAt))}`, !j.holderId && !j.takerIds.length && 'tasks first'].filter(Boolean).join(' · '))),
      h('span', { class: 'points' }, `★ ${j.reward}`),
    ];
    // Stale data can't promise the job is still open, so it isn't offered.
    if (j.holderId || stale) return h('div', { class: 'job', 'data-taken': j.holderId ? 'true' : null }, ...body, h('span'));
    return tap(() => askWho(j), { class: 'job', 'aria-label': `${j.title}, ★ ${j.reward}. Choose who takes it.` }, ...body, chevron() || h('span'));
  };
  return h('section', { class: 'card jobs', 'aria-label': 'Job board' },
    h('div', { class: 'jobs-head' }, stale || !jobs.some((j) => j.kids.length) ? h('span', { class: 'jobs-title' }, title) : tap(askBoard, { class: 'jobs-title', 'aria-label': `Job board, ${open.length} open. Choose who’s looking.` }, title, chevron()),
      cue === 'jobs' && tapCue('Tap a job')),
    shown.map(row),
    jobs.length > shown.length && h('div', { class: 'muted small' }, `+${jobs.length - shown.length} more`));
}

function offlineBanner() {
  return h('div', { class: 'offline', role: 'status' },
    svg(ICONS.offline, 26, 'warn'),
    h('span', { class: 'offline-body' },
      h('span', { class: 'offline-title' }, `Can’t reach Family Flow since ${clockText(view.lastOk)}`),
      h('span', { class: 'muted small' }, 'Showing what it knew then. Sign-in waits until it’s back.')),
    h('span', { class: 'display-font num offline-age' }, `${Math.max(1, minutesAgo(view.lastOk))} min old`));
}

const kids = () => {
  const byId = membersById();
  return view.data.kids.filter((k) => byId.get(k.memberId)?.role === 'kid').map((k) => ({ k, m: byId.get(k.memberId) }));
};

function head(now, stale) {
  const { household, countdowns } = view.data;
  return h('header', { class: 'head' },
    h('div', { class: 'hello' }, h('span', { class: 'muted small' }, household.name), h('h1', {}, greeting(now))),
    // Kids only: parents use their phones.
    h('div', { class: 'faces' }, kids().map(({ m }) => tap(openKid(m), { class: 'face', 'aria-label': `${m.name}: open your screen` }, avatar(m)))),
    stale ? offlineBanner() : [
      countdowns.length > 0 && h('div', { class: 'counts', role: 'list', 'aria-label': 'Coming up' }, countdowns.map((c) => h('div', { class: 'count', role: 'listitem' },
        h('b', { class: 'num' }, String(c.daysAway)),
        h('span', {}, `${c.daysAway === 1 ? 'day' : 'days'} to`, h('br'), c.title)))),
    ]);
}

const asOf = (stale) => stale && h('span', { class: 'as-of' }, ` as of ${clockText(view.lastOk)}`);
const calendarLink = () => !readOnly() && h('button', { class: 'cal-link tgt', type: 'button', onclick: () => openCalendar() }, '📅 Calendar ', h('span', { 'aria-hidden': 'true' }, '›'));

function eventRow(e, date, { next = null, now, stale }) {
  const past = !e.allDay && Date.parse(e.end) <= now;
  const soon = e === next && Math.round((Date.parse(e.start) - now) / 60_000);
  return h('div', { class: 'ev', 'data-past': past ? 'true' : null, 'data-next': e === next && !stale ? 'true' : null },
    h('span', { class: 'ev-time' }, timeOf(e, date)),
    h('span', { class: 'ev-body' },
      h('span', { class: 'ev-title' }, dots(e.memberIds, e.color), h('span', { class: 'wrap2' }, e.title)),
      e.location && h('span', { class: 'ev-meta' }, svg(e.online ? ICONS.video : ICONS.pin, 14), h('span', { class: 'clip' }, e.location))),
    e === next && !stale && soon <= NEXT_SOON_MIN ? h('span', { class: 'chip chip-accent' }, inText(soon)) : h('span'));
}

function todayPanel(now, stale) {
  const { today } = view.data;
  const all = onDay(today);
  const past = (e) => !e.allDay && Date.parse(e.end) <= now;
  const next = all.find((e) => !e.allDay && e.startDate === today && Date.parse(e.start) > now);
  // Too many to fit: the earliest finished ones go first.
  let shown = all;
  while (shown.length > EVENTS_SHOWN && shown.some(past)) shown = shown.filter((e) => e !== shown.find(past));
  const hidden = shown.length > EVENTS_SHOWN ? shown.length - (EVENTS_SHOWN - 1) : 0;
  if (hidden) shown = shown.slice(0, EVENTS_SHOWN - 1);
  return h('section', { class: 'panel', 'aria-label': 'Today' },
    h('div', { class: 'panel-head' }, h('h2', {}, 'Today', asOf(stale)), calendarLink()),
    all.length === 0 && h('p', { class: 'empty' }, 'Nothing on the calendar today.'),
    shown.map((e) => eventRow(e, today, { next, now, stale })),
    hidden > 0 && h('p', { class: 'more' }, `+${hidden} more`));
}

/** "until 8:10", or the state when it's waiting or missed. */
function taskWhen(t, now) {
  if (t.state === 'done') return t.waiting ? ['waiting', 'Waiting for a parent', ''] : ['done', 'Done', ''];
  if (t.state === 'missed') return ['missed', 'Missed', ''];
  if (t.state === 'upcoming') return ['later', `from ${clockText(Date.parse(t.showAt))}`, ''];
  const left = (Date.parse(t.expiresAt) - now) / 60_000;
  return [null, `until ${clockText(Date.parse(t.expiresAt))}`, left <= SOON_MIN ? ' soon' : ''];
}

/** One task row: a tap opens its kid's PIN pad, never ticks it. */
function taskRow(t, m, now) {
  const s = t.state === 'done' ? (t.waiting ? 'wait' : 'done') : t.state;
  const [kind, text, soon] = taskWhen(t, now);
  return tap(openKid(m), { class: 'tk', 'data-s': s, 'aria-label': `${t.title}, ${m.name}: ${text}. Open ${m.name}’s screen.` },
    h('span', { class: 'ic', 'aria-hidden': 'true' }, t.icon || (s === 'done' ? '✓' : '•')),
    h('span', { class: 'tk-title wrap2' }, t.kind === 'optional' ? `Job: ${t.title}` : t.title),
    stateLine(kind, text, `tk-when${soon}`),
    chevron() || h('span'));
}

/** The name row of a kid's block: avatar, how far they are, their stars. */
function kidHead(k, m, done, total, label = '') {
  const pct = total ? Math.round((done / total) * 100) : 0;
  const streak = k.streak > 0 ? `, a ${k.streak}-day streak` : '';
  return tap(openKid(m), { class: 'lane-head', 'aria-label': `${m.name}${label}, ${done} of ${total} done, ${k.points} stars${streak}. Open ${m.name}’s screen.` },
    avatar(m),
    h('span', { class: 'lane-who' },
      h('span', { class: 'lane-line' }, h('b', { class: 'lane-name' }, m.name), total > 0 && h('b', { class: 'lane-count' }, `${done} of ${total}`)),
      total > 0 && h('span', { class: 'bar', 'aria-hidden': 'true' }, h('span', { style: `width:${pct}%` }))),
    // One text node: the pill is a flex box, which drops a child's leading space.
    h('span', { class: 'points' }, `★ ${k.points}${k.streak > 0 ? ` · 🔥 ${k.streak}` : ''}`),
    chevron() || h('span'));
}

const ORDER = ['open', 'wait', 'missed'];

/** A kid's block: their open tasks first, then a count of what comes later and what's done. */
function lane(k, m, now) {
  const later = k.tasks.filter((t) => t.state === 'upcoming');
  const done = k.tasks.filter((t) => t.state === 'done' && !t.waiting);
  const rank = (t) => ORDER.indexOf(t.waiting ? 'wait' : t.state);
  const rest = k.tasks.filter((t) => !later.includes(t) && !done.includes(t)).sort((a, b) => rank(a) - rank(b));
  return h('section', { class: 'lane', 'aria-label': m.name, 'data-member': m.id },
    kidHead(k, m, k.done, k.total),
    rest.map((t) => taskRow(t, m, now)),
    (later.length > 0 || done.length > 0) && h('div', { class: 'tallies' },
      later.length > 0 && stateLine('later', `${later.length} upcoming`, 'tally'),
      done.length > 0 && stateLine('done', `${done.length} completed`, 'tally good')),
    !k.tasks.length && h('p', { class: 'muted small' }, 'Nothing today.'));
}

/** One or two kids stack, each block full width; three or more go up to three across, in two rows. */
const laneCols = (n) => (n <= 2 ? 1 : n === 4 ? 2 : 3);

function tasksPanel(now, stale, cue) {
  const list = kids();
  return h('section', { class: 'panel tasks', 'aria-label': 'Tasks' },
    h('div', { class: 'panel-head' }, h('h2', {}, 'Tasks', asOf(stale)), cue === 'tasks' && tapCue('Tap your name or a task')),
    list.length === 0 && h('p', { class: 'empty' }, 'No kids’ tasks today.'),
    list.length > 0 && h('div', { class: 'lanes', style: `--cols:${laneCols(list.length)}` }, list.map(({ k, m }) => lane(k, m, now))));
}

/**
 * The dashboard doesn't scroll, so a block too full for its box drops its last task rows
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

function dayView(now, stale) {
  const cue = block(now) % 2 === 0 ? 'tasks' : 'jobs';
  // With no open job to point at, the cue stays on the tasks.
  const where = cue === 'jobs' && view.data.jobs.some((j) => !j.holderId) && !stale ? 'jobs' : 'tasks';
  return h('div', { class: 'day' }, well(now, stale, where),
    h('main', { class: 'main' }, head(now, stale),
      // Three blocks across need more room than the events beside them.
      h('div', { class: `mid${laneCols(kids().length) === 3 ? ' wide-tasks' : ''}` }, todayPanel(now, stale), tasksPanel(now, stale, where)),
      h('div', { class: 'days' }, [1, 2, 3, 4, 5].map((n) => dayCard(addDays(view.data.today, n))))));
}

// --- Night -------------------------------------------------------------------------

/** What's left of a kid's day at bedtime: tasks still open or to come, and ones done that are still in their window. */
const bedtime = (k, now) => k.tasks.filter((t) => t.state === 'open' || t.state === 'upcoming' || (t.state === 'done' && Date.parse(t.expiresAt) > now));

function nightView(now, stale) {
  const { today, weather } = view.data;
  const tomorrow = addDays(today, 1);
  const w = weather?.days?.[tomorrow];
  const events = onDay(tomorrow);
  const tonight = onDay(today).filter((e) => !e.allDay && e.startDate === today && Date.parse(e.end) > now);
  const next = tonight.find((e) => Date.parse(e.start) > now);
  return h('div', { class: 'night' },
    h('section', { class: 'night-left' },
      h('div', {},
        h('div', { class: 'display-font num night-clock' }, clockFace(now, zone())),
        h('div', { class: 'muted night-date' }, [longDate(today), weather?.current != null && `${deg(weather.current)} now`].filter(Boolean).join(' · ')),
        stale && h('div', { class: 'night-status', role: 'status' }, `Can’t reach Family Flow since ${clockText(view.lastOk)}. It reconnects by itself.`)),
      kids().length > 0 && h('div', { class: 'bed' },
        h('div', { class: 'panel-head' }, h('span', { class: 'eyebrow grow' }, 'Before bed'), tapCue('Tap your name for your list')),
        h('div', { class: 'night-kids' }, kids().map(({ k, m }) => {
          const list = bedtime(k, now);
          const done = list.filter((t) => t.state === 'done').length;
          return h('section', { class: 'lane night-kid', 'aria-label': m.name, 'data-member': m.id },
            kidHead(k, m, done, list.length, ', before bed'),
            list.slice(0, 3).map((t) => taskRow(t, m, now)),
            list.length > 3 && h('p', { class: 'more' }, `+${list.length - 3} more`),
            !list.length && h('p', { class: 'muted small' }, 'Nothing left tonight.'));
        })))),
    h('aside', { class: 'night-right' },
      h('section', { class: 'panel section', 'aria-label': 'Tonight' },
        h('div', { class: 'panel-head' }, h('h2', {}, 'Tonight'), calendarLink()),
        tonight.length === 0 && h('p', { class: 'empty' }, 'Nothing else tonight.'),
        tonight.slice(0, 3).map((e) => eventRow(e, today, { next, now, stale }))),
      h('section', { class: 'panel section grow', 'aria-label': 'Tomorrow' },
        h('div', { class: 'panel-head' }, h('h2', {}, 'Tomorrow'), w && h('span', { class: 'muted num small clip' }, `${w.text} · ${deg(w.hi)} / ${deg(w.lo)}`)),
        events.length === 0 && h('p', { class: 'empty' }, 'Nothing on the calendar.'),
        events.slice(0, EVENTS_SHOWN).map((e) => eventRow(e, tomorrow, { now, stale })),
        events.length > EVENTS_SHOWN && h('p', { class: 'more' }, `+${events.length - EVENTS_SHOWN} more`),
        weather?.tomorrowWear && h('p', { class: 'muted small wear-note' }, `Wear: ${weather.tomorrowWear}`))));
}

/** Offline for hours, or since before midnight: only what the screen knows by itself. */
function longOfflineView(now) {
  const since = dateIn(view.lastOk) === addDays(dateIn(now), -1) ? `yesterday ${clockText(view.lastOk)}`
    : dateIn(view.lastOk) === dateIn(now) ? clockText(view.lastOk)
      : `${longDate(dateIn(view.lastOk))}, ${clockText(view.lastOk)}`;
  return h('div', { class: 'lost' },
    h('div', { class: 'display-font num night-clock' }, clockFace(now, zone())),
    h('div', { class: 'muted night-date' }, longDate(dateIn(now))),
    h('p', { class: 'lost-line', role: 'status' }, `Offline since ${since}. It reconnects by itself.`));
}

// --- Over the dashboard: PIN, who takes a job, offline ----------------------------------------

function closeOverlay() {
  clearTimeout(view.overlay?.timer);
  view.overlay?.onClose?.();
  view.overlay = null;
  draw();
}

function sheet(label, ...children) {
  return h('div', { class: 'scrim' }, h('section', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': label }, ...children));
}

/** "Can't sign in right now": the server checks PINs, so there's no pad while it's away. */
function offlineSheet() {
  const node = sheet('Can’t sign in right now',
    h('span', { class: 'sheet-icon' }, svg(ICONS.offline, 32)),
    h('b', { class: 'display-font sheet-title' }, 'Can’t sign in right now'),
    h('p', { class: 'sheet-text' }, view.lastOk
      ? `The screen hasn’t reached Family Flow since ${clockText(view.lastOk)}, and that’s where PINs are checked. Try again when it’s back, or tick on your own tablet.`
      : 'The screen can’t reach Family Flow, and that’s where PINs are checked. Try again when it’s back, or tick on your own tablet.'),
    h('button', { class: 'btn btn-primary wide', type: 'button', onclick: closeOverlay }, 'OK'),
    h('span', { class: 'muted small' }, 'Closes by itself in 15 s.'));
  view.overlay = { kind: 'offline', node, timer: setTimeout(closeOverlay, SHEET_MS) };
  draw();
}

/** "Who's taking it?": every kid it's for, greyed with the reason when they can't take it yet. */
function askWho(job) {
  if (view.down) return offlineSheet();
  const byId = membersById();
  const picks = job.kids.map((k) => ({ m: byId.get(k.memberId), reason: k.reason })).filter((p) => p.m);
  const node = sheet(`Who’s taking ${job.title}?`,
    h('div', { class: 'steps' }, h('b', {}, '1 Who'), h('span', { 'aria-hidden': 'true' }, '›'), h('span', {}, '2 PIN'), h('span', { 'aria-hidden': 'true' }, '›'), h('span', {}, '3 Job board')),
    h('div', { class: 'job-card' },
      h('span', { class: 'job-card-ic', 'aria-hidden': 'true' }, job.icon || '🧰'),
      h('span', { class: 'grow' }, h('b', { class: 'block' }, job.title), h('span', { class: 'muted small' }, `${job.claim === 'each' ? 'Each kid' : 'One kid'} · finish by ${clockText(Date.parse(job.expiresAt))}`)),
      h('span', { class: 'points' }, `★ ${job.reward}`)),
    h('b', { class: 'display-font sheet-title' }, 'Who’s taking it?'),
    h('div', { class: 'picks' }, picks.map(({ m, reason }) => h('button', {
      class: 'pick', type: 'button', disabled: Boolean(reason), 'aria-disabled': reason ? 'true' : null,
      onclick: () => askPin(m, job),
    }, avatar(m, 'avatar-lg'), m.name, h('small', {}, reason ?? 'Can take it now')))),
    h('button', { class: 'btn btn-ghost wide', type: 'button', onclick: closeOverlay }, 'Cancel'));
  view.overlay = { kind: 'who', node };
  touchIdle();
  draw();
}

/** "Who's looking at the job board?": every kid with jobs on it. Locked ones can still look. */
function askBoard() {
  if (view.down) return offlineSheet();
  const { jobs } = view.data;
  const ids = new Set(jobs.flatMap((j) => j.kids.map((k) => k.memberId)));
  const picks = kids().filter(({ m }) => ids.has(m.id)).map(({ m }) => {
    const theirs = jobs.flatMap((j) => j.kids.filter((k) => k.memberId === m.id));
    const open = theirs.filter((k) => !k.reason).length;
    const locked = theirs.find((k) => k.reason?.startsWith('Finish your tasks'));
    const line = open ? `Board open · ${open} ${open === 1 ? 'job' : 'jobs'}` : locked ? locked.reason : 'No jobs to take right now';
    return { m, line };
  });
  if (!picks.length) return;
  if (picks.length === 1) return askPin(picks[0].m, null, true);
  const node = sheet('Who’s looking at the job board?',
    h('div', { class: 'steps' }, h('b', {}, '1 Who'), h('span', { 'aria-hidden': 'true' }, '›'), h('span', {}, '2 PIN'), h('span', { 'aria-hidden': 'true' }, '›'), h('span', {}, '3 Job board')),
    h('b', { class: 'display-font sheet-title' }, '🧰 Who’s looking at the job board?'),
    h('div', { class: 'picks' }, picks.map(({ m, line }) => h('button', { class: 'pick', type: 'button', onclick: () => askPin(m, null, true) },
      avatar(m, 'avatar-lg'), m.name, h('small', {}, line)))),
    h('button', { class: 'btn btn-ghost wide', type: 'button', onclick: closeOverlay }, 'Cancel'));
  view.overlay = { kind: 'who', node };
  touchIdle();
  draw();
}

/** The PIN pad, already knowing who. Right: their own screen, or their job board, with `job` taken if given. */
function askPin(member, job = null, toBoard = Boolean(job)) {
  if (view.down) return offlineSheet();
  let digits = '';
  let busy = false;
  let lockedUntil = 0;
  let lockTimer = null;
  const dots = h('div', { class: 'pindots', 'aria-label': 'PIN' });
  // Never hidden, only emptied: the pad keeps its size under a finger.
  const error = h('p', { class: 'error', role: 'alert' });
  const keys = [];
  const paint = () => dots.replaceChildren(...[0, 1, 2, 3].map((i) => h('i', { class: i < digits.length ? 'on' : '' })));
  const lock = (seconds) => {
    lockedUntil = Date.now() + seconds * 1000;
    const tick = () => {
      const left = Math.ceil((lockedUntil - Date.now()) / 1000);
      keys.forEach((k) => { k.disabled = left > 0; });
      if (left <= 0) {
        error.textContent = '';
        return;
      }
      error.textContent = `Too many wrong PINs. Try again in ${left} s.`;
      lockTimer = setTimeout(tick, 500);
    };
    clearTimeout(lockTimer);
    tick();
  };
  const press = async (key) => {
    if (busy || lockedUntil > Date.now()) return;
    if (key === 'back') digits = digits.slice(0, -1);
    else if (digits.length < 4) digits += key;
    paint();
    if (digits.length < 4) return;
    busy = true;
    try {
      await getJson('/session', { method: 'POST', body: { memberId: member.id, pin: digits } });
      if (job) await getJson(`/jobs/${job.id}/take`, { method: 'POST' }).catch(() => {});
      location.assign(toBoard ? '/#jobs' : '/#today');
      return;
    } catch (err) {
      digits = '';
      paint();
      busy = false;
      if (err.offline) {
        wentDown();
        // One failed sign-in may be a blip: the next fetch says whether the server is really away.
        wait(load, RETRY_MS);
        return offlineSheet();
      }
      if (err.status === 429 && err.data?.retryAfter) return lock(err.data.retryAfter);
      const left = err.data?.attemptsLeft;
      error.textContent = left ? `Wrong PIN. ${left} ${left === 1 ? 'try' : 'tries'} left.` : err.message;
    }
  };
  const key = (label, value = label, cls = 'btn') => {
    const k = h('button', { class: cls, type: 'button', 'aria-label': value === 'back' ? 'Delete' : label, onclick: () => press(value) }, label);
    keys.push(k);
    return k;
  };
  paint();
  const idle = settings().idleSeconds ?? 15;
  const node = sheet(`${member.name}’s PIN`,
    avatar(member, 'avatar-xl'),
    h('b', { class: 'display-font sheet-title' }, `${member.name}, your PIN`),
    h('span', { class: 'muted small center' }, job ? `to take “${job.title}”.` : `to open your ${toBoard ? 'job board' : 'screen'}. It closes ${idle} s after your last touch.`),
    dots, error,
    h('div', { class: 'pinkeys' }, ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => key(d)),
      h('button', { class: 'btn btn-ghost key-cancel', type: 'button', onclick: closeOverlay }, 'Cancel'),
      key('0'), key('⌫', 'back')),
    h('span', { class: 'muted small' }, `Not ${member.name}? Cancel, then tap your own name.`));
  node.addEventListener('keydown', (e) => {
    if (/^\d$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') press('back');
  });
  view.overlay = { kind: 'pin', node, memberId: member.id, onClose: () => clearTimeout(lockTimer) };
  touchIdle();
  draw();
  node.querySelector('.sheet').tabIndex = -1;
  node.querySelector('.sheet').focus();
}

// --- The calendar, with no PIN -------------------------------------------------------

async function openCalendar(kind = 'week', anchor = view.data.today) {
  view.calendar = { kind, anchor, picked: view.calendar?.picked ?? view.data.today, events: null, failed: false };
  view.calendarDirty = true;
  touchIdle();
  draw();
  const { from, to } = rangeOf(kind, anchor);
  const result = await loadRange(getJson, from, to);
  // A tap meanwhile may have moved on to another range.
  if (view.calendar?.anchor !== anchor || view.calendar?.kind !== kind) return;
  Object.assign(view.calendar, result);
  view.calendarDirty = true;
  draw();
}

function calendarView() {
  const left = Math.max(0, Math.ceil((view.idleUntil - Date.now()) / 1000));
  return calendarPage(view.calendar, {
    today: view.data.today,
    now: Date.now(),
    weather: view.data.weather,
    members: membersById(),
    clockText,
    left,
    onBack: closeCalendar,
    onKind: (kind) => openCalendar(kind, view.calendar.anchor),
    onMove: (anchor) => openCalendar(view.calendar.kind, anchor),
    onPick: (date) => {
      view.calendar.picked = date;
      view.calendarDirty = true;
      draw();
    },
  });
}

function closeCalendar() {
  view.calendar = null;
  draw();
}

// --- Idle: an open pad, sheet or calendar closes by itself ---------------------------

const busyOnTop = () => Boolean(view.overlay || view.calendar);

function touchIdle() {
  view.idleUntil = Date.now() + (settings().idleSeconds ?? 15) * 1000;
  clearInterval(view.idleTimer);
  view.idleTimer = setInterval(() => {
    if (!busyOnTop()) return clearInterval(view.idleTimer);
    if (Date.now() >= view.idleUntil) {
      clearInterval(view.idleTimer);
      // The offline sheet keeps its own 15 s, as it says.
      if (view.overlay?.kind !== 'offline') {
        view.overlay?.onClose?.();
        view.overlay = null;
      }
      view.calendar = null;
      draw();
      return;
    }
    const chip = stage.querySelector('[data-left]');
    if (chip) chip.textContent = `Back in ${Math.ceil((view.idleUntil - Date.now()) / 1000)} s`;
  }, 1000);
}

/** Keeps a woken screen lit for another 15 s, and goes dark again when they're up. */
function wake(now) {
  const asleep = view.wokeUntil <= now;
  view.wokeUntil = now + WAKE_MS;
  clearTimeout(view.wakeTimer);
  view.wakeTimer = setTimeout(draw, WAKE_MS + 50);
  if (asleep) draw();
}

// Any touch restarts the idle time, and wakes a touch screen that's off.
window.addEventListener('pointerdown', () => {
  if (view.mode !== 'display' || !view.data || readOnly()) return;
  const now = Date.now();
  if (inHours(settings().offStart, settings().offEnd, now)) {
    const asleep = view.wokeUntil <= now;
    wake(now);
    if (asleep) return;
  }
  if (busyOnTop()) touchIdle();
}, { capture: true, passive: true });

// --- Pairing and messages ---------------------------------------------------------------

function frame(main, status) {
  return h('div', { class: 'pair' },
    h('header', { class: 'pair-head' },
      h('span', { class: 'display-font pair-brand' }, 'Family Flow'),
      h('span', { class: 'display-font num pair-clock' }, clockFace(Date.now(), zone()))),
    main,
    status && h('footer', { class: 'pair-status', role: 'status' }, h('span', { class: 'status-dot', 'data-down': view.down ? 'true' : null }), status));
}

function pairView(join) {
  const left = Math.max(1, Math.ceil((Date.parse(join.expiresAt) - Date.now()) / 60_000));
  return frame(h('main', { class: 'pair-main' },
    h('section', {},
      h('h1', { class: 'pair-title' }, 'Set up this screen'),
      h('p', { class: 'pair-lead' }, 'It shows the family’s day. An admin approves it once, from their phone.'),
      h('ol', { class: 'steps-list' },
        h('li', {}, h('span', { class: 'step-n' }, '1'), h('span', {}, 'On your phone, open ', h('b', {}, 'Settings › Devices'), '.')),
        h('li', {}, h('span', { class: 'step-n' }, '2'), h('span', {}, 'Tap ', h('b', {}, 'Add a device'), ', type the code and pick ', h('b', {}, 'A shared screen'), '.')),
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
  document.documentElement.classList.toggle('ro', readOnly());
  if (view.mode === 'display' && view.data) {
    const off = isOff(now);
    const woke = view.wokeUntil > now;
    const night = off || woke || isNight(now);
    applyTheme(night);
    document.documentElement.classList.toggle('theme-night', night);
    if (off) {
      view.overlay = null;
      view.calendar = null;
      return stage.replaceChildren(h('div', { class: 'off', 'aria-label': 'Screen off' }));
    }
    if (view.calendar) {
      if (view.calendarDirty || !stage.querySelector('.cal')) stage.replaceChildren(calendarView());
      view.calendarDirty = false;
      return;
    }
    const stage2 = offlineStage(now);
    let content;
    if (stage2 === 'long') {
      view.overlay = view.overlay?.kind === 'offline' ? view.overlay : null;
      content = longOfflineView(now);
    } else {
      content = night ? nightView(now, stage2 === 'stale') : dayView(now, stage2 === 'stale');
    }
    const [dx, dy] = drift(now);
    content.style.transform = `translate(${dx}px, ${dy}px)`;
    stage.replaceChildren(content, ...(view.overlay ? [view.overlay.node] : []));
    if (!night && stage2 !== 'long') fitLanes();
    return;
  }
  applyTheme(false);
  if (view.mode === 'pair') stage.replaceChildren(pairView(view.session.join));
  else if (view.mode === 'setup') stage.replaceChildren(messageView('Family Flow isn’t set up yet', 'Set it up from a phone or laptop first. This screen checks again by itself.'));
  else if (view.mode === 'other') {
    stage.replaceChildren(messageView('This isn’t a shared screen', `An admin approved “${view.session.device.name}” for people, not as a shared screen. They can revoke it under Settings › Devices, and it asks again with a new code.`));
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
    wentUp();
  } catch {
    wentDown();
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
        wentDown();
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
  // Back from a kid's screen that didn't close its session: the dashboard is everyone's again.
  if (session.member) await getJson('/session', { method: 'DELETE' }).catch(() => {});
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
    wentUp();
  } catch (err) {
    // Revoked or turned into something else: start over, which shows a new code.
    if (err.status === 401 || err.status === 403) {
      stopListening();
      view.data = null;
      return start();
    }
    wentDown();
    wait(load, RETRY_MS);
  }
  draw();
}

/** The full refresh, held back while a kid has the pad or the calendar open. */
function refresh() {
  if (busyOnTop()) return;
  load();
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
  // A device changed, maybe this one's theme or read-only flag: read the session again, so it shows without a reload.
  view.stream.addEventListener('device.changed', () => {
    getJson('/session').then((session) => { if (session.device?.display) view.session = session; }).catch(() => {});
    changed();
  });
  // A drop may mean the server is away: a fetch finds out. Back after a drop, whatever changed meanwhile was never announced.
  let dropped = false;
  view.stream.onerror = () => {
    if (!dropped) changed();
    dropped = true;
  };
  view.stream.onopen = () => {
    if (dropped) changed();
    dropped = false;
  };
  view.refreshTimer = setInterval(refresh, REFRESH_MS);
}

function stopListening() {
  view.stream?.close();
  view.stream = null;
  clearInterval(view.refreshTimer);
}

/** Once a minute, on the minute: the clock, relative times, the day turning, night falling. */
function tick() {
  const now = new Date();
  if (view.mode === 'display' && view.data && dateIn(now.getTime()) !== view.data.today && !view.down) load();
  // An open pad keeps its digits: only the dashboard under it redraws.
  else draw();
  if (now.getHours() === RELOAD_HOUR && now.getMinutes() === 0 && !busyOnTop()) {
    fetch('/healthz', { cache: 'no-store' }).then((r) => { if (r.ok) location.reload(); }).catch(() => {});
  }
  setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
}

fit();
window.addEventListener('resize', () => { fit(); draw(); });
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && view.overlay) closeOverlay(); });
// Blocks are trimmed to fit after layout; a web font arriving later changes that layout.
document.fonts?.addEventListener('loadingdone', () => draw());
start();
setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
