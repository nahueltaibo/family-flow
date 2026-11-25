// A parent's Today, in the wall display's grid: a well with the clock, weather and what needs
// a parent, then the day's events, the kids' tasks and the days ahead. One column on a phone.
import { api, avatar, h, timeAgo, whereLink } from './dom.js';
import { cluster, laneCols, lanes, ring } from './ui.js';
import { typeLabel } from './ahead.js';
import { action, clock, doneFold, foldLine, laterFold, myTasksPanel, scheduleName, starsText, stateLine, status, summarize, taskForm, whyText } from './tasks.js';

const WEATHER_ICON = { sun: '☀️', partly: '⛅', cloud: '☁️', rain: '🌧️', snow: '🌨️', storm: '⛈️' };
const DAYS_AHEAD = 6;
const KID_DAYS = 5;
const COUNTDOWNS = 3;
const EVENTS_PER_DAY = 3;
// The next event gets an "In 20 min" chip once it's this close.
const SOON_MIN = 180;
// At night, Tonight keeps this many finished events from earlier, dimmed.
const PAST_AT_NIGHT = 2;
const DEFAULT_NIGHT = { start: '20:30', end: '06:30' };

const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dayName = (date, opts) => new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { ...opts, timeZone: 'UTC' });
const shortDay = (date) => dayName(date, { weekday: 'short', day: 'numeric' });
const deg = (n) => `${Math.round(n)}°`.replace('-', '−');
const hhmm = (ms, tz) => new Date(ms).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** True between the household's night start and end, which may wrap past midnight. */
export function isNight(now, { start = DEFAULT_NIGHT.start, end = DEFAULT_NIGHT.end } = {}, tz = undefined) {
  const t = hhmm(now, tz);
  return start <= end ? t >= start && t < end : t >= start || t < end;
}

/** "Good morning" until noon, "Good afternoon" until five, then "Good evening". */
export function greeting(now, tz) {
  const hour = Number(hhmm(now, tz).slice(0, 2));
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}

/** The tasks panel's title: it follows the clock, so it never says morning at four. */
export function tasksTitle(now, night, tz) {
  if (night) return 'Before bed';
  const hour = Number(hhmm(now, tz).slice(0, 2));
  return hour < 12 ? 'This morning' : hour < 17 ? 'This afternoon' : 'This evening';
}

/**
 * Everything waiting on a parent, oldest first within each kind: tasks to approve,
 * rewards asked for, then people and screens asking to join (admins only get devices).
 */
export function needsList({ tasks, requests, devices, members }) {
  const name = (id) => members.find((m) => m.id === id)?.name ?? 'Someone';
  return [
    ...tasks.filter((t) => t.review === 'pending').map((t) => ({ kind: 'task', id: t.id, task: t, who: name(t.memberId) })),
    ...requests.map((r) => ({ kind: 'reward', id: r.id, request: r, who: name(r.memberId) })),
    ...devices.flatMap((d) => d.members.filter((l) => l.status === 'pending').map((l) => ({ kind: 'device', id: `${d.id}:${l.memberId}`, device: d, link: l, who: name(l.memberId) }))),
    ...devices.filter((d) => d.shared === 'pending').map((d) => ({ kind: 'screen', id: d.id, device: d })),
  ];
}

/** The line the day's finished events fold behind, when the day doesn't fit. */
export const earlierFold = (n) => `↑ ${n} earlier ${n === 1 ? 'event' : 'events'} · show`;

/** Fold the finished events only when there are some and the list overflows its box. */
export const foldsEarlier = ({ past, scrollHeight, clientHeight }) => past > 0 && scrollHeight > clientHeight + 1;

/**
 * Hides `pastRows` behind `button` once `box` turns out to overflow. It's measured after
 * layout, and only where the box scrolls: a list that grows with the page always fits.
 */
function foldOnOverflow(box, pastRows, button) {
  if (!pastRows.length || typeof ResizeObserver === 'undefined') return;
  const seen = new ResizeObserver(() => {
    seen.disconnect();
    if (earlierShown || getComputedStyle(box).overflowY !== 'auto' || !foldsEarlier({ past: pastRows.length, scrollHeight: box.scrollHeight, clientHeight: box.clientHeight })) return;
    pastRows.forEach((r) => { r.hidden = true; });
    button.hidden = false;
  });
  seen.observe(box);
}

