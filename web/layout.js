import { h } from './dom.js';

/** Where each layout starts, in CSS px of the window's width. Kept in step with styles.css. */
export const BREAKPOINTS = { tablet: 640, laptop: 1024, wide: 1600 };
/** Where the menu moves: tabs at the bottom, then a rail, then the labelled side menu. */
export const NAV_FROM = { rail: 600, side: 1280 };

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

/**
 * The menu for a width: tabs under 600 px, an 88 px rail to 1279 px, the 240 px labelled
 * side menu from 1280 px. Kids keep the rail on a wide screen.
 */
export function navOf(width, role) {
  if (width < NAV_FROM.rail) return 'tabs';
  return role === 'kid' || width < NAV_FROM.side ? 'rail' : 'side';
}

/** Calls back when the window crosses a breakpoint, for the content's layout or for the menu. */
export function watchLayout(onChange) {
  const stage = (width) => `${layoutOf(width)}:${navOf(width)}`;
  let current = stage(window.innerWidth);
  for (const width of [...Object.values(BREAKPOINTS), ...Object.values(NAV_FROM)]) {
    window.matchMedia(`(min-width: ${width}px)`).addEventListener('change', () => {
      const next = stage(window.innerWidth);
      if (next !== current) {
        current = next;
        onChange(layoutOf(window.innerWidth));
      }
    });
  }
  return () => layoutOf(window.innerWidth);
}

