// A kid's own view on a shared screen: the session bar on top, closing after the household's idle time.
import { api, avatar, h } from './dom.js';

const WARN_S = 5;
// Touches reach the server at most this often; it gives the session that much slack.
const TOUCH_EVERY_MS = 5_000;
// Done goes back to the dashboard this soon even if the sign-out hangs; the server's idle end covers it.
const END_WAIT_MS = 2_000;
const RING = 53.4;

const hhmmIn = (tz) => new Date().toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** True between `start` and `end` (HH:MM) in the family's zone; a range past midnight wraps. */
export function inHours(start, end, tz) {
  const t = hhmmIn(tz);
  return start <= end ? t >= start && t < end : t >= start || t < end;
}

/** The admin's per-device theme wins; otherwise day is light and night is dark, as on the dashboard. */
export function applyWallTheme(wall, theme = 'system') {
  const night = inHours(wall.nightStart, wall.nightEnd, wall.timezone);
  document.documentElement.dataset.theme = theme === 'light' || theme === 'dark' ? theme : night ? 'dark' : 'light';
}

/** "Closes in 12 s", or the warning in the last 5 s. */
export const leftText = (s) => (s <= WARN_S ? `Closing in ${s} s · touch to stay` : `Closes in ${s} s`);

let session = null;

/**
 * Starts counting the kid's idle time once per page. Any touch restarts it; at zero, or on Done,
 * the session ends and the screen goes back to the dashboard.
 */
export function startWallSession(idleSeconds) {
  if (session) return session;
  let deadline = Date.now() + idleSeconds * 1000;
  let lastSent = Date.now();
  const touch = () => {
    deadline = Date.now() + idleSeconds * 1000;
    if (Date.now() - lastSent >= TOUCH_EVERY_MS) {
      lastSent = Date.now();
      api('/session/touch', { method: 'POST' }).catch(() => {});
    }
    paint();
  };
  const end = async () => {
    clearInterval(timer);
    await Promise.race([api('/session', { method: 'DELETE' }).catch(() => {}), new Promise((resolve) => { setTimeout(resolve, END_WAIT_MS); })]);
    location.replace('/display');
  };
  const paint = () => {
    const s = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    for (const bar of document.querySelectorAll('.sbar')) {
      bar.dataset.warn = String(s <= WARN_S);
      bar.querySelector('.left-text').textContent = leftText(s);
      bar.querySelector('.left-ring').setAttribute('stroke-dasharray', `${(RING * s / idleSeconds).toFixed(1)} ${RING}`);
    }
    if (s <= 0) end();
  };
  for (const type of ['pointerdown', 'keydown', 'touchstart', 'wheel']) window.addEventListener(type, touch, { passive: true, capture: true });
  const timer = setInterval(paint, 250);
  session = { end, paint, idleSeconds };
  return session;
}

/** The 64 px bar: who, the time left with its ring, and Done. */
export function sessionBar(me, idleSeconds) {
  const current = startWallSession(idleSeconds);
  const ring = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  ring.setAttribute('width', '22');
  ring.setAttribute('height', '22');
  ring.setAttribute('viewBox', '0 0 22 22');
  ring.setAttribute('aria-hidden', 'true');
  ring.innerHTML = '<circle cx="11" cy="11" r="8.5" fill="none" style="stroke: var(--line)" stroke-width="3"/><circle class="left-ring" cx="11" cy="11" r="8.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" transform="rotate(-90 11 11)"/>';
  const bar = h('div', { class: 'sbar', role: 'region', 'aria-label': 'Signed in on the shared screen' },
    avatar(me),
    h('span', { class: 'who' }, h('b', {}, `${me.name}’s screen`), h('small', {}, 'Any touch keeps it open')),
    h('span', { class: 'grow' }),
    h('span', { class: 'left', role: 'timer', 'aria-live': 'off' }, ring, h('span', { class: 'left-text' }, leftText(idleSeconds))),
    h('button', { class: 'done', type: 'button', onclick: () => current.end() }, 'Done 👋'));
  queueMicrotask(current.paint);
  return bar;
}
