import assert from 'node:assert/strict';
import { test } from 'node:test';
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
  assert.equal(after.points, 5 + 15 + 150 + 10); // all three, and the all-done bonus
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
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 5 + 10); // reward plus the all-done bonus

  await admin.post(`/api/v1/tasks/${id}/undo`);
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 0);
});

test('the all-done bonus follows the whole day, and its setting', async () => {
  const { clock, admin, kid } = await family();
  const a = await give(admin, kid.id);
  const b = await give(admin, kid.id, { title: 'Brush teeth' });
  await kid.device.post(`/api/v1/tasks/${a}/complete`);
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 5);
  await kid.device.post(`/api/v1/tasks/${b}/complete`);
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 20);

  // A task added later takes the bonus back until it's done too.
  const c = await give(admin, kid.id, { title: 'Shoes on' });
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 10);
  await kid.device.post(`/api/v1/tasks/${c}/complete`);
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 25);

  // An earned bonus keeps its value when the setting changes.
  assert.equal((await admin.patch('/api/v1/rewards/settings', { bonusPoints: 3 })).statusCode, 200);
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 25);

  // A new task takes the bonus back; done late in its window, it brings it back at today's setting.
  const d = await give(admin, kid.id, { title: 'Coat on' });
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 15);
  clock.set('2026-11-23T13:30:00Z'); // 08:30
  await kid.device.post(`/api/v1/tasks/${d}/complete`);
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 15 + 5 + 3);

  // A missed task means no bonus that day.
  await give(admin, kid.id, { title: 'Hat on' });
  clock.set('2026-11-23T14:00:00Z'); // 09:00, gone
  assert.equal((await rewardsOf(kid.device, kid.id)).points, 15 + 5);
  assert.equal((await kid.device.patch('/api/v1/rewards/settings', { bonusPoints: 99 })).statusCode, 403);
});

test('the streak counts all-done days, skips days off, and breaks on a miss', async () => {
  const { clock, admin, kid } = await family('2026-11-20T12:45:00Z'); // Friday
  const dayDone = async (date) => {
    clock.set(`${date}T12:45:00Z`);
    const id = await give(admin, kid.id, { date });
    await kid.device.post(`/api/v1/tasks/${id}/complete`);
  };
  await dayDone('2026-11-20');
  // Saturday and Sunday have no tasks: they don't break the run.
  await dayDone('2026-11-23');
  clock.set('2026-11-24T12:00:00Z'); // Tuesday, not done yet
  await give(admin, kid.id, { date: '2026-11-24' });
  assert.equal((await rewardsOf(kid.device, kid.id)).streak, 2);

  clock.set('2026-11-25T12:00:00Z'); // Wednesday: Tuesday was missed
  assert.equal((await rewardsOf(kid.device, kid.id)).streak, 0);
});

test('spending points: a request holds them, a parent approves or says not now', async () => {
  const { app, admin, kid } = await family();
  const id = await give(admin, kid.id, { reward: { amount: 40 } });
  await kid.device.post(`/api/v1/tasks/${id}/complete`); // 40 + 10 bonus = 50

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
  const id = await give(admin, kid.id, { reward: { amount: 30 } });
  await kid.device.post(`/api/v1/tasks/${id}/complete`);

  const adjust = (body) => admin.post('/api/v1/rewards/ledger', { memberId: kid.id, ...body });
  const over = await adjust({ amount: -45 }); // 30 for the task and 10 for the all-done bonus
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
