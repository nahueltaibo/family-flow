import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPrivateAddress, parseIcs, refreshOutside } from '../src/calendar.js';
import { summarize } from '../src/weather.js';
import { addMemberWithDevice, client, fakeClock, setUpFamily, testApp } from './helpers.js';

const robin = { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468' };
const TZ = 'America/Toronto';

const ICS = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN',
  'BEGIN:VEVENT', 'UID:pd-day', 'DTSTART;VALUE=DATE:20261127', 'DTEND;VALUE=DATE:20261128', 'SUMMARY:PD day', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:concert', 'DTSTART;TZID=America/Toronto:20261124T183000', 'DTEND;TZID=America/Toronto:20261124T200000',
  'SUMMARY:Winter concert', 'LOCATION:Gym', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:utc-call', 'DTSTART:20261125T150000Z', 'DTEND:20261125T153000Z', 'SUMMARY:Call', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:floating', 'DTSTART:20261126T090000', 'DTEND:20261126T100000', 'SUMMARY:Floating', 'END:VEVENT',
  // Weekly on Monday; Nov 30 skipped, Dec 7 moved to Tuesday, Dec 14 cancelled.
  'BEGIN:VEVENT', 'UID:swim', 'DTSTART;TZID=America/Toronto:20261123T160000', 'DTEND;TZID=America/Toronto:20261123T170000',
  'RRULE:FREQ=WEEKLY;COUNT=5', 'EXDATE;TZID=America/Toronto:20261130T160000', 'SUMMARY:Swim', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:swim', 'RECURRENCE-ID;TZID=America/Toronto:20261207T160000',
  'DTSTART;TZID=America/Toronto:20261208T170000', 'DTEND;TZID=America/Toronto:20261208T180000', 'SUMMARY:Swim (moved)', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:swim', 'RECURRENCE-ID;TZID=America/Toronto:20261214T160000',
  'DTSTART;TZID=America/Toronto:20261214T160000', 'DTEND;TZID=America/Toronto:20261214T170000', 'STATUS:CANCELLED', 'SUMMARY:Swim', 'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

/** A stand-in for the network: answers by host, and resolves names to the given addresses. */
function fakeNet(routes, addresses = { default: '93.184.216.34' }) {
  const calls = [];
  return {
    calls,
    lookup: async (host) => [{ address: addresses[host] ?? addresses.default }],
    fetch: async (url) => {
      const u = new URL(url);
      calls.push(u.href);
      const route = routes[u.hostname] ?? routes[u.href];
      if (!route) throw new Error(`no route for ${u.href}`);
      return typeof route === 'function' ? route(u) : new Response(route.body, { status: route.status ?? 200, headers: route.headers ?? {} });
    },
  };
}

async function family(options = {}) {
  const clock = fakeClock('2026-11-23T15:00:00Z'); // Monday 10:00 in Toronto
  const { app, db } = testApp({ now: clock.now, ...options });
  const { admin } = await setUpFamily(app);
  const kid = await addMemberWithDevice(app, admin, robin);
  return { app, db, clock, admin, kid };
}

const week = async (c, from = '2026-11-23', to = '2026-11-29') => (await c.get(`/api/v1/events?from=${from}&to=${to}`)).json().occurrences;

test('family events: create, read, edit, and only parents change them', async () => {
  const { admin, kid } = await family();
  const res = await admin.post('/api/v1/events', {
    title: 'Dentist', memberIds: [kid.id], allDay: false, startDate: '2026-11-24', startTime: '12:30', endDate: '2026-11-24', endTime: '13:15', location: 'Bloor Dental',
  });
  assert.equal(res.statusCode, 201);
  const { id } = res.json().event;
  const [o] = await week(kid.device);
  assert.equal(o.title, 'Dentist');
  assert.equal(o.start, '2026-11-24T17:30:00.000Z');
  assert.deepEqual(o.memberIds, [kid.id]);

  assert.equal((await admin.patch(`/api/v1/events/${id}`, { title: 'Dentist (Robin)', memberIds: [] })).json().event.memberIds.length, 0);
  assert.equal((await kid.device.post('/api/v1/events', { title: 'Party', allDay: true, startDate: '2026-11-25', endDate: '2026-11-25' })).statusCode, 403);
  assert.equal((await kid.device.delete(`/api/v1/events/${id}`)).statusCode, 403);
  assert.equal((await admin.delete(`/api/v1/events/${id}`)).statusCode, 204);
  assert.deepEqual(await week(kid.device), []);
});

test('event checks: end after start, times when timed, real dates, short ranges', async () => {
  const { admin } = await family();
  const base = { title: 'X', allDay: false, startDate: '2026-11-24', startTime: '10:00', endDate: '2026-11-24', endTime: '11:00' };
  for (const bad of [
    { endTime: '09:00' }, { endDate: '2026-11-23' }, { startTime: null }, { startDate: '2026-02-30', endDate: '2026-02-30' },
    { title: '   ' }, { repeat: { freq: 'weekly', until: '2026-11-01' } }, { memberIds: ['nobody'] },
  ]) {
    const res = await admin.post('/api/v1/events', { ...base, ...bad });
    assert.ok([400, 404].includes(res.statusCode), JSON.stringify(bad));
  }
  assert.equal((await admin.get('/api/v1/events?from=2026-11-01&to=2027-03-01')).statusCode, 400);
});

test('repeats keep their wall-clock time across daylight saving, and one day can be skipped', async () => {
  const { admin, kid } = await family();
  const { event } = (await admin.post('/api/v1/events', {
    title: 'Piano', memberIds: [kid.id], allDay: false, startDate: '2026-10-26', startTime: '16:00', endDate: '2026-10-26', endTime: '16:45',
    repeat: { freq: 'weekly', byday: ['MO', 'WE'], until: '2026-11-25' },
  })).json();
  assert.deepEqual(event.repeat, { freq: 'weekly', interval: 1, byday: ['MO', 'WE'], until: '2026-11-25' });

  const all = await week(admin, '2026-10-26', '2026-11-30');
  assert.equal(all.length, 10); // Oct 26 to Nov 25: five Mondays and five Wednesdays
  // 16:00 is UTC-4 before Nov 1 and UTC-5 after.
  assert.equal(all[0].start, '2026-10-26T20:00:00.000Z');
  assert.equal(all.find((o) => o.startDate === '2026-11-02').start, '2026-11-02T21:00:00.000Z');

  assert.equal((await admin.delete(`/api/v1/events/${event.id}?date=2026-11-23`)).statusCode, 204);
  assert.deepEqual((await week(admin)).map((o) => o.startDate), ['2026-11-25']);
});

test('all-day events span their days, monthly and yearly repeats land right', async () => {
  const { admin } = await family();
  await admin.post('/api/v1/events', { title: 'Trip', allDay: true, startDate: '2026-11-20', endDate: '2026-11-24' });
  await admin.post('/api/v1/events', { title: 'Rent', allDay: true, startDate: '2026-10-25', endDate: '2026-10-25', repeat: { freq: 'monthly' } });
  await admin.post('/api/v1/events', { title: 'Birthday', allDay: true, startDate: '2019-11-27', endDate: '2019-11-27', repeat: { freq: 'yearly' } });
  const got = (await week(admin)).map((o) => [o.title, o.startDate, o.endDate]);
  assert.deepEqual(got, [['Trip', '2026-11-20', '2026-11-24'], ['Rent', '2026-11-25', '2026-11-25'], ['Birthday', '2026-11-27', '2026-11-27']]);
});

test('an online event keeps its link; another scheme is refused, and only parents set it', async () => {
  const { app, admin, kid } = await family();
  const base = { title: 'Speech therapy', allDay: true, startDate: '2026-11-24', endDate: '2026-11-24' };
  const link = `https://teams.example.com/l/meetup-join/${'x'.repeat(300)}`;
  const res = await admin.post('/api/v1/events', { ...base, location: 'Teams', link: ` ${link} ` });
  assert.equal(res.statusCode, 201);
  const { id } = res.json().event;
  assert.equal((await week(kid.device))[0].link, link);

  for (const bad of ['javascript:alert(1)', 'zoom.us/j/1', 'mailto:a@example.com', `https://example.com/${'x'.repeat(2000)}`]) {
    assert.equal((await admin.post('/api/v1/events', { ...base, link: bad })).statusCode, 400, bad);
    assert.equal((await admin.patch(`/api/v1/events/${id}`, { link: bad })).statusCode, 400, bad);
  }
  assert.equal((await kid.device.patch(`/api/v1/events/${id}`, { link: 'https://example.com' })).statusCode, 403);
  assert.ok([401, 403].includes((await client(app).patch(`/api/v1/events/${id}`, { link: 'https://example.com' })).statusCode));

  // Changing something else keeps the link; null clears it.
  assert.equal((await admin.patch(`/api/v1/events/${id}`, { title: 'Speech' })).json().event.link, link);
  assert.equal((await admin.patch(`/api/v1/events/${id}`, { link: null })).json().event.link, null);
});

test('a calendar link brings the call’s link, unless the event has a real place', async () => {
  const vevent = (uid, ...lines) => ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTART:20261125T150000Z', 'DTEND:20261125T153000Z', `SUMMARY:${uid}`, ...lines, 'END:VEVENT'];
  const body = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN',
    ...vevent('a-google', 'X-GOOGLE-CONFERENCE:https://meet.example.com/abc'),
    ...vevent('b-teams', 'LOCATION:Microsoft Teams Meeting', 'X-MICROSOFT-SKYPETEAMSMEETINGURL:https://teams.example.com/l/1'),
    ...vevent('c-standard', 'CONFERENCE;VALUE=URI:tel:+15551234', 'CONFERENCE;VALUE=URI:https://call.example.com/9'),
    ...vevent('d-place', 'LOCATION:Gym', 'X-GOOGLE-CONFERENCE:https://meet.example.com/xyz'),
    ...vevent('e-bad', 'X-GOOGLE-CONFERENCE:javascript:alert(1)'),
    'END:VCALENDAR'].join('\r\n');
  const { admin } = await family({ net: fakeNet({ 'work.example.com': { body } }) });
  assert.equal((await admin.post('/api/v1/feeds', { name: 'Work', url: 'https://work.example.com/cal.ics' })).statusCode, 201);
  assert.deepEqual((await week(admin)).map((o) => [o.title, o.link]), [
    ['a-google', 'https://meet.example.com/abc'], ['b-teams', 'https://teams.example.com/l/1'],
    ['c-standard', 'https://call.example.com/9'], ['d-place', null], ['e-bad', null],
  ]);
});