const PATHS = {
  today: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z',
  calendar: 'M3.5 7.5a2.5 2.5 0 012.5-2.5h12a2.5 2.5 0 012.5 2.5v10a2.5 2.5 0 01-2.5 2.5H6a2.5 2.5 0 01-2.5-2.5zM3.5 10h17M8 3v4M16 3v4',
  routines: 'M4 6l2 2 3-3M4 13l2 2 3-3M12 7h8M12 14h8M12 20h8',
  rewards: 'M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.4 6.7 19.4l1.2-6L3.4 9.3l6-.7z',
  family: 'M9 4.5a3.5 3.5 0 110 7 3.5 3.5 0 010-7zM2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5M16 4.8a3.5 3.5 0 010 6.4M18.5 14.8c1.6.8 2.6 2.5 3 5.2',
  claude: 'M4 6h16v10H9l-5 4zM8 10h8M8 13h5',
  activity: 'M3 12h4l3-7 4 14 3-7h4',
  notifications: 'M6 16v-5a6 6 0 0112 0v5l2 2H4zM10 21h4',
  settings: 'M12 9a3 3 0 110 6 3 3 0 010-6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z',
  phone: 'M9.5 2.5h5A2.5 2.5 0 0117 5v14a2.5 2.5 0 01-2.5 2.5h-5A2.5 2.5 0 017 19V5a2.5 2.5 0 012.5-2.5zM11 18.5h2',
  tablet: 'M6.5 3h11A2.5 2.5 0 0120 5.5v13a2.5 2.5 0 01-2.5 2.5h-11A2.5 2.5 0 014 18.5v-13A2.5 2.5 0 016.5 3zM11 17.5h2',
  laptop: 'M6.5 5h11A1.5 1.5 0 0119 6.5V16H5V6.5A1.5 1.5 0 016.5 5zM2.5 19h19',
  screen: 'M4.5 5h15a2 2 0 012 2v9a2 2 0 01-2 2h-15a2 2 0 01-2-2V7a2 2 0 012-2zM9 21h6',
  display: 'M4.5 4h15A1.5 1.5 0 0121 5.5v9a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 14.5v-9A1.5 1.5 0 014.5 4zM12 16v4M8 20h8',
  help: 'M12 3a9 9 0 110 18 9 9 0 010-18zM9.5 9.5a2.5 2.5 0 113.8 2.1c-.8.5-1.3 1-1.3 2M12 16.8v.4',
  signout: 'M7 11h10a2 2 0 012 2v6a2 2 0 01-2 2H7a2 2 0 01-2-2v-6a2 2 0 012-2zM8 11V7a4 4 0 017.6-1.8M12 15v2',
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

/**
 * The sections a parent moves between. Kids have KID_SECTIONS. An admin's Claude and email
 * lives in Settings, so only other parents get it in the menu.
 */
export function sectionsFor(role) {
  return [
    ['today', 'Today'],
    // The rail's 88 px fit a short label; the full one stays the link's name.
    ['notifications', 'Notifications', 'Alerts'],
    ['calendar', 'Calendar'],
    ['routines', 'Routines'],
    ['rewards', 'Rewards'],
    role !== 'admin' && ['claude', 'Claude and email', 'Claude'],
    ['activity', 'Activity'],
    ['help', 'Help'],
    role === 'admin' && ['settings', 'Settings'],
  ].filter(Boolean).map(([key, label, short = label]) => ({ key, label, short }));
}

/** Settings' four parts, in tab order. Each is in the address as #settings/<key>. */
export const SETTINGS_TABS = [
  { key: 'family', label: 'Family', emoji: '👨‍👩‍👧' },
  { key: 'devices', label: 'Devices', emoji: '📱' },
  { key: 'home', label: 'Home and schedule', emoji: '🏡' },
  { key: 'claude', label: 'Claude and email', emoji: '✉️' },
];

/** Only the server owner sees Families, where other families get invited onto this server. */
export const FAMILIES_TAB = { key: 'families', label: 'Families', emoji: '🏘️' };
export function settingsTabs(member) {
  return member?.superAdmin ? [...SETTINGS_TABS, FAMILIES_TAB] : SETTINGS_TABS;
}

/** "#settings/devices/abc" → { section: 'settings', sub: 'devices/abc' }. */
export function parseSection(hash = '') {
  const [section = '', ...rest] = hash.replace(/^#/, '').split('/');
  return { section, sub: rest.join('/') };
}

/** People and screens asking to join, which an admin decides. */
export function waitingCount(devices) {
  return devices.reduce((n, d) => n + d.members.filter((l) => l.status === 'pending').length + (d.shared === 'pending' ? 1 : 0), 0);
}

export const STALE_DAYS = 30;

/** Shared screens first, then devices in use, then ones not seen for 30 days; each last seen first. */
export function groupDevices(devices, now = Date.now()) {
  const recent = (a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt);
  const shared = (d) => d.shared === 'approved' || d.display;
  const stale = (d) => now - Date.parse(d.lastSeenAt) > STALE_DAYS * 86_400_000;
  return {
    shared: devices.filter(shared).sort(recent),
    inUse: devices.filter((d) => !shared(d) && !stale(d)).sort(recent),
    stale: devices.filter((d) => !shared(d) && stale(d)).sort(recent),
  };
}

/** What a kid can open, in menu order. Notifications sit on the header's bell under 600 px. */
export const KID_SECTIONS = [
  { key: 'today', label: 'Today', emoji: '🏠' },
  { key: 'jobs', label: 'Job board', emoji: '🧰' },
  { key: 'rewards', label: 'Rewards', emoji: '⭐' },
  { key: 'calendar', label: 'Calendar', emoji: '📅' },
  { key: 'notifications', label: 'Notifications', emoji: '🔔' },
  { key: 'help', label: 'Help', emoji: '❓' },
];

function kidItem(s, current, onPick, badges) {
  const count = badges[s.key];
  return h('button', {
    class: 'kid-item', type: 'button', 'aria-current': s.key === current ? 'page' : false,
    'aria-label': count ? `${s.label}, ${count}` : s.label, onclick: () => onPick(s.key),
  }, h('span', { class: 'kid-emoji', 'aria-hidden': 'true' }, s.emoji), h('span', { class: 'kid-label' }, s.label),
  count ? h('span', { class: 'kid-badge', 'aria-hidden': 'true' }, String(count)) : null);
}

/** A kid's menu under 600 px: four tabs at the bottom. Help is a link under Today. */
export function kidTabBar({ current, onPick, badges = {} }) {
  return h('nav', { class: 'kid-tabs', 'aria-label': 'Sections' },
    KID_SECTIONS.filter((s) => s.key !== 'notifications' && s.key !== 'help').map((s) => kidItem(s, current, onPick, badges)));
}

/** A kid's menu from 600 px: a labelled rail that never folds. `me` is the kid's avatar and name. */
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

/**
 * The parent menu from 600 px: an 88 px rail when `collapsed`, the labelled side menu otherwise.
 * Notifications, Help, Settings and Sign out sit at the bottom, under a rule.
 */
export function sideNav({ role, current, household, onPick, onSignOut, badges = {}, collapsed = false, onToggle }) {
  const link = (s) => h('a', {
    href: `#${s.key}`,
    'aria-current': s.key === current ? 'page' : false,
    title: s.label,
    'aria-label': badges[s.key] ? `${s.label}, ${badges[s.key]}` : s.label,
    onclick: (e) => { e.preventDefault(); onPick(s.key); },
  }, icon(s.key), h('span', { class: 'grow side-label' }, collapsed ? s.short : s.label), badges[s.key] ? h('span', { class: 'chip chip-accent' }, String(badges[s.key])) : null);
  const sections = sectionsFor(role);
  const settings = sections.find((s) => s.key === 'settings');
  const notifications = sections.find((s) => s.key === 'notifications');
  const help = sections.find((s) => s.key === 'help');
  return h('aside', { class: `side${collapsed ? ' collapsed' : ''}` },
    h('div', { class: 'side-brand' }, h('img', { class: 'brand-mark', src: '/icons/icon-192.png', alt: '', width: 32, height: 32 }), h('b', { class: 'side-label' }, household)),
    h('nav', { class: 'side-nav', 'aria-label': 'Sections' },
      sections.filter((s) => s !== settings && s !== notifications && s !== help).map(link),
      h('div', { class: 'side-end' },
        h('hr', { class: 'side-rule' }),
        notifications && link(notifications),
        link(help),
        settings && link(settings),
        onSignOut && h('button', { class: 'side-item', type: 'button', title: 'Sign out', 'aria-label': 'Sign out', onclick: onSignOut },
          icon('signout'), h('span', { class: 'grow side-label' }, 'Sign out')))),
    onToggle && h('button', {
      class: 'side-toggle', type: 'button', 'aria-expanded': String(!collapsed),
      'aria-label': collapsed ? 'Show the menu' : 'Hide the menu', title: collapsed ? 'Show the menu' : 'Hide the menu', onclick: onToggle,
    }, collapsed ? '»' : '«'));
}
