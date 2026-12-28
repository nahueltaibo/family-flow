// The tablet bar: stars a kid earns today turn into tablet minutes, one for one. The kid's card,
// the parents' controls, and the form behind them. The lock itself is in the Android app.
import { ask, inApp } from './bridge.js';
import { api, avatar, h, minutesTime } from './dom.js';
import { act, errorLine, field, fieldId, formShell } from './form-shell.js';
import { starsText } from './tasks.js';
import { cluster, stack } from './ui.js';

const EXTRA_MINUTES = 15;
const TASKS_NAMED = 3;
const TICK_MS = 10_000;

const minutes = (n) => `${n} ${n === 1 ? 'minute' : 'minutes'}`;
const at = (time) => {
  const [hh, mm] = time.split(':').map(Number);
  return minutesTime(hh * 60 + mm);
};
/** Minutes left, rounded up, so "1 min" shows until it's over. */
export const minutesLeft = (seconds) => Math.ceil(seconds / 60);

/** How full the bar is, in minutes: what's been asked for, plus what's ready to use. A parent's extra minutes aren't earned. */
export const barMinutes = (t) => t.claimed + t.claimable;

/** The bar's two parts, as percentages of the day's limit: used, then still to use. */
export function barParts(t) {
  const share = (n) => Math.min(100, Math.max(0, (n / t.limit) * 100));
  const full = share(barMinutes(t));
  const used = Math.min(full, share(t.usedSeconds / 60));
  return { used, left: full - used };
}

/** What a kid's card says: the big line, the one under it, and the one under the bar. */
export function kidLines(t, tasks = []) {
  const left = minutesLeft(t.remainingSeconds);
  const toGo = Math.max(0, t.limit - barMinutes(t));
  const open = tasks.filter((k) => k.state === 'open' && k.reward.amount > 0);
  const named = open.slice(0, TASKS_NAMED).map((k) => `${k.icon ? `${k.icon} ` : ''}${k.title} ${starsText(k.reward.amount)}`).join(', ');
  if (t.lock === 'bedtime') return { big: 'Bedtime', side: t.parentLocked ? 'Locked by a parent too' : `Back at ${at(t.bedEnd)}`, foot: `The tablet sleeps from ${at(t.bedStart)}.` };
  if (t.lock === 'parent') return { big: 'Locked by a parent', side: left ? `${left} min saved for later` : 'Your stars still count', foot: 'Ask a parent to unlock it.' };
  const full = toGo === 0 ? 'The bar is full. More stars go to your savings.' : null;
  if (t.lock === null) {
    return {
      big: `${left} min left`,
      side: t.counting ? 'Timer runs while the screen is on' : 'Paused. The timer runs while you use the tablet',
      foot: full ?? `Earn ${toGo} more${t.asked ? ' and they add to your time' : ''}${named ? `: ${named}` : '.'}`,
    };
  }
  if (t.claimable > 0) return { big: `${minutes(t.claimable)} earned`, side: `of ${t.limit} today`, foot: full ?? `${toGo} to go${named ? `: ${named}` : '.'}` };
  if (t.usedSeconds > 0) {
    const used = minutes(Math.round(t.usedSeconds / 60));
    if (toGo === 0) return { big: `All ${used} used`, side: 'Fresh bar tomorrow', foot: 'Stars from now on go to your savings.' };
    return { big: 'Time’s up', side: `You used ${used} today`, foot: `Earn more stars and the tablet opens again${named ? `: ${named}` : '.'}` };
  }
  return { big: '0 minutes earned', side: `of ${t.limit} today`, foot: `Every star you earn is a minute${named ? `. Start with ${named}` : '.'}` };
}

/** Setups where nothing locks the tablet yet, or any more. */
const NOT_WORKING = new Set(['no-device', 'waiting', 'not-allowed']);

