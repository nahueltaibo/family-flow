import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayCell, dayKind, daysRange, monthGrid } from '../web/tasks.js';
import { addMemberWithDevice, fakeClock, setUpFamily, testApp } from './helpers.js';

const ivy = { id: 'm-ivy', name: 'Ivy', color: '#d7a6f5' };
const milo = { id: 'm-milo', name: 'Milo', color: '#7fd1ae' };
const day = (date, defaultTypes, overrides = []) => ({ date, defaultTypes, overrides });

test('the grid is six Monday-first weeks around the month', () => {
  const nov = monthGrid('2026-11');
  assert.equal(nov.length, 42);
  assert.equal(nov[0], '2026-10-26');
  assert.equal(nov[41], '2026-12-06');
  // A month that starts on a Monday starts the grid; one that starts on a Sunday is its last column.
  assert.equal(monthGrid('2027-02')[0], '2027-02-01');
  assert.equal(monthGrid('2026-03')[6], '2026-03-01');
  assert.deepEqual(daysRange('2026-11-23'), { from: '2026-10-26', to: '2026-12-06' });
});

test('each set of day types gets one fill, a holiday first', () => {
  assert.equal(dayKind(['school', 'work']), 'school');
  assert.equal(dayKind(['weekend']), 'weekend');
  assert.equal(dayKind(['work']), 'work');
  assert.equal(dayKind(['school', 'holiday']), 'holiday');
  assert.equal(dayKind([]), 'none');
});

test('a cell shows the shared change, a ring for everyone and a dot per person', () => {
  const holiday = dayCell(day('2026-11-27', ['school', 'work'], [{ memberId: null, types: ['holiday'], note: 'Long weekend' }]), [ivy]);
  assert.deepEqual({ ...holiday, personal: holiday.personal.length },
    { kind: 'holiday', text: 'Long weekend', label: '2026-11-27: Holiday, Long weekend', everyone: true, personal: 0 });

  const sick = dayCell(day('2026-11-24', ['school', 'work'], [{ memberId: ivy.id, types: [], note: 'Sick' }]), [ivy, milo]);
  assert.equal(sick.kind, 'school');
  assert.equal(sick.everyone, false);
  assert.equal(sick.text, 'Sick');
  assert.equal(sick.label, '2026-11-24: School, Sick, changed for Ivy');
  assert.deepEqual(sick.personal.map((o) => o.member.name), ['Ivy']);

  // Two people changed: no single note to show, so the cell names the type.
  const two = dayCell(day('2026-11-25', ['school', 'work'], [
    { memberId: ivy.id, types: [], note: 'Sick' }, { memberId: milo.id, types: ['weekend'], note: 'Trip' },
  ]), [ivy, milo]);
  assert.equal(two.text, 'School');
  assert.equal(two.label, '2026-11-25: School, changed for Ivy, changed for Milo');

  // An override for someone who has left the family is dropped.
  assert.equal(dayCell(day('2026-11-26', ['school', 'work'], [{ memberId: 'gone', types: [], note: null }]), [ivy]).personal.length, 0);
  assert.equal(dayCell(day('2026-12-04', ['school', 'work'], [{ memberId: null, types: ['work'], note: null }]), []).text, 'Work only');
});

test('the days API serves a whole month grid, and only parents change it', async () => {
  const { app } = testApp({ now: fakeClock().now });
  const { admin } = await setUpFamily(app);
  const kid = await addMemberWithDevice(app, admin, { name: 'Milo', role: 'kid', color: '#7fd1ae', pin: '2468' });
  assert.equal((await admin.put('/api/v1/days/2026-11-27', { types: ['holiday'], note: 'Long weekend' })).statusCode, 200);
  assert.equal((await admin.put('/api/v1/days/2026-12-04', { memberId: kid.id, types: [], note: 'Sick' })).statusCode, 200);

  const { from, to } = daysRange('2026-11-23');
  const res = await admin.get(`/api/v1/days?from=${from}&to=${to}`);
  assert.equal(res.statusCode, 200);
  const { days } = res.json();
  assert.equal(days.length, 42);
  assert.equal(dayCell(days.find((d) => d.date === '2026-11-27'), []).label, '2026-11-27: Holiday, Long weekend');
  assert.deepEqual(days.find((d) => d.date === '2026-12-04').overrides.map((o) => o.memberId), [kid.id]);

  assert.equal((await kid.device.get(`/api/v1/days?from=${from}&to=${to}`)).statusCode, 200);
  assert.equal((await kid.device.put('/api/v1/days/2026-11-30', { types: ['holiday'] })).statusCode, 403);
  assert.equal((await kid.device.delete('/api/v1/days/2026-11-27')).statusCode, 403);
  assert.equal((await admin.delete('/api/v1/days/2026-11-30')).statusCode, 404);
});

test('a day a calendar changed says which calendar', () => {
  const cell = dayCell(day('2027-02-15', ['school', 'work'], [{ memberId: null, types: ['holiday'], note: 'Family Day', fromCalendar: 'Ontario holidays' }]), [ivy]);
  assert.equal(cell.label, '2027-02-15: Holiday, Family Day, from Ontario holidays');
});
