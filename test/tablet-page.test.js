import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appTooOld, barParts, kidLines, minutesLeft, parentLines } from '../web/tablet.js';

const base = { limit: 60, claimed: 0, claimable: 0, extra: 0, usedSeconds: 0, remainingSeconds: 0, lock: 'empty', counting: false, asked: false, bedStart: '20:30', bedEnd: '07:00' };
const dishes = { state: 'open', icon: '🍽️', title: 'Dishes', reward: { amount: 10 } };

test('the bar shows what is used and what is left of the day', () => {
  assert.deepEqual(barParts({ ...base, claimable: 30 }), { used: 0, left: 50 });
  assert.deepEqual(barParts({ ...base, claimed: 60, usedSeconds: 900 }), { used: 25, left: 75 });
  // A parent's extra minutes never push it past the bar.
  assert.deepEqual(barParts({ ...base, claimed: 15, extra: 30, usedSeconds: 1800 }), { used: 25, left: 0 });
});

test('a minute shows until it is over', () => {
  assert.deepEqual([0, 1, 60, 61].map(minutesLeft), [0, 1, 1, 2]);
});

test('a kid reads what they have and what to do next', () => {
  assert.equal(kidLines(base, [dishes]).foot, 'Every star you earn is a minute. Start with 🍽️ Dishes ★ 10');
  const ready = kidLines({ ...base, claimable: 40 }, [dishes, { ...dishes, state: 'done' }, { ...dishes, reward: { amount: 0 } }]);
  assert.deepEqual(ready, { big: '40 minutes earned', side: 'of 60 today', foot: '20 to go: 🍽️ Dishes ★ 10' });
  const running = { ...base, lock: null, asked: true, claimed: 40, usedSeconds: 1020, remainingSeconds: 1380 };
  assert.equal(kidLines({ ...running, counting: true }).big, '23 min left');
  assert.match(kidLines({ ...running, counting: true }).side, /runs while the screen is on/);
  assert.match(kidLines(running).side, /^Paused/);
  assert.equal(kidLines(running).foot, 'Earn 20 more and they add to your time.');
  assert.equal(kidLines({ ...running, lock: 'parent' }).side, '23 min saved for later');
  assert.equal(kidLines({ ...running, lock: 'bedtime' }).side, 'Back at 7:00 AM');
  assert.equal(kidLines({ ...running, lock: 'bedtime', parentLocked: true }).side, 'Locked by a parent too');
  const over = kidLines({ ...base, claimed: 60, usedSeconds: 3600 });
  assert.deepEqual([over.big, over.side], ['All 60 minutes used', 'Fresh bar tomorrow']);
  assert.match(over.foot, /savings/);
  const early = kidLines({ ...base, claimed: 40, usedSeconds: 2400 });
  assert.deepEqual([early.big, early.side], ['Time’s up', 'You used 40 minutes today']);
  assert.equal(kidLines({ ...base, limit: 1, claimable: 1 }).big, '1 minute earned');
});

test('a parent reads the same states in one line', () => {
  const running = { ...base, lock: null, claimed: 40, usedSeconds: 1020, remainingSeconds: 1380, counting: true };
  assert.deepEqual(parentLines(running), { state: '23 min left', line: 'In use now' });
  assert.deepEqual(parentLines({ ...running, counting: false }), { state: '23 min left', line: 'Paused, not in use' });
  assert.deepEqual(parentLines({ ...running, lock: 'parent' }), { state: 'locked by a parent', line: '23 min saved' });
  assert.deepEqual(parentLines({ ...base, claimable: 40 }), { state: '40 min ready', line: 'Locked · 40 of 60 min earned' });
  assert.deepEqual(parentLines({ ...base, lock: 'bedtime' }), { state: 'bedtime', line: 'Until 7:00 AM' });
  assert.equal(parentLines({ ...base, lock: 'bedtime', parentLocked: true }).line, 'Until 7:00 AM, then locked by a parent');
  for (const setup of ['no-device', 'waiting', 'not-allowed']) assert.equal(parentLines({ ...running, setup }).line, 'Lock not working');
});

test('an app from before the lock is told apart from one that is only offline', () => {
  assert.equal(appTooOld('Unknown question: tablet'), true);
  assert.equal(appTooOld('This build of the app has no notifications.'), true);
  assert.equal(appTooOld('The app didn’t answer.'), false);
});
