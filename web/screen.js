import { api, avatar, h } from './dom.js';
import { cluster, laneCols, lanes, ring } from './ui.js';
import { loadBoard } from './jobs.js';
import { closesIn, doneFold, foldLine, laterFold, loadTasks, stateLine, stateOf, summarize } from './tasks.js';
import { countdowns, daysRow, eventsPanel, greeting, kidSwitch, load, tasksTitle, wellTop } from './today.js';

const SCREEN_DAYS = 5;

/** "7:42" in the family's zone, the way the well's clock writes it. */
const clockIn = (tz) => new Date().toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).replace(/^0(\d)/, '$1');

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

// What the screen remembers of the last right PIN, so it knows when to ask again.
// The server keeps the real grant; this only spares a round trip.
let lastPin = null;
const PIN_GRACE_MS = 9_000;
const LONG_PRESS_MS = 600;
const isParent = (m) => m.role === 'admin' || m.role === 'parent';

/**
 * A PIN pad over the family view. `submit(pin)` resolves to nothing when
 * the PIN worked, or to an error to show; the pad stays until then or Cancel.
 */
function askPin(member, title, submit) {
  return new Promise((resolve) => {
    let digits = '';
    let busy = false;
    const dots = h('div', { class: 'dots', 'aria-label': 'PIN' });
    // Never hidden, only emptied: the pad keeps its size under a finger.
    const error = h('p', { class: 'error', role: 'alert' });
    const paint = () => dots.replaceChildren(...[0, 1, 2, 3].map((i) => h('span', { class: i < digits.length ? 'dot on' : 'dot' })));
    const close = (ok) => {
      sheet.remove();
      resolve(ok);
    };
    const press = async (key) => {
      if (busy) return;
      if (key === 'back') digits = digits.slice(0, -1);
      else if (digits.length < 4) digits += key;
      paint();
      if (digits.length < 4) return;
      busy = true;
      const problem = await submit(digits);
      if (!problem) return close(true);
      error.textContent = problem;
      digits = '';
      paint();
      busy = false;
    };
    const key = (label, value = label) => h('button', { class: 'key', type: 'button', 'aria-label': value === 'back' ? 'Delete' : label, onclick: () => press(value) }, label);
    const sheet = h('div', {
      class: 'sheet-backdrop', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabIndex: -1,
      onkeydown: (e) => {
        if (/^\d$/.test(e.key)) press(e.key);
        else if (e.key === 'Backspace') press('back');
        else if (e.key === 'Escape') close(false);
      },
    }, h('section', { class: 'panel center pin-sheet' },
      avatar(member, 'avatar-lg'),
      h('h2', {}, title),
      dots, error,
      h('div', { class: 'keypad' }, ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => key(d)), h('span', {}), key('0'), key('⌫', 'back')),
      h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => close(false) }, 'Cancel')));
    paint();
    document.body.append(sheet);
    sheet.focus();
  });
}

/** Does `action` on a task as `member`, asking their PIN unless they typed it a moment ago. */
function actAs(ctx, task, member, action, title) {
  return withPin(ctx, member, title, (pin) => api(`/screen/tasks/${task.id}`, { method: 'POST', body: { memberId: member.id, action, ...(pin ? { pin } : {}) } }));
}

/** Sends `send(pin)` as `member`: without a PIN inside the grace time, else after the pad. */
async function withPin(ctx, member, title, send) {
  let done = false;
  if (lastPin && lastPin.memberId === member.id && lastPin.until > Date.now()) {
    try {
      await send();
      done = true;
    } catch (err) {
      if (!err.data?.pinNeeded) return ctx.flash(err.message);
    }
  }
  if (!done) {
    let problem = null;
    const ok = await askPin(member, title, async (pin) => {
      try {
        await send(pin);
        return null;
      } catch (err) {
        if (err.status === 401) return err.data?.attemptsLeft ? `Wrong PIN. ${err.data.attemptsLeft} ${err.data.attemptsLeft === 1 ? 'try' : 'tries'} left.` : 'Wrong PIN.';
        if (err.status === 429) return err.message;
        // The PIN was right but the tick wasn't allowed; close the pad and say why.
        problem = err.message;
        return null;
      }
    });
    if (!ok) return;
    if (problem) {
      lastPin = { memberId: member.id, until: Date.now() + PIN_GRACE_MS };
      return ctx.flash(problem);
    }
  }
  lastPin = { memberId: member.id, until: Date.now() + PIN_GRACE_MS };
  await ctx.refresh();
}

