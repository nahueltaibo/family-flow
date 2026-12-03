import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bonusLine, earlierFold, foldsEarlier, greeting, isNight, needsList, yesterdayFold } from '../web/today.js';
import { doneFold, laterFold } from '../web/tasks.js';
import { addMemberWithDevice, setUpFamily, testApp } from './helpers.js';

const at = (hhmm) => Date.parse(`2026-11-23T${hhmm}:00Z`);

test('night runs from its start past midnight to its end, or within one day', () => {
  const wraps = { start: '20:30', end: '06:30' };
  assert.deepEqual(['20:29', '20:30', '23:59', '00:00', '06:29', '06:30', '12:00'].map((t) => isNight(at(t), wraps, 'UTC')),
    [false, true, true, true, true, false, false]);
  const sameDay = { start: '01:00', end: '05:00' };
  assert.deepEqual(['00:59', '01:00', '04:59', '05:00'].map((t) => isNight(at(t), sameDay, 'UTC')), [false, true, true, false]);
  // A session without a night window falls back to 20:30–06:30.
  assert.equal(isNight(at('21:00'), {}, 'UTC'), true);
  // The household's zone decides, not the browser's: 21:00 UTC is 16:00 in Toronto.
  assert.equal(isNight(at('21:00'), wraps, 'America/Toronto'), false);
});

test('the greeting follows the clock', () => {
  assert.deepEqual(['07:00', '13:00', '18:00'].map((t) => greeting(at(t), 'UTC')), ['Good morning', 'Good afternoon', 'Good evening']);
});

test('Needs you lists task approvals, reward requests, then people asking to join a device', () => {
  const members = [{ id: 'k1', name: 'Ivy' }, { id: 'k2', name: 'Milo' }];
  const tasks = [
    { id: 't1', memberId: 'k1', review: 'pending' },
    { id: 't2', memberId: 'k2', review: 'approved' },
    { id: 't3', memberId: 'k2', review: null },
  ];
  const requests = [{ id: 'r1', memberId: 'k2' }];
  const devices = [
    { id: 'd1', display: false, members: [{ memberId: 'k1', status: 'pending' }, { memberId: 'k2', status: 'approved' }] },
    { id: 'd3', display: true, members: [{ memberId: 'k2', status: 'rejected' }] },
  ];
  const list = needsList({ tasks, requests, devices, members });
  assert.deepEqual(list.map((n) => [n.kind, n.id, n.who]), [
    ['task', 't1', 'Ivy'],
    ['reward', 'r1', 'Milo'],
    ['device', 'd1:k1', 'Ivy'],
  ]);
  // A parent who isn't an admin gets no devices, so nothing to join shows.
  assert.deepEqual(needsList({ tasks, requests, devices: [], members }).map((n) => n.kind), ['task', 'reward']);
  assert.deepEqual(needsList({ tasks: [], requests: [], devices: [], members }), []);
});

test('every parent gets the night window for Tonight; a kid doesn’t', async () => {
  const { app } = testApp();
  const { admin } = await setUpFamily(app);
  const parent = await addMemberWithDevice(app, admin, { name: 'Sam', role: 'parent', color: '#f2a65a', pin: '5678' });
  const kid = await addMemberWithDevice(app, admin, { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468' });
  for (const who of [admin, parent.device]) {
    const s = (await who.get('/api/v1/session')).json();
    assert.deepEqual([s.nightStart, s.nightEnd], ['20:30', '06:30']);
  }
  const s = (await kid.device.get('/api/v1/session')).json();
  assert.equal(s.nightStart, undefined);
  assert.equal(s.nightEnd, undefined);
});

test('finished, later and yesterday’s tasks fold behind their count, and earlier events only when the day overflows', () => {
  assert.equal(doneFold(3, false), '✓ 3 completed · show');
  assert.equal(doneFold(1, true), '✓ 1 completed · hide');
  assert.equal(laterFold(3, false), '⏳ 3 upcoming · show');
  assert.equal(laterFold(1, true), '⏳ 1 upcoming · hide');
  assert.equal(yesterdayFold(2, false), '🕘 2 from yesterday · show');
  assert.equal(yesterdayFold(1, true), '🕘 1 from yesterday · hide');
  assert.equal(earlierFold(2), '↑ 2 earlier events · show');
  assert.equal(earlierFold(1), '↑ 1 earlier event · show');
  assert.equal(foldsEarlier({ past: 2, scrollHeight: 900, clientHeight: 500 }), true);
  // A day that fits keeps everything, and so does one with nothing finished to fold.
  assert.equal(foldsEarlier({ past: 2, scrollHeight: 500, clientHeight: 500 }), false);
  assert.equal(foldsEarlier({ past: 0, scrollHeight: 900, clientHeight: 500 }), false);
});

test('a kid is greeted without the "Good"', async () => {
  const { kidGreeting } = await import('../web/today.js');
  assert.deepEqual(['07:00', '13:00', '18:00'].map((t) => kidGreeting(at(t), 'UTC', 'Juno')), ['Morning, Juno', 'Afternoon, Juno', 'Evening, Juno']);
});

test('a task or job says how long it stays open, never a clock time', async () => {
  const { closesIn } = await import('../web/tasks.js');
  const at = (min) => new Date(Date.now() + min * 60000 - 1000).toISOString();
  assert.equal(closesIn(at(30)), 'Closes in 30 min');
  assert.equal(closesIn(at(65)), 'Closes in 1 h 5 min');
});

test('the kid’s bonus line counts what’s left today, and hides with nothing to earn', () => {
  assert.equal(bonusLine({ required: 3, earned: 1, bonusPoints: 10 }), '2 left for today’s bonus');
  assert.equal(bonusLine({ required: 3, earned: 3, bonusPoints: 10 }), 'All done so far · +10 at midnight');
  assert.equal(bonusLine({ required: 0, earned: 0, bonusPoints: 10 }), null);
  assert.equal(bonusLine({ required: 2, earned: 2, bonusPoints: 0 }), null);
  assert.equal(bonusLine(undefined), null);
  // Paid on the day by the old rule, before bonuses waited for midnight.
  assert.equal(bonusLine({ required: 2, earned: 1, bonusPoints: 10, paid: 10 }), 'Today’s bonus is in · ★ 10');
});
