import { h } from './dom.js';

/** Where each layout starts, in CSS px of the window's width. Kept in step with styles.css. */
export const BREAKPOINTS = { tablet: 640, laptop: 1024, wide: 1600 };
/** From here the side menu stays open by default; narrower screens fold it to icons. */
export const MENU_OPEN_FROM = 2200;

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

/** The sections a parent moves between on a laptop or wider. Kids have KID_SECTIONS. */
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

/** What a kid can open, in menu order. Notifications sit on the header's bell under 1024 px. */
export const KID_SECTIONS = [
  { key: 'today', label: 'Today', emoji: '🏠' },
  { key: 'jobs', label: 'Job board', emoji: '🧰' },
  { key: 'rewards', label: 'Rewards', emoji: '⭐' },
  { key: 'calendar', label: 'Calendar', emoji: '📅' },
  { key: 'lists', label: 'Lists', emoji: '🛒' },
  { key: 'notifications', label: 'Notifications', emoji: '🔔' },
];

function kidItem(s, current, onPick, badges) {
  const count = badges[s.key];
  return h('button', {
    class: 'kid-item', type: 'button', 'aria-current': s.key === current ? 'page' : false,
    'aria-label': count ? `${s.label}, ${count}` : s.label, onclick: () => onPick(s.key),
  }, h('span', { class: 'kid-emoji', 'aria-hidden': 'true' }, s.emoji), h('span', { class: 'kid-label' }, s.label),
  count ? h('span', { class: 'kid-badge', 'aria-hidden': 'true' }, String(count)) : null);
}

/** A kid's menu under 1024 px: five tabs at the bottom. */
export function kidTabBar({ current, onPick, badges = {} }) {
  return h('nav', { class: 'kid-tabs', 'aria-label': 'Sections' },
    KID_SECTIONS.filter((s) => s.key !== 'notifications').map((s) => kidItem(s, current, onPick, badges)));
}

/** A kid's menu from 1024 px: a labelled rail that never folds. `me` is the kid's avatar and name. */
export function kidRail({ me, current, onPick, onDone, badges = {} }) {
  const [top, bottom] = [KID_SECTIONS.slice(0, 5), KID_SECTIONS.slice(5)];
  return h('nav', { class: 'kid-rail', 'aria-label': 'Sections' },
    h('div', { class: 'kid-me' }, me),
    top.map((s) => kidItem(s, current, onPick, badges)),
    h('div', { class: 'kid-rail-end' },
      bottom.map((s) => kidItem(s, current, onPick, badges)),
      h('button', { class: 'kid-item', type: 'button', 'aria-label': 'Done, sign out', onclick: onDone },
        h('span', { class: 'kid-emoji', 'aria-hidden': 'true' }, '👋'), h('span', { class: 'kid-label' }, 'Done'))));
}

export function sideNav({ role, current, household, onPick, badges = {}, collapsed = false, onToggle }) {
  return h('aside', { class: `side${collapsed ? ' collapsed' : ''}` },
    h('div', { class: 'side-brand' }, h('span', { class: 'brand-mark' }), h('b', { class: 'side-label' }, household)),
    h('nav', { class: 'side-nav', 'aria-label': 'Sections' }, sectionsFor(role).map((s) => h('a', {
      href: `#${s.key}`,
      'aria-current': s.key === current ? 'page' : false,
      title: s.label,
      'aria-label': badges[s.key] ? `${s.label}, ${badges[s.key]}` : s.label,
      onclick: (e) => { e.preventDefault(); onPick(s.key); },
    }, icon(s.key), h('span', { class: 'grow side-label' }, s.label), badges[s.key] ? h('span', { class: 'chip chip-accent' }, String(badges[s.key])) : null))),
    onToggle && h('button', {
      class: 'side-toggle', type: 'button', 'aria-expanded': String(!collapsed),
      'aria-label': collapsed ? 'Show the menu' : 'Hide the menu', title: collapsed ? 'Show the menu' : 'Hide the menu', onclick: onToggle,
    }, collapsed ? '»' : '«'));
}