/** Parent options for one task: pick what, then who, then their PIN. */
function parentMenu(ctx, task, kid) {
  const parents = ctx.state.members.filter(isParent);
  const actions = [
    task.review === 'pending' && ['approve', 'Approve'],
    task.review === 'pending' && ['reject', 'Send back'],
    (task.state === 'open' || task.state === 'missed') && ['complete', `Mark done for ${kid.name}`],
  ].filter(Boolean);
  const close = () => sheet.remove();
  const choose = (action, label) => {
    const go = (parent) => {
      close();
      actAs(ctx, task, parent, action, `${parent.name}, your PIN to ${label[0].toLowerCase()}${label.slice(1)}`);
    };
    if (parents.length === 1) return go(parents[0]);
    body.replaceChildren(h('p', {}, 'Who’s this?'), h('div', { class: 'row wrap' }, parents.map((p) => h('button', { class: 'btn who', type: 'button', onclick: () => go(p) }, avatar(p), p.name))));
  };
  const body = h('div', { class: 'stack' },
    actions.length ? actions.map(([action, label]) => h('button', { class: 'btn', type: 'button', onclick: () => choose(action, label) }, label))
      : h('p', { class: 'muted' }, 'Nothing to do here from the screen. Change tasks on your own device.'));
  const sheet = h('div', {
    class: 'sheet-backdrop', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Parent options', tabIndex: -1,
    onclick: (e) => { if (e.target === sheet) close(); },
    onkeydown: (e) => { if (e.key === 'Escape') close(); },
  }, h('section', { class: 'panel parent-sheet' },
    h('h2', {}, `${task.icon ?? ''} ${task.title}`.trim()),
    h('p', { class: 'muted small' }, `${kid.name} · parents only`),
    body,
    h('button', { class: 'btn btn-ghost', type: 'button', onclick: close }, 'Cancel')));
  document.body.append(sheet);
  sheet.focus();
}

/** A tap ticks; holding it opens the parent options instead. */
function pressable(onTap, onHold, props, ...children) {
  let timer = null;
  let held = false;
  const cancel = () => { clearTimeout(timer); timer = null; };
  return h('button', {
    ...props,
    type: 'button',
    onpointerdown: () => { held = false; timer = setTimeout(() => { held = true; onHold(); }, LONG_PRESS_MS); },
    onpointerup: cancel, onpointerleave: cancel, onpointercancel: cancel,
    oncontextmenu: (e) => { e.preventDefault(); cancel(); if (!held) { held = true; onHold(); } },
    onclick: () => { if (held) { held = false; return; } onTap(); },
  }, ...children);
}

/**
 * Every kid's jobs merged into one board: each job once, who holds it, and which kids
 * can take it right now.
 */
export function mergeBoards(boards) {
  const jobs = new Map();
  for (const [memberId, board] of boards) {
    for (const job of board?.jobs ?? []) {
      const seen = jobs.get(job.id) ?? { ...job, holder: null, takers: [] };
      if (['mine', 'waiting', 'done'].includes(job.status) && job.claim === 'one') seen.holder = memberId;
      if (job.takenBy) seen.holder = job.takenBy;
      if (job.status === 'open') seen.takers.push(memberId);
      jobs.set(job.id, seen);
    }
  }
  return [...jobs.values()].map((j) => (j.holder ? { ...j, takers: [] } : j));
}

/** Who takes a job: straight to the PIN when only one kid can, else a pick first. */
function takeJob(ctx, job, kids) {
  const take = (kid) => withPin(ctx, kid, `${kid.name}, your PIN to take “${job.title}”`,
    (pin) => api(`/screen/jobs/${job.id}`, { method: 'POST', body: { memberId: kid.id, ...(pin ? { pin } : {}) } }));
  if (kids.length === 1) return take(kids[0]);
  const close = () => sheet.remove();
  const sheet = h('div', {
    class: 'sheet-backdrop', role: 'dialog', 'aria-modal': 'true', 'aria-label': `Who’s taking “${job.title}”?`, tabIndex: -1,
    onclick: (e) => { if (e.target === sheet) close(); },
    onkeydown: (e) => { if (e.key === 'Escape') close(); },
  }, h('section', { class: 'panel parent-sheet' },
    h('h2', {}, `${job.icon || '🧰'} ${job.title}`),
    h('p', { class: 'muted small' }, 'Who’s taking it?'),
    h('div', { class: 'row wrap' }, kids.map((k) => h('button', { class: 'btn who', type: 'button', onclick: () => { close(); take(k); } }, avatar(k), k.name))),
    h('button', { class: 'btn btn-ghost', type: 'button', onclick: close }, 'Cancel')));
  document.body.append(sheet);
  sheet.focus();
  return null;
}