test('ICS: time zones, UTC, floating, all-day, repeats with skipped, moved and cancelled days', () => {
  const got = parseIcs(ICS, '2026-11-20', '2026-12-31', TZ).map((o) => [o.title, o.start]);
  assert.deepEqual(got.sort((a, b) => a[1].localeCompare(b[1])), [
    ['Swim', '2026-11-23T21:00:00.000Z'],
    ['Winter concert', '2026-11-24T23:30:00.000Z'],
    ['Call', '2026-11-25T15:00:00.000Z'],
    ['Floating', '2026-11-26T14:00:00.000Z'],
    ['PD day', '2026-11-27'],
    ['Swim (moved)', '2026-12-08T22:00:00.000Z'],
    ['Swim', '2026-12-21T21:00:00.000Z'],
  ]);
});

test('a calendar link shows its events, refreshes, and keeps them when the link breaks', async () => {
  const net = fakeNet({ 'school.example.com': { body: ICS } });
  const { app, admin, kid, clock } = await family({ net });
  const res = await admin.post('/api/v1/feeds', { name: 'School', url: 'webcal://school.example.com/cal.ics', color: '#f2a65a' });
  assert.equal(res.statusCode, 201);
  assert.equal(res.json().feed.host, 'school.example.com');
  assert.equal(res.json().feed.url, undefined);
  const feedId = res.json().feed.id;

  const shown = await week(kid.device);
  assert.ok(shown.some((o) => o.title === 'PD day' && o.source === 'feed' && o.feedName === 'School' && o.allDay));
  assert.ok(shown.some((o) => o.title === 'Winter concert' && o.startDate === '2026-11-24'));

  // The link breaks: the old events stay, and the error shows.
  net.fetch = async () => new Response('nope', { status: 500 });
  assert.equal((await admin.post(`/api/v1/feeds/${feedId}/refresh`)).statusCode, 502);
  const [feed] = (await admin.get('/api/v1/feeds')).json().feeds;
  assert.match(feed.error, /500/);
  assert.ok((await week(admin)).some((o) => o.title === 'PD day'));

  // The background pass refreshes stale feeds only.
  let fetched = 0;
  net.fetch = async () => { fetched++; return new Response(ICS); };
  await refreshOutside(app);
  assert.equal(fetched, 0);
  clock.add(16);
  await refreshOutside(app);
  assert.equal(fetched, 1);

  assert.equal((await kid.device.get('/api/v1/feeds')).statusCode, 403);
  assert.equal((await admin.delete(`/api/v1/feeds/${feedId}`)).statusCode, 204);
  assert.ok(!(await week(admin)).some((o) => o.source === 'feed'));
});

