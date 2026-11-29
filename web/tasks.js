import { api, avatar, avatarText, h } from './dom.js';
import { iconPicker } from './emoji-picker.js';
import { autogrid } from './ui.js';

const DAY_TYPE_LABEL = { school: 'School', work: 'Work', weekend: 'Weekend', holiday: 'Holiday' };
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const UNDO_MS = 10_000;
const DAY_TYPE_EMOJI = { school: '🏫', work: '💼', weekend: '🛋️', holiday: '🎉' };
const DAY_TYPE_PLURAL = { school: 'School days', work: 'Work days', weekend: 'Weekends', holiday: 'Holidays' };
const DAY_TYPE_ORDER = ['school', 'work', 'weekend', 'holiday'];
// Matches the server: stronger day types win when one date carries two.
const RANK = { holiday: 3, weekend: 2, school: 1, work: 0 };

/** A schedule's name, from its days: "Weekends and holidays", "School days · Wed". */
export function scheduleName({ dayTypes, weekdays }) {
  const names = DAY_TYPE_ORDER.filter((t) => dayTypes.includes(t)).map((t, i) => (i ? DAY_TYPE_PLURAL[t].toLowerCase() : DAY_TYPE_PLURAL[t]));
  const base = !names.length ? 'New schedule' : names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return weekdays?.length ? `${base} · ${weekdays.map((d) => WEEKDAYS[d]).join(' ')}` : base;
}

const scheduleEmoji = (dayTypes) => DAY_TYPE_EMOJI[[...dayTypes].sort((a, b) => RANK[b] - RANK[a])[0]] ?? '🗓️';

/** Which family schedule runs on a day with `types` and `weekday`, by the server's rules, or null. */
export function familySchedule(schedules, types, weekday) {
  let best = null;
  for (const s of schedules) {
    if (s.weekdays && !s.weekdays.includes(weekday)) continue;
    const matched = s.dayTypes.filter((t) => types.includes(t)).sort((a, b) => RANK[b] - RANK[a])[0];
    if (!matched) continue;
    const score = (s.weekdays ? 10 : 0) + RANK[matched];
    if (!best || score > best.score) best = { s, score };
  }
  return best?.s ?? null;
}

/** Why a task got its times, for the parents' "?": "Saturday is a Weekend day, so …". */
export function whyText(task, memberName, tz) {
  const s = task.schedule;
  const noon = new Date(`${task.date}T12:00:00Z`);
  const day = noon.toLocaleDateString(undefined, { weekday: 'long', timeZone: 'UTC' });
  const times = `${clock(task.showAt, tz)}–${clock(task.expiresAt, tz)}`;
  const own = s.own ? ` ${memberName} has their own times in this schedule.` : '';
  return `${day} is a ${DAY_TYPE_LABEL[s.matched]} day, so ${task.title} runs ${times}.${own}`;
}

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

export function clock(iso, tz) {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: tz });
}