/** What a parent's row says: the state, and a line under it with its tone. */
export function parentLines(t) {
  const left = minutesLeft(t.remainingSeconds);
  const saved = left ? `${left} min saved` : `${barMinutes(t)} of ${t.limit} min earned`;
  const state = t.lock === 'bedtime' ? 'bedtime'
    : t.lock === 'parent' ? 'locked by a parent'
      : t.lock === null ? `${left} min left`
        : t.claimable > 0 ? `${t.claimable} min ready` : t.usedSeconds > 0 ? 'time’s up' : 'nothing earned yet';
  const line = NOT_WORKING.has(t.setup) ? 'Lock not working' : t.lock === 'bedtime' ? `Until ${at(t.bedEnd)}${t.parentLocked ? ', then locked by a parent' : ''}`
    : t.lock === 'parent' ? saved
      : t.counting ? 'In use now' : t.lock === null ? 'Paused, not in use' : `Locked · ${barMinutes(t)} of ${t.limit} min earned`;
  return { state, line };
}

const SETUP = {
  'no-device': (name) => [`Pick ${name}’s tablet.`, 'The one it had was removed. Choose another in its settings.'],
  waiting: (name) => [`Finish on ${name}’s tablet.`, `Update the Family Flow app there, sign in as ${name} and tap Allow on Today. Nothing to allow? Check which tablet is picked in ⚙️.`],
  'not-allowed': (name) => [`The lock is off on ${name}’s tablet.`, `Open the Family Flow app there as ${name} and tap Allow on Today.`],
  quiet: (name) => [`${name}’s tablet stopped checking in.`, 'It may be offline, or the lock may be off.'],
};