test('a calendar link can’t reach the home network or fetch something that isn’t a calendar', async () => {
  const net = fakeNet({
    'router.example.com': { body: ICS },
    'jump.example.com': { status: 302, body: '', headers: { location: 'http://192.168.86.1/' } },
    'page.example.com': { body: '<html>hi</html>' },
  }, { 'router.example.com': '192.168.86.1', default: '93.184.216.34' });
  const { admin } = await family({ net });
  const add = (url) => admin.post('/api/v1/feeds', { name: 'X', url });
  for (const url of ['http://router.example.com/x.ics', 'http://127.0.0.1/x.ics', 'http://[::1]/x.ics', 'http://localhost/x.ics', 'http://100.101.1.2/x.ics', 'http://jump.example.com/']) {
    const res = await add(url);
    assert.equal(res.statusCode, 400, url);
    assert.match(res.json().error, /private network/, url);
  }
  assert.match((await add('https://page.example.com/')).json().error, /isn’t a calendar/);
  assert.match((await add('ftp://files.example.com/x.ics')).json().error, /web address/);
  assert.equal((await admin.get('/api/v1/feeds')).json().feeds.length, 0);
});

test('private addresses are recognised', () => {
  for (const a of ['10.0.0.1', '172.16.5.4', '192.168.1.1', '127.0.0.1', '169.254.1.1', '100.64.0.1', '::1', 'fd7a:115c:a1e0::1', 'fe80::1', '::ffff:10.0.0.1']) assert.ok(isPrivateAddress(a), a);
  for (const a of ['8.8.8.8', '172.32.0.1', '93.184.216.34', '2607:f8b0::1']) assert.ok(!isPrivateAddress(a), a);
});