/** The job board in the well: open jobs to tap, then a PIN; taken ones say who has them. */
function jobsCard(ctx, boards, time) {
  const members = ctx.state.members;
  const list = mergeBoards(boards);
  const open = list.filter((j) => !j.holder);
  const name = (id) => members.find((m) => m.id === id)?.name ?? 'Someone';
  const who = (j) => (j.holder ? `${name(j.holder)} has it` : j.takers.length === 1 ? `For ${name(j.takers[0])}` : j.claim === 'each' ? 'Each kid' : 'Any kid');
  const line = (j) => [who(j), closesIn(j.expiresAt)].join(' · ');
  const job = (j) => {
    const body = [h('span', { class: 'job-ic', 'aria-hidden': 'true' }, j.icon || '🧰'),
      h('span', { class: 'job-text' }, h('b', {}, j.title), h('small', {}, j.holder || j.takers.length ? line(j) : `${line(j)} · tasks first`)),
      h('span', { class: 'reward' }, `★ ${j.reward.amount}`)];
    const takers = j.takers.map((id) => members.find((m) => m.id === id)).filter(Boolean);
    return takers.length
      ? h('button', { class: 'fjob', type: 'button', 'aria-label': `Take ${j.title}, ★ ${j.reward.amount}`, onclick: () => takeJob(ctx, j, takers) }, ...body)
      : h('div', { class: 'fjob', 'data-taken': j.holder ? 'true' : null }, ...body);
  };
  return h('section', { class: 'dash-card fjobs', 'aria-label': 'Job board' },
    h('span', { class: 'eyebrow' }, list.length ? `🧰 Job board · ${open.length} open` : '🧰 Job board'),
    h('span', { class: 'muted small' }, list.length ? 'Extra stars. Tap a job, then your PIN.' : 'No jobs today.'),
    list.map(job));
}

// Which people's folds are open.
const unfolded = new Set();
// Whose lane a phone shows; wider screens show every lane.
let pickedKid = null;

/**
 * The family view on a shared screen, in the parent Today's grid: the well with the job
 * board, the day's events beside everyone's tasks, and the days ahead. Anyone ticks their
 * own task with their PIN, a parent holds a task for more, and a tap on a face opens that
 * person's own view.
 */