/** One read for the whole page. A part that fails just shows empty. `night` overrides the session's window. */
export async function load(ctx, { night: nightHours = null } = {}) {
  const me = ctx.state.member;
  const kid = me.role === 'kid';
  const today = ctx.tasks.today;
  const to = addDays(today, DAYS_AHEAD);
  const [events, weather, days, upcoming, rewards, devices] = await Promise.all([
    api(`/events?from=${today}&to=${to}`).then((r) => r.occurrences).catch(() => []),
    api('/weather').catch(() => ({ days: {} })),
    api(`/days?from=${today}&to=${to}`).then((r) => r.days).catch(() => []),
    api('/upcoming').then((r) => r.items).catch(() => []),
    // The shared screen has no one signed in, so it reads its own stars.
    me.id == null ? { members: [], requests: [] }
      : kid ? api(`/rewards/members/${me.id}`).then((r) => ({ members: [{ memberId: me.id, points: r.points }], requests: [] })).catch(() => ({ members: [], requests: [] }))
        : api('/rewards/overview').catch(() => ({ members: [], requests: [] })),
    ctx.devices ?? (me.role === 'admin' ? api('/devices').then((r) => r.devices).catch(() => []) : []),
  ]);
  const now = Date.parse(ctx.tasks.now) || Date.now();
  const tz = ctx.state.household.timezone;
  const night = isNight(now, nightHours ?? { start: ctx.state.nightStart, end: ctx.state.nightEnd }, tz);
  // A kid sees their own events and the family's.
  const theirs = kid ? events.filter((o) => o.source === 'feed' || !o.memberIds.length || o.memberIds.includes(me.id)) : events;
  const sorted = theirs.sort((a, b) => Number(b.allDay) - Number(a.allDay) || (a.start ?? '').localeCompare(b.start ?? ''));
  return {
    ctx, me, today, tz, now, night, weather, days, upcoming, rewards,
    events: sorted,
    onDay: (date) => sorted.filter((o) => o.startDate <= date && o.endDate >= date),
    needs: needsList({ tasks: ctx.tasks.tasks, requests: rewards.requests, devices, members: ctx.state.members }),
  };
}

const colorOf = (d, o) => (o.source === 'feed' ? o.color : d.ctx.state.members.find((m) => m.id === o.memberIds[0])?.color) ?? 'var(--accent)';
const dots = (d, o) => {
  const colors = o.memberIds.map((id) => d.ctx.state.members.find((m) => m.id === id)?.color).filter(Boolean);
  if (!colors.length) colors.push(colorOf(d, o));
  return h('span', { class: 'dash-dots', 'aria-hidden': 'true' }, colors.slice(0, 4).map((c) => h('i', { style: `background:${c}` })));
};

// --- The well: now, weather, what to wear, an alert -------------------------------

function dayChips(d) {
  const today = d.days.find((x) => x.date === d.today);
  const tomorrow = d.days.find((x) => x.date === addDays(d.today, 1));
  const label = (day) => {
    const { text, off } = typeLabel(day);
    return { text: text === 'School' ? 'School day' : text, off };
  };
  return h('div', { class: 'dash-chips' },
    today && h('span', { class: `chip${label(today).off ? '' : ' chip-accent'}` }, label(today).text),
    d.night && tomorrow && h('span', { class: 'chip' }, `Tomorrow: ${label(tomorrow).text.toLowerCase()}`));
}

function weatherParts(d) {
  const w = d.weather;
  const today = w.days?.[d.today];
  const tomorrow = w.days?.[addDays(d.today, 1)];
  if (!today) return null;
  const temp = w.current ?? today.hi;
  const line = d.night
    ? [`Low ${deg(today.lo)}`, tomorrow && `tomorrow ${tomorrow.text.toLowerCase()}`].filter(Boolean).join(' · ')
    : `${today.text} · high ${deg(today.hi)}, low ${deg(today.lo)}`;
  const wear = d.night
    ? w.tomorrowWear && { label: 'Wear tomorrow', title: w.tomorrowWear, detail: tomorrow && `High ${deg(tomorrow.hi)}, low ${deg(tomorrow.lo)}` }
    : w.wear && { label: 'What to wear', title: w.wear.title, detail: w.wear.detail };
  return { icon: d.night ? '🌙' : WEATHER_ICON[today.kind] ?? '·', temp: deg(temp), line, wear, alert: w.alert };
}