// Two days of hourly forecast, local times, as Open-Meteo returns them.
function forecast({ feels = 2, pop = 0, code = 3, uv = 2, snow = 0 } = {}) {
  const time = [];
  for (const d of ['2026-11-23', '2026-11-24']) for (let hr = 0; hr < 24; hr++) time.push(`${d}T${String(hr).padStart(2, '0')}:00`);
  return {
    current: { temperature_2m: 4 },
    hourly: {
      time,
      temperature_2m: time.map(() => feels + 2),
      apparent_temperature: time.map(() => feels),
      precipitation_probability: time.map((t) => (Number(t.slice(11, 13)) >= 15 ? pop : 0)),
      weather_code: time.map(() => code),
    },
    daily: {
      time: ['2026-11-23', '2026-11-24'],
      weather_code: [code, 0], temperature_2m_max: [6, 8], temperature_2m_min: [-1, 1],
      uv_index_max: [uv, 1], snowfall_sum: [snow, 0], wind_gusts_10m_max: [30, 20],
    },
  };
}

test('what to wear follows the coldest hour, rain timing and UV', () => {
  assert.equal(summarize(forecast({ feels: 2 }), '2026-11-23').wear.title, 'Winter coat + hat');
  assert.equal(summarize(forecast({ feels: 12, pop: 80, code: 61 }), '2026-11-23').wear.title, 'Light jacket + umbrella');
  assert.match(summarize(forecast({ feels: 12, pop: 80, code: 61 }), '2026-11-23').wear.detail, /rain after 3 PM/);
  assert.equal(summarize(forecast({ feels: 19, uv: 7 }), '2026-11-23').wear.title, 'Sweater or hoodie + sunscreen');
  assert.equal(summarize(forecast({ feels: 26 }), '2026-11-23').wear.title, 'Shorts + T-shirt');
  const snowy = summarize(forecast({ feels: -3, pop: 90, code: 73, snow: 8 }), '2026-11-23');
  assert.equal(snowy.wear.title, 'Winter coat + hat + boots');
  assert.equal(snowy.alert.title, 'Snow today');
  assert.deepEqual(Object.keys(summarize(forecast(), '2026-11-24').days), ['2026-11-24']);
});

