import { api, avatar, h } from './dom.js';

export const ICONS = ['👕', '🦷', '🎒', '🥣', '🛏️', '📚', '🚿', '🧹', '🍽️', '🐶', '🎹', '⭐'];
const DAY_TYPE_LABEL = { school: 'School', work: 'Work', weekend: 'Weekend', holiday: 'Holiday' };
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const UNDO_MS = 10_000;

/** Server minus local clock, so countdowns follow the server, which owns the time. */
let skew = 0;
const now = () => Date.now() + skew;

export async function loadTasks() {
  const data = await api('/tasks');
  skew = Date.parse(data.now) - Date.now();
  return data;
}

export const starsText = (n) => `★ ${n}`;

const STATE_PATHS = {
  done: 'M5 12.5l4.5 4.5L19 7.5',
  waiting: 'M7 3h10M7 21h10M8 3v3l4 6-4 6v3M16 3v3l-4 6 4 6v3',
  late: 'M12 3a9 9 0 110 18 9 9 0 010-18zM12 7v5l3 2',
  later: 'M12 3a9 9 0 110 18 9 9 0 010-18zM12 7v5l3 2',
  missed: 'M6 6l12 12M18 6L6 18',
};

/** The state a task's icon shows, or null for an open task that isn't late yet. */
export function stateOf(task, at = now()) {
  if (task.state === 'missed') return 'missed';
  if (task.state === 'upcoming') return 'later';
  if (task.state === 'done') return task.review === 'pending' ? 'waiting' : 'done';
  return at >= Date.parse(task.dueAt) ? 'late' : null;
}

/** A state's icon beside its words. The icon is decoration: the words still say the state. */
export function stateLine(kind, text, cls = 'muted small') {
  const ns = 'http://www.w3.org/2000/svg';
  let svg = null;
  if (kind) {
    svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', `state-icon state-${kind}`);
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', STATE_PATHS[kind]);
    svg.append(path);
  }
  return h('span', { class: `${cls} state-line${kind ? ` is-${kind}` : ''}` }, svg, text);
}

function clock(iso, tz) {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: tz });
}

function minutesUntil(iso) {
  const m = Math.ceil((Date.parse(iso) - now()) / 60000);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}

/** One line under the title saying where the task stands. */
function status(task, tz) {
  if (task.state === 'upcoming') return `From ${clock(task.showAt, tz)}`;
  if (task.state === 'missed') return 'Missed';
  if (task.state === 'done') {
    if (task.review === 'pending') return 'Done · waiting for a parent';
    if (task.review === 'approved') return 'Done · approved';
    return task.late ? 'Done late · no reward' : 'Done on time';
  }
  if (now() < Date.parse(task.dueAt)) return `Due in ${minutesUntil(task.dueAt)}`;
  return `Late · no reward · closes ${clock(task.expiresAt, tz)}`;
}

const canUndoOwn = (task) => task.doneAt && task.review !== 'approved' && now() - Date.parse(task.doneAt) <= UNDO_MS;

// Redraws the moment the undo window closes, so the button never outlives it.
let undoTimer = null;
function hideUndoOnTime(ctx, tasks) {
  clearTimeout(undoTimer);
  const ends = tasks.filter(canUndoOwn).map((t) => Date.parse(t.doneAt) + UNDO_MS - now());
  if (ends.length) undoTimer = setTimeout(() => ctx.rerender(), Math.max(0, Math.min(...ends)) + 50);
}

/** Runs a task action, then redraws. A refusal shows under the panel. */
function action(ctx, fn, errorLine) {
  return async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await fn();
      await ctx.refresh();
    } catch (err) {
      errorLine.textContent = err.message;
      errorLine.hidden = false;
      button.disabled = false;
    }
  };
}

// --- The member's own tasks -------------------------------------------------