/** "Closes in 1 h 5 min": how long a task or job stays open. */
export function closesIn(iso) {
  const m = Math.ceil((Date.parse(iso) - now()) / 60000);
  return `Closes in ${m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`}`;
}

/** One line under the title saying where the task stands. */
export function status(task, tz) {
  if (task.state === 'upcoming') return `From ${clock(task.showAt, tz)}`;
  if (task.state === 'missed') return 'Missed';
  if (task.state === 'done') {
    const late = task.afterGoneAt ? ' · after Gone at' : '';
    if (task.review === 'pending') return 'Done · waiting for a parent';
    if (task.review === 'approved') return `Done · approved${late}`;
    return `Done${late}`;
  }
  return closesIn(task.expiresAt);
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
export function action(ctx, fn, errorLine) {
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

/**
 * A kid's own tasks as tiles: what to tick now, a taken job tinted as theirs, and what opens
 * later. Finished ones fold behind a count. `title` says the part of the day; `entry` closes
 * the panel, the way in to the job board.
 */
export function myTasksPanel(ctx, { title = 'My tasks', entry = null } = {}) {
  const tz = ctx.state.household.timezone;
  const all = ctx.tasks.tasks.filter((t) => t.memberId === ctx.state.member.id);
  // Taken jobs sit in the list to tick, but only required tasks count toward the day.
  const mine = all.filter((t) => t.kind !== 'optional');
  const jobs = all.filter((t) => t.kind === 'optional' && t.state !== 'missed');
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const missed = mine.filter((t) => t.state === 'missed');
  hideUndoOnTime(ctx, mine);

  const tile = (task) => {
    const done = task.state === 'done';
    const job = task.kind === 'optional';
    const s = done ? 'done' : task.state === 'upcoming' ? 'later' : job ? 'job' : 'open';
    const stars = job ? `${starsText(task.reward.amount)} extra` : starsText(task.reward.amount);
    return h('div', { class: 'tile task-card', 'data-s': s },
      h('span', { class: 'ic', 'aria-hidden': 'true' }, task.icon || '⭐'),
      h('span', { class: 'tile-body' },
        h('b', { class: 'task-title' }, task.title),
        h('span', { class: 'tile-meta' }, stateLine(stateOf(task), `${job ? 'Your job · ' : ''}${status(task, tz)}`), h('span', { class: 'reward' }, stars))),
      done
        ? (canUndoOwn(task) ? h('button', { class: 'btn btn-mini', type: 'button', onclick: action(ctx, () => api(`/tasks/${task.id}/undo`, { method: 'POST' }), error) }, 'Undo') : h('span'))
        : s === 'later' ? h('span')
          : h('button', {
            class: 'go', type: 'button', 'aria-label': `Done: ${task.title}`,
            onclick: action(ctx, () => api(`/tasks/${task.id}/complete`, { method: 'POST' }), error),
          }, '✓'));
  };

  const shown = [...mine, ...jobs];
  const finished = shown.filter((t) => t.state === 'done');
  // Open first, then a job they took. What opens later and what's done fold below.
  const toDo = [...mine.filter((t) => t.state === 'open'), ...jobs.filter((t) => t.state === 'open')];
  const later = shown.filter((t) => t.state === 'upcoming');
  const done = mine.filter((t) => t.state === 'done').length;
  const pct = mine.length ? Math.round((done / mine.length) * 100) : 0;
  const grid = (list) => autogrid({ class: 'tile-grid' }, list.map(tile));
  return h('section', { class: 'panel my-tasks', 'aria-label': title },
    h('div', { class: 'my-tasks-head' },
      h('h2', { class: 'grow' }, `${title} · ${done} of ${mine.length}`),
      mine.length > 0 && h('span', {
        class: 'progress', role: 'progressbar', 'aria-label': `${done} of ${mine.length} done`,
        'aria-valuemin': '0', 'aria-valuemax': String(mine.length), 'aria-valuenow': String(done),
      }, h('span', { style: `width:${pct}%` }))),
    toDo.length ? grid(toDo)
      : h('p', { class: 'muted' }, later.length ? 'Nothing to tick yet.' : finished.length ? 'All done for today!' : 'Nothing today.'),
    foldLine(unfolded, 'me:later', later.length, laterFold, ctx.rerender),
    later.length > 0 && unfolded.has('me:later') && grid(later),
    foldLine(unfolded, 'me:done', finished.length, doneFold, ctx.rerender, 'good'),
    finished.length > 0 && unfolded.has('me:done') && grid(finished),
    missed.length > 0 && stateLine('missed', `Missed: ${missed.map((t) => t.title).join(', ')}`),
    error,
    entry);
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

// Which folds the kid opened, kept until the page reloads.
const unfolded = new Set();

/** The line a kid's finished tasks fold behind. */
export const doneFold = (n, open) => `✓ ${n} completed · ${open ? 'hide' : 'show'}`;
/** The line a kid's tasks that open later today fold behind. */
export const laterFold = (n, open) => `⏳ ${n} upcoming · ${open ? 'hide' : 'show'}`;

/**
 * A fold for `n` tasks, or nothing when there are none. `opened` keeps which `key`s are
 * open, so a redraw keeps the fold as it was.
 */
export function foldLine(opened, key, n, label, rerender, tone = '') {
  if (!n) return null;
  const open = opened.has(key);
  return h('button', {
    class: `fold ${tone}`.trim(), type: 'button', 'aria-expanded': String(open),
    onclick: () => { if (open) opened.delete(key); else opened.add(key); rerender(); },
  }, label(n, open));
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

const timeInput = (value) => h('input', { type: 'time', required: true, value });

/**
 * Runs a form's save or other button, then closes the form. A refusal shows in the form's error
 * line and keeps it open. `fn` returns false when there was nothing to do, like a declined confirm.
 */
export async function formAction(ctx, error, fn) {
  error.hidden = true;
  try {
    if (await fn() === false) return;
    ctx.closeForm();
    await ctx.refresh();
  } catch (err) {
    error.textContent = err.message;
    error.hidden = false;
  }
}

/** A form with Save and Cancel. `extra` is one more button, like Delete: `{ label, cls, run }`. */
function formShell(ctx, { onSubmit, children, submitLabel, extra }) {
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  return h('form', {
    class: 'subform',
    onsubmit: (event) => {
      event.preventDefault();
      return formAction(ctx, error, onSubmit);
    },
  },
  children, error,
  h('div', { class: 'row' },
    h('button', { class: 'btn btn-primary', type: 'submit' }, submitLabel),
    h('button', { class: 'btn', type: 'button', onclick: () => { ctx.closeForm(); ctx.refresh(); } }, 'Cancel'),
    extra && h('button', { class: extra.cls ?? 'btn', type: 'button', onclick: () => formAction(ctx, error, extra.run) }, extra.label)));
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
export function taskForm(ctx, routine, { once = false } = {}) {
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
      if (asCards()) renderCards();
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
  const timesRow = h('div', { class: 'times two' }, field('Shows at', shows), field('Gone at', expires));
  const firstLine = h('label', { class: 'check' }, first,
    h('span', {}, h('b', {}, 'Required tasks first'), h('span', { class: 'muted small block' }, 'Shows on the board once a kid’s required tasks are done.')));

  // Schedules: the simple fields above are one schedule. Past one, or with a kid's own, they become cards.
  const copy = (s) => ({ dayTypes: [...s.dayTypes], weekdays: s.weekdays ? [...s.weekdays] : null, showAt: s.showAt, expiresAt: s.expiresAt });
  let scheds = (routine?.schedules ?? []).map((s) => ({ ...copy(s), kids: s.kids.map((k) => ({ memberId: k.memberId, ...copy(k) })) }));
  const asCards = () => scheds.length > 1 || scheds.some((s) => s.kids.length);
  const fromSimple = () => {
    const days = weekdays.values().map(Number);
    return { dayTypes: dayTypes.values(), weekdays: days.length ? days : null, showAt: shows.value, expiresAt: expires.value, kids: scheds[0]?.kids ?? [] };
  };
  const toSimple = (s) => {
    dayTypes.set(s.dayTypes);
    for (const box of weekdays.querySelectorAll('input')) box.checked = (s.weekdays ?? []).includes(Number(box.value));
    shows.value = s.showAt;
    expires.value = s.expiresAt;
  };
  const kidsOnTask = () => {
    const picked = who.values();
    return ctx.state.members.filter((m) => m.role === 'kid' && (picked.includes('any') || picked.includes(m.id)));
  };
  const nameOf = (id) => ctx.state.members.find((m) => m.id === id)?.name ?? 'Kid';
  const cardsBox = h('div', { class: 'stack sched-cards' });
  const addLink = h('button', {
    class: 'link-btn add-schedule', type: 'button',
    onclick: () => {
      if (!asCards()) {
        // The first card keeps the weekday types; Weekend and Holiday move to the new one.
        const first = fromSimple();
        const away = first.dayTypes.filter((t) => t === 'weekend' || t === 'holiday');
        const moved = away.length && away.length < first.dayTypes.length ? away : first.dayTypes.slice(1);
        first.dayTypes = first.dayTypes.filter((t) => !moved.includes(t));
        scheds = [first, { ...copy(first), dayTypes: moved, weekdays: null, kids: [] }];
      } else {
        scheds.push({ ...copy(scheds.at(-1)), dayTypes: [], weekdays: null, kids: [] });
      }
      paint();
      cardsBox.lastElementChild?.querySelector('button')?.focus();
    },
  }, '＋ Add another schedule');

  const dayChips = (target, others, label) => h('div', { class: 'chips', role: 'group', 'aria-label': label },
    DAY_TYPE_ORDER.map((t) => {
      const on = target.dayTypes.includes(t);
      const holder = !on && others.find((o) => o.dayTypes.includes(t));
      return h('button', {
        class: `chip-btn${holder ? ' taken' : ''}`, type: 'button', 'aria-pressed': String(on),
        title: holder ? `In “${scheduleName(holder)}”. Tap to move it here.` : null,
        onclick: () => {
          if (on) target.dayTypes = target.dayTypes.filter((x) => x !== t);
          else {
            // Weekdays can split a day type between cards, so it only moves when neither card has them.
            if (holder && !holder.weekdays && !target.weekdays) holder.dayTypes = holder.dayTypes.filter((x) => x !== t);
            target.dayTypes = [...target.dayTypes, t];
          }
          renderCards();
        },
      }, `${DAY_TYPE_EMOJI[t]} ${DAY_TYPE_LABEL[t]}`, holder && h('small', {}, ` · ${scheduleName(holder)}`));
    }));
  const weekdayChecks = (target, label) => {
    const box = checks(label, [1, 2, 3, 4, 5, 6, 0].map((d) => [String(d), WEEKDAYS[d]]), (target.weekdays ?? []).map(String));
    box.addEventListener('change', () => {
      const days = box.values().map(Number);
      target.weekdays = days.length ? days : null;
      renderCards();
    });
    return box;
  };
  const timeFields = (target, showLabel, goneLabel) => {
    const a = timeInput(target.showAt);
    const b = timeInput(target.expiresAt);
    a.addEventListener('input', () => { target.showAt = a.value; });
    b.addEventListener('input', () => { target.expiresAt = b.value; });
    return h('div', { class: 'times two' }, field(showLabel, a), field(goneLabel, b));
  };
  const card = (s, i) => {
    const name = scheduleName(s);
    const others = scheds.filter((o) => o !== s);
    const free = kidsOnTask().filter((m) => !s.kids.some((k) => k.memberId === m.id));
    const kidPicker = h('div', { class: 'chips', role: 'group', 'aria-label': `Which kid differs in ${name}`, hidden: true },
      free.map((m) => h('button', {
        class: 'chip-btn', type: 'button',
        onclick: () => { s.kids.push({ memberId: m.id, ...copy(s) }); renderCards(); },
      }, m.name)));
    return h('section', { class: 'sched-card', 'aria-label': `Schedule: ${name}` },
      h('div', { class: 'row sched-head' },
        h('span', { class: 'sched-emoji', 'aria-hidden': 'true' }, scheduleEmoji(s.dayTypes)),
        h('b', { class: 'grow' }, name),
        scheds.length > 1 && h('button', {
          class: 'link-btn', type: 'button', 'aria-label': `Remove ${name}`,
          onclick: () => { scheds.splice(i, 1); paint(); },
        }, 'Remove')),
      dayChips(s, others, `Day types for ${name}`),
      field('Only on these weekdays · optional', weekdayChecks(s, `Weekdays for ${name}`)),
      timeFields(s, 'Shows at', 'Gone at'),
      s.kids.map((k) => {
        const kid = nameOf(k.memberId);
        return h('div', { class: 'sched-kid stack', 'aria-label': `${kid}’s own schedule` },
          h('div', { class: 'row' },
            avatar(ctx.state.members.find((m) => m.id === k.memberId) ?? { name: kid }, 'avatar-sm'),
            h('span', { class: 'grow' }, h('b', {}, `${kid}’s own schedule`), h('span', { class: 'muted small block' }, 'Replaces this card for them')),
            h('button', {
              class: 'btn btn-ghost btn-mini', type: 'button', 'aria-label': `Remove ${kid}’s own schedule`,
              onclick: () => { s.kids = s.kids.filter((x) => x !== k); paint(); },
            }, '✕')),
          dayChips(k, [], `${kid}’s day types`),
          field('Only on these weekdays · optional', weekdayChecks(k, `${kid}’s weekdays`)),
          timeFields(k, `${kid}: shows at`, `${kid}: gone at`));
      }),
      free.length > 0 && h('button', {
        class: 'link-btn', type: 'button', 'aria-expanded': 'false',
        onclick: (event) => {
          // With one kid to pick, there's nothing to choose.
          if (free.length === 1) { s.kids.push({ memberId: free[0].id, ...copy(s) }); renderCards(); return; }
          kidPicker.hidden = !kidPicker.hidden;
          event.currentTarget.setAttribute('aria-expanded', String(!kidPicker.hidden));
        },
      }, '🧒 Different for one kid'),
      kidPicker);
  };
  const renderCards = () => cardsBox.replaceChildren(...scheds.map(card));

  const paint = () => {
    const optional = kind.values()[0] === 'optional';
    claimField.hidden = !optional;
    firstLine.hidden = !optional;
    const isOnce = when.values()[0] === 'once';
    // An error about a card that's gone would only mislead.
    const stale = cardsBox.closest('form')?.querySelector('.error');
    if (stale) stale.hidden = true;
    // Back to one card with no kid of its own: the simple fields again.
    if (scheds.length && !asCards()) { toSimple(scheds[0]); scheds = []; }
    const cards = !isOnce && asCards();
    dateField.hidden = !isOnce;
    repeatFields.hidden = isOnce || cards;
    timesRow.hidden = cards;
    cardsBox.hidden = !cards;
    addLink.hidden = isOnce;
    if (cards) renderCards();
  };
  // A routine with one plain schedule opens as the simple form.
  if (!asCards()) scheds = [];
  paint();

  return formShell(ctx, {
    submitLabel: 'Save task',
    children: [
      h('h3', { class: 'form-title' }, routine ? `Change “${routine.title}”` : 'Add a task'),
      h('div', { class: 'what-row' }, field('What', title), field('Stars', stars)),
      field('Icon', icon),
      field('Kind', kind),
      field('Who', who), claimField,
      field('When', when), dateField, repeatFields, timesRow, cardsBox, addLink,
      h('label', { class: 'check' }, approval,
        h('span', {}, h('b', {}, 'Needs your OK'), h('span', { class: 'muted small block' }, 'Stars land after you check it.'))),
      firstLine,
    ],
    onSubmit: () => {
      const optional = kind.values()[0] === 'optional';
      const picked = who.values();
      const isOnce = when.values()[0] === 'once';
      const body = {
        title: title.value, icon: icon.value(), reward: { amount: Math.round(Number(stars.value)) },
        kind: optional ? 'optional' : 'required', claim: optional ? claim.querySelector('input:checked').value : null,
        anyKid: picked.includes('any'), memberIds: picked.filter((v) => v !== 'any'),
        date: isOnce ? date.value : null,
        needsApproval: approval.checked, requiredFirst: optional ? first.checked : true,
      };
      if (isOnce) Object.assign(body, { showAt: shows.value, expiresAt: expires.value });
      else {
        // A kid taken off the task takes their own schedules along.
        const onTask = kidsOnTask().map((m) => m.id);
        body.schedules = (asCards() ? scheds : [fromSimple()])
          .map((s) => ({ ...copy(s), kids: s.kids.filter((k) => onTask.includes(k.memberId)).map((k) => ({ memberId: k.memberId, ...copy(k) })) }));
      }
      if (!body.anyKid && !body.memberIds.length) throw new Error('Pick who it’s for.');
      if (isOnce && !body.date) throw new Error('Pick a date.');
      if (!isOnce && body.schedules.some((s) => !s.dayTypes.length || s.kids.some((k) => !k.dayTypes.length))) {
        throw new Error(asCards() ? 'Pick at least one day type in each schedule.' : 'Pick at least one day type.');
      }
      return api(routine ? `/routines/${routine.id}` : '/routines', { method: routine ? 'PATCH' : 'POST', body });
    },
    extra: routine && {
      label: 'Delete',
      cls: 'btn btn-danger',
      run: () => confirm(`Delete “${routine.title}”? Today’s ticked tasks stay; the rest go.`)
        && api(`/routines/${routine.id}`, { method: 'DELETE' }),
    },
  });
}

// --- Parents: every task, grouped -------------------------------------------

export function routinesPanel(ctx, routines) {
  const today = ctx.tasks.today;
  const days = (s) => `${s.dayTypes.map((t) => DAY_TYPE_LABEL[t]).join(', ')}${s.weekdays ? ` (${s.weekdays.map((d) => WEEKDAYS[d]).join(', ')})` : ''}`;
  const hours = (s) => `${s.showAt}–${s.expiresAt}`;
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  // Today's window for the family, read with the first kid's day types the task is for.
  const todayWindow = (r) => {
    const memberId = r.anyKid ? ctx.state.members.find((m) => m.role === 'kid')?.id : r.memberIds[0];
    const s = familySchedule(r.schedules, ctx.tasks.dayTypes?.[memberId] ?? [], weekday);
    return s ? `today ${hours(s)}` : 'not today';
  };
  const describe = (r) => {
    const schedules = r.schedules ?? [];
    let when;
    if (r.date) when = [`Once, ${new Date(`${r.date}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })}`, hours(r)];
    else if (schedules.length > 2) when = [`${schedules.length} schedules`, todayWindow(r)];
    else if (schedules.length === 2) when = [schedules.map((s) => `${days(s)} ${hours(s)}`).join(' · ')];
    else when = [days(r), hours(r)];
    const differ = [...new Set(schedules.flatMap((s) => s.kids.map((k) => k.memberId)))].map((id) => ctx.state.members.find((m) => m.id === id)?.name).filter(Boolean);
    const who = r.anyKid ? 'Any kid' : r.memberIds.map((id) => ctx.state.members.find((m) => m.id === id)?.name).filter(Boolean).join(', ');
    return [who, r.kind === 'optional' && CLAIM_LABEL[r.claim], ...when, differ.length && `${differ.join(', ')} ${differ.length === 1 ? 'differs' : 'differ'}`,
      starsText(r.reward.amount), r.needsApproval && 'needs your OK'].filter(Boolean).join(' · ');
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
        avatarText(o.member))),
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
      h('b', { class: 'dc-month clip', 'aria-live': 'polite' }, monthName),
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
    extra: {
      label: 'Back to normal',
      run: () => Boolean(current()) && api(`/days/${day.date}${who.value ? `?memberId=${encodeURIComponent(who.value)}` : ''}`, { method: 'DELETE' }),
    },
  });
}