export function wellTop(d) {
  const w = weatherParts(d);
  return [
    h('div', { class: 'dash-now' },
      h('div', { class: 'dash-clock' }, hhmm(d.now, d.tz).replace(/^0(\d)/, '$1')),
      h('div', { class: 'dash-date' }, dayName(d.today, { weekday: 'long', month: 'long', day: 'numeric' })),
      dayChips(d)),
    w && h('div', { class: 'dash-card dash-weather' },
      h('span', { class: 'dash-wx', 'aria-hidden': 'true' }, w.icon),
      h('div', {}, h('div', { class: 'dash-temp' }, w.temp), h('div', { class: 'muted small' }, w.line))),
    w?.wear && h('div', { class: 'dash-card dash-wear-card' },
      h('div', { class: 'eyebrow' }, w.wear.label),
      h('div', { class: 'dash-wear' }, w.wear.title),
      w.wear.detail && h('div', { class: 'muted small' }, w.wear.detail)),
    w?.alert && h('div', { class: 'dash-alert', role: 'note' },
      h('span', { 'aria-hidden': 'true' }, '⚠️'),
      h('div', {}, h('b', { class: 'block' }, w.alert.title), h('span', { class: 'small' }, w.alert.detail))),
  ];
}

// --- Needs you -------------------------------------------------------------------

function needRow(d, n, error) {
  const run = (fn) => action(d.ctx, fn, error);
  const post = (url, body) => () => api(url, { method: 'POST', body });
  const tz = d.tz;
  const pair = (yes, no) => h('div', { class: 'need-buttons' },
    h('button', { class: 'btn btn-primary', type: 'button', 'aria-label': `${yes[0]}: ${parts.title}`, onclick: run(yes[1]) }, yes[0]),
    h('button', { class: 'btn', type: 'button', 'aria-label': `${no[0]}: ${parts.title}`, onclick: run(no[1]) }, no[0]));
  let parts;
  let buttons;
  if (n.kind === 'task') {
    const t = n.task;
    parts = { icon: t.icon || '⭐', label: 'Task', title: `${n.who} · ${t.title}`, detail: [t.doneAt && `Ticked ${clock(t.doneAt, tz)}`, starsText(t.reward.amount)].filter(Boolean).join(' · ') };
    const review = (decision) => post(`/tasks/${t.id}/review`, { decision });
    buttons = () => pair(['Approve', review('approve')], ['Send back', review('reject')]);
  } else if (n.kind === 'reward') {
    const r = n.request;
    const has = d.rewards.members.find((m) => m.memberId === r.memberId)?.points;
    parts = { icon: r.icon || '🎁', label: 'Reward', title: `${n.who} asked: ${r.title}`, detail: [`★ ${r.cost}`, has != null && `has ★ ${has}`, `asked ${timeAgo(r.requestedAt)}`].filter(Boolean).join(' · ') };
    const decide = (decision) => post(`/rewards/requests/${r.id}/decision`, { decision });
    buttons = () => pair(['Approve', decide('approve')], ['Not now', decide('reject')]);
  } else if (n.kind === 'device') {
    parts = { icon: '📱', label: 'Device', title: `${n.who} on “${n.device.name}”`, detail: `Wants to join · asked ${timeAgo(n.link.requestedAt)}` };
    const decide = (decision) => post(`/devices/${n.device.id}/members/${n.link.memberId}`, { decision });
    buttons = () => pair(['Approve', decide('approve')], ['Reject', decide('reject')]);
  } else {
    parts = { icon: '🖥️', label: 'Screen', title: `“${n.device.name}” wants to be the family screen`, detail: `Anyone there sees the family’s day · asked ${timeAgo(n.device.sharedRequestedAt)}` };
    const decide = (decision) => post(`/devices/${n.device.id}/shared`, { decision });
    buttons = () => pair(['Approve', decide('approve')], ['Reject', decide('reject')]);
  }
  return h('div', { class: 'need', 'data-kind': n.kind },
    h('div', { class: 'need-what' },
      h('span', { class: 'need-icon', 'aria-hidden': 'true' }, parts.icon),
      h('span', {}, h('span', { class: 'need-kind' }, parts.label), h('b', { class: 'block' }, parts.title), h('span', { class: 'muted small block' }, parts.detail))),
    buttons());
}