export function myTasksPanel(ctx) {
  const tz = ctx.state.household.timezone;
  const mine = ctx.tasks.tasks.filter((t) => t.memberId === ctx.state.member.id);
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const visible = mine.filter((t) => t.state === 'open' || t.state === 'done');
  const later = mine.filter((t) => t.state === 'upcoming');
  const missed = mine.filter((t) => t.state === 'missed');
  hideUndoOnTime(ctx, mine);

  const card = (task) => {
    const done = task.state === 'done';
    const late = !done && now() >= Date.parse(task.dueAt);
    return h('div', { class: `task-card${done ? ' done' : ''}${late ? ' late' : ''}` },
      h('span', { class: 'task-icon', 'aria-hidden': 'true' }, task.icon || '⭐'),
      h('div', { class: 'grow' },
        h('b', { class: 'task-title' }, task.title),
        stateLine(stateOf(task), status(task, tz))),
      h('span', { class: 'reward' }, starsText(task.reward.amount)),
      done
        ? canUndoOwn(task) && h('button', { class: 'btn', type: 'button', onclick: action(ctx, () => api(`/tasks/${task.id}/undo`, { method: 'POST' }), error) }, 'Undo')
        : h('button', {
          class: 'btn btn-primary btn-big',
          type: 'button',
          'aria-label': `Done: ${task.title}`,
          onclick: action(ctx, () => api(`/tasks/${task.id}/complete`, { method: 'POST' }), error),
        }, '✓'));
  };

  const finished = visible.filter((t) => t.state === 'done');
  const toDo = visible.filter((t) => t.state !== 'done');
  const unfolded = openDone.has('me');
  return h('section', { class: 'panel' },
    h('h2', {}, `My tasks · ${finished.length} of ${mine.length}`),
    finished.length > 0 && h('button', {
      class: 'fold good', type: 'button', 'aria-expanded': String(unfolded),
      onclick: () => { if (unfolded) openDone.delete('me'); else openDone.add('me'); ctx.rerender(); },
    }, unfolded ? `✓ ${finished.length} done · hide` : `✓ ${finished.length} done · show`),
    visible.length ? h('div', { class: 'task-grid' }, [...(unfolded ? finished : []), ...toDo].map(card))
      : h('p', { class: 'muted' }, later.length ? 'Nothing to do right now.' : 'Nothing today.'),
    later.length > 0 && stateLine('later', `Later today: ${later.map((t) => `${t.title} (${clock(t.showAt, tz)})`).join(', ')}`),
    missed.length > 0 && stateLine('missed', `Missed: ${missed.map((t) => t.title).join(', ')}`),
    error);
}

// --- Parents: today across the family ----------------------------------------

/** One person's day at a glance. Upcoming tasks count toward the total, not as late. */
export function summarize(tasks) {
  const done = tasks.filter((t) => t.state === 'done').length;
  return {
    total: tasks.length,
    done,
    waiting: tasks.filter((t) => t.review === 'pending').length,
    missed: tasks.filter((t) => t.state === 'missed').length,
    late: tasks.filter((t) => t.state === 'open' && now() >= Date.parse(t.dueAt)).length,
  };
}

function summaryLine(s) {
  return [
    `${s.done} of ${s.total} done`,
    s.waiting && `${s.waiting} waiting for you`,
    s.late && `${s.late} late`,
    s.missed && `${s.missed} missed`,
  ].filter(Boolean).join(' · ');
}

// Whose finished tasks are unfolded; the rest fold into one line.
const openDone = new Set();