test('the summary carries the temperature now and tomorrow’s what-to-wear, for the evening', () => {
  const w = summarize(forecast({ feels: 12, pop: 80, code: 61 }), '2026-11-23');
  assert.equal(w.current, 4);
  assert.equal(w.tomorrowWear, 'Light jacket + umbrella');
  // The forecast's last day has no tomorrow.
  assert.equal(summarize(forecast(), '2026-11-24').tomorrowWear, null);
});

test('weather: an admin picks the town, everyone reads the forecast', async () => {
  const net = fakeNet({
    'geocoding-api.open-meteo.com': { body: JSON.stringify({ results: [{ name: 'Toronto', admin1: 'Ontario', country: 'Canada', latitude: 43.7, longitude: -79.4 }] }) },
    'api.open-meteo.com': { body: JSON.stringify(forecast()) },
  });
  const { app, admin, kid } = await family({ net });
  assert.equal((await kid.device.get('/api/v1/weather')).json().updatedAt, null);

  const { places } = (await admin.get('/api/v1/places?q=Toronto')).json();
  assert.equal(places[0].name, 'Toronto, Ontario, Canada');
  assert.equal((await kid.device.put('/api/v1/household/location', { name: 'X', latitude: 1, longitude: 1 })).statusCode, 403);
  const parent = await addMemberWithDevice(app, admin, { name: 'Sam', role: 'parent', color: '#f2a65a', pin: '5678' });
  assert.equal((await parent.device.put('/api/v1/household/location', { name: 'X', latitude: 1, longitude: 1 })).statusCode, 403);

  assert.equal((await admin.put('/api/v1/household/location', { name: places[0].name, latitude: 43.7, longitude: -79.4 })).json().weather, true);
  const w = (await kid.device.get('/api/v1/weather')).json();
  assert.equal(w.location, 'Toronto, Ontario, Canada');
  assert.equal(w.days['2026-11-23'].hi, 6);
  assert.ok(w.wear.title);
  assert.equal(w.current, 4);
  assert.ok(net.calls.some((u) => u.includes('latitude=43.7') && u.includes('timezone=America%2FToronto')));

  // Nothing leaves the house without a parent asking: a stranger can't search.
  assert.equal((await client(app).get('/api/v1/places?q=Toronto')).statusCode, 401);
});
