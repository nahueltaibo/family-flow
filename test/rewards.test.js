import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tick } from '../src/scheduler.js';
import { addMemberWithDevice, fakeClock, setUpFamily, testApp } from './helpers.js';

const robin = { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468' };
const jo = { name: 'Jo', role: 'kid', color: '#d7a6f5', pin: '1357' };

// Monday 2026-11-23 07:45 in Toronto (UTC-5).
async function family(start = '2026-11-23T12:45:00Z') {
  const clock = fakeClock(start);
  const { app } = testApp({ now: clock.now });
  const { admin } = await setUpFamily(app);
  const kid = await addMemberWithDevice(app, admin, robin);
  return { app, clock, admin, kid };
}

const give = async (admin, memberId, extra = {}) => (await admin.post('/api/v1/tasks', {
  memberId, date: '2026-11-23', title: 'Feed the dog', showAt: '07:30', expiresAt: '09:00',
  reward: { amount: 5 }, ...extra,
})).json().task.id;

const rewardsOf = async (c, id) => (await c.get(`/api/v1/rewards/members/${id}`)).json();

test('a task earns once whenever it is done before Gone at, and undo takes it back', async () => {
  const { clock, admin, kid } = await family();
  const points = await give(admin, kid.id);
  const minutes = await give(admin, kid.id, { title: 'Read', reward: { amount: 15 } });
  const money = await give(admin, kid.id, { title: 'Dishes', reward: { amount: 150 } });

  await kid.device.post(`/api/v1/tasks/${points}/complete`);
  await kid.device.post(`/api/v1/tasks/${minutes}/complete`);
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 20);

  await kid.device.post(`/api/v1/tasks/${minutes}/undo`);
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 5);
  await kid.device.post(`/api/v1/tasks/${minutes}/complete`);

  clock.set('2026-11-23T13:59:00Z'); // 08:59, a minute before Gone at
  await kid.device.post(`/api/v1/tasks/${money}/complete`);
  const after = await rewardsOf(kid.device, kid.id);
  assert.equal(after.points, 5 + 15 + 150); // all three; the all-done bonus waits for midnight
  assert.deepEqual(after.ledger.filter((e) => e.reason === 'task').map((e) => e.amount), [150, 15, -15, 15, 5]);

  // Once it's gone the kid can't tick it, so it can't pay. Only a parent can mark it done.
  const gone = await give(admin, kid.id, { title: 'Shoes on' });
  clock.set('2026-11-23T14:00:00Z'); // 09:00
  assert.equal((await kid.device.post(`/api/v1/tasks/${gone}/complete`)).statusCode, 403);
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 5 + 15 + 150);
});

test('a task that needs approval pays when approved, not before', async () => {
  const { admin, kid } = await family();
  const id = await give(admin, kid.id, { needsApproval: true });
  await kid.device.post(`/api/v1/tasks/${id}/complete`);
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 0);

  await admin.post(`/api/v1/tasks/${id}/review`, { decision: 'reject' });
  await kid.device.post(`/api/v1/tasks/${id}/complete`);
  await admin.post(`/api/v1/tasks/${id}/review`, { decision: 'approve' });
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 5);

  await admin.post(`/api/v1/tasks/${id}/undo`);
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 0);
});

const bonusRows = (app, memberId) => app.db.prepare("SELECT bonus_date AS date, amount FROM ledger WHERE member_id = ? AND reason = 'bonus' ORDER BY id").all(memberId).map((r) => ({ ...r }));
const bonusAudit = async (admin) => (await admin.get('/api/v1/audit')).json().entries
  .filter((e) => e.action.startsWith('bonus.')).map((e) => [e.action, e.actor.type, e.target.name, e.detail]).reverse();
// One scheduler pass, as the 30 s timer runs it.
const pass = (app, clock) => tick(app, clock.now() - 30_000);