export function todayPanel(ctx) {
  const tz = ctx.state.household.timezone;
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const people = ctx.state.members.filter((m) => ctx.tasks.tasks.some((t) => t.memberId === m.id));
  const waitingTotal = ctx.tasks.tasks.filter((t) => t.review === 'pending').length;

  const row = (task) => h('div', { class: 'item' },
    h('span', { class: 'task-icon small-icon', 'aria-hidden': 'true' }, task.icon || '⭐'),
    h('div', { class: 'grow' },
      h('b', {}, task.title),
      stateLine(stateOf(task), `${status(task, tz)} · ${clock(task.showAt, tz)}–${clock(task.expiresAt, tz)} · ${starsText(task.reward.amount)}`)),
    task.review === 'pending' && [
      h('button', { class: 'btn btn-primary', type: 'button', onclick: action(ctx, () => api(`/tasks/${task.id}/review`, { method: 'POST', body: { decision: 'approve' } }), error) }, 'Approve'),
      h('button', { class: 'btn', type: 'button', onclick: action(ctx, () => api(`/tasks/${task.id}/review`, { method: 'POST', body: { decision: 'reject' } }), error) }, 'Send back'),
    ],
    task.state === 'open' && h('button', {
      class: 'btn',
      type: 'button',
      'aria-label': `Mark done: ${task.title} for ${ctx.state.members.find((m) => m.id === task.memberId)?.name ?? ''}`,
      onclick: (event) => {
        const who = ctx.state.members.find((m) => m.id === task.memberId)?.name ?? 'them';
        const late = now() > Date.parse(task.dueAt) ? ' It’s past due, so it earns nothing.' : '';
        if (confirm(`Mark “${task.title}” done for ${who}?${late}`)) action(ctx, () => api(`/tasks/${task.id}/complete`, { method: 'POST' }), error)(event);
      },
    }, 'Mark done'),
    task.state === 'done' && task.review !== 'pending' && h('button', { class: 'btn', type: 'button', onclick: action(ctx, () => api(`/tasks/${task.id}/undo`, { method: 'POST' }), error) }, 'Undo'),
    !task.routineId && h('button', {
      class: 'btn btn-ghost',
      type: 'button',
      'aria-label': `Delete ${task.title}`,
      onclick: (event) => confirm(`Delete “${task.title}”?`) && action(ctx, () => api(`/tasks/${task.id}`, { method: 'DELETE' }), error)(event),
    }, 'Delete'));

  return h('section', { class: 'panel' },
    h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'Tasks'), ctx.form !== 'task' && h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm('task') }, 'Add a task')),
    ctx.form === 'task' && taskForm(ctx),
    people.length === 0 && h('p', { class: 'muted' }, 'No tasks today.'),
    waitingTotal > 0 && h('p', { class: 'chip chip-accent' }, `${waitingTotal} ${waitingTotal === 1 ? 'task is' : 'tasks are'} waiting for your OK`),
    h('div', { class: 'today-people' }, people.map((m) => {
      const theirs = ctx.tasks.tasks.filter((t) => t.memberId === m.id);
      const s = summarize(theirs);
      return h('div', { class: 'person-tasks' },
        h('div', { class: 'row' }, avatar(m),
          h('div', { class: 'grow' },
            h('b', {}, m.name),
            h('span', { class: 'muted small block' }, `${summaryLine(s)} · ${(ctx.tasks.dayTypes[m.id] ?? []).map((t) => DAY_TYPE_LABEL[t]).join(', ') || 'Day off'}`))),
        h('div', {
          class: 'progress', role: 'progressbar', 'aria-label': `${m.name}: ${summaryLine(s)}`,
          'aria-valuemin': '0', 'aria-valuemax': String(s.total), 'aria-valuenow': String(s.done),
        }, h('span', { style: `width:${s.total ? Math.round((s.done / s.total) * 100) : 0}%;background:${m.color}` })),
        foldedRows(ctx, m.id, theirs, row));
    })),
    error);
}

/** Finished tasks fold into "✓ 3 done · show", so what's still to do comes first. */
function foldedRows(ctx, memberId, tasks, row) {
  const done = tasks.filter((t) => t.state === 'done' && t.review !== 'pending');
  const rest = tasks.filter((t) => !done.includes(t));
  const open = openDone.has(memberId);
  return [
    done.length > 0 && h('button', {
      class: 'fold good', type: 'button', 'aria-expanded': String(open),
      onclick: () => { if (open) openDone.delete(memberId); else openDone.add(memberId); ctx.rerender(); },
    }, open ? `✓ ${done.length} done · hide` : `✓ ${done.length} done · show`),
    ...(open ? done.map(row) : []),
    ...rest.map(row),
  ];
}