function needsPanel(d, { heading = 'span' } = {}) {
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const title = `Needs you · ${d.needs.length}`;
  return h('section', { class: 'dash-card needs', 'aria-label': `Needs you, ${d.needs.length}` },
    heading === 'h2' ? h('h2', { class: 'dash-h2' }, title) : h('span', { class: 'eyebrow' }, title),
    d.needs.map((n) => needRow(d, n, error)),
    !d.needs.length && h('p', { class: 'muted small' }, 'Nothing is waiting for you.'),
    error);
}

// --- Countdowns ------------------------------------------------------------------

export function countdowns(d, cls) {
  const items = d.upcoming.filter((i) => i.daysAway > 0).slice(0, COUNTDOWNS);
  if (!items.length) return null;
  const label = (i) => (i.kind === 'birthday' ? `🎂 ${i.title}` : i.title);
  return h('div', { class: cls, role: 'list', 'aria-label': 'Coming up' },
    items.map((i) => h('div', { class: 'dash-card count', role: 'listitem' },
      h('b', {}, String(i.daysAway)),
      h('span', {}, `${i.daysAway === 1 ? 'day' : 'days'} to`, h('br'), label(i)))));
}

// --- Events ----------------------------------------------------------------------

function eventRow(d, o, date, { compact = false, plain = false } = {}) {
  const past = !o.allDay && Date.parse(o.end) <= d.now;
  const who = o.memberIds.map((id) => d.ctx.state.members.find((m) => m.id === id)?.name).filter(Boolean);
  const soon = !o.allDay && !past && Math.round((Date.parse(o.start) - d.now) / 60_000);
  const next = o === d.next;
  return h('div', { class: 'ev', 'data-past': past ? 'true' : null, 'data-next': next ? 'true' : null },
    h('span', { class: 'ev-time' }, o.allDay || o.startDate !== date ? 'All day' : clock(o.start, d.tz)),
    h('span', { class: 'ev-body' },
      // Compact rows name nobody, so the dots go beside the title instead of on a line of their own.
      h('b', { class: 'ev-title' }, compact && dots(d, o), o.title),
      (!compact || o.location) && h('span', { class: 'ev-meta' }, !compact && dots(d, o), !compact && who.length > 0 && h('span', {}, who.join(', ')), whereLink(o.location, { plain, cls: 'ev-where' }))),
    next && soon > 0 && soon <= SOON_MIN
      ? h('span', { class: 'chip chip-accent nowrap' }, soon < 60 ? `In ${soon} min` : `In ${Math.floor(soon / 60)} h${soon % 60 ? ` ${soon % 60} min` : ''}`)
      : h('span'));
}

