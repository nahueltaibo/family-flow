import { api, avatar, h } from './dom.js';
import { loadTasks, summarize } from './tasks.js';

const WEATHER_ICON = { sun: '☀️', partly: '⛅', cloud: '☁️', rain: '🌧️', snow: '🌨️', storm: '⛈️' };
const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function clockIn(tz, opts) {
  return new Date().toLocaleString(undefined, { timeZone: tz, ...opts });
}

/** True between the family's night start and night end, in its own time zone. */
export function isNight(screen) {
  const hhmm = new Date().toLocaleTimeString('en-GB', { timeZone: screen.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const { nightStart: start, nightEnd: end } = screen;
  return start <= end ? hhmm >= start && hhmm < end : hhmm >= start || hhmm < end;
}

/** Day is light and night is dark on the shared screen, whatever the device prefers. */
export function applyScreenTheme(screen, theme = 'system') {
  const root = document.documentElement;
  if (theme !== 'system') {
    root.dataset.theme = theme;
    root.classList.remove('screen-night');
    return;
  }
  if (!screen) {
    root.removeAttribute('data-theme');
    root.classList.remove('screen-night');
    return;
  }
  const night = isNight(screen);
  root.dataset.theme = night ? 'dark' : 'light';
  root.classList.toggle('screen-night', night);
}

/**
 * The family view on a shared screen: no PIN, glanceable from across the room.
 * Tapping a person opens their PIN pad; `openPin(member)` takes it from there.
 */
export async function familyView(ctx, openPin) {
  const tz = ctx.state.household.timezone;
  const tasks = await loadTasks();
  const today = tasks.today;
  const night = isNight(ctx.state.screen);
  const [{ occurrences }, weather, { lists }] = await Promise.all([
    api(`/events?from=${today}&to=${addDays(today, 1)}`),
    api('/weather'),
    api('/lists'),
  ]);
  const shopping = lists.find((l) => l.kind === 'shopping') ?? lists[0];
  const list = shopping ? await api(`/lists/${shopping.id}`) : null;
  const time = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: tz });
  const eventsOn = (date) => occurrences.filter((o) => o.startDate <= date && o.endDate >= date);
  const who = (o) => (o.source === 'feed' ? o.feedName : o.memberIds.length ? o.memberIds.map((id) => ctx.state.members.find((m) => m.id === id)?.name).filter(Boolean).join(', ') : 'Everyone');
  const eventRow = (o) => h('div', { class: 'screen-event' },
    h('span', { class: 'screen-event-time' }, o.allDay ? 'All day' : time(o.start)),
    h('div', {}, h('b', {}, o.title), h('span', { class: 'muted small block' }, [who(o), o.location].filter(Boolean).join(' · '))));

  const wx = weather.days?.[today];
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const item = h('input', { maxLength: 120, autocomplete: 'off', placeholder: 'Add to the list', 'aria-label': `Add to ${shopping?.name ?? 'the list'}`, 'data-focus-key': 'screen-add' });

  const detail = h('aside', { class: 'screen-detail' },
    h('div', { class: 'screen-clock' },
      h('span', { class: 'screen-time', 'data-tz': tz }, clockIn(tz, { hour: 'numeric', minute: '2-digit' })),
      h('span', { class: 'screen-date' }, clockIn(tz, { weekday: 'long', month: 'long', day: 'numeric' }))),
    wx && h('div', { class: 'screen-card' },
      h('div', { class: 'row' }, h('span', { class: 'weather-icon', 'aria-hidden': 'true' }, WEATHER_ICON[wx.kind]), h('b', { class: 'big' }, `${wx.hi}° / ${wx.lo}°`)),
      h('span', { class: 'muted small' }, wx.text),
      weather.wear && h('div', {}, h('b', {}, weather.wear.title), h('span', { class: 'muted small block' }, weather.wear.detail))),
    weather.alert && h('p', { class: 'alert' }, h('b', {}, weather.alert.title), ` · ${weather.alert.detail}`),
    list && h('div', { class: 'screen-card grow-card' },
      h('b', {}, `${shopping.name} · ${list.items.filter((i) => !i.done).length}`),
      h('ul', { class: 'screen-list' }, list.items.filter((i) => !i.done).slice(0, 8).map((i) => h('li', {}, [i.quantity, i.name].filter(Boolean).join(' ')))),
      // Anyone at the screen can add to the list, no PIN needed.
      h('form', {
        class: 'row add-item',
        onsubmit: async (e) => {
          e.preventDefault();
          if (!item.value.trim()) return;
          try {
            await api(`/lists/${shopping.id}/items`, { method: 'POST', body: { text: item.value } });
            item.value = '';
            await ctx.refresh();
          } catch (err) {
            error.textContent = err.message;
            error.hidden = false;
          }
        },
      }, item, h('button', { class: 'btn btn-primary', type: 'submit', 'aria-label': 'Add' }, '+')),
      error));

  const people = ctx.state.members.map((m) => {
    const theirs = tasks.tasks.filter((t) => t.memberId === m.id);
    const s = summarize(theirs);
    const next = theirs.find((t) => t.state === 'open');
    return h('button', { class: 'screen-person', type: 'button', onclick: () => openPin(m), 'aria-label': `${m.name}: open with your PIN` },
      avatar(m, 'avatar-lg'),
      h('b', {}, m.name),
      s.total ? h('span', { class: 'small' }, `${s.done} of ${s.total} done`) : h('span', { class: 'muted small' }, 'No tasks today'),
      s.total > 0 && h('span', { class: 'progress', 'aria-hidden': 'true' }, h('span', { style: `width:${Math.round((s.done / s.total) * 100)}%;background:${m.color}` })),
      next && h('span', { class: 'muted small screen-next' }, `${next.icon ?? ''} ${next.title}`.trim()));
  });

  const main = h('main', { class: 'screen-main' },
    night && h('p', { class: 'screen-night-note' }, 'Good night. Here’s tomorrow.'),
    h('section', {},
      h('h2', {}, night ? 'Tomorrow' : 'Today'),
      (night ? eventsOn(addDays(today, 1)) : eventsOn(today)).map(eventRow),
      !(night ? eventsOn(addDays(today, 1)) : eventsOn(today)).length && h('p', { class: 'muted' }, 'Nothing planned.')),
    !night && eventsOn(addDays(today, 1)).length > 0 && h('section', {},
      h('h3', {}, 'Tomorrow'),
      eventsOn(addDays(today, 1)).slice(0, 4).map(eventRow)),
    h('section', { class: 'screen-people', 'aria-label': 'Family' }, people));

  return h('div', { class: 'screen' }, detail, main);
}