// --- Shared form parts --------------------------------------------------------

let fieldCount = 0;
function field(label, input) {
  if (!input.matches('input, select')) return h('div', { class: 'field' }, h('span', {}, label), input);
  input.id = `task-field-${++fieldCount}`;
  return h('div', { class: 'field' }, h('label', { htmlFor: input.id }, label), input);
}

function checks(name, options, selected) {
  const box = h('div', { class: 'checks', role: 'group', 'aria-label': name });
  box.append(...options.map(([value, label]) => h('label', { class: 'check' },
    h('input', { type: 'checkbox', value, checked: selected.includes(value) }), label)));
  box.values = () => [...box.querySelectorAll('input:checked')].map((i) => i.value);
  return box;
}

function iconPicker(selected) {
  let icon = selected ?? ICONS[0];
  const box = h('div', { class: 'icons', role: 'radiogroup', 'aria-label': 'Icon' });
  const paint = () => box.replaceChildren(...ICONS.map((i) => h('button', {
    class: 'icon-choice', type: 'button', role: 'radio', 'aria-checked': String(i === icon), 'aria-label': i,
    onclick: () => { icon = i; paint(); },
  }, i)));
  paint();
  box.value = () => icon;
  return box;
}

function rewardInputs(reward = { amount: 5 }) {
  const amount = h('input', { type: 'number', min: 0, step: 1, required: true, value: reward.amount });
  return {
    nodes: [field('Stars', amount)],
    value: () => ({ amount: Math.round(Number(amount.value)) }),
  };
}

const timeInput = (value) => h('input', { type: 'time', required: true, value });

function formShell(ctx, { onSubmit, children, submitLabel, extra }) {
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  return h('form', {
    class: 'subform',
    onsubmit: async (event) => {
      event.preventDefault();
      error.hidden = true;
      try {
        await onSubmit();
        ctx.closeForm();
        await ctx.refresh();
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      }
    },
  },
  children, error,
  h('div', { class: 'row' },
    h('button', { class: 'btn btn-primary', type: 'submit' }, submitLabel),
    h('button', { class: 'btn', type: 'button', onclick: () => { ctx.closeForm(); ctx.refresh(); } }, 'Cancel'),
    extra));
}

function taskForm(ctx) {
  const kids = ctx.state.members;
  const who = h('select', {}, kids.map((m) => h('option', { value: m.id, selected: m.role === 'kid' && m.id === kids.find((k) => k.role === 'kid')?.id }, m.name)));
  const date = h('input', { type: 'date', required: true, value: ctx.tasks.today });
  const title = h('input', { required: true, maxLength: 60, placeholder: 'Feed the dog' });
  const icon = iconPicker('🐶');
  const shows = timeInput('16:00');
  const due = timeInput('18:00');
  const expires = timeInput('19:00');
  const reward = rewardInputs();
  const approval = h('input', { type: 'checkbox' });
  return formShell(ctx, {
    submitLabel: 'Add task',
    children: [
      field('For', who), field('Day', date), field('Title', title), field('Icon', icon),
      h('div', { class: 'times' }, field('Shows at', shows), field('Due at', due), field('Expires at', expires)),
      ...reward.nodes,
      h('label', { class: 'check' }, approval, 'A parent checks it'),
    ],
    onSubmit: () => api('/tasks', {
      method: 'POST',
      body: {
        memberId: who.value, date: date.value, title: title.value, icon: icon.value(),
        showAt: shows.value, dueAt: due.value, expiresAt: expires.value,
        reward: reward.value(), needsApproval: approval.checked,
      },
    }),
  });
}

// --- Parents: routines --------------------------------------------------------

