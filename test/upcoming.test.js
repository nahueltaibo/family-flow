import assert from 'node:assert/strict';
import { test } from 'node:test';
import { daysOff, nextBirthday } from '../src/upcoming.js';
import { fakeClock, setUpFamily, testApp } from './helpers.js';

test('a birthday comes round once a year, and 29 February falls back to the 28th', () => {
  assert.equal(nextBirthday('2017-12-31', '2026-11-23'), '2026-12-31');
  assert.equal(nextBirthday('2017-03-02', '2026-11-23'), '2027-03-02');
  assert.equal(nextBirthday('2017-11-23', '2026-11-23'), '2026-11-23');
  assert.equal(nextBirthday('2016-02-29', '2026-11-23'), '2027-02-28');
  assert.equal(nextBirthday('2016-02-29', '2027-11-23'), '2028-02-29');
});

test('days off school run together across a weekend, and keep their note', () => {
  const o = (date, note = null, types = '[]') => ({ member_id: null, date, types, note });
  const runs = daysOff([
    o('2026-11-27', 'PD day'),
    o('2026-12-21', 'Winter break'), o('2026-12-22'), o('2026-12-23'), o('2026-12-24'), o('2026-12-25'),
    o('2026-12-28'), o('2026-12-29'),
    o('2026-12-02', null, '["school"]'),
  ], '2026-11-23', '2027-01-31');
  assert.deepEqual(runs.map((r) => [r.title, r.date, r.endDate]), [
    ['PD day', '2026-11-27', '2026-11-27'],
    ['Winter break', '2026-12-21', '2026-12-29'],
  ]);
});

test('Coming up lists birthdays, countdown events and days off, soonest first', async () => {
  const clock = fakeClock('2026-11-23T13:00:00Z');
  const { app } = testApp({ now: clock.now });
  const { admin } = await setUpFamily(app);
  const mia = (await admin.post('/api/v1/members', { name: 'Mia', role: 'kid', color: '#7fd1ae', pin: '2468', birthday: '2017-12-31' })).json().member;
  assert.equal(mia.birthday, '2017-12-31');
  assert.equal((await admin.post('/api/v1/members', { name: 'Leo', role: 'kid', color: '#d7a6f5', pin: '1357', birthday: '2018-02-31' })).statusCode, 400);
  await admin.post('/api/v1/events', { title: 'Grandpa’s birthday', allDay: true, startDate: '2026-11-28', endDate: '2026-11-28', repeat: { freq: 'yearly' }, countdown: true });
  await admin.post('/api/v1/events', { title: 'Dentist', allDay: false, startDate: '2026-11-24', startTime: '12:30', endDate: '2026-11-24', endTime: '13:30' });
  await admin.put('/api/v1/days/2026-11-27', { types: [], note: 'PD day' });

  const { items } = (await admin.get('/api/v1/upcoming')).json();
  assert.deepEqual(items.map((i) => [i.kind, i.title, i.daysAway]), [
    ['dayoff', 'PD day', 4],
    ['event', 'Grandpa’s birthday', 5],
    ['birthday', 'Mia’s birthday', 38],
  ]);
  assert.equal(items[2].age, 9);
  assert.equal((await admin.patch(`/api/v1/members/${mia.id}`, { birthday: null })).json().member.birthday, null);
});

test('a day is labelled by its note, and a missed school day stands out', async () => {
  const { typeLabel } = await import('../web/ahead.js');
  const day = (defaultTypes, overrides = []) => ({ defaultTypes, overrides });
  assert.deepEqual(typeLabel(day(['school', 'work'])), { text: 'School', off: false });
  assert.deepEqual(typeLabel(day(['weekend'])), { text: 'Weekend', off: false });
  assert.deepEqual(typeLabel(day(['school', 'work'], [{ memberId: null, types: ['work'], note: 'PD day' }])), { text: 'PD day', off: true });
  assert.deepEqual(typeLabel(day(['school', 'work'], [{ memberId: null, types: [], note: null }])), { text: 'No school', off: true });
  assert.deepEqual(typeLabel(day(['school', 'work'], [{ memberId: null, types: ['school'], note: 'Picture day' }])), { text: 'Picture day', off: false });
});
