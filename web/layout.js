import { h } from './dom.js';

/** Where each layout starts, in CSS px of the window's width. Kept in step with styles.css. */
export const BREAKPOINTS = { tablet: 640, laptop: 1024, wide: 1600 };
/** Where the menu moves from tabs at the bottom to the rail. */
export const NAV_FROM = { rail: 600 };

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

/** The menu for a width, for every role: tabs under 600 px, the 88 px rail from there. */
export function navOf(width) {
  return width < NAV_FROM.rail ? 'tabs' : 'rail';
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
  phone: 'M9.5 2.5h5A2.5 2.5 0 0117 5v14a2.5 2.5 0 01-2.5 2.5h-5A2.5 2.5 0 017 19V5a2.5 2.5 0 012.5-2.5zM11 18.5h2',
  tablet: 'M6.5 3h11A2.5 2.5 0 0120 5.5v13a2.5 2.5 0 01-2.5 2.5h-11A2.5 2.5 0 014 18.5v-13A2.5 2.5 0 016.5 3zM11 17.5h2',
  laptop: 'M6.5 5h11A1.5 1.5 0 0119 6.5V16H5V6.5A1.5 1.5 0 016.5 5zM2.5 19h19',
  screen: 'M4.5 5h15a2 2 0 012 2v9a2 2 0 01-2 2h-15a2 2 0 01-2-2V7a2 2 0 012-2zM9 21h6',
  display: 'M4.5 4h15A1.5 1.5 0 0121 5.5v9a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 14.5v-9A1.5 1.5 0 014.5 4zM12 16v4M8 20h8',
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
    ['today', '🏠', 'Today'],
    // The rail's 88 px fit a short label; the full one stays the link's name.
    ['notifications', '🔔', 'Notifications', 'Alerts'],
    ['calendar', '📅', 'Calendar'],
    ['routines', '✅', 'Routines'],
    ['rewards', '⭐', 'Rewards'],
    role !== 'admin' && ['claude', '✉️', 'Claude and email', 'Claude'],
    ['activity', '📈', 'Activity'],
    ['help', '❓', 'Help'],
    role === 'admin' && ['settings', '⚙️', 'Settings'],
  ].filter(Boolean).map(([key, emoji, label, short = label]) => ({ key, emoji, label, short }));
}

/** A menu item's emoji. Screen readers skip it: the item's name says it. */
export function menuEmoji(emoji) {
  return h('span', { class: 'menu-emoji', 'aria-hidden': 'true' }, emoji);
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
 * The parent menu from 600 px: an 88 px rail, each item an emoji over a short label.
 * Notifications, Help, Settings and Sign out sit at the bottom, under a rule.
 */
export function sideNav({ role, current, household, onPick, onSignOut, badges = {} }) {
  const link = (s) => h('a', {
    href: `#${s.key}`,
    'aria-current': s.key === current ? 'page' : false,
    title: s.label,
    'aria-label': badges[s.key] ? `${s.label}, ${badges[s.key]}` : s.label,
    onclick: (e) => { e.preventDefault(); onPick(s.key); },
  }, menuEmoji(s.emoji), h('span', { class: 'side-label' }, s.short), badges[s.key] ? h('span', { class: 'chip chip-accent' }, String(badges[s.key])) : null);
  const sections = sectionsFor(role);
  const settings = sections.find((s) => s.key === 'settings');
  const notifications = sections.find((s) => s.key === 'notifications');
  const help = sections.find((s) => s.key === 'help');
  return h('aside', { class: 'side' },
    h('div', { class: 'side-brand', title: household }, h('img', { class: 'brand-mark', src: '/icons/icon-192.png', alt: household, width: 32, height: 32 })),
    h('nav', { class: 'side-nav', 'aria-label': 'Sections' },
      sections.filter((s) => s !== settings && s !== notifications && s !== help).map(link),
      h('div', { class: 'side-end' },
        h('hr', { class: 'side-rule' }),
        notifications && link(notifications),
        link(help),
        settings && link(settings),
        onSignOut && h('button', { class: 'side-item', type: 'button', title: 'Sign out', 'aria-label': 'Sign out', onclick: onSignOut },
          menuEmoji('👋'), h('span', { class: 'side-label' }, 'Sign out')))));
}