export function routinesPanel(ctx, routines) {
  const describe = (r) => {
    const days = r.dayTypes.map((t) => DAY_TYPE_LABEL[t]).join(', ');
    const weekdays = r.weekdays ? ` (${r.weekdays.map((d) => WEEKDAYS[d]).join(', ')})` : '';
    const who = r.memberIds.map((id) => ctx.state.members.find((m) => m.id === id)?.name).filter(Boolean).join(', ');
    return `${who} · ${days}${weekdays} · ${r.showAt}–${r.expiresAt}, due ${r.dueAt} · ${starsText(r.reward.amount)}`;
  };
  return h('section', { class: 'panel' },
    h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'Routines'), ctx.form !== 'routine:new' && h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm('routine:new') }, 'Add a routine')),
    ctx.form === 'routine:new' && routineForm(ctx, null),
    routines.length === 0 && h('p', { class: 'muted' }, 'No routines yet. A routine makes the same task on the days you pick.'),
    routines.map((r) => (ctx.form === `routine:${r.id}` ? routineForm(ctx, r) : h('div', { class: 'item' },
      h('span', { class: 'task-icon small-icon', 'aria-hidden': 'true' }, r.icon || '⭐'),
      h('div', { class: 'grow' }, h('b', {}, r.title), h('span', { class: 'muted small block' }, describe(r))),
      h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm(`routine:${r.id}`) }, 'Edit')))));
}

function routineForm(ctx, routine) {
  const title = h('input', { required: true, maxLength: 60, value: routine?.title ?? '', placeholder: 'Get dressed' });
  const icon = iconPicker(routine?.icon ?? '👕');
  const kidsFirst = [...ctx.state.members].sort((a, b) => (a.role === 'kid' ? 0 : 1) - (b.role === 'kid' ? 0 : 1));
  const who = checks('For', kidsFirst.map((m) => [m.id, m.name]), routine?.memberIds ?? []);
  const dayTypes = checks('Day types', Object.entries(DAY_TYPE_LABEL), routine?.dayTypes ?? ['school']);
  const weekdays = checks('Only on', [1, 2, 3, 4, 5, 6, 0].map((d) => [String(d), WEEKDAYS[d]]), (routine?.weekdays ?? []).map(String));
  const shows = timeInput(routine?.showAt ?? '07:30');
  const due = timeInput(routine?.dueAt ?? '08:00');
  const expires = timeInput(routine?.expiresAt ?? '09:00');
  const reward = rewardInputs(routine?.reward);
  const approval = h('input', { type: 'checkbox', checked: routine?.needsApproval ?? false });
  return formShell(ctx, {
    submitLabel: routine ? 'Save' : 'Add routine',
    children: [
      field('Title', title), field('Icon', icon), field('For', who), field('On these day types', dayTypes),
      field('Only on these weekdays (none ticked means every day)', weekdays),
      h('div', { class: 'times' }, field('Shows at', shows), field('Due at', due), field('Expires at', expires)),
      ...reward.nodes,
      h('label', { class: 'check' }, approval, 'A parent checks it'),
    ],
    onSubmit: () => {
      const days = weekdays.values().map(Number);
      const body = {
        title: title.value, icon: icon.value(), memberIds: who.values(), dayTypes: dayTypes.values(),
        weekdays: days.length ? days : null, showAt: shows.value, dueAt: due.value, expiresAt: expires.value,
        reward: reward.value(), needsApproval: approval.checked,
      };
      if (!body.memberIds.length) throw new Error('Pick who it’s for.');
      if (!body.dayTypes.length) throw new Error('Pick at least one day type.');
      return api(routine ? `/routines/${routine.id}` : '/routines', { method: routine ? 'PATCH' : 'POST', body });
    },
    extra: routine && h('button', {
      class: 'btn btn-danger',
      type: 'button',
      onclick: async () => {
        if (!confirm(`Delete “${routine.title}”? Today’s ticked tasks stay; the rest go.`)) return;
        await api(`/routines/${routine.id}`, { method: 'DELETE' });
        ctx.closeForm();
        await ctx.refresh();
      },
    }, 'Delete'),
  });
}

// --- Parents: day types -------------------------------------------------------

