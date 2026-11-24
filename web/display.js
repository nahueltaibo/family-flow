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
  if (!colors.length && color) colors.push(color);
  return colors.length ? h('span', { class: 'dots', 'aria-hidden': 'true' }, colors.slice(0, 4).map((c) => h('span', { style: `background:${c}` }))) : null;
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
  offline: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M2 8.5a15 15 0 0 1 20 0M5.5 12a10 10 0 0 1 13 0M9 15.5a5 5 0 0 1 6 0M3 3l18 18"/><circle cx="12" cy="19" r="1" fill="currentColor"/>',
};
const weatherIcon = (kind) => ICONS[{ clear: 'sun', sun: 'sun', rain: 'rain', storm: 'rain', snow: 'snow' }[kind] ?? 'cloud'];

function dayLabel(types) {
  if (types.includes('holiday')) return 'Holiday';
  if (types.includes('school')) return 'School day';
  if (types.includes('weekend')) return 'Weekend';
  if (types.includes('work')) return 'Work day';
  return 'Day off';
}

const onDay = (date) => view.data.events.filter((e) => e.startDate <= date && e.endDate >= date);
const timeOf = (e, date) => (e.allDay || e.startDate !== date ? 'All day' : clockText(Date.parse(e.start)));
const minutesAgo = (ms) => Math.max(0, Math.round((Date.now() - ms) / 60_000));

// --- Day ---------------------------------------------------------------------------

function sidePanel(now) {
  const { today, weather, kids, members, dayTypes } = view.data;
  const forecast = weather?.days?.[today];
  return h('aside', { class: 'well side' },
    h('div', {},
      h('div', { class: 'display-font num clock', 'data-clock': '' }, clockText(now)),
      h('div', { class: 'date' }, longDate(today)),
      h('div', { style: 'margin-top:8px' }, h('span', { class: 'chip' }, dayLabel(dayTypes)))),
    forecast && h('div', { class: 'panel card row' },
      svg(weatherIcon(forecast.kind), 44),
      h('div', {},
        h('div', { class: 'display-font num', style: 'font-size:32px;line-height:36px' }, deg(weather.current ?? forecast.hi)),
        h('div', { class: 'muted small' }, `${forecast.text} · high ${deg(forecast.hi)}, low ${deg(forecast.lo)}`))),
    weather?.wear && h('div', { class: 'panel card' },
      h('div', { class: 'eyebrow' }, 'What to wear'),
      h('div', { style: 'font-size:18px;line-height:24px;font-weight:600;margin-top:4px' }, weather.wear.title),
      h('div', { class: 'muted small' }, weather.wear.detail)),
    weather?.alert && h('div', { class: 'alert' },
      svg(ICONS.alert, 24, 'alert-icon'),
      h('div', {}, h('div', { class: 'alert-title' }, weather.alert.title), h('div', { class: 'small' }, weather.alert.detail))),
    kids.length > 0 && h('div', { class: `panel card stars${kids.length > 3 ? ' compact' : ''}` },
      h('div', { class: 'eyebrow' }, 'Stars'),
      h('div', { class: 'star-rows' }, kids.map((k) => {
        const m = members.find((p) => p.id === k.memberId);
        return m && h('div', { class: 'row star-row' }, avatar(m), h('span', { class: 'clip grow' }, m.name), h('span', { class: 'points' }, `★ ${k.points}`));
      }))));
}

function offlineBanner() {
  const since = clockText(view.lastOk);
  return h('div', { class: 'offline', role: 'status' },
    svg(ICONS.offline, 28, 'warn'),
    h('span', { style: 'flex:1;min-width:0;display:flex;flex-direction:column' },
      h('span', { class: 'offline-title' }, `Can’t reach Family Flow since ${since}`),
      h('span', { class: 'muted small' }, 'Showing what it knew then. It reconnects by itself.')),
    h('span', { class: 'display-font num offline-age' }, minutesAgo(view.lastOk) ? `${minutesAgo(view.lastOk)} min old` : 'Just now'));
}

