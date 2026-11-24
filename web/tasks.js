import { api, avatar, h } from './dom.js';

export const ICONS = ['👕', '🦷', '🎒', '🥣', '🛏️', '📚', '🚿', '🧹', '🍽️', '🐶', '🎹', '⭐'];
const DAY_TYPE_LABEL = { school: 'School', work: 'Work', weekend: 'Weekend', holiday: 'Holiday' };
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const UNDO_MS = 10_000;

/** Server minus local clock, so countdowns follow the server, which owns the time. */
let skew = 0;
const now = () => Date.now() + skew;

const dayBefore = (date) => new Date(Date.parse(`${date}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** Today's tasks. Parents also get yesterday's, since a missed task can still be marked done then. */
export async function loadTasks({ yesterday = false } = {}) {
  const data = await api('/tasks');
  skew = Date.parse(data.now) - Date.now();
  if (yesterday) data.yesterday = await api(`/tasks?date=${dayBefore(data.today)}`);
  return data;
}

export const starsText = (n) => `★ ${n}`;

const STATE_PATHS = {
  done: 'M5 12.5l4.5 4.5L19 7.5',
  waiting: 'M7 3h10M7 21h10M8 3v3l4 6-4 6v3M16 3v3l-4 6 4 6v3',
  later: 'M12 3a9 9 0 110 18 9 9 0 010-18zM12 7v5l3 2',
  missed: 'M6 6l12 12M18 6L6 18',
};

/** The state a task's icon shows, or null for an open task. */
export function stateOf(task) {
  if (task.state === 'missed') return 'missed';
  if (task.state === 'upcoming') return 'later';
  if (task.state === 'done') return task.review === 'pending' ? 'waiting' : 'done';
  return null;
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
    const late = task.afterGoneAt ? ' · after Gone at' : '';
    if (task.review === 'pending') return 'Done · waiting for a parent';
    if (task.review === 'approved') return `Done · approved${late}`;
    return `Done${late}`;
  }
  return `Closes in ${minutesUntil(task.expiresAt)}`;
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
  const all = ctx.tasks.tasks.filter((t) => t.memberId === ctx.state.member.id);
  // Taken jobs sit in the list to tick, but only required tasks count toward the day.
  const mine = all.filter((t) => t.kind !== 'optional');
  const jobs = all.filter((t) => t.kind === 'optional' && t.state !== 'missed');
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const visible = [...mine, ...jobs].filter((t) => t.state === 'open' || t.state === 'done');
  const later = mine.filter((t) => t.state === 'upcoming');
  const missed = mine.filter((t) => t.state === 'missed');
  hideUndoOnTime(ctx, mine);

  const card = (task) => {
    const done = task.state === 'done';
    return h('div', { class: `task-card${done ? ' done' : ''}` },
      h('span', { class: 'task-icon', 'aria-hidden': 'true' }, task.icon || '⭐'),
      h('div', { class: 'grow' },
        h('b', { class: 'task-title' }, task.kind === 'optional' ? `🧰 ${task.title}` : task.title),
        stateLine(stateOf(task), `${task.kind === 'optional' ? 'Job · ' : ''}${status(task, tz)}`)),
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
    h('h2', {}, `My tasks · ${mine.filter((t) => t.state === 'done').length} of ${mine.length}`),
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

/** One person's day at a glance. Upcoming tasks count toward the total. */
export function summarize(all) {
  // A job adds stars but never counts against the day.
  const tasks = all.filter((t) => t.kind !== 'optional');
  const done = tasks.filter((t) => t.state === 'done').length;
  return {
    total: tasks.length,
    done,
    waiting: all.filter((t) => t.review === 'pending').length,
    missed: tasks.filter((t) => t.state === 'missed').length,
  };
}

function summaryLine(s) {
  return [
    `${s.done} of ${s.total} done`,
    s.waiting && `${s.waiting} waiting for you`,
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

  const nameOf = (task) => ctx.state.members.find((m) => m.id === task.memberId)?.name;

  const row = (task) => h('div', { class: 'item' },
    h('span', { class: 'task-icon small-icon', 'aria-hidden': 'true' }, task.icon || '⭐'),
    h('div', { class: 'grow' },
      h('b', {}, task.kind === 'optional' ? `🧰 ${task.title}` : task.title),
      stateLine(stateOf(task), `${task.kind === 'optional' ? 'Job · ' : ''}${status(task, tz)} · ${clock(task.showAt, tz)}–${clock(task.expiresAt, tz)} · ${starsText(task.reward.amount)}`)),
    task.review === 'pending' && [
      h('button', { class: 'btn btn-primary', type: 'button', onclick: action(ctx, () => api(`/tasks/${task.id}/review`, { method: 'POST', body: { decision: 'approve' } }), error) }, 'Approve'),
      h('button', { class: 'btn', type: 'button', onclick: action(ctx, () => api(`/tasks/${task.id}/review`, { method: 'POST', body: { decision: 'reject' } }), error) }, 'Send back'),
    ],
    // A missed task can still be marked done, for a kid who did it and forgot to tick.
    (task.state === 'open' || task.state === 'missed') && h('button', {
      class: 'btn',
      type: 'button',
      'aria-label': `Mark done: ${task.title} for ${nameOf(task) ?? ''}`,
      onclick: (event) => {
        const who = nameOf(task) ?? 'them';
        const ask = task.state === 'missed'
          ? `Mark “${task.title}” done for ${who}? It’s past Gone at, and ${who} still gets ${starsText(task.reward.amount)}.`
          : `Mark “${task.title}” done for ${who}?`;
        if (confirm(ask)) action(ctx, () => api(`/tasks/${task.id}/complete`, { method: 'POST' }), error)(event);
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
    ctx.form === 'task' && taskForm(ctx, null, { once: true }),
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
    yesterdayRows(ctx, row),
    error);
}

/** Yesterday's missed tasks, and those marked done after Gone at so they can be undone. */
function yesterdayRows(ctx, row) {
  const tasks = (ctx.tasks.yesterday?.tasks ?? []).filter((t) => t.state === 'missed' || t.afterGoneAt);
  if (!tasks.length) return null;
  const missed = tasks.filter((t) => t.state === 'missed').length;
  return h('div', { class: 'yesterday' },
    h('h3', {}, missed ? `Yesterday · ${missed} missed` : 'Yesterday'),
    ctx.state.members.filter((m) => tasks.some((t) => t.memberId === m.id)).map((m) => h('div', { class: 'person-tasks' },
      h('div', { class: 'row' }, avatar(m), h('b', {}, m.name)),
      tasks.filter((t) => t.memberId === m.id).map(row))));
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

const CLAIM_LABEL = { one: 'One kid takes it', each: 'Each kid can do it once' };

/** Toggle buttons that keep their own choice; `multi` allows several. */
function toggles(options, chosen, { multi = false, cls = 'chip-btn', label, onChange = () => {} } = {}) {
  let picked = new Set(chosen);
  const box = h('div', { class: 'chips', role: 'group', 'aria-label': label });
  const paint = () => box.replaceChildren(...options.map(([value, text]) => h('button', {
    class: cls, type: 'button', 'aria-pressed': String(picked.has(value)),
    onclick: () => {
      if (!multi) picked = new Set([value]);
      else if (picked.has(value)) picked.delete(value);
      else picked.add(value);
      paint();
      onChange(box.values());
    },
  }, typeof text === 'function' ? text() : text)));
  box.values = () => options.map(([v]) => v).filter((v) => picked.has(v));
  box.set = (values) => { picked = new Set(values); paint(); };
  paint();
  return box;
}

/**
 * The one form for every task: required or optional, for chosen people or any
 * kid, once or repeating. It saves a routine, which is a task with its times.
 */
function taskForm(ctx, routine, { once = false } = {}) {
  const members = [...ctx.state.members].sort((a, b) => (a.role === 'kid' ? 0 : 1) - (b.role === 'kid' ? 0 : 1));
  const firstKid = members.find((m) => m.role === 'kid');
  const title = h('input', { required: true, maxLength: 60, value: routine?.title ?? '', placeholder: 'Make your bed' });
  const stars = h('input', { type: 'number', min: 0, step: 1, required: true, value: routine?.reward.amount ?? 5 });
  const icon = iconPicker(routine?.icon ?? '⭐');

  const kindText = (name, hint) => () => h('span', {}, h('b', { class: 'block' }, name), h('span', { class: 'muted small' }, hint));
  const kind = toggles([['required', kindText('Required', 'Given to each chosen person')], ['optional', kindText('Optional', 'Goes on the job board')]],
    [routine?.kind ?? 'required'], { cls: 'kind-btn', label: 'Kind', onChange: () => paint() });

  // "Any kid" stands alone: picking a person drops it, and picking it drops the people.
  let hadAny = Boolean(routine?.anyKid);
  const who = toggles([['any', 'Any kid'], ...members.map((m) => [m.id, m.name])], routine?.anyKid ? ['any'] : routine?.memberIds ?? (firstKid ? [firstKid.id] : []), {
    multi: true,
    label: 'Who',
    onChange: (values) => {
      if (values.includes('any') && values.length > 1) who.set(hadAny ? values.filter((v) => v !== 'any') : ['any']);
      hadAny = who.values().includes('any');
    },
  });
  const claimName = `claim-${++fieldCount}`;
  const claimRadio = (value, hint) => h('label', { class: 'check' },
    h('input', { type: 'radio', name: claimName, value, checked: (routine?.claim ?? 'one') === value }),
    h('span', {}, CLAIM_LABEL[value], h('span', { class: 'muted' }, ` · ${hint}`)));
  const claim = h('div', { class: 'claims', role: 'radiogroup', 'aria-label': 'How many kids' },
    claimRadio('one', 'like washing the car'), claimRadio('each', 'like making their bed'));

  const when = toggles([['once', 'Once'], ['repeats', 'Repeats']], [routine ? (routine.date ? 'once' : 'repeats') : once ? 'once' : 'repeats'],
    { label: 'When', onChange: () => paint() });
  const date = h('input', { type: 'date', value: routine?.date ?? ctx.tasks.today });
  const dayTypes = toggles(Object.entries(DAY_TYPE_LABEL), routine?.dayTypes?.length ? routine.dayTypes : ['school'], { multi: true, label: 'Day types' });
  const weekdays = checks('Only on', [1, 2, 3, 4, 5, 6, 0].map((d) => [String(d), WEEKDAYS[d]]), (routine?.weekdays ?? []).map(String));
  const shows = timeInput(routine?.showAt ?? (once ? '16:00' : '07:30'));
  const expires = timeInput(routine?.expiresAt ?? (once ? '19:00' : '09:00'));
  const approval = h('input', { type: 'checkbox', checked: routine?.needsApproval ?? false });
  const first = h('input', { type: 'checkbox', checked: routine?.requiredFirst ?? true });

  const claimField = field('How many kids', claim);
  const dateField = field('Date', date);
  const repeatFields = h('div', { class: 'stack' }, field('On these day types', dayTypes), field('Only on these weekdays (none ticked means every day)', weekdays));
  const firstLine = h('label', { class: 'check' }, first,
    h('span', {}, h('b', {}, 'Required tasks first'), h('span', { class: 'muted small block' }, 'Shows on the board once a kid’s required tasks are done.')));
  const paint = () => {
    const optional = kind.values()[0] === 'optional';
    claimField.hidden = !optional;
    firstLine.hidden = !optional;
    const isOnce = when.values()[0] === 'once';
    dateField.hidden = !isOnce;
    repeatFields.hidden = isOnce;
  };
  paint();

  return formShell(ctx, {
    submitLabel: 'Save task',
    children: [
      h('h3', { class: 'form-title' }, routine ? `Change “${routine.title}”` : 'Add a task'),
      h('div', { class: 'what-row' }, field('What', title), field('Stars', stars)),
      field('Icon', icon),
      field('Kind', kind),
      field('Who', who), claimField,
      field('When', when), dateField, repeatFields,
      h('div', { class: 'times two' }, field('Shows at', shows), field('Gone at', expires)),
      h('label', { class: 'check' }, approval,
        h('span', {}, h('b', {}, 'Needs your OK'), h('span', { class: 'muted small block' }, 'Stars land after you check it.'))),
      firstLine,
    ],
    onSubmit: () => {
      const optional = kind.values()[0] === 'optional';
      const picked = who.values();
      const isOnce = when.values()[0] === 'once';
      const days = weekdays.values().map(Number);
      const body = {
        title: title.value, icon: icon.value(), reward: { amount: Math.round(Number(stars.value)) },
        kind: optional ? 'optional' : 'required', claim: optional ? claim.querySelector('input:checked').value : null,
        anyKid: picked.includes('any'), memberIds: picked.filter((v) => v !== 'any'),
        date: isOnce ? date.value : null, dayTypes: isOnce ? [] : dayTypes.values(), weekdays: !isOnce && days.length ? days : null,
        showAt: shows.value, expiresAt: expires.value,
        needsApproval: approval.checked, requiredFirst: optional ? first.checked : true,
      };
      if (!body.anyKid && !body.memberIds.length) throw new Error('Pick who it’s for.');
      if (isOnce && !body.date) throw new Error('Pick a date.');
      if (!isOnce && !body.dayTypes.length) throw new Error('Pick at least one day type.');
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

// --- Parents: every task, grouped -------------------------------------------

export function routinesPanel(ctx, routines) {
  const today = ctx.tasks.today;
  const describe = (r) => {
    const when = r.date ? `Once, ${new Date(`${r.date}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })}`
      : `${r.dayTypes.map((t) => DAY_TYPE_LABEL[t]).join(', ')}${r.weekdays ? ` (${r.weekdays.map((d) => WEEKDAYS[d]).join(', ')})` : ''}`;
    const who = r.anyKid ? 'Any kid' : r.memberIds.map((id) => ctx.state.members.find((m) => m.id === id)?.name).filter(Boolean).join(', ');
    return [who, r.kind === 'optional' && CLAIM_LABEL[r.claim], when, `${r.showAt}–${r.expiresAt}`, starsText(r.reward.amount),
      r.needsApproval && 'needs your OK'].filter(Boolean).join(' · ');
  };
  // A one-off from a past day has done its job.
  const current = routines.filter((r) => !r.date || r.date >= today);
  const row = (r) => (ctx.form === `routine:${r.id}` ? taskForm(ctx, r) : h('div', { class: 'item' },
    h('span', { class: 'task-icon small-icon', 'aria-hidden': 'true' }, r.icon || '⭐'),
    h('div', { class: 'grow' }, h('b', {}, r.title), h('span', { class: 'muted small block' }, describe(r))),
    h('button', { class: 'btn', type: 'button', 'aria-label': `Edit ${r.title}`, onclick: () => ctx.openForm(`routine:${r.id}`) }, 'Edit')));
  const required = current.filter((r) => r.kind === 'required');
  const optional = current.filter((r) => r.kind === 'optional');
  return h('section', { class: 'panel' },
    h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'Tasks'),
      ctx.form !== 'routine:new' && h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm('routine:new') }, 'Add a task')),
    ctx.form === 'routine:new' && taskForm(ctx, null),
    current.length === 0 && h('p', { class: 'muted' }, 'No tasks yet. A required task goes to each person you pick; an optional one goes on the job board.'),
    required.length > 0 && h('h3', { class: 'group-title' }, 'Required'),
    required.map(row),
    optional.length > 0 && h('h3', { class: 'group-title' }, '🧰 On the job board'),
    optional.map(row));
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