const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysView = { month: null, selected: null };

/** The 42 dates of a Monday-first, six-week grid around a month ("2026-11"). */
export function monthGrid(month) {
  const first = `${month}-01`;
  const start = addDays(first, -((new Date(`${first}T12:00:00Z`).getUTCDay() + 6) % 7));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

/** The range the Days panel fetches: the grid of the month on screen. */
export function daysRange(today) {
  daysView.month ??= today.slice(0, 7);
  const grid = monthGrid(daysView.month);
  return { from: grid[0], to: grid[41] };
}

/** One kind per set of day types, for the cell fill. A holiday wins over the rest. */
export function dayKind(types) {
  for (const t of ['holiday', 'weekend', 'school']) if (types.includes(t)) return t;
  return types.includes('work') ? 'work' : 'none';
}
const KIND_LABEL = { holiday: 'Holiday', weekend: 'Weekend', school: 'School', work: 'Work only', none: 'Nothing runs' };

/** What a calendar cell shows for one day of `GET /days`. */
export function dayCell(day, members) {
  const shared = day.overrides.find((o) => !o.memberId);
  const personal = day.overrides.filter((o) => o.memberId)
    .map((o) => ({ ...o, member: members.find((m) => m.id === o.memberId) })).filter((o) => o.member);
  const kind = dayKind(shared?.types ?? day.defaultTypes);
  const note = shared?.note ?? (personal.length === 1 ? personal[0].note : null);
  const from = shared?.fromCalendar ?? (personal.length === 1 ? personal[0].fromCalendar : null);
  const label = [`${day.date}: ${KIND_LABEL[kind]}`, note, from && `from ${from}`, ...personal.map((o) => `changed for ${o.member.name}`)].filter(Boolean).join(', ');
  return { kind, text: note || KIND_LABEL[kind], label, everyone: Boolean(shared), personal };
}

export function daysPanel(ctx, days) {
  const typesText = (types) => (types.length ? types.map((t) => DAY_TYPE_LABEL[t]).join(', ') : 'Nothing');
  const today = ctx.tasks.today;
  const month = daysView.month ?? today.slice(0, 7);
  const formDate = ctx.form?.startsWith('day:') ? ctx.form.slice(4) : null;
  let selected = formDate ?? daysView.selected;
  if (!days.some((d) => d.date === selected)) selected = today.slice(0, 7) === month ? today : `${month}-01`;
  daysView.selected = selected;
  // Moving away from a day drops its open form.
  const go = (change) => { change(); ctx.closeForm(); ctx.rerender(); };
  const moveMonth = (dir) => go(() => {
    daysView.month = addDays(`${month}-15`, dir * 30).slice(0, 7);
    daysView.selected = null;
  });
  const monthName = new Date(`${month}-15T12:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const day = days.find((d) => d.date === selected);

  const key = (cls, text) => h('span', { class: 'dc-key' }, h('span', { class: `dc-swatch ${cls}`, 'aria-hidden': 'true' }), text);
  const cell = (d) => {
    const c = dayCell(d, ctx.state.members);
    const cls = ['dc-cell', `k-${c.kind}`, d.date.slice(0, 7) !== month && 'other', d.date < today && 'past', d.date === today && 'today']
      .filter(Boolean).join(' ');
    return h('button', {
      type: 'button', class: cls, 'aria-label': c.label, 'aria-pressed': String(d.date === selected),
      onclick: () => go(() => { daysView.selected = d.date; }),
    },
    h('span', { class: 'dc-top' },
      h('span', { class: 'dc-n' }, String(Number(d.date.slice(8)))),
      c.everyone && h('span', { class: 'dc-ring', 'aria-hidden': 'true' })),
    h('span', { class: 'dc-bottom' },
      c.personal.slice(0, 2).map((o) => h('span', { class: 'dc-who', style: `background:${o.member.color}`, 'aria-hidden': 'true' },
        o.member.avatar || o.member.name.slice(0, 1).toUpperCase())),
      h('span', { class: 'dc-note' }, c.text)));
  };

  const detail = () => {
    if (formDate === selected) return dayForm(ctx, day);
    const shared = day.overrides.find((o) => !o.memberId);
    const lines = [{ who: 'Everyone', types: shared?.types ?? day.defaultTypes, note: shared?.note }];
    for (const o of day.overrides.filter((x) => x.memberId)) {
      const m = ctx.state.members.find((x) => x.id === o.memberId);
      if (m) lines.push({ who: m.name, types: o.types, note: o.note });
    }
    return h('div', { class: 'dc-detail' },
      h('div', { class: 'grow' },
        h('b', { class: 'block' }, new Date(`${selected}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })),
        lines.map((l) => h('span', { class: 'small block' }, `${l.who}: ${typesText(l.types)}${l.note ? ` · ${l.note}` : ''}`))),
      h('div', { class: 'row' },
        day.overrides.length > 0 && h('button', {
          class: 'btn',
          type: 'button',
          onclick: async () => {
            for (const o of day.overrides) {
              await api(`/days/${selected}${o.memberId ? `?memberId=${encodeURIComponent(o.memberId)}` : ''}`, { method: 'DELETE' });
            }
            await ctx.refresh();
          },
        }, 'Back to normal'),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ctx.openForm(`day:${selected}`) }, 'Change')));
  };

  return h('section', { class: 'panel days-cal' },
    h('div', { class: 'row dc-head' },
      h('h2', { class: 'grow' }, 'Days'),
      h('button', { class: 'btn dc-nav', type: 'button', 'aria-label': 'Previous month', onclick: () => moveMonth(-1) }, '‹'),
      h('b', { class: 'dc-month nowrap', 'aria-live': 'polite' }, monthName),
      h('button', { class: 'btn dc-nav', type: 'button', 'aria-label': 'Next month', onclick: () => moveMonth(1) }, '›')),
    h('p', { class: 'muted small' }, 'Routines run on the day types you pick. Change a day for everyone, like a PD day, or for one person, like a sick day.'),
    h('div', { class: 'dc-legend' },
      key('k-school', 'School and work'), key('k-weekend', 'Weekend'), key('k-holiday', 'Holiday'), key('k-work', 'Work only'),
      key('ring', 'Changed for everyone'), key('who', 'Changed for one person')),
    h('div', { class: 'dc-grid', role: 'group', 'aria-label': monthName },
      ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((w) => h('span', { class: 'dc-wd', 'aria-hidden': 'true' }, w)),
      days.map(cell)),
    day && detail());
}