test('the all-done bonus is never paid on the day, only at midnight in the family’s zone, and once', async () => {
  const { app, clock, admin, kid } = await family();
  const a = await give(admin, kid.id);
  const b = await give(admin, kid.id, { title: 'Brush teeth' });
  await kid.device.post(`/api/v1/tasks/${a}/complete`);
  await kid.device.post(`/api/v1/tasks/${b}/complete`);
  const mine = await rewardsOf(kid.device, kid.id);
  assert.equal(mine.points, 10);
  assert.deepEqual(mine.today, { required: 2, earned: 2, bonusPoints: 10, paid: 0 });

  // Routines can still add tasks today, and a job never counts.
  const c = await give(admin, kid.id, { title: 'Shoes on' });
  assert.deepEqual((await rewardsOf(kid.device, kid.id)).today, { required: 3, earned: 2, bonusPoints: 10, paid: 0 });
  await kid.device.post(`/api/v1/tasks/${c}/complete`);
  pass(app, clock);
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 15);

  // 23:59 in Toronto is already Tuesday in UTC: still not paid.
  clock.set('2026-11-24T04:59:00Z');
  pass(app, clock);
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 15);

  clock.set('2026-11-24T05:00:30Z'); // Tuesday 00:00:30
  pass(app, clock);
  pass(app, clock);
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 25);
  assert.deepEqual(bonusRows(app, kid.id), [{ date: '2026-11-23', amount: 10 }]);
  assert.deepEqual(await bonusAudit(admin), [['bonus.earned', 'system', 'Robin', { date: '2026-11-23', amount: 10 }]]);
  assert.deepEqual((await rewardsOf(kid.device, kid.id)).today, { required: 0, earned: 0, bonusPoints: 10, paid: 0 });
});

/** Marks a task done straight in the database and pays its stars, as an older server would have left it. */
function doneBefore(app, id, date) {
  app.db.prepare('UPDATE tasks SET done_at = ? WHERE id = ?').run(`${date}T13:00:00.000Z`, id);
  app.db.prepare("INSERT INTO ledger (household_id, member_id, kind, amount, reason, task_id, created_at) SELECT household_id, member_id, 'points', 5, 'task', id, ? FROM tasks WHERE id = ?")
    .run(app.nowIso(), id);
}

test('a missed midnight is caught up on the next pass, at most a week back', async () => {
  const { app, clock, admin, kid } = await family();
  clock.set('2026-11-14T17:00:00Z');
  pass(app, clock);
  for (const date of ['2026-11-15', '2026-11-20', '2026-11-23']) doneBefore(app, await give(admin, kid.id, { date }), date);
  // The server was down from the 14th until Thursday the 26th; its first pass starts at now.
  clock.set('2026-11-26T14:00:00Z');
  tick(app, clock.now());
  assert.deepEqual(bonusRows(app, kid.id), [{ date: '2026-11-20', amount: 10 }, { date: '2026-11-23', amount: 10 }]);
  pass(app, clock);
  assert.equal(bonusRows(app, kid.id).length, 2);
});

test('the first pass after the update settles only yesterday, so days from before keep what they had', async () => {
  const { app, clock, admin, kid } = await family();
  // All done three days ago while the bonus was off, and yesterday.
  doneBefore(app, await give(admin, kid.id, { date: '2026-11-20' }), '2026-11-20');
  doneBefore(app, await give(admin, kid.id, { date: '2026-11-22' }), '2026-11-22');
  assert.equal(app.db.prepare('SELECT bonus_settled_through AS d FROM households').get().d, null);
  pass(app, clock);
  assert.deepEqual(bonusRows(app, kid.id), [{ date: '2026-11-22', amount: 10 }]);
  assert.equal(app.db.prepare('SELECT bonus_settled_through AS d FROM households').get().d, '2026-11-22');
});

test('a bonus already paid today under the old rule shows as in', async () => {
  const { app, admin, kid } = await family();
  await give(admin, kid.id);
  app.db.prepare("INSERT INTO ledger (household_id, member_id, kind, amount, reason, bonus_date, created_at) SELECT household_id, id, 'points', 10, 'bonus', '2026-11-23', ? FROM members WHERE id = ?")
    .run(app.nowIso(), kid.id);
  assert.deepEqual((await rewardsOf(kid.device, kid.id)).today, { required: 1, earned: 0, bonusPoints: 10, paid: 10 });
});