export async function familyView(ctx, openPin) {
  const tz = ctx.state.household.timezone;
  const tasks = await loadTasks();
  const screen = ctx.state.screen;
  // The today.js pieces read these; nobody is signed in here.
  const view = { ...ctx, tasks, state: { ...ctx.state, member: { id: null, name: '' } } };
  const kids = ctx.state.members.filter((m) => m.role === 'kid');
  const [d, stars, boards] = await Promise.all([
    load(view, { night: { start: screen.nightStart, end: screen.nightEnd } }),
    api('/screen/stars').then((r) => r.members).catch(() => []),
    Promise.all(kids.map(async (m) => [m.id, await loadBoard(m.id).catch(() => null)])).then((pairs) => new Map(pairs)),
  ]);
  const time = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: tz });

  const flash = h('p', { class: 'error kitchen-flash', role: 'alert', hidden: true });
  view.flash = (message) => { flash.textContent = message; flash.hidden = false; };

  const taskRow = (t, m) => {
    const s = t.state === 'done' ? (t.review === 'pending' ? 'wait' : 'done') : t.state === 'upcoming' ? 'later' : t.state;
    const meta = s === 'wait' ? 'waiting for a parent' : s === 'done' ? 'done'
      : s === 'later' ? `from ${time(t.showAt)}` : s === 'missed' ? 'missed' : closesIn(t.expiresAt);
    return pressable(
      () => {
        if (t.state === 'open') actAs(view, t, m, 'complete', `${m.name}, your PIN to tick it`);
        else if (t.state === 'done') view.flash(`“${t.title}” is done. Hold it for parent options.`);
      },
      () => parentMenu(view, t, m),
      { class: 'ftk', 'data-s': s, 'aria-label': `${t.title}, ${meta}. Hold for parent options.` },
      h('span', { class: 'ftk-title' }, `${t.icon ?? ''} ${t.title}`.trim()),
      stateLine(stateOf(t), meta, 'small ftk-when'),
      h('i', { class: 'ring', 'aria-hidden': 'true' }, '✓'));
  };

  // Open first, then waiting, then missed: what can be ticked comes first. Later and done fold below.
  const order = ['open', 'wait', 'missed'];
  const rank = (t) => order.indexOf(t.review === 'pending' ? 'wait' : t.state);
  // Kids first: they're the ones ticking. Grown-ups show only on a day they have tasks.
  const listed = [...ctx.state.members].sort((a, b) => Number(a.role !== 'kid') - Number(b.role !== 'kid'))
    .filter((m) => m.role === 'kid' || tasks.tasks.some((t) => t.memberId === m.id));
  if (!listed.some((m) => m.id === pickedKid)) pickedKid = listed[0]?.id ?? null;
  const people = listed
    .map((m) => ({ m, theirs: tasks.tasks.filter((t) => t.memberId === m.id) }))
    .map(({ m, theirs }) => {
      const s = summarize(theirs);
      const done = theirs.filter((t) => t.state === 'done' && t.review !== 'pending');
      const later = theirs.filter((t) => t.state === 'upcoming');
      const rest = theirs.filter((t) => !done.includes(t) && !later.includes(t)).sort((a, b) => rank(a) - rank(b));
      const fold = (key, list, label, tone) => [
        foldLine(unfolded, `${m.id}:${key}`, list.length, label, ctx.rerender, tone),
        list.length > 0 && unfolded.has(`${m.id}:${key}`) && list.map((t) => taskRow(t, m)),
      ];
      const points = stars.find((x) => x.memberId === m.id)?.points;
      return h('section', { class: 'lane kidc fkid', 'aria-label': m.name, 'data-member': m.id, 'data-picked': m.id === pickedKid ? 'true' : null },
        h('header', { class: 'kidc-head' },
          h('button', { class: 'fwho', type: 'button', onclick: () => openPin(m), 'aria-label': `${m.name}: open your own page with your PIN` },
            ring(m, s.done, s.total, { role: null, 'aria-hidden': 'true' })),
          h('b', { class: 'grow' }, s.total ? `${m.name} · ${s.done} of ${s.total}` : m.name),
          points != null && h('span', { class: 'reward' }, `★ ${points}`)),
        rest.map((t) => taskRow(t, m)),
        ...fold('later', later, laterFold),
        ...fold('done', done, doneFold, 'good'),
        !theirs.length && h('p', { class: 'muted small' }, 'Nothing today.'));
    });

  const title = tasksTitle(d.now, d.night, d.tz);
  const tasksPanel = h('section', { class: 'dash-card dash-panel dash-tasks', 'aria-label': title },
    cluster({ class: 'dash-panel-head' },
      h('h2', { class: 'dash-h2' }, title),
      h('span', { class: 'muted small' }, 'Tap ○, then your PIN · a parent holds a task for options')),
    listed.length > 1 && kidSwitch(listed, tasks.tasks, pickedKid, (id) => { pickedKid = id; ctx.rerender(); }),
    lanes({ class: 'kid-lanes', cols: laneCols(people.length) }, people));

  const well = h('aside', { class: 'dash-well', 'aria-label': 'Now' }, wellTop(d), jobsCard(view, boards, time));
  // The clock keeps time on its own, even while the screen is offline and can't redraw.
  const clockEl = well.querySelector('.dash-clock');
  clockEl?.classList.add('screen-time');
  clockEl?.setAttribute('data-tz', tz);
  return h('div', { class: `dash fscreen${d.night ? ' is-night' : ''}` },
    well,
    h('div', { class: 'dash-main' },
      h('header', { class: 'dash-head' },
        h('div', { class: 'dash-hello' }, h('span', { class: 'muted small block' }, 'Family Screen · no sign-in'), h('h1', {}, d.night ? 'Good night' : greeting(d.now, d.tz))),
        countdowns(d, 'dash-counts'),
        h('span', { class: 'live-dot', role: 'status' }, 'Live')),
      flash,
      h('div', { class: 'dash-mid' }, eventsPanel(d, { screen: true }), tasksPanel),
      daysRow(d, 'dash-days', SCREEN_DAYS)));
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
    el.textContent = clockIn(el.dataset.tz);
  }
}, 10_000);