function dayForm(ctx, day) {
  const who = h('select', {}, h('option', { value: '' }, 'Everyone'), ctx.state.members.map((m) => h('option', { value: m.id }, m.name)));
  const current = () => day.overrides.find((o) => (o.memberId ?? '') === who.value);
  const typesBox = h('div');
  const note = h('input', { maxLength: 80, placeholder: 'PD day, sick, trip…' });
  let types;
  const paint = () => {
    types = checks('Day types', Object.entries(DAY_TYPE_LABEL), current()?.types ?? day.defaultTypes);
    typesBox.replaceChildren(types);
    note.value = current()?.note ?? '';
  };
  who.addEventListener('change', paint);
  paint();
  return formShell(ctx, {
    submitLabel: 'Save',
    children: [
      h('b', {}, day.date), field('For', who), field('This day is (none ticked means nothing runs)', typesBox), field('Note', note),
    ],
    onSubmit: () => api(`/days/${day.date}`, { method: 'PUT', body: { memberId: who.value || null, types: types.values(), note: note.value || null } }),
    extra: h('button', {
      class: 'btn',
      type: 'button',
      onclick: async () => {
        if (!current()) return;
        await api(`/days/${day.date}${who.value ? `?memberId=${encodeURIComponent(who.value)}` : ''}`, { method: 'DELETE' });
        ctx.closeForm();
        await ctx.refresh();
      },
    }, 'Back to normal'),
  });
}