/**
 * The bar above a member's own view on the shared screen. It counts down the
 * idle time; any touch starts it again, and at zero the view closes.
 */
let deadline = null;
let lastTouchSent = 0;
const TOUCH_EVERY_MS = 5_000;

export function focusBar(ctx, idleSeconds, close) {
  const me = ctx.state.member;
  const left = h('span', { class: 'muted small' });
  // Kept across redraws: a live update or a refresh must not restart the countdown.
  deadline ??= Date.now() + idleSeconds * 1000;
  const reset = () => {
    deadline = Date.now() + idleSeconds * 1000;
    if (Date.now() - lastTouchSent > TOUCH_EVERY_MS) {
      lastTouchSent = Date.now();
      api('/session/touch', { method: 'POST' }).catch(() => {});
    }
  };
  const finish = () => {
    deadline = null;
    close();
  };
  const tick = () => {
    const s = Math.ceil((deadline - Date.now()) / 1000);
    if (s <= 0) {
      stop();
      finish();
      return;
    }
    left.textContent = `Closes in ${s} s`;
  };
  const events = ['pointerdown', 'keydown', 'touchstart'];
  events.forEach((e) => window.addEventListener(e, reset, { passive: true }));
  const timer = setInterval(tick, 500);
  function stop() {
    clearInterval(timer);
    events.forEach((e) => window.removeEventListener(e, reset));
  }
  tick();
  return {
    stop,
    node: h('div', { class: 'panel row focus-bar' },
      avatar(me, 'avatar-lg'),
      h('div', { class: 'grow' }, h('h2', {}, `Hi, ${me.name}`), left),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => { stop(); finish(); } }, 'Done')),
  };
}

/** A banner when the screen can't reach the server, saying how old what it shows is. */
export function offlineBanner(lastOk) {
  const at = lastOk ? new Date(lastOk).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : null;
  return h('div', { class: 'offline', role: 'status' }, `Offline${at ? ` · last updated ${at}` : ''}. Ticks can’t be saved until it’s back.`);
}


// The clock keeps time on its own, even while the screen is offline and can't redraw.
setInterval(() => {
  for (const el of document.querySelectorAll('.screen-time[data-tz]')) {
    el.textContent = clockIn(el.dataset.tz, { hour: 'numeric', minute: '2-digit' });
  }
}, 10_000);
