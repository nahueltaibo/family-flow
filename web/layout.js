import { api, h } from './dom.js';

/** Where each layout starts, in CSS px of the window's width. Kept in step with styles.css. */
export const BREAKPOINTS = { tablet: 640, laptop: 1024, wide: 1600 };

export function layoutOf(width) {
  if (width >= BREAKPOINTS.wide) return 'wide';
  if (width >= BREAKPOINTS.laptop) return 'laptop';
  if (width >= BREAKPOINTS.tablet) return 'tablet';
  return 'phone';
}

/** How many columns a group of panels gets: never more than there are panels. */
export function columnCount(layout, panels) {
  const most = { phone: 1, tablet: 2, laptop: 3, wide: 4 }[layout];
  return Math.max(1, Math.min(most, panels));
}

/**
 * Deals panels into columns in order, left to right, so a panel never jumps to
 * another column when one above it grows.
 */
export function dealColumns(panels, count) {
  const columns = Array.from({ length: count }, () => []);
  panels.forEach((p, i) => columns[i % count].push(p));
  return columns;
}

/** Calls back when the window crosses a breakpoint. */
export function watchLayout(onChange) {
  let current = layoutOf(window.innerWidth);
  for (const width of Object.values(BREAKPOINTS)) {
    window.matchMedia(`(min-width: ${width}px)`).addEventListener('change', () => {
      const next = layoutOf(window.innerWidth);
      if (next !== current) {
        current = next;
        onChange(next);
      }
    });
  }
  return () => current;
}

const PATHS = {
  today: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z',
  calendar: 'M3.5 7.5a2.5 2.5 0 012.5-2.5h12a2.5 2.5 0 012.5 2.5v10a2.5 2.5 0 01-2.5 2.5H6a2.5 2.5 0 01-2.5-2.5zM3.5 10h17M8 3v4M16 3v4',
  routines: 'M4 6l2 2 3-3M4 13l2 2 3-3M12 7h8M12 14h8M12 20h8',
  rewards: 'M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.4 6.7 19.4l1.2-6L3.4 9.3l6-.7z',
  lists: 'M3 4h2l2.4 11h10.2L20 8H6.2M9 19.5h.01M17 19.5h.01',
  family: 'M9 4.5a3.5 3.5 0 110 7 3.5 3.5 0 010-7zM2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5M16 4.8a3.5 3.5 0 010 6.4M18.5 14.8c1.6.8 2.6 2.5 3 5.2',
  claude: 'M4 6h16v10H9l-5 4zM8 10h8M8 13h5',
  activity: 'M3 12h4l3-7 4 14 3-7h4',
  notifications: 'M6 16v-5a6 6 0 0112 0v5l2 2H4zM10 21h4',
};

export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return svg;
}

/** The sections a parent moves between on a laptop or wider. Kids keep one page. */
export function sectionsFor(role) {
  return [
    ['today', 'Today'],
    ['notifications', 'Notifications'],
    ['calendar', 'Calendar'],
    ['routines', 'Routines'],
    ['rewards', 'Rewards'],
    ['lists', 'Lists'],
    role === 'admin' && ['family', 'Family and devices'],
    ['claude', 'Claude and email'],
    ['activity', 'Activity'],
  ].filter(Boolean).map(([key, label]) => ({ key, label }));
}

export function sideNav({ role, current, household, onPick, badges = {} }) {
  return h('aside', { class: 'side' },
    h('div', { class: 'side-brand' }, h('span', { class: 'brand-mark' }), h('b', {}, household)),
    h('nav', { class: 'side-nav', 'aria-label': 'Sections' }, sectionsFor(role).map((s) => h('a', {
      href: `#${s.key}`,
      'aria-current': s.key === current ? 'page' : false,
      onclick: (e) => { e.preventDefault(); onPick(s.key); },
    }, icon(s.key), h('span', { class: 'grow' }, s.label), badges[s.key] ? h('span', { class: 'chip chip-accent' }, String(badges[s.key])) : null))));
}

const KINDS = [['shopping', 'Shopping'], ['todo', 'To-do'], ['task', 'Task'], ['event', 'Event']];
let lastKind = 'shopping';
// The live update after an add redraws the box, so its confirmation lives here.
let lastNote = '';

/**
 * One box to add anything from a keyboard. Lists add at once; a task or an
 * event opens its form with the title filled in.
 */
export function quickAdd({ onTask, onEvent, onAdded }) {
  const input = h('input', { 'aria-label': 'Quick add', placeholder: 'Add a task, event or shopping item', maxLength: 120, autocomplete: 'off', 'data-focus-key': 'quick-add' });
  const kind = h('select', { 'aria-label': 'Add as' }, KINDS.map(([v, l]) => h('option', { value: v, selected: v === lastKind }, l)));
  kind.addEventListener('change', () => { lastKind = kind.value; });
  const note = h('span', { class: 'quick-note small', role: 'status' }, lastNote);
  if (lastNote) setTimeout(() => { lastNote = ''; note.textContent = ''; }, 4000);
  return h('form', {
    class: 'quick-add',
    onsubmit: async (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      note.textContent = '';
      lastNote = '';
      if (kind.value === 'task') return onTask(text);
      if (kind.value === 'event') return onEvent(text);
      try {
        const { lists } = await api('/lists');
        const list = lists.find((l) => l.kind === kind.value);
        if (!list) throw new Error(`There’s no ${kind.value === 'todo' ? 'to-do' : 'shopping'} list yet.`);
        await api(`/lists/${list.id}/items`, { method: 'POST', body: { text } });
        input.value = '';
        lastNote = `Added to ${list.name}`;
        note.textContent = lastNote;
        onAdded?.();
      } catch (err) {
        note.textContent = err.message;
      }
    },
  }, h('span', { class: 'quick-plus', 'aria-hidden': 'true' }, '+'), input, kind, h('kbd', { title: 'Press / to start typing here' }, '/'), note);
}