function topRow() {
  const { members, countdowns } = view.data;
  return h('div', { class: 'top' },
    h('div', { class: 'family' }, members.map((m) => avatar(m))),
    view.down ? offlineBanner() : [
      h('div', { class: 'muted small' }, `Updated ${clockText(view.lastOk)}`),
      h('div', { class: 'countdowns' }, countdowns.map((c) => h('div', { class: 'panel countdown' },
        h('span', { class: 'display-font num countdown-n' }, String(c.daysAway)),
        h('span', { class: 'countdown-text' }, `${c.daysAway === 1 ? 'day' : 'days'} to`, h('br'), c.title)))),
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
  return h('section', { class: 'panel section', 'aria-label': 'Today' },
    h('h2', {}, 'Today', asOf()),
    all.length === 0 && h('p', { class: 'empty' }, 'Nothing on the calendar today.'),
    shown.map((e) => h('div', { class: 'event', 'data-past': past(e) ? 'true' : null, 'data-next': e === next && !view.down ? 'true' : null },
      h('span', { class: 'event-time' }, timeOf(e, today)),
      h('span', { style: 'min-width:0' },
        h('span', { class: 'event-title' }, h('span', { class: 'clip' }, e.title),
          e === next && !view.down && soon <= NEXT_SOON_MIN && h('span', { class: 'chip' }, soon < 60 ? `In ${soon} min` : `In ${Math.floor(soon / 60)} h ${soon % 60 ? `${soon % 60} min` : ''}`.trim())),
        (e.memberIds.length > 0 || e.location || e.color) && h('span', { class: 'event-meta' }, dots(e.memberIds, e.color), e.location && h('span', { class: 'clip' }, e.location))))),
    hidden > 0 && h('p', { class: 'more' }, `+${hidden} more`));
}

/** Past three kids the rows go two across, so six fit the panel; a wall can't scroll. */
const kidColumns = (kids) => (kids > 3 ? 2 : 1);
/** The kids the display can name: the ones whose member it has. */
const membersKids = () => { const byId = membersById(); return view.data.kids.filter((k) => byId.has(k.memberId)).length; };

function kidsPanel() {
  const byId = membersById();
  const kids = view.data.kids.filter((k) => byId.has(k.memberId));
  return h('section', { class: 'panel section kids', 'aria-label': 'Kids today' },
    h('h2', {}, 'Kids today', asOf()),
    kids.length === 0 && h('p', { class: 'empty' }, 'No kids’ tasks today.'),
    h('div', { class: `kid-rows${kidColumns(kids.length) > 1 ? ' two' : ''}`, style: `--cols:${kidColumns(kids.length)}` }, kids.map((k) => {
      const m = byId.get(k.memberId);
      const allDone = k.total > 0 && k.done === k.total;
      // The ring fills as tasks get done, around the avatar.
      return h('div', { class: 'kid' },
        h('span', { class: 'ring', style: `--p:${k.total ? Math.round((k.done / k.total) * 100) : 0}` }, avatar(m, false)),
        h('span', { class: 'kid-body' },
          // Two across, the stars card in the well carries the stars, so the row keeps its room for the name.
          h('span', { class: 'kid-head' }, h('span', { class: 'clip' }, `${m.name} · ${k.done} of ${k.total}`), kids.length <= 3 && h('span', { class: 'points' }, `★ ${k.points}`)),
          // A wall can't be tapped, so what opens later is a count, not a fold.
          h('span', { class: 'kid-next clip', 'data-done': allDone ? 'true' : null },
            allDone ? 'All done' : k.next ? `Next: ${k.next}` : k.upcoming ? null : k.total ? `${k.total - k.done - k.missed} still to come` : 'Nothing today',
            !allDone && k.upcoming > 0 && h('span', { class: 'kid-later' }, `${k.next ? ' · ' : ''}${k.upcoming} upcoming`))));
    })));
}

function weekStrip() {
  const { today, weather } = view.data;
  return h('div', { class: 'week' }, [1, 2, 3, 4, 5].map((n) => {
    const date = addDays(today, n);
    const w = weather?.days?.[date];
    const events = onDay(date);
    const room = w ? 2 : 3;
    return h('div', { class: 'panel weekday' },
      h('div', { class: 'weekday-head' }, h('span', {}, shortDay(date)), w && h('span', { class: 'num muted small' }, `${deg(w.hi)} / ${deg(w.lo)}`)),
      w && h('div', { class: 'muted small clip' }, w.text),
      events.slice(0, events.length > room ? room - 1 : room).map((e) => h('div', { class: 'weekday-item' },
        dots(e.memberIds, e.color), h('span', { class: 'clip' }, e.allDay || e.startDate !== date ? e.title : `${e.title} · ${timeOf(e, date)}`))),
      events.length > room && h('div', { class: 'muted small' }, `+${events.length - room + 1} more`));
  }));
}

const dayView = (now) => h('div', { class: 'day' }, sidePanel(now),
  h('main', { class: 'main' }, topRow(), h('div', { class: `middle${kidColumns(membersKids()) > 1 ? ' many-kids' : ''}` }, todayPanel(now), kidsPanel()), weekStrip()));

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
  for (const type of ['member.changed', 'device.changed', 'tasks.changed', 'rewards.changed', 'events.changed', 'weather.changed']) {
    view.stream.addEventListener(type, changed);
  }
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
start();
setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
