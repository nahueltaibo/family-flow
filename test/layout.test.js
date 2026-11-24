import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACTIONS, AI_FOR_MEMBER, AI_ON_ITS_OWN, can } from '../src/permissions.js';
import { KID_SECTIONS, NAV_FROM, SETTINGS_TABS, navOf, settingsTabs, columnCount, dealColumns, groupDevices, layoutOf, parseSection, sectionsFor, waitingCount } from '../web/layout.js';
import { hourRange, localTime, placeDay } from '../web/weekgrid.js';

test('each width gets its layout, and columns never outnumber panels', () => {
  assert.deepEqual([320, 639, 640, 800, 1023, 1024, 1440, 1599, 1600, 3440].map(layoutOf),
    ['phone', 'phone', 'tablet', 'tablet', 'tablet', 'laptop', 'laptop', 'laptop', 'wide', 'wide']);
  assert.equal(columnCount('phone', 9), 1);
  assert.equal(columnCount('tablet', 9), 2);
  assert.equal(columnCount('laptop', 9), 3);
  assert.equal(columnCount('wide', 9), 4);
  assert.equal(columnCount('wide', 2), 2);
  assert.equal(columnCount('laptop', 0), 1);
});

test('panels are dealt left to right, keeping their order in each column', () => {
  assert.deepEqual(dealColumns(['a', 'b', 'c', 'd', 'e'], 3), [['a', 'd'], ['b', 'e'], ['c']]);
  assert.deepEqual(dealColumns(['a'], 1), [['a']]);
});

test('only admins see Settings, last in the menu; other parents keep Claude and email', () => {
  const keys = (role) => sectionsFor(role).map((s) => s.key);
  assert.equal(keys('admin').at(-1), 'settings');
  assert.ok(!keys('admin').includes('claude'));
  assert.ok(!keys('parent').includes('settings') && keys('parent').includes('claude'));
  for (const role of ['admin', 'parent']) assert.ok(keys(role).includes('activity') && !keys(role).includes('family'), role);
  assert.equal(keys('parent')[0], 'today');
  // Every part of Settings is something only an admin may change.
  assert.ok(['members.manage', 'devices.manage', 'household.manage', 'ai.manage'].every((a) => can('admin', a) && !can('parent', a) && !can('kid', a)));
  assert.deepEqual(SETTINGS_TABS.map((t) => t.key), ['family', 'devices', 'home', 'claude']);
  // Families is the server owner's alone.
  assert.deepEqual(settingsTabs({ role: 'admin', superAdmin: false }).map((t) => t.key), ['family', 'devices', 'home', 'claude']);
  assert.deepEqual(settingsTabs({ role: 'admin', superAdmin: true }).map((t) => t.key), ['family', 'devices', 'home', 'claude', 'families']);
});

test('the address names the section and the part of it', () => {
  assert.deepEqual(parseSection('#settings/devices'), { section: 'settings', sub: 'devices' });
  assert.deepEqual(parseSection('#settings/devices/abc'), { section: 'settings', sub: 'devices/abc' });
  assert.deepEqual(parseSection('today'), { section: 'today', sub: '' });
  assert.deepEqual(parseSection(''), { section: '', sub: '' });
});

test('devices group into shared screens, in use and not seen for 30 days, last seen first', () => {
  const now = Date.parse('2026-11-23T12:00:00Z');
  const ago = (days) => new Date(now - days * 86_400_000).toISOString();
  const d = (id, days, extra = {}) => ({ id, lastSeenAt: ago(days), shared: null, display: false, members: [], ...extra });
  const devices = [
    d('old-phone', 41), d('laptop', 2), d('phone', 0.01), d('guest', 63),
    d('kitchen', 0, { shared: 'approved' }), d('hall', 0.5, { display: true }), d('asking', 1, { shared: 'pending' }),
  ];
  const ids = (list) => list.map((x) => x.id);
  const groups = groupDevices(devices, now);
  assert.deepEqual(ids(groups.shared), ['kitchen', 'hall']);
  assert.deepEqual(ids(groups.inUse), ['phone', 'asking', 'laptop']);
  assert.deepEqual(ids(groups.stale), ['old-phone', 'guest']);
  // A screen not seen for months is still a shared screen.
  assert.deepEqual(ids(groupDevices([d('kitchen', 90, { shared: 'approved' })], now).shared), ['kitchen']);
});

test('the waiting count adds people asking and screens asking', () => {
  const devices = [
    { members: [{ status: 'pending' }, { status: 'approved' }], shared: null },
    { members: [{ status: 'pending' }], shared: 'pending' },
    { members: [{ status: 'rejected' }], shared: 'approved' },
  ];
  assert.equal(waitingCount(devices), 3);
  assert.equal(waitingCount([]), 0);
});

test('Lists is gone from every menu and from the permissions', () => {
  for (const role of ['admin', 'parent']) assert.ok(!sectionsFor(role).some((s) => s.key === 'lists'), role);
  assert.ok(!KID_SECTIONS.some((s) => s.key === 'lists'));
  // The kid tab bar leaves Notifications on the bell and Help under Today, so four tabs.
  assert.equal(KID_SECTIONS.filter((s) => s.key !== 'notifications' && s.key !== 'help').length, 4);
  assert.ok(!Object.keys(ACTIONS).some((a) => a.startsWith('lists.')));
  assert.ok(![...AI_FOR_MEMBER, ...AI_ON_ITS_OWN].some((a) => a.startsWith('lists.')));
});