test('deleting a routine re-settles the past days whose missed tasks it takes away', async () => {
  const { app, clock, admin, kid } = await family();
  await kid.device.post(`/api/v1/tasks/${await give(admin, kid.id)}/complete`);
  const { routine } = (await admin.post('/api/v1/routines', {
    title: 'Practise piano', memberIds: [kid.id], dayTypes: ['school'], showAt: '07:00', expiresAt: '08:00', reward: { amount: 5 },
  })).json();
  assert.equal((await admin.get('/api/v1/tasks')).json().tasks.filter((t) => t.title === 'Practise piano').length, 1);
  clock.set('2026-11-24T14:00:00Z'); // Tuesday: Monday's piano was missed
  pass(app, clock);
  assert.deepEqual(bonusRows(app, kid.id), []);

  assert.equal((await kid.device.delete(`/api/v1/routines/${routine.id}`)).statusCode, 403);
  assert.equal((await admin.delete(`/api/v1/routines/${routine.id}`)).statusCode, 204);
  assert.deepEqual(bonusRows(app, kid.id), [{ date: '2026-11-23', amount: 10 }]);
});

test('a change to a past day settles its bonus at once: paid, taken back, and paid again', async () => {
  const { app, clock, admin, kid } = await family();
  const a = await give(admin, kid.id);
  const b = await give(admin, kid.id, { title: 'Brush teeth' });
  await kid.device.post(`/api/v1/tasks/${a}/complete`);
  clock.set('2026-11-24T14:00:00Z'); // Tuesday 09:00: Brush teeth was missed
  pass(app, clock);
  assert.equal((await rewardsOf(admin, kid.id)).points, 5);

  // A parent marks yesterday's missed task done: the bonus comes with it, no midnight needed.
  await admin.post(`/api/v1/tasks/${b}/complete`);
  assert.equal((await rewardsOf(admin, kid.id)).points, 5 + 5 + 10);
  await admin.post(`/api/v1/tasks/${b}/undo`);
  assert.equal((await rewardsOf(admin, kid.id)).points, 5);
  await admin.post(`/api/v1/tasks/${b}/complete`);
  // A task added to yesterday takes it back too.
  await give(admin, kid.id, { title: 'Coat on' });
  assert.equal((await rewardsOf(admin, kid.id)).points, 10);
  pass(app, clock);
  assert.equal((await rewardsOf(admin, kid.id)).points, 10);
  assert.deepEqual((await bonusAudit(admin)).map(([action, , , detail]) => [action, detail.amount]), [
    ['bonus.earned', 10], ['bonus.taken_back', 10], ['bonus.earned', 10], ['bonus.taken_back', 10],
  ]);

  // Approving a task of a past day settles it too.
  const c = await give(admin, kid.id, { date: '2026-11-24', title: 'Tidy up', expiresAt: '23:00', needsApproval: true });
  await kid.device.post(`/api/v1/tasks/${c}/complete`);
  clock.set('2026-11-25T14:00:00Z'); // Wednesday
  pass(app, clock);
  assert.equal(bonusRows(app, kid.id).filter((r) => r.date === '2026-11-24').length, 0);
  await admin.post(`/api/v1/tasks/${c}/review`, { decision: 'approve' });
  assert.deepEqual(bonusRows(app, kid.id).filter((r) => r.date === '2026-11-24'), [{ date: '2026-11-24', amount: 10 }]);
});