/** The day's events. `kid` titles it My day; `screen` keeps places as text. Neither gets + Add. */
export function eventsPanel(d, { phone = false, kid = false, screen = false } = {}) {
  const todays = d.onDay(d.today);
  const tomorrow = addDays(d.today, 1);
  const isPast = (o) => !o.allDay && Date.parse(o.end) <= d.now;
  d.next = todays.find((o) => !o.allDay && o.startDate === d.today && Date.parse(o.start) > d.now);
  let shown = todays;
  if (d.night) {
    const past = todays.filter(isPast);
    shown = [...past.slice(-PAST_AT_NIGHT), ...todays.filter((o) => !isPast(o))];
  }
  const title = d.night ? 'Tonight' : kid ? 'My day' : 'Today';
  const rows = shown.map((o) => eventRow(d, o, d.today, { compact: phone || screen, plain: screen }));
  const pastRows = shown.map((o, i) => isPast(o) && rows[i]).filter(Boolean);
  const fold = h('button', {
    class: 'fold', type: 'button', 'aria-expanded': 'false', hidden: true,
    onclick: () => { earlierShown = true; pastRows.forEach((r) => { r.hidden = false; }); fold.hidden = true; },
  }, earlierFold(pastRows.length));
  const scroll = h('div', { class: 'dash-scroll' },
    fold,
    rows,
    !shown.length && h('p', { class: 'muted small' }, d.night ? 'Nothing else tonight.' : 'Nothing on the calendar today.'),
    d.night && h('div', { class: 'eyebrow dash-sub' }, `Tomorrow · ${shortDay(tomorrow)}`),
    d.night && d.onDay(tomorrow).map((o) => eventRow(d, o, tomorrow, { compact: phone || screen, plain: screen })),
    d.night && !d.onDay(tomorrow).length && h('p', { class: 'muted small' }, 'Nothing planned tomorrow.'));
  foldOnOverflow(scroll, pastRows, fold);
  return h('section', { class: 'dash-card dash-panel dash-events', 'aria-label': title },
    cluster({ class: 'dash-panel-head' },
      h('h2', { class: 'dash-h2' }, title),
      !kid && !screen && h('button', { class: 'btn btn-mini', type: 'button', onclick: () => d.ctx.openForm('event:new', 'calendar') }, phone ? '+ Event' : '+ Add an event')),
    scroll);
}

// --- Kids' tasks -----------------------------------------------------------------

// Which kid's folds are open, which kid the phone's pill pair shows, and whether
// the day's earlier events were shown.
const unfolded = new Set();
let pickedKid = null;
let earlierShown = false;
// Which tasks' "?" a parent opened.
const whyOpen = new Set();

/** One task's row and the buttons a parent gets for it, shared by today's cards and Yesterday. */
function taskRows(d, m, error) {
  const run = (fn) => action(d.ctx, fn, error);
  const title = (t) => (t.kind === 'optional' ? `🧰 ${t.title}` : t.title);
  // A missed task can still be marked done, for a kid who did it and forgot to tick.
  const markDone = (t) => h('button', {
    class: 'tk-tick', type: 'button', 'aria-label': `Mark done: ${t.title} for ${m.name}`, title: 'Mark done',
    onclick: (event) => {
      const ask = t.state === 'missed'
        ? `Mark “${t.title}” done for ${m.name}? It’s past Gone at, and ${m.name} still gets ${starsText(t.reward.amount)}.`
        : `Mark “${t.title}” done for ${m.name}?`;
      if (confirm(ask)) run(() => api(`/tasks/${t.id}/complete`, { method: 'POST' }))(event);
    },
  });
  const undo = (t) => h('button', {
    class: 'tk-tick', type: 'button', 'aria-label': `Undo: ${t.title} for ${m.name}`, title: 'Undo',
    onclick: run(() => api(`/tasks/${t.id}/undo`, { method: 'POST' })),
  }, '✓');
  const remove = (t) => !t.routineId && h('button', {
    class: 'btn btn-ghost btn-mini tk-delete', type: 'button', 'aria-label': `Delete ${t.title}`, title: 'Delete',
    onclick: (event) => confirm(`Delete “${t.title}”?`) && run(() => api(`/tasks/${t.id}`, { method: 'DELETE' }))(event),
  }, '✕');
  const kind = (t) => (t.state === 'done' ? 'done' : t.state === 'missed' ? 'missed' : t.state === 'upcoming' ? 'later' : 'open');
  // Only a parent's payload carries `schedule`, and only for routines with more than one.
  const why = (t) => t.schedule && h('button', {
    class: 'qm', type: 'button', 'aria-label': `Which schedule: ${t.title}`, 'aria-expanded': String(whyOpen.has(t.id)), title: 'Which schedule',
    onclick: () => { if (whyOpen.has(t.id)) whyOpen.delete(t.id); else whyOpen.add(t.id); d.ctx.rerender(); },
  }, '?');
  const whyPop = (t) => t.schedule && whyOpen.has(t.id) && h('span', { class: 'why-pop' },
    h('b', { class: 'block' }, scheduleName(t.schedule.card)),
    h('span', { class: 'block' }, whyText(t, m.name, d.tz)),
    h('button', { class: 'link-btn', type: 'button', onclick: () => d.ctx.openForm(`routine:${t.routineId}`, 'routines') }, 'Change the schedule'));
  const row = (t) => {
    const k = kind(t);
    // Delete sits before the tick, so the tick is always the row's last, right-hand button.
    const buttons = { open: [remove(t), markDone(t)], later: [remove(t)], missed: [markDone(t)], done: [undo(t)] }[k];
    return h('div', { class: 'tk', 'data-s': k },
      h('span', { class: 'tk-icon', 'aria-hidden': 'true' }, t.icon || '⭐'),
      h('span', { class: 'tk-body' }, h('b', { class: 'block' }, title(t), why(t)),
        stateLine(k === 'done' || k === 'missed' ? k : null, `${status(t, d.tz)} · ${starsText(t.reward.amount)}`, 'muted small'),
        whyPop(t)),
      h('span', { class: 'tk-buttons' }, ...buttons));
  };
  return row;
}