function bar(t, label) {
  const { used, left } = barParts(t);
  return h('span', { class: 'bar tb-bar', role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': t.limit, 'aria-valuenow': Math.min(t.limit, barMinutes(t)) },
    h('span', { class: 'tb-used', style: `width:${used}%` }), h('span', { class: 'tb-left', style: `width:${left}%` }));
}

/** Repaints with the time that has passed while the tablet counts, until the element leaves the page. */
function countDown(el, t, paint) {
  if (!t.counting) return;
  const from = Date.now();
  const timer = setInterval(() => {
    if (!el.isConnected) return clearInterval(timer);
    const gone = Math.min(t.remainingSeconds, Math.floor((Date.now() - from) / 1000));
    paint({ ...t, remainingSeconds: t.remainingSeconds - gone, usedSeconds: t.usedSeconds + gone });
  }, TICK_MS);
}

// --- A kid's card ---------------------------------------------------------------

const mine = async () => (await api('/tablets')).tablets[0];

/** Why the app couldn't answer about the lock: true when it's a version from before the lock. */
export const appTooOld = (message) => /^Unknown question|has no notifications/.test(message);

/**
 * In the app, asks it to check in now, and offers Allow while the lock can't work yet. Also says
 * when this app is too old for the lock, or when the lock is waiting for another device.
 */
function lockHere(ctx, t) {
  const slot = h('div', { class: 'tb-setup' });
  if (!inApp()) return slot;
  const say = (title, text, button) => slot.replaceChildren(h('div', { class: 'tb-warn' }, h('span', { class: 'grow' }, h('b', {}, `${title} `), text), button));
  if (t.deviceId !== ctx.state.device.id) {
    if (t.setup === 'waiting') say('The tablet lock is set for another device.', `To lock this one, a parent picks “${ctx.state.device.name}” in Rewards, under Tablets.`);
    return slot;
  }
  const error = errorLine();
  const allow = () => ask('tablet.allow').then(check).catch((err) => {
    error.textContent = err.message;
    error.hidden = false;
    slot.append(error);
  });
  const check = () => ask('tablet').then((lock) => {
    if (!lock.on || lock.canLock) return slot.replaceChildren();
    say('With a parent: finish the lock on this tablet.', lock.next, h('button', { class: 'btn', type: 'button', onclick: allow }, 'Allow'));
  }).catch((err) => {
    if (appTooOld(err.message)) say('With a parent: update the Family Flow app.', 'This version can’t lock the tablet. Close the app, open it again and tap Update when it offers it.');
  });
  // Coming back from Android's settings, there's the next thing to allow, or nothing.
  const back = () => {
    if (slot.isConnected) check();
    else removeEventListener('focus', back);
  };
  addEventListener('focus', back);
  check();
  return slot;
}

/** The kid's tablet card, or null when a parent hasn't turned the lock on. */
export async function kidTablet(ctx) {
  const t = await mine();
  if (!t?.enabled) return null;
  const tasks = ctx.tasks.tasks.filter((k) => k.memberId === t.memberId && k.date === ctx.tasks.today);
  const error = errorLine();
  const body = h('div', { class: 'tb-body' });
  const ready = t.claimable > 0 && (t.lock === 'empty' || t.lock === null);
  const paint = (now) => {
    const lines = kidLines(now, tasks);
    const toGo = lines.foot.match(/^\d+ to go/)?.[0];
    body.replaceChildren(
      cluster({ class: 'tb-head' },
        h('span', { class: 'ic', 'aria-hidden': 'true' }, now.lock === 'bedtime' ? '🌙' : now.lock === 'parent' ? '🔒' : '📱'),
        h('span', { class: 'tb-text grow' }, h('b', { class: 'tb-big' }, lines.big), h('span', { class: 'muted' }, lines.side)),
        ready && h('button', { class: 'btn btn-primary', type: 'button', onclick: act(ctx, error, () => api('/tablets/claim', { method: 'POST' })) }, `Use my ${minutes(t.claimable)}`)),
      bar(now, 'Tablet minutes earned today'),
      h('span', { class: 'tb-foot' }, toGo && h('b', {}, toGo), toGo ? lines.foot.slice(toGo.length) : lines.foot));
  };
  paint(t);
  countDown(body, t, paint);
  return h('section', { class: 'panel tb-card', 'aria-label': 'Tablet time' }, body, lockHere(ctx, t), error);
}

/** One line on a kid's Today that opens Rewards, with what the lock still needs under it. */
export async function tabletStrip(ctx) {
  const t = await mine();
  if (!t?.enabled) return null;
  const { big, side } = kidLines(t);
  const strip = h('button', { class: 'panel tb-strip', type: 'button', 'aria-label': `Tablet: ${big}. Open rewards`, onclick: () => ctx.goSection('rewards') },
    h('span', { class: 'tb-strip-line' }, h('span', { 'aria-hidden': 'true' }, '📱'), h('b', { class: 'grow' }, big), h('span', { class: 'chev', 'aria-hidden': 'true' }, '›')),
    bar(t, 'Tablet minutes earned today'),
    h('span', { class: 'small muted' }, side));
  return h('div', { class: 'tb-today' }, strip, lockHere(ctx, t));
}

// --- Parents ---------------------------------------------------------------------

function tabletRow(ctx, t, member, error) {
  const post = (path, body) => act(ctx, error, () => api(`/tablets/${t.memberId}/${path}`, { method: 'POST', body }));
  const problem = SETUP[t.setup]?.(member.name);
  const text = h('span', { class: 'tb-text grow' });
  const meter = h('span', { class: 'tb-meter' });
  const row = h('div', { class: 'tb-row', role: 'group', 'aria-label': `${member.name}’s tablet` },
    h('div', { class: 'tb-row-head' }, avatar(member), text,
      h('button', { class: 'btn icon-btn btn-ghost', type: 'button', 'aria-label': `${member.name}’s tablet settings`, onclick: () => ctx.openForm(`tablet:${t.memberId}`) }, '⚙️')),
    meter,
    problem && h('div', { class: 'tb-warn' }, h('span', {}, h('b', {}, `⚠️ ${problem[0]} `), problem[1])),
    cluster({ class: 'tb-actions' },
      t.parentLocked
        ? h('button', { class: 'btn btn-primary btn-mini', type: 'button', onclick: post('lock', { locked: false }) }, '🔓 Unlock')
        : h('button', { class: 'btn btn-mini', type: 'button', onclick: post('lock', { locked: true }) }, '🔒 Lock now'),
      t.lock !== 'bedtime' && h('button', { class: 'btn btn-mini', type: 'button', 'aria-label': `Give ${member.name} ${EXTRA_MINUTES} minutes`, onclick: post('minutes', { minutes: EXTRA_MINUTES }) }, `＋ ${EXTRA_MINUTES} min`)));
  const paint = (now) => {
    const { state, line } = parentLines(now);
    text.replaceChildren(h('b', {}, `${member.name} · ${state}`), h('span', { class: 'small muted tb-now', 'data-tone': NOT_WORKING.has(now.setup) || now.setup === 'quiet' ? 'warn' : now.counting ? 'on' : 'off' }, line));
    meter.replaceChildren(bar(now, `${member.name}’s tablet minutes earned today`));
  };
  paint(t);
  countDown(row, t, paint);
  return row;
}

/** Each kid's tablet with its controls. A kid whose lock is off is one row that sets it up. */
export function tabletsPanel(ctx, tablets, error) {
  const people = tablets.map((t) => [t, ctx.state.members.find((m) => m.id === t.memberId)]).filter(([, m]) => m);
  if (people.length === 0) return null;
  const on = people.filter(([t]) => t.enabled);
  const off = people.filter(([t]) => !t.enabled);
  return h('section', { class: 'panel tb-panel', 'aria-label': 'Tablets' },
    h('span', { class: 'eyebrow' }, 'Tablets'),
    on.length === 0 && h('p', { class: 'muted small' }, 'Lock a kid’s Android tablet until they earn minutes. 1 star is 1 minute.'),
    on.map(([t, m]) => tabletRow(ctx, t, m, error)),
    off.map(([t, m]) => h('button', { class: 'row-link', type: 'button', 'aria-label': `Set up ${m.name}’s tablet`, onclick: () => ctx.openForm(`tablet:${t.memberId}`) },
      avatar(m), h('span', { class: 't' }, h('b', {}, m.name), h('span', { class: 'meta' }, 'Lock is off · tap to set up')), h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'))));
}

export function tabletForm(ctx, t, member) {
  const enabled = h('input', { type: 'checkbox', checked: t.enabled || t.devices.length > 0 });
  const device = h('select', {}, t.devices.map((d) => h('option', { value: d.id, selected: d.id === t.deviceId }, d.name)));
  const limit = h('input', { type: 'number', min: 5, max: 600, step: 1, required: true, value: t.limit });
  const start = h('input', { type: 'time', value: t.bedStart ?? '' });
  const end = h('input', { type: 'time', value: t.bedEnd ?? '' });
  const hint = h('p', { class: 'muted small', id: fieldId() }, 'The tablet locks at bedtime, even with minutes left. Leave both empty for no bedtime.');
  start.setAttribute('aria-describedby', hint.id);
  end.setAttribute('aria-describedby', hint.id);
  return formShell(ctx, stack({ gap: 'var(--s2)' },
    h('h3', { class: 'form-title' }, `${member.name}’s tablet`),
    h('label', { class: 'check' }, enabled, 'Lock it until minutes are earned'),
    h('p', { class: 'muted small' }, '1 star is 1 minute. Family Flow always opens.'),
    t.devices.length > 0 ? field('Which tablet', device)
      : h('p', { class: 'tb-warn' }, `${member.name} has no device yet. Install the Family Flow app on the tablet, open it and add it as ${member.name}’s device.`),
    field('Minutes a day, at most', limit),
    h('p', { class: 'muted small' }, 'Stars past this go to savings.'),
    h('div', { class: 'tb-times' }, field('Bedtime', start), field('Until', end)),
    hint),
  () => api(`/tablets/${t.memberId}`, {
    method: 'PUT',
    body: { enabled: enabled.checked, deviceId: device.value || null, limit: Math.round(Number(limit.value)), bedStart: start.value || null, bedEnd: end.value || null },
  }), 'Save');
}
