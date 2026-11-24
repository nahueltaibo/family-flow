import { api, avatar, h } from './dom.js';
import { comingUp, typeLabel, weekStrip } from './ahead.js';
import { jobCard, loadBoard } from './jobs.js';
import { loadTasks, stateLine, stateOf, summarize } from './tasks.js';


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

/** Opens a kid's job board, or says nothing when they have no jobs today. */
function jobsButton(ctx, kid, board) {
  if (!board) return null;
  const open = board.jobs.filter((j) => j.status === 'open').length;
  const locked = board.jobs.some((j) => j.status === 'locked');
  return h('button', { class: 'kitchen-jobs', type: 'button', onclick: () => jobsSheet(ctx, kid) },
    h('span', { 'aria-hidden': 'true' }, '🧰'),
    h('span', { class: 'grow' }, 'Job board'),
    h('span', { class: 'muted small' }, !board.jobs.length ? 'no jobs today' : locked ? 'tasks first' : open ? `${open} open` : 'none open'));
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

/** A kid's job board over the family view. Taking a job asks their PIN, like ticking. */
async function jobsSheet(ctx, kid) {
  const tz = ctx.state.household.timezone;
  const board = await loadBoard(kid.id);
  const close = () => sheet.remove();
  const open = board.jobs.filter((j) => ['open', 'later', 'locked', 'busy'].includes(j.status));
  const take = (job) => () => {
    close();
    withPin(ctx, kid, `${kid.name}, your PIN to take “${job.title}”`,
      (pin) => api(`/screen/jobs/${job.id}`, { method: 'POST', body: { memberId: kid.id, ...(pin ? { pin } : {}) } }));
  };
  const locked = board.requiredLeft > 0 && board.jobs.some((j) => j.status === 'locked');
  const sheet = h('div', {
    class: 'sheet-backdrop', role: 'dialog', 'aria-modal': 'true', 'aria-label': `${kid.name}’s job board`, tabIndex: -1,
    onclick: (e) => { if (e.target === sheet) close(); },
    onkeydown: (e) => { if (e.key === 'Escape') close(); },
  }, h('section', { class: 'panel jobs-sheet' },
    h('div', { class: 'row' }, avatar(kid), h('h2', { class: 'grow' }, `🧰 ${kid.name}’s job board`)),
    h('p', { class: `job-banner ${locked ? 'closed' : 'open'}` }, locked ? `🔒 Tasks first: ${board.requiredLeft} left.` : '✅ Open. 1 job at a time.'),
    open.length ? h('div', { class: 'stack' }, open.map((j) => jobCard(j, tz, take(j)))) : h('p', { class: 'muted' }, 'Nothing to take right now.'),
    h('button', { class: 'btn btn-ghost', type: 'button', onclick: close }, 'Close')));
  document.body.append(sheet);
  sheet.focus();
}

const CLAIM = { one: 'One kid', each: 'Each kid' };

/** Today's jobs for every kid, read-only, so kids see the extra stars they can earn. */
function jobsPanel(members, boards, time) {
  const jobs = new Map();
  for (const [memberId, board] of boards) {
    for (const job of board?.jobs ?? []) {
      const seen = jobs.get(job.id) ?? { ...job, holder: null };
      if (['mine', 'waiting', 'done'].includes(job.status) && job.claim === 'one') seen.holder = memberId;
      if (job.takenBy) seen.holder = job.takenBy;
      jobs.set(job.id, seen);
    }
  }
  const list = [...jobs.values()];
  const open = list.filter((j) => !j.holder).length;
  const name = (id) => members.find((m) => m.id === id)?.name ?? 'Someone';
  return h('section', { class: 'screen-card kitchen-board' },
    h('h2', { class: 'kitchen-board-title' }, list.length ? `🧰 Job board · ${open} open` : '🧰 Job board'),
    h('p', { class: 'muted small' }, list.length ? 'Extra stars. Tap Job board under your name to take one.' : 'No jobs today.'),
    list.map((j) => h('div', { class: `kitchen-job${j.holder ? ' taken' : ''}` },
      h('span', { class: 'job-icon', 'aria-hidden': 'true' }, j.icon || '🧰'),
      h('span', { class: 'grow' }, h('b', { class: 'block' }, j.title),
        h('span', { class: 'muted small' }, [j.holder ? `${name(j.holder)} has it` : CLAIM[j.claim], `until ${time(j.expiresAt)}`].join(' · '))),
      h('span', { class: 'reward' }, `★ ${j.reward.amount}`))));
}

// Which people's finished tasks are unfolded.
const openDone = new Set();

/**
 * The family view on a shared screen, glanceable from across the room.
 * Anyone ticks their own task with their PIN, a parent holds a task for
 * more, and a tap on a face opens that person's own view.
 */
export async function familyView(ctx, openPin) {
  const tz = ctx.state.household.timezone;
  const tasks = await loadTasks();
  const today = tasks.today;
  const night = isNight(ctx.state.screen);
  // The ahead.js pieces read these; nobody is signed in here.
  const view = { ...ctx, tasks, state: { ...ctx.state, member: { id: null } } };
  const [{ days }, coming, week] = await Promise.all([
    api(`/days?from=${today}&to=${today}`).catch(() => ({ days: [] })),
    comingUp(view, { limit: 4 }),
    weekStrip(view, { plain: true }),
  ]);
  const time = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: tz });
  const type = days[0] && typeLabel(days[0]);

  const flash = h('p', { class: 'error kitchen-flash', role: 'alert', hidden: true });
  view.flash = (message) => { flash.textContent = message; flash.hidden = false; };

  const head = h('header', { class: 'kitchen-head' },
    h('div', { class: 'kitchen-clock' },
      h('span', { class: 'screen-time', 'data-tz': tz }, clockIn(tz, { hour: 'numeric', minute: '2-digit' })),
      h('span', { class: 'screen-date' }, clockIn(tz, { weekday: 'long', month: 'long', day: 'numeric' }),
        type && h('span', { class: `ahead-type${type.off ? ' off' : ''}` }, type.text))),
    h('div', { class: 'grow kitchen-soon' }, coming),
    h('span', { class: 'live-dot', role: 'status' }, 'Live'));

  const taskRow = (t, m) => {
    const label = h('span', { class: 'grow' }, `${t.icon ?? ''} ${t.title}`.trim());
    const meta = t.state === 'done' ? (t.review === 'pending' ? 'waiting for OK' : 'done')
      : t.state === 'upcoming' ? `from ${time(t.showAt)}` : t.state === 'missed' ? 'missed' : `until ${time(t.expiresAt)}`;
    return pressable(
      () => {
        if (t.state === 'open') actAs(view, t, m, 'complete', `${m.name}, your PIN to tick it`);
        else if (t.state === 'done') view.flash(`“${t.title}” is done. Hold it for parent options.`);
      },
      () => parentMenu(view, t, m),
      { class: `kitchen-task ${t.state}${t.review === 'pending' ? ' pending' : ''}`, 'aria-label': `${t.title}, ${meta}. Hold for parent options.` },
      label, stateLine(stateOf(t), meta, 'small kitchen-when'), t.state === 'open' && h('span', { class: 'tick', 'aria-hidden': 'true' }));
  };

  // Each kid's open jobs, for the button that opens their board.
  const boards = new Map(await Promise.all(ctx.state.members.filter((m) => m.role === 'kid')
    .map(async (m) => [m.id, await loadBoard(m.id).catch(() => null)])));

  // Kids first: they're the ones ticking.
  const people = [...ctx.state.members].sort((a, b) => Number(a.role !== 'kid') - Number(b.role !== 'kid'))
    .map((m) => ({ m, theirs: tasks.tasks.filter((t) => t.memberId === m.id) }))
    .filter(({ m, theirs }) => theirs.length || m.role === 'kid')
    .map(({ m, theirs }) => {
      const s = summarize(theirs);
      const done = theirs.filter((t) => t.state === 'done' && t.review !== 'pending');
      const rest = theirs.filter((t) => !done.includes(t));
      const open = openDone.has(m.id);
      return h('section', { class: 'kitchen-person', style: `--who:${m.color}` },
        h('button', { class: 'kitchen-who', type: 'button', onclick: () => openPin(m), 'aria-label': `${m.name}: open your own page with your PIN` },
          avatar(m, 'avatar-lg'),
          h('span', { class: 'grow' }, h('b', { class: 'block' }, m.name), h('span', { class: 'muted small' }, s.total ? `${s.done} of ${s.total} done` : 'No tasks today')),
          h('span', { 'aria-hidden': 'true' }, '›')),
        s.total > 0 && h('span', { class: 'progress', 'aria-hidden': 'true' }, h('span', { style: `width:${Math.round((s.done / s.total) * 100)}%;background:${m.color}` })),
        done.length > 0 && h('button', {
          class: 'fold good', type: 'button', 'aria-expanded': String(open),
          onclick: () => { if (open) openDone.delete(m.id); else openDone.add(m.id); ctx.rerender(); },
        }, `✓ ${done.length} done · ${open ? 'hide' : 'show'}`),
        [...(open ? done : []), ...rest].map((t) => taskRow(t, m)),
        !theirs.length && h('p', { class: 'muted small' }, 'Nothing today.'),
        jobsButton(view, m, boards.get(m.id)));
    });

  return h('div', { class: 'kitchen' },
    head,
    night && h('p', { class: 'screen-night-note' }, 'Good night. Here’s what’s coming.'),
    flash,
    h('div', { class: 'kitchen-top' }, h('div', { class: 'kitchen-people' }, people), jobsPanel(ctx.state.members, boards, time)),
    week);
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