function kidCard(d, m, error) {
  const theirs = d.ctx.tasks.tasks.filter((t) => t.memberId === m.id);
  const s = summarize(theirs);
  // Approvals live only in Needs you.
  const done = theirs.filter((t) => t.state === 'done' && t.review !== 'pending');
  // Open first, then missed: what can still be done comes first. Later and done fold below.
  const rest = ['open', 'missed'].flatMap((state) => theirs.filter((t) => t.state === state));
  const later = theirs.filter((t) => t.state === 'upcoming');
  const points = d.rewards.members.find((r) => r.memberId === m.id)?.points;
  const row = taskRows(d, m, error);
  const fold = (key, list, label, tone) => [
    foldLine(unfolded, `${m.id}:${key}`, list.length, label, d.ctx.rerender, tone),
    list.length > 0 && unfolded.has(`${m.id}:${key}`) && list.map(row),
  ];
  return h('div', { class: 'lane kidc', 'data-member': m.id },
    h('header', { class: 'kidc-head' },
      ring(m, s.done, s.total),
      h('b', { class: 'grow' }, `${m.name} · ${s.done} of ${s.total}`),
      points != null && h('span', { class: 'reward' }, starsText(points))),
    rest.map(row),
    !rest.length && !later.length && s.total > 0 && s.done === s.total && h('span', { class: 'small good-text' }, 'All done for today'),
    ...fold('later', later, laterFold),
    ...fold('done', done, doneFold, 'good'));
}

/** Yesterday's missed tasks, and those marked done after Gone at so they can be undone. */
function yesterdayList(d, error) {
  const tasks = (d.ctx.tasks.yesterday?.tasks ?? []).filter((t) => t.state === 'missed' || t.afterGoneAt);
  if (!tasks.length) return null;
  const missed = tasks.filter((t) => t.state === 'missed').length;
  return h('div', { class: 'yesterday' },
    h('h3', {}, missed ? `Yesterday · ${missed} missed` : 'Yesterday'),
    d.ctx.state.members.filter((m) => tasks.some((t) => t.memberId === m.id)).map((m) => h('div', { class: 'yesterday-kid' },
      h('div', { class: 'row' }, avatar(m, 'avatar-sm'), h('b', {}, m.name)),
      tasks.filter((t) => t.memberId === m.id).map(taskRows(d, m, error)))));
}

function tasksPanel(d, { phone = false } = {}) {
  const ctx = d.ctx;
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const people = ctx.state.members.filter((m) => ctx.tasks.tasks.some((t) => t.memberId === m.id));
  if (!people.some((m) => m.id === pickedKid)) pickedKid = people[0]?.id ?? null;
  const shown = phone ? people.filter((m) => m.id === pickedKid) : people;
  const title = tasksTitle(d.now, d.night, d.tz);
  const pills = phone && people.length > 1 && kidSwitch(people, ctx.tasks.tasks, pickedKid, (id) => { pickedKid = id; ctx.rerender(); });
  return h('section', { class: 'dash-card dash-panel dash-tasks', 'aria-label': title },
    cluster({ class: 'dash-panel-head' },
      h('h2', { class: 'dash-h2' }, title),
      ctx.form !== 'task' && h('button', { class: 'btn btn-primary btn-mini', type: 'button', onclick: () => ctx.openForm('task') }, '+ Add a task')),
    ctx.form === 'task' && taskForm(ctx, null, { once: true }),
    pills,
    people.length === 0 && h('p', { class: 'muted small' }, 'No tasks today.'),
    people.length > 0 && lanes({ class: 'kid-lanes', cols: laneCols(shown.length) }, shown.map((m) => kidCard(d, m, error))),
    yesterdayList(d, error),
    error);
}