test('a paid bonus keeps its value when the setting changes; days not yet paid get the new one', async () => {
  const { app, clock, admin, kid } = await family();
  await kid.device.post(`/api/v1/tasks/${await give(admin, kid.id)}/complete`);
  clock.set('2026-11-24T12:45:00Z'); // Tuesday
  pass(app, clock);
  await kid.device.post(`/api/v1/tasks/${await give(admin, kid.id, { date: '2026-11-24' })}/complete`);

  assert.equal((await kid.device.patch('/api/v1/rewards/settings', { bonusPoints: 99 })).statusCode, 403);
  assert.equal((await admin.patch('/api/v1/rewards/settings', { bonusPoints: 3 })).statusCode, 200);
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 5 + 10 + 5);
  assert.equal((await rewardsOf(kid.device, kid.id)).today.bonusPoints, 3);

  clock.set('2026-11-25T12:45:00Z'); // Wednesday
  pass(app, clock);
  assert.deepEqual(bonusRows(app, kid.id), [{ date: '2026-11-23', amount: 10 }, { date: '2026-11-24', amount: 3 }]);
});

test('the streak counts paid days, never today, skips days off, and breaks on a miss', async () => {
  const { app, clock, admin, kid } = await family('2026-11-20T12:45:00Z'); // Friday
  const dayDone = async (date) => {
    clock.set(`${date}T12:45:00Z`);
    pass(app, clock);
    const id = await give(admin, kid.id, { date });
    await kid.device.post(`/api/v1/tasks/${id}/complete`);
  };
  await dayDone('2026-11-20');
  // Saturday and Sunday have no tasks: they don't break the run.
  await dayDone('2026-11-23');
  // Tuesday is all done, but today can't count before midnight.
  await dayDone('2026-11-24');
  assert.equal((await rewardsOf(kid.device, kid.id)).streak, 2);

  clock.set('2026-11-25T12:00:00Z'); // Wednesday
  pass(app, clock);
  assert.equal((await rewardsOf(kid.device, kid.id)).streak, 3);
  await give(admin, kid.id, { date: '2026-11-25' });

  clock.set('2026-11-26T12:00:00Z'); // Thursday: Wednesday was missed
  pass(app, clock);
  assert.equal((await rewardsOf(kid.device, kid.id)).streak, 0);
});

test('only the kid and parents see the kid’s today line', async () => {
  const { app, admin, kid } = await family();
  const sibling = await addMemberWithDevice(app, admin, jo);
  await give(admin, kid.id);
  assert.deepEqual((await rewardsOf(admin, kid.id)).today, { required: 1, earned: 0, bonusPoints: 10, paid: 0 });
  assert.equal((await sibling.device.get(`/api/v1/rewards/members/${kid.id}`)).statusCode, 404);
  assert.equal((await admin.get('/api/v1/rewards/members/not-a-member')).statusCode, 404);
});

test('spending points: a request holds them, a parent approves or says not now', async () => {
  const { app, admin, kid } = await family();
  const id = await give(admin, kid.id, { reward: { amount: 50 } });
  await kid.device.post(`/api/v1/tasks/${id}/complete`);

  assert.equal((await kid.device.post('/api/v1/rewards/catalog', { title: 'Cake', cost: 1 })).statusCode, 403);
  const movie = (await admin.post('/api/v1/rewards/catalog', { title: 'Pick the movie', icon: '🎬', cost: 30 })).json().item;
  const pricey = (await admin.post('/api/v1/rewards/catalog', { title: 'Climbing gym', cost: 400 })).json().item;

  const tooMuch = await kid.device.post('/api/v1/rewards/requests', { catalogId: pricey.id });
  assert.equal(tooMuch.statusCode, 409);
  assert.match(tooMuch.json().error, /350 more stars/);

  const first = (await kid.device.post('/api/v1/rewards/requests', { catalogId: movie.id })).json().request;
  // Parents see which reward is asked for, so the shop can mark it.
  assert.equal((await admin.get('/api/v1/rewards/overview')).json().requests[0].catalogId, movie.id);
  // 50 points, 30 already held: a second movie doesn't fit.
  assert.equal((await kid.device.post('/api/v1/rewards/requests', { catalogId: movie.id })).statusCode, 409);
  assert.equal((await rewardsOf(kid.device, kid.id)).availablePoints, 20);

  assert.equal((await kid.device.post(`/api/v1/rewards/requests/${first.id}/decision`, { decision: 'approve' })).statusCode, 403);
  await admin.post(`/api/v1/rewards/requests/${first.id}/decision`, { decision: 'approve' });
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 20);

  // Renaming the catalog item doesn't rewrite the approved request.
  await admin.patch(`/api/v1/rewards/catalog/${movie.id}`, { title: 'Movie night', cost: 10 });
  const second = (await kid.device.post('/api/v1/rewards/requests', { catalogId: movie.id })).json().request;
  await admin.post(`/api/v1/rewards/requests/${second.id}/decision`, { decision: 'reject' });
  const mine = await rewardsOf(kid.device, kid.id);
  assert.equal(mine.points, 20);
  assert.deepEqual(mine.requests.map((r) => [r.title, r.status]), [['Movie night', 'rejected'], ['Pick the movie', 'approved']]);

  // A request made before an undo can't be approved once the points are gone.
  const third = (await kid.device.post('/api/v1/rewards/requests', { catalogId: movie.id })).json().request;
  await admin.post(`/api/v1/tasks/${id}/undo`);
  assert.equal((await admin.post(`/api/v1/rewards/requests/${third.id}/decision`, { decision: 'approve' })).statusCode, 409);
  assert.equal((await kid.device.delete(`/api/v1/rewards/requests/${third.id}`)).statusCode, 204);
  assert.ok(app);
});

