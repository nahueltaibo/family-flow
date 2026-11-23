import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayOffKind, refreshOutside } from '../src/calendar.js';
import { holidaySource, regionFor, regionFromPlaceName } from '../src/holidays.js';
import { addMemberWithDevice, fakeClock, setUpFamily, testApp } from './helpers.js';

const robin = { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468' };
const juno = { name: 'Juno', role: 'kid', color: '#d7a6f5', pin: '1357' };
const sam = { name: 'Sam', role: 'parent', color: '#f2a65a', pin: '5678' };
const alex = { name: 'Alex', role: 'parent', color: '#8fb8de', pin: '8642' };

const ics = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN', ...events.flat(), 'END:VCALENDAR'].join('\r\n');
const allDay = (uid, start, end, summary, description) => [
  'BEGIN:VEVENT', `UID:${uid}`, `DTSTART;VALUE=DATE:${start}`, `DTEND;VALUE=DATE:${end}`, `SUMMARY:${summary}`,
  ...(description ? [`DESCRIPTION:${description}`] : []), 'END:VEVENT',
];

const ONTARIO = ics(allDay('xmas', '20261225', '20261226', 'Christmas Day', 'National holiday'), allDay('family', '20270215', '20270216', 'Family Day'));
const BC = ics(allDay('bc-family', '20270215', '20270216', 'Family Day (BC)'));
const SCHOOL = ics(
  allDay('pa', '20261127', '20261128', 'PA Day for Elementary Schools'),
  allDay('break', '20261221', '20270102', 'Christmas Break'),
  allDay('concert', '20261210', '20261211', 'Holiday concert'),
  allDay('cpic', '20261203', '20261204', 'Catholic Parent Involvement Committee Meeting'),
);

/** Answers by host or full address; anything else fails like a dead link. */
function fakeNet(routes) {
  const calls = [];
  return {
    calls,
    lookup: async () => [{ address: '93.184.216.34' }],
    fetch: async (url) => {
      const u = new URL(url);
      calls.push(u.href);
      const body = routes[u.href] ?? routes[u.hostname];
      if (body === undefined) throw new Error(`no route for ${u.href}`);
      return new Response(typeof body === 'function' ? body() : body);
    },
  };
}

async function family(routes = {}) {
  const clock = fakeClock('2026-11-23T15:00:00Z'); // Monday 10:00 in Toronto
  const net = fakeNet({
    'https://canada-holidays.ca/ics/ON': ONTARIO,
    'https://canada-holidays.ca/ics/BC': BC,
    'api.open-meteo.com': JSON.stringify({}),
    ...routes,
  });
  const { app, db } = testApp({ now: clock.now, net });
  const { admin, adminId } = await setUpFamily(app);
  const kid = await addMemberWithDevice(app, admin, robin);
  const kid2 = await addMemberWithDevice(app, admin, juno);
  const parent = await addMemberWithDevice(app, admin, sam);
  return { app, db, clock, net, admin, adminId, kid, kid2, parent };
}

const daysOf = async (c, from, to = from) => (await c.get(`/api/v1/days?from=${from}&to=${to}`)).json().days;
const overridesOn = async (c, date) => (await daysOf(c, date))[0].overrides;
const week = async (c, from = '2026-11-23', to = '2026-12-31') => (await c.get(`/api/v1/events?from=${from}&to=${to}`)).json().occurrences;

test('regions come from a geocoder or the stored town name, and US holidays keep to the state', () => {
  assert.equal(regionFor('CA', 'Ontario'), 'CA-ON');
  assert.equal(regionFor('us', 'new york'), 'US-NY');
  assert.equal(regionFor('FR', 'Brittany'), null);
  assert.equal(regionFromPlaceName('Toronto, Ontario, Canada'), 'CA-ON');
  assert.equal(regionFromPlaceName('Paris, Île-de-France, France'), null);
  assert.equal(holidaySource('CA-ON').url, 'https://canada-holidays.ca/ics/ON');
  const va = holidaySource('US-VA');
  assert.ok(va.keep({ description: 'Public holiday' }));
  assert.ok(va.keep({ description: 'Public holiday in District of Columbia, Maryland, Virginia' }));
  assert.ok(!holidaySource('US-WV').keep({ description: 'Public holiday in District of Columbia, Maryland, Virginia' }));
  assert.ok(!va.keep({ description: 'Observance\nTo hide observances, go to Google Calendar Settings' }));
});

test('school event titles: PA and PD days and breaks count, ordinary events don’t', () => {
  for (const t of ['PA Day for Elementary Schools', 'PD Day', 'Professional Development Day', 'No school', 'Schools closed']) assert.equal(dayOffKind(t), 'dayOff', t);
  for (const t of ['Christmas Break', 'Mid-Winter Break', 'March break']) assert.equal(dayOffKind(t), 'break', t);
  for (const t of ['Holiday concert', 'Catholic Parent Involvement Committee Meeting', 'Pajama day', 'Picture day']) assert.equal(dayOffKind(t), null, t);
});

test('the weather town brings its holidays, which become holiday days for everyone', async () => {
  const { app, admin, kid, parent } = await family();
  await admin.put('/api/v1/household/location', { name: 'Toronto, Ontario, Canada', latitude: 43.7, longitude: -79.4, countryCode: 'CA', admin1: 'Ontario' });

  const holidays = (await parent.device.get('/api/v1/household/holidays')).json();
  assert.equal(holidays.region, 'CA-ON');
  assert.equal(holidays.name, 'Ontario, Canada');
  assert.equal(holidays.count, 2);
  assert.deepEqual(await overridesOn(kid.device, '2027-02-15'), [{ id: (await overridesOn(admin, '2027-02-15'))[0].id, memberId: null, types: ['holiday'], note: 'Family Day', fromCalendar: 'Ontario holidays' }]);
  const tasks = (await kid.device.get('/api/v1/tasks?date=2027-02-15')).json();
  assert.deepEqual(tasks.dayTypes[kid.id], ['holiday']);
  assert.ok((await week(kid.device)).some((o) => o.title === 'Christmas Day' && o.feedName === 'Ontario holidays'));
  // The holiday calendar isn't a link anyone added, so it isn't in the list of links.
  assert.equal((await admin.get('/api/v1/feeds')).json().feeds.length, 0);

  // A person's change wins, through every refresh after.
  await parent.device.put('/api/v1/days/2027-02-15', { types: ['school', 'work'], note: 'Open house' });
  const feedId = app.db.prepare("SELECT id FROM feeds WHERE kind = 'holidays'").get().id;
  app.db.prepare('UPDATE feeds SET last_fetched_at = NULL WHERE id = ?').run(feedId);
  await refreshOutside(app);
  assert.deepEqual((await overridesOn(admin, '2027-02-15')).map((o) => [o.types, o.fromCalendar]), [[['school', 'work'], null]]);
  // Putting it back hands the day to the holidays again.
  assert.equal((await parent.device.delete('/api/v1/days/2027-02-15')).statusCode, 204);
  assert.deepEqual((await overridesOn(admin, '2027-02-15')).map((o) => o.types), [['holiday']]);

  // Only an admin picks another region, or none.
  assert.equal((await parent.device.put('/api/v1/household/holidays', { region: 'CA-BC' })).statusCode, 403);
  assert.equal((await admin.put('/api/v1/household/holidays', { region: 'FR-XX' })).statusCode, 400);
  assert.equal((await admin.put('/api/v1/household/holidays', { region: 'CA-BC' })).json().name, 'British Columbia, Canada');
  assert.deepEqual((await overridesOn(admin, '2027-02-15')).map((o) => o.note), ['Family Day (BC)']);
  assert.ok(!(await week(admin)).some((o) => o.title === 'Christmas Day'));
  assert.equal((await admin.put('/api/v1/household/holidays', { region: null })).json().region, null);
  assert.deepEqual(await overridesOn(admin, '2027-02-15'), []);
});

test('a family that picked its town before holidays existed gets them on the next refresh', async () => {
  const { app, db, admin } = await family();
  const { id } = db.prepare('SELECT id FROM households').get();
  db.prepare("UPDATE households SET location_name = 'Toronto, Ontario, Canada', latitude = 43.7, longitude = -79.4, holiday_region = NULL WHERE id = ?").run(id);
  await refreshOutside(app);
  assert.equal(db.prepare('SELECT holiday_region FROM households WHERE id = ?').get(id).holiday_region, 'CA-ON');
  assert.deepEqual((await overridesOn(admin, '2027-02-15')).map((o) => o.types), [['holiday']]);
});

test('a school calendar changes only the kids it affects, and a parent has the last word', async () => {
  const { app, admin, kid, kid2, parent, clock } = await family({ 'school.example.com': SCHOOL });
  const add = await parent.device.post('/api/v1/feeds', {
    name: 'Maple PS', url: 'https://school.example.com/cal.ics', marksDaysOff: true,
    affects: [{ memberId: kid.id }, { memberId: kid2.id, paDays: false, breaks: true }],
  });
  assert.equal(add.statusCode, 201);
  const feed = add.json().feed;
  assert.equal(feed.host, 'school.example.com');
  assert.equal(feed.url, undefined);

  // A PA day: Robin only, since Juno's school doesn't take it.
  assert.deepEqual((await overridesOn(admin, '2026-11-27')).map((o) => [o.memberId, o.types, o.note]), [[kid.id, ['holiday'], 'PA Day for Elementary Schools']]);
  // The break: both kids, on weekdays only.
  const brk = await daysOf(admin, '2026-12-19', '2027-01-03');
  const changedFor = (id) => brk.filter((d) => d.overrides.some((o) => o.memberId === id)).map((d) => d.date);
  const weekdays = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01'];
  assert.deepEqual(changedFor(kid.id), weekdays);
  assert.deepEqual(changedFor(kid2.id), weekdays);
  // Ordinary events, and the parents' own days, stay as they are.
  assert.deepEqual(await overridesOn(admin, '2026-12-10'), []);
  assert.deepEqual(await overridesOn(admin, '2026-12-03'), []);
  assert.deepEqual((await kid.device.get('/api/v1/tasks?date=2026-11-27')).json().dayTypes[parent.id], ['school', 'work']);

  // A parent sends Robin in on the 22nd; the refresh leaves it alone.
  await admin.put('/api/v1/days/2026-12-22', { memberId: kid.id, types: ['school'] });
  clock.add(16);
  await refreshOutside(app);
  assert.deepEqual((await overridesOn(admin, '2026-12-22')).find((o) => o.memberId === kid.id).types, ['school']);

  // Juno stops taking breaks from this calendar: her days go back.
  assert.equal((await parent.device.patch(`/api/v1/feeds/${feed.id}`, { affects: [{ memberId: kid.id }] })).statusCode, 200);
  assert.ok(!(await daysOf(admin, '2026-12-21'))[0].overrides.some((o) => o.memberId === kid2.id));

  // Removing the calendar removes its days, but not the one a parent set.
  assert.equal((await parent.device.delete(`/api/v1/feeds/${feed.id}`)).statusCode, 204);
  assert.deepEqual(await overridesOn(admin, '2026-11-27'), []);
  assert.deepEqual((await overridesOn(admin, '2026-12-22')).map((o) => o.types), [['school']]);
});

test('a calendar link belongs to whoever added it, and an admin can turn it off', async () => {
  const { app, admin, kid, parent } = await family({ 'calendar.google.com': ics(allDay('dentist', '20261124', '20261125', 'Dentist')), 'school.example.com': SCHOOL });
  const other = await addMemberWithDevice(app, admin, alex);
  const mine = (await parent.device.post('/api/v1/feeds', { name: 'Sam’s calendar', url: 'https://calendar.google.com/calendar/ical/x/private-abc/basic.ics', onlyMe: true })).json().feed;
  const shared = (await parent.device.post('/api/v1/feeds', { name: 'Maple PS', url: 'https://school.example.com/cal.ics' })).json().feed;
  assert.ok(mine.mine && mine.onlyMe);

  // "Only me": the owner sees its events, nobody else does; the link is never sent back.
  assert.ok((await week(parent.device)).some((o) => o.title === 'Dentist'));
  assert.ok(!(await week(other.device)).some((o) => o.title === 'Dentist'));
  assert.ok(!(await week(kid.device)).some((o) => o.title === 'Dentist'));
  const listFor = async (c) => (await c.get('/api/v1/feeds')).json().feeds;
  assert.deepEqual((await listFor(other.device)).map((f) => f.name), ['Maple PS']);
  assert.ok((await listFor(admin)).every((f) => !('url' in f)));
  assert.ok(!JSON.stringify(await listFor(parent.device)).includes('private-abc'));

  // Another parent can't change or remove what someone else added, or reach an "only me" one at all.
  assert.equal((await other.device.patch(`/api/v1/feeds/${shared.id}`, { name: 'Mine now' })).statusCode, 403);
  assert.equal((await other.device.delete(`/api/v1/feeds/${shared.id}`)).statusCode, 403);
  assert.equal((await other.device.patch(`/api/v1/feeds/${mine.id}`, { enabled: false })).statusCode, 404);
  assert.equal((await kid.device.get('/api/v1/feeds')).statusCode, 403);

  // The admin can turn it off, but not rename it or change its link.
  assert.equal((await admin.patch(`/api/v1/feeds/${mine.id}`, { url: 'https://school.example.com/cal.ics' })).statusCode, 403);
  const off = await admin.patch(`/api/v1/feeds/${mine.id}`, { enabled: false });
  assert.equal(off.json().feed.enabled, false);
  assert.ok(!(await week(parent.device)).some((o) => o.title === 'Dentist'));
  assert.equal((await parent.device.patch(`/api/v1/feeds/${mine.id}`, { enabled: true })).json().feed.enabled, true);

  // The owner replaces a reset link; a dead one is refused and the old one stays.
  assert.equal((await parent.device.patch(`/api/v1/feeds/${mine.id}`, { url: 'https://nowhere.example.com/x.ics' })).statusCode, 400);
  const replaced = await parent.device.patch(`/api/v1/feeds/${mine.id}`, { url: 'https://school.example.com/cal.ics' });
  assert.equal(replaced.json().feed.host, 'school.example.com');
  assert.equal((await admin.delete(`/api/v1/feeds/${mine.id}`)).statusCode, 204);
});

test('a run of days changes every weekday in it, and goes back the same way', async () => {
  const { admin, kid } = await family();
  const res = await admin.put('/api/v1/days/2027-03-12', { memberId: kid.id, types: ['holiday'], note: 'March break', until: '2027-03-19' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json().dates, ['2027-03-12', '2027-03-15', '2027-03-16', '2027-03-17', '2027-03-18', '2027-03-19']);
  assert.deepEqual(await overridesOn(admin, '2027-03-13'), []);
  assert.equal((await admin.put('/api/v1/days/2027-03-19', { types: ['holiday'], until: '2027-03-12' })).statusCode, 400);
  assert.equal((await admin.put('/api/v1/days/2027-01-01', { types: ['holiday'], until: '2027-06-01' })).statusCode, 400);
  assert.equal((await kid.device.put('/api/v1/days/2027-03-12', { types: [], until: '2027-03-13' })).statusCode, 403);
  assert.equal((await admin.delete(`/api/v1/days/2027-03-12?memberId=${kid.id}&until=2027-03-19`)).statusCode, 204);
  assert.deepEqual(await overridesOn(admin, '2027-03-16'), []);
});