/**
 * On a phone, one ring per kid picks whose lane shows: progress at a glance, and six fit
 * a 360 px screen. Each ring's name says how far they are, for a screen reader too.
 */
export function kidSwitch(people, tasks, picked, onPick) {
  return h('div', { class: 'switch', role: 'group', 'aria-label': 'Whose tasks', style: `--n:${people.length}` }, people.map((m) => {
    const s = summarize(tasks.filter((t) => t.memberId === m.id));
    return h('button', {
      type: 'button', 'aria-pressed': String(m.id === picked), 'aria-label': `${m.name} · ${s.done}/${s.total}`, onclick: () => onPick(m.id),
    }, ring(m, s.done, s.total, { role: null, 'aria-hidden': 'true' }), h('span', { class: 'clip', 'aria-hidden': 'true' }, m.name));
  }));
}

// --- The days ahead --------------------------------------------------------------

function dayCard(d, date, i) {
  const w = d.weather.days?.[date];
  const day = d.days.find((x) => x.date === date);
  const type = day && typeLabel(day);
  const events = d.onDay(date);
  const room = events.length > EVENTS_PER_DAY ? EVENTS_PER_DAY - 1 : EVENTS_PER_DAY;
  const first = i === 0 && d.night;
  const note = [type && (type.off || type.text !== 'School') && type.text, w?.text].filter(Boolean).join(' · ');
  return h('section', { class: `dash-card dash-day${first ? ' first' : ''}`, 'aria-label': first ? 'Tomorrow' : dayName(date, { weekday: 'long' }) },
    h('header', {}, h('b', {}, first ? 'Tomorrow' : shortDay(date)), w && h('span', { class: 'muted small num' }, `${deg(w.hi)} / ${deg(w.lo)}`)),
    (w || note) && h('span', { class: 'dash-day-note' }, w && `${WEATHER_ICON[w.kind] ?? ''} `, note),
    events.slice(0, room).map((o) => h('span', { class: 'dash-day-ev' },
      h('i', { style: `background:${colorOf(d, o)}`, 'aria-hidden': 'true' }),
      h('span', { class: 'clip' }, o.allDay || o.startDate !== date ? o.title : `${o.title} · ${clock(o.start, d.tz)}`))),
    events.length > room && h('span', { class: 'muted small' }, `+${events.length - room} more`),
    !events.length && h('span', { class: 'muted small' }, 'Nothing planned'));
}

export function daysRow(d, cls, count = DAYS_AHEAD) {
  return h('div', { class: cls }, Array.from({ length: count }, (_, i) => dayCard(d, addDays(d.today, i + 1), i)));
}

// --- Pages -----------------------------------------------------------------------

/** The laptop grid: the well on the left, then the header, events beside tasks, and the days. */
export async function parentToday(ctx) {
  const d = await load(ctx);
  return h('div', { class: `dash${d.night ? ' is-night' : ''}` },
    h('aside', { class: 'dash-well', 'aria-label': 'Now' }, wellTop(d), needsPanel(d)),
    h('div', { class: 'dash-main' },
      h('header', { class: 'dash-head' },
        h('div', { class: 'dash-hello' }, h('span', { class: 'muted small block' }, greeting(d.now, d.tz)), h('h1', {}, `Hi, ${d.me.name}`)),
        countdowns(d, 'dash-counts')),
      h('div', { class: 'dash-mid' }, eventsPanel(d), tasksPanel(d)),
      daysRow(d, 'dash-days')));
}