test('corrections: parents only, never below zero, stars only', async () => {
  const { app, admin, kid } = await family();
  const sibling = await addMemberWithDevice(app, admin, jo);
  const id = await give(admin, kid.id, { reward: { amount: 40 } });
  await kid.device.post(`/api/v1/tasks/${id}/complete`);

  const adjust = (body) => admin.post('/api/v1/rewards/ledger', { memberId: kid.id, ...body });
  const over = await adjust({ amount: -45 });
  assert.equal(over.statusCode, 409);
  assert.equal(over.json().error, 'Robin only has 40 stars.');
  assert.equal((await adjust({ amount: -20 })).json().points, 20);
  assert.equal((await adjust({ amount: 25, note: 'Birthday' })).json().points, 45);
  assert.equal((await adjust({ amount: 0 })).statusCode, 400);
  // The old kinds are gone from the API.
  assert.equal((await adjust({ kind: 'minutes', type: 'payout', amount: 5 })).statusCode, 400);
  assert.equal((await admin.post('/api/v1/tasks', {
    memberId: kid.id, date: '2026-11-23', title: 'Read', showAt: '07:30', expiresAt: '09:00', reward: { kind: 'cents', amount: 5 },
  })).statusCode, 400);

  assert.equal((await kid.device.post('/api/v1/rewards/ledger', { memberId: kid.id, amount: 500 })).statusCode, 403);
  // A kid sees only their own rewards.
  assert.equal((await sibling.device.get(`/api/v1/rewards/members/${kid.id}`)).statusCode, 404);
  assert.equal((await sibling.device.get('/api/v1/rewards/overview')).statusCode, 403);
});