test('a kid’s menu holds only sections a kid can open, the job board second', () => {
  const needs = { today: 'tasks.read', jobs: 'tasks.read', rewards: 'rewards.read', calendar: 'events.read', notifications: 'session.own', help: 'session.own' };
  assert.deepEqual(KID_SECTIONS.map((s) => s.key), Object.keys(needs));
  for (const s of KID_SECTIONS) assert.ok(can('kid', needs[s.key]), s.key);
  assert.deepEqual(KID_SECTIONS[1], { key: 'jobs', label: 'Job board', emoji: '🧰' });
  // Parent-only sections stay off it.
  for (const key of ['routines', 'settings', 'claude', 'activity']) assert.ok(!KID_SECTIONS.some((s) => s.key === key), key);
  assert.ok(!can('kid', 'audit.read') && !can('kid', 'routines.manage'));
});

const tz = 'America/Toronto';
const at = (local) => new Date(`${local}-05:00`).toISOString();
const event = (title, start, end, extra = {}) => ({
  title, allDay: false, source: 'family', startDate: start.slice(0, 10), endDate: end.slice(0, 10), start: at(start), end: at(end), memberIds: [], ...extra,
});

test('local time follows the family’s time zone', () => {
  assert.deepEqual(localTime('2026-11-23T13:15:00Z', tz), { date: '2026-11-23', minutes: 8 * 60 + 15 });
  assert.deepEqual(localTime('2026-11-24T03:30:00Z', tz), { date: '2026-11-23', minutes: 22 * 60 + 30 });
});

test('a day’s events sit side by side only where they overlap', () => {
  const day = placeDay([
    event('Drop-off', '2026-11-23T08:15', '2026-11-23T08:45'),
    event('Dentist', '2026-11-23T12:30', '2026-11-23T13:30'),
    event('Lunch', '2026-11-23T13:00', '2026-11-23T14:00'),
    event('Call', '2026-11-23T13:15', '2026-11-23T13:45'),
    { title: 'Holiday', allDay: true, startDate: '2026-11-23', endDate: '2026-11-23', memberIds: [] },
    event('Tomorrow', '2026-11-24T09:00', '2026-11-24T10:00'),
  ], '2026-11-23', tz);
  assert.deepEqual(day.allDay.map((o) => o.title), ['Holiday']);
  const by = Object.fromEntries(day.timed.map((p) => [p.o.title, p]));
  assert.deepEqual([by['Drop-off'].from, by['Drop-off'].to, by['Drop-off'].lanes], [495, 525, 1]);
  assert.deepEqual(['Dentist', 'Lunch', 'Call'].map((t) => [by[t].lane, by[t].lanes]), [[0, 3], [1, 3], [2, 3]]);
  assert.ok(!by.Tomorrow);
});

test('an event past midnight fills the rest of the first day and the start of the next', () => {
  const overnight = [event('Sleepover', '2026-11-23T20:00', '2026-11-24T09:00')];
  const first = placeDay(overnight, '2026-11-23', tz).timed[0];
  const second = placeDay(overnight, '2026-11-24', tz).timed[0];
  assert.deepEqual([first.from, first.to], [20 * 60, 24 * 60]);
  assert.deepEqual([second.from, second.to], [0, 9 * 60]);
});

test('the week’s hours stretch to fit early and late events', () => {
  const days = [placeDay([event('Swim', '2026-11-23T06:30', '2026-11-23T07:30'), event('Show', '2026-11-23T21:00', '2026-11-23T22:15')], '2026-11-23', tz)];
  assert.deepEqual(hourRange(days), [6, 23]);
  assert.deepEqual(hourRange([{ timed: [], allDay: [] }]), [7, 21]);
});

test('the menu is tabs under 600 px and the rail from 600 px at any width', () => {
  assert.deepEqual(NAV_FROM, { rail: 600 });
  assert.deepEqual([320, 599, 600, 1024, 1279, 1280, 2560].map(navOf), ['tabs', 'tabs', 'rail', 'rail', 'rail', 'rail', 'rail']);
});

test('every menu item carries an emoji and a short label that fits the rail', () => {
  for (const role of ['admin', 'parent']) {
    for (const s of sectionsFor(role)) {
      assert.match(s.emoji, /\p{Extended_Pictographic}/u, `${role} ${s.key}`);
      assert.ok(s.short.length <= 9, `${role} ${s.key}: ${s.short}`);
    }
  }
  assert.equal(sectionsFor('parent').find((s) => s.key === 'claude').short, 'Claude');
  assert.equal(sectionsFor('admin').find((s) => s.key === 'notifications').short, 'Alerts');
  for (const s of [...KID_SECTIONS, ...SETTINGS_TABS]) assert.match(s.emoji, /\p{Extended_Pictographic}/u, s.key);
});