/** A phone or tablet: one column, the days scrolling sideways. The page header comes from the caller. */
export async function parentTodayPhone(ctx) {
  const d = await load(ctx);
  return [
    nowCard(d),
    needsPanel(d, { heading: 'h2' }),
    countdowns(d, 'scroller'),
    tasksPanel(d, { phone: true }),
    eventsPanel(d, { phone: true }),
    h('span', { class: 'eyebrow' }, d.night ? 'Tomorrow and after' : 'This week'),
    daysRow(d, 'days-strip scroller'),
  ].filter(Boolean);
}

/** Clock, weather and what to wear in one card, for a phone. */
function nowCard(d) {
  const w = weatherParts(d);
  return h('section', { class: 'dash-card dash-now-card', 'aria-label': 'Now' },
    h('span', { class: 'dash-clock' }, hhmm(d.now, d.tz).replace(/^0(\d)/, '$1')),
    w ? h('span', { class: 'dash-now-wx' }, h('span', { 'aria-hidden': 'true' }, w.icon), h('span', { class: 'dash-temp' }, w.temp)) : h('span'),
    h('span', { class: 'dash-now-date' }, dayName(d.today, { weekday: 'short', month: 'short', day: 'numeric' }), dayChips(d)),
    w ? h('span', { class: 'muted small dash-now-line' }, w.line) : h('span'),
    (w?.wear || w?.alert) && h('span', { class: 'dash-now-wear' },
      w.wear && h('span', {}, '🧥 ', h('b', {}, w.wear.title)),
      w.alert && h('span', { class: 'critical-text' }, `⚠️ ${w.alert.title}`)));
}

// --- A kid's Today ---------------------------------------------------------------

/** "Morning, Mia": a kid's greeting, without the "Good". */
export function kidGreeting(now, tz, name) {
  const part = greeting(now, tz).slice('Good '.length);
  return `${part[0].toUpperCase()}${part.slice(1)}, ${name}`;
}

/** A kid's stars, and the way to spend them. */
function myStars(d) {
  const points = d.rewards.members.find((m) => m.memberId === d.me.id)?.points ?? 0;
  return h('section', { class: 'dash-card my-stars', 'aria-label': 'My stars' },
    h('div', { class: 'row' }, h('span', { class: 'eyebrow grow' }, 'My stars'),
      h('button', { class: 'top-chip stars-chip', type: 'button', 'aria-label': `${points} stars, open rewards`, onclick: () => d.ctx.goSection('rewards') }, starsText(points))),
    h('span', { class: 'muted small' }, 'Spend them on rewards, or keep collecting.'),
    h('button', { class: 'btn', type: 'button', onclick: () => d.ctx.goSection('rewards') }, '⭐ Rewards'));
}

/**
 * A kid's Today in the parent grid: the well with their stars, My day beside My tasks,
 * and the days ahead. One column on a phone or portrait tablet. `jobs` is the Job board
 * entry that closes My tasks.
 */
export async function kidToday(ctx, { wide, jobs }) {
  const d = await load(ctx);
  const tasks = myTasksPanel(ctx, { title: d.night ? 'Before bed' : 'My tasks', entry: jobs });
  if (!wide) {
    return [
      nowCard(d),
      tasks,
      eventsPanel(d, { phone: true, kid: true }),
      countdowns(d, 'scroller'),
      h('span', { class: 'eyebrow' }, d.night ? 'Tomorrow and after' : 'This week'),
      daysRow(d, 'days-strip scroller'),
    ].filter(Boolean);
  }
  return [h('div', { class: `dash kid-dash${d.night ? ' is-night' : ''}` },
    h('aside', { class: 'dash-well', 'aria-label': 'Now' }, wellTop(d), myStars(d)),
    h('div', { class: 'dash-main' },
      h('header', { class: 'dash-head' },
        h('div', { class: 'dash-hello' }, h('h1', {}, kidGreeting(d.now, d.tz, d.me.name))),
        countdowns(d, 'dash-counts')),
      h('div', { class: 'dash-mid' }, eventsPanel(d, { kid: true }), tasks),
      daysRow(d, 'dash-days', KID_DAYS)))];
}