test('the week sums up tasks, rewards and spending per kid', async () => {
  const { clock, admin, kid } = await family();
  const a = await give(admin, kid.id, { reward: { amount: 20 } });
  const b = await give(admin, kid.id, { title: 'Brush teeth' });
  await give(admin, kid.id, { title: 'Tidy room' });
  await kid.device.post(`/api/v1/tasks/${a}/complete`);
  clock.set('2026-11-23T13:30:00Z');
  await kid.device.post(`/api/v1/tasks/${b}/complete`);
  clock.set('2026-11-23T14:30:00Z');
  const screen = (await admin.get('/api/v1/rewards/catalog')).json().items.find((i) => i.title === 'Screen time, 15 min');
  const ask = (await kid.device.post('/api/v1/rewards/requests', { catalogId: screen.id })).json().request;
  await admin.post(`/api/v1/rewards/requests/${ask.id}/decision`, { decision: 'approve' });

  clock.set('2026-11-26T15:00:00Z'); // Thursday, same week
  const week = (await admin.get('/api/v1/rewards/week')).json();
  assert.equal(week.start, '2026-11-23');
  assert.equal(week.end, '2026-11-29');
  const s = week.members.find((m) => m.memberId === kid.id);
  assert.deepEqual({ tasks: s.tasks, done: s.done, waiting: s.waiting, missed: s.missed, allDoneDays: s.allDoneDays },
    { tasks: 3, done: 2, waiting: 0, missed: 1, allDoneDays: 0 });
  assert.equal(s.late, undefined);
  assert.equal(s.earned, 25);
  assert.equal(s.spent, 15);

  // The overview's weekly change counts every star in and out since Monday, corrections too.
  await admin.post('/api/v1/rewards/ledger', { memberId: kid.id, amount: -3, note: 'Oops' });
  const row = (await admin.get('/api/v1/rewards/overview')).json().members.find((m) => m.memberId === kid.id);
  assert.equal(row.weekChange, 25 - 15 - 3);
  clock.set('2026-11-30T15:00:00Z'); // the next Monday starts at zero
  assert.equal((await admin.get('/api/v1/rewards/overview')).json().members.find((m) => m.memberId === kid.id).weekChange, 0);

  assert.equal((await admin.get('/api/v1/rewards/week?start=2026-11-30')).json().members[0].tasks, 0);
  assert.equal((await kid.device.get('/api/v1/rewards/week')).statusCode, 403);
});

test('a new family starts with screen time and money rewards it can change or remove', async () => {
  const { admin } = await family();
  const { items } = (await admin.get('/api/v1/rewards/catalog')).json();
  assert.deepEqual(items.map((i) => [i.title, i.icon, i.cost]), [['Screen time, 15 min', '📱', 15], ['$1 to spend', '💵', 100]]);
  const money = items.find((i) => i.cost === 100);
  assert.equal((await admin.patch(`/api/v1/rewards/catalog/${money.id}`, { cost: 120 })).json().item.cost, 120);
  assert.equal((await admin.delete(`/api/v1/rewards/catalog/${items[0].id}`)).statusCode, 204);
  assert.deepEqual((await admin.get('/api/v1/rewards/catalog')).json().items.map((i) => i.cost), [120]);
});

test('a parent who isn’t the admin sets a reward and its star cost, and a kid can’t', async () => {
  const { app, admin, kid } = await family();
  const sam = await addMemberWithDevice(app, admin, { name: 'Sam', role: 'parent', color: '#f2a65a', pin: '8642' });

  const added = await sam.device.post('/api/v1/rewards/catalog', { title: '$1 to spend', icon: '💵', cost: 40 });
  assert.equal(added.statusCode, 201);
  const item = added.json().item;
  assert.deepEqual([item.title, item.icon, item.cost], ['$1 to spend', '💵', 40]);
  assert.equal((await sam.device.patch(`/api/v1/rewards/catalog/${item.id}`, { title: '15 min of screen time', icon: '📱', cost: 10 })).json().item.cost, 10);

  assert.equal((await kid.device.post('/api/v1/rewards/catalog', { title: 'Cake', cost: 1 })).statusCode, 403);
  assert.equal((await kid.device.patch(`/api/v1/rewards/catalog/${item.id}`, { cost: 1 })).statusCode, 403);
  assert.equal((await kid.device.delete(`/api/v1/rewards/catalog/${item.id}`)).statusCode, 403);
  assert.equal((await kid.device.get('/api/v1/rewards/catalog')).json().items.find((i) => i.id === item.id).cost, 10);

  for (const cost of [0, -5, 1.5, 'forty', null, 100001]) {
    assert.equal((await sam.device.post('/api/v1/rewards/catalog', { title: 'Bad', cost })).statusCode, 400, `cost ${cost}`);
    assert.equal((await sam.device.patch(`/api/v1/rewards/catalog/${item.id}`, { cost })).statusCode, 400, `cost ${cost}`);
  }
  assert.equal((await sam.device.post('/api/v1/rewards/catalog', { title: '', cost: 5 })).statusCode, 400);
  assert.equal((await sam.device.post('/api/v1/rewards/catalog', { title: 'Cash', cost: 5, minutes: 15 })).statusCode, 400);
});
