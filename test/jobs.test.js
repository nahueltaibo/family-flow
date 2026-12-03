import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tick } from '../src/scheduler.js';
import { addMemberWithDevice, client, fakeClock, joinDevice, setUpFamily, testApp } from './helpers.js';

const milo = { name: 'Milo', role: 'kid', color: '#7fd1ae', pin: '2468' };
const ivy = { name: 'Ivy', role: 'kid', color: '#d7a6f5', pin: '1357' };
const dana = { name: 'Dana', role: 'parent', color: '#6ca8ff', pin: '9753' };
// Monday 2026-11-23, Toronto is UTC-5: 20:00Z is 15:00.
const MONDAY = '2026-11-23';

async function family(clock = fakeClock('2026-11-23T20:00:00Z')) {
  const made = testApp({ now: clock.now });
  const { admin } = await setUpFamily(made.app);
  const a = await addMemberWithDevice(made.app, admin, milo);
  const b = await addMemberWithDevice(made.app, admin, ivy);
  const parent = await addMemberWithDevice(made.app, admin, dana);
  return { ...made, clock, admin, milo: a, ivy: b, dana: parent };
}

const job = (extra = {}) => ({
  title: 'Wash the car', icon: '🚗', kind: 'optional', claim: 'one', anyKid: true, dayTypes: ['school', 'weekend'],
  showAt: '14:00', expiresAt: '20:00', reward: { amount: 40 }, ...extra,
});
const chore = (memberIds, extra = {}) => ({
  title: 'Homework', memberIds, dayTypes: ['school'], showAt: '15:00', expiresAt: '19:00', reward: { amount: 5 }, ...extra,
});
const addJob = async (admin, extra) => {
  const res = await admin.post('/api/v1/routines', job(extra));
  assert.equal(res.statusCode, 201, res.body);
  return res.json().routine;
};
const board = async (c, memberId) => (await c.get(`/api/v1/jobs?memberId=${memberId}`)).json();
const statusOf = async (c, memberId, routineId) => (await board(c, memberId)).jobs.find((j) => j.id === routineId)?.status;
const stars = async (c, memberId) => (await c.get(`/api/v1/rewards/members/${memberId}`)).json().points;

test('an optional task makes no tasks, and never blocks the all-done bonus', async () => {
  const { app, clock, admin, milo: m } = await family();
  await addJob(admin);
  const { routine } = (await admin.post('/api/v1/routines', chore([m.id]))).json();
  const { tasks } = (await admin.get('/api/v1/tasks')).json();
  assert.deepEqual(tasks.map((t) => [t.routineId, t.kind]), [[routine.id, 'required']]);

  // Homework done on time pays it, and at midnight the bonus, though the car is still on the board.
  assert.equal((await m.device.post(`/api/v1/tasks/${tasks[0].id}/complete`)).statusCode, 200);
  assert.equal(await stars(admin, m.id), 5);
  clock.set('2026-11-24T05:01:00Z'); // Tuesday 00:01
  tick(app, clock.now() - 60_000);
  assert.equal(await stars(admin, m.id), 5 + 10);
});

test('the board opens once required tasks are done, unless the job says otherwise', async () => {
  const { admin, milo: m } = await family();
  const car = await addJob(admin);
  const bed = await addJob(admin, { title: 'Make your bed', claim: 'each', reward: { amount: 5 }, requiredFirst: false });
  await admin.post('/api/v1/routines', chore([m.id]));

  const before = await board(m.device, m.id);
  assert.equal(before.requiredLeft, 1);
  assert.equal(before.jobs.find((j) => j.id === car.id).status, 'locked');
  assert.equal(before.jobs.find((j) => j.id === bed.id).status, 'open');
  const refused = await m.device.post(`/api/v1/jobs/${car.id}/take`);
  assert.equal(refused.statusCode, 409);
  assert.match(refused.json().error, /Finish your tasks first/);

  const homework = (await admin.get('/api/v1/tasks')).json().tasks.find((t) => t.kind === 'required');
  await m.device.post(`/api/v1/tasks/${homework.id}/complete`);
  assert.equal(await statusOf(m.device, m.id, car.id), 'open');
  assert.equal((await m.device.post(`/api/v1/jobs/${car.id}/take`)).statusCode, 201);
});

test('one kid takes a "one" job, holds one at a time, and "each" jobs are taken outside the slot', async () => {
  const { admin, milo: m, ivy: i } = await family();
  const car = await addJob(admin);
  const leaves = await addJob(admin, { title: 'Rake the leaves', reward: { amount: 50 } });
  const bed = await addJob(admin, { title: 'Make your bed', claim: 'each', reward: { amount: 5 } });

  const taken = await m.device.post(`/api/v1/jobs/${car.id}/take`);
  assert.equal(taken.statusCode, 201);
  const held = taken.json().task;
  assert.equal(held.kind, 'optional');
  assert.equal(held.expiresAt, '2026-11-24T01:00:00.000Z'); // its Gone at, 20:00
  assert.equal(held.dueAt, undefined);

  // Ivy sees it taken; Milo can't hold a second one.
  assert.equal(await statusOf(i.device, i.id, car.id), 'taken');
  assert.equal((await i.device.post(`/api/v1/jobs/${car.id}/take`)).statusCode, 409);
  assert.equal(await statusOf(m.device, m.id, leaves.id), 'busy');
  const second = await m.device.post(`/api/v1/jobs/${leaves.id}/take`);
  assert.equal(second.statusCode, 409);
  assert.match(second.json().error, /already have a job/);
  assert.equal((await m.device.post(`/api/v1/jobs/${car.id}/take`)).statusCode, 409);

  // "Each" jobs don't use the slot. Taking one puts it on the kid's list, still to do, once per kid.
  const made = await m.device.post(`/api/v1/jobs/${bed.id}/take`);
  assert.equal(made.statusCode, 201);
  const bedTask = made.json().task;
  assert.equal(bedTask.state, 'open');
  assert.equal(await statusOf(m.device, m.id, bed.id), 'mine');
  assert.equal(await stars(admin, m.id), 0);
  assert.equal((await m.device.post(`/api/v1/jobs/${bed.id}/take`)).statusCode, 409);
  assert.equal(await statusOf(i.device, i.id, bed.id), 'open');
  assert.equal((await i.device.post(`/api/v1/jobs/${bed.id}/take`)).statusCode, 201);
  const mine = (await m.device.get('/api/v1/tasks')).json().tasks.filter((t) => t.memberId === m.id).map((t) => t.id);
  assert.deepEqual(mine.sort(), [held.id, bedTask.id].sort());

  // Ticking each job from the list pays it, and the "one" job frees the slot.
  assert.equal((await m.device.post(`/api/v1/tasks/${bedTask.id}/complete`)).statusCode, 200);
  assert.equal(await statusOf(m.device, m.id, bed.id), 'done');
  assert.equal((await m.device.post(`/api/v1/tasks/${held.id}/complete`)).statusCode, 200);
  assert.equal(await stars(admin, m.id), 40 + 5);
  assert.equal(await statusOf(m.device, m.id, leaves.id), 'open');
  assert.equal(await statusOf(m.device, m.id, car.id), 'done');
});

test('a hold lasts until Gone at, then the job is gone for today and pays nothing', async () => {
  const { admin, clock, milo: m, ivy: i } = await family();
  const car = await addJob(admin);
  await m.device.post(`/api/v1/jobs/${car.id}/take`);

  // Long past what used to be the due time, Milo still holds it.
  clock.set('2026-11-24T00:59:00Z'); // 19:59
  assert.equal(await statusOf(i.device, i.id, car.id), 'taken');
  assert.equal((await i.device.post(`/api/v1/jobs/${car.id}/take`)).statusCode, 409);
  assert.ok((await board(m.device, m.id)).holding);

  // At Gone at the hold ends and the job leaves the board, with no stars either way.
  clock.set('2026-11-24T01:00:00Z');
  assert.equal(await statusOf(m.device, m.id, car.id), undefined);
  assert.equal(await statusOf(i.device, i.id, car.id), undefined);
  assert.equal((await board(m.device, m.id)).holding, null);
  assert.equal(await stars(admin, m.id), 0);
  assert.equal(await stars(admin, i.id), 0);
});

test('a held job goes back on the board when its taker or a parent gives it back', async () => {
  const { admin, milo: m, ivy: i } = await family();
  const car = await addJob(admin);
  const { task } = (await m.device.post(`/api/v1/jobs/${car.id}/take`)).json();
  assert.equal((await i.device.post(`/api/v1/tasks/${task.id}/give-back`)).statusCode, 403);
  assert.equal((await m.device.post(`/api/v1/tasks/${task.id}/give-back`)).statusCode, 204);
  assert.equal(await statusOf(i.device, i.id, car.id), 'open');

  const again = (await i.device.post(`/api/v1/jobs/${car.id}/take`)).json().task;
  assert.equal((await admin.post(`/api/v1/tasks/${again.id}/give-back`)).statusCode, 204);

  // An "each" job can be given back too, and taken again.
  const bed = await addJob(admin, { title: 'Make your bed', claim: 'each', reward: { amount: 5 } });
  const mineBed = (await m.device.post(`/api/v1/jobs/${bed.id}/take`)).json().task;
  assert.equal((await m.device.post(`/api/v1/tasks/${mineBed.id}/give-back`)).statusCode, 204);
  assert.equal(await statusOf(m.device, m.id, bed.id), 'open');

  // A required task can't be given back.
  await admin.post('/api/v1/routines', chore([m.id]));
  const homework = (await admin.get('/api/v1/tasks')).json().tasks.find((t) => t.kind === 'required');
  assert.equal((await m.device.post(`/api/v1/tasks/${homework.id}/give-back`)).statusCode, 409);
});

test('a job that needs an OK waits for a parent before it pays', async () => {
  const { admin, milo: m } = await family();
  const car = await addJob(admin, { needsApproval: true });
  const { task } = (await m.device.post(`/api/v1/jobs/${car.id}/take`)).json();
  await m.device.post(`/api/v1/tasks/${task.id}/complete`);
  assert.equal(await statusOf(m.device, m.id, car.id), 'waiting');
  assert.equal(await stars(admin, m.id), 0);
  assert.equal((await admin.post(`/api/v1/tasks/${task.id}/review`, { decision: 'approve' })).statusCode, 200);
  assert.equal(await stars(admin, m.id), 40);
});

test('a job is only for the kids picked, on its days or its one date', async () => {
  const { admin, milo: m, ivy: i, dana: d } = await family();
  const mine = await addJob(admin, { anyKid: false, memberIds: [m.id] });
  assert.equal(await statusOf(m.device, m.id, mine.id), 'open');
  assert.equal(await statusOf(i.device, i.id, mine.id), undefined);
  assert.equal((await i.device.post(`/api/v1/jobs/${mine.id}/take`)).statusCode, 404);
  // "Any kid" means kids, not parents.
  const any = await addJob(admin, { title: 'Sweep the porch' });
  assert.equal((await d.device.post(`/api/v1/jobs/${any.id}/take`)).statusCode, 404);

  const tomorrow = await addJob(admin, { title: 'Clean the shoes', date: '2026-11-24' });
  assert.equal(await statusOf(m.device, m.id, tomorrow.id), undefined);
  // A required task can also run once.
  await admin.post('/api/v1/routines', chore([m.id], { title: 'Dentist forms', date: MONDAY, dayTypes: [] }));
  await admin.post('/api/v1/routines', chore([m.id], { title: 'Pack for the trip', date: '2026-11-24', dayTypes: [] }));
  assert.deepEqual((await admin.get('/api/v1/tasks')).json().tasks.map((t) => t.title), ['Dentist forms']);
});

test('on a shared screen a kid takes a job in their own short session', async () => {
  const { app, admin, milo: m, ivy: i } = await family();
  const car = await addJob(admin);
  const { device: wall } = await joinDevice(app, admin, 'Kitchen', { display: true });

  // Signed out, the screen can't take one for anybody.
  assert.equal((await wall.post(`/api/v1/jobs/${car.id}/take`)).statusCode, 403);
  assert.equal((await wall.post('/api/v1/session', { memberId: m.id, pin: '0000' })).statusCode, 401);
  assert.equal((await wall.post('/api/v1/session', { memberId: m.id, pin: milo.pin })).statusCode, 200);
  const ok = await wall.post(`/api/v1/jobs/${car.id}/take`);
  assert.equal(ok.statusCode, 201);
  assert.equal(ok.json().task.memberId, m.id);
  // The session is Milo's own: he sees only his board, and only this family's jobs.
  assert.equal((await wall.get(`/api/v1/jobs?memberId=${i.id}`)).statusCode, 404);
  assert.equal((await wall.post('/api/v1/jobs/nope/take')).statusCode, 404);
  // Done: the screen is signed out again.
  assert.equal((await wall.delete('/api/v1/session')).statusCode, 204);
  assert.equal((await wall.post(`/api/v1/tasks/${ok.json().task.id}/give-back`)).statusCode, 403);
});

test('jobs refuse kids, bad input and other families', async () => {
  const { db, admin, milo: m, ivy: i } = await family();
  assert.equal((await m.device.post('/api/v1/routines', job())).statusCode, 403);
  assert.equal((await admin.post('/api/v1/routines', job({ claim: null }))).statusCode, 400);
  assert.equal((await admin.post('/api/v1/routines', job({ anyKid: false }))).statusCode, 400);
  assert.equal((await admin.post('/api/v1/routines', job({ dayTypes: [] }))).statusCode, 400);
  assert.equal((await admin.post('/api/v1/routines', job({ date: '2026-02-30' }))).statusCode, 400);
  assert.equal((await admin.post('/api/v1/routines', job({ claim: 'some' }))).statusCode, 400);
  // A kid reads only their own board.
  assert.equal((await m.device.get(`/api/v1/jobs?memberId=${i.id}`)).statusCode, 404);

  db.exec(`INSERT INTO households (id, name, timezone, created_at) VALUES ('h2', 'Others', 'UTC', '2026-01-01');
    INSERT INTO members (id, household_id, name, role, color, pin_hash, created_at) VALUES ('m2', 'h2', 'Other', 'kid', '#000000', 'x', '2026-01-01');
    INSERT INTO routines (id, household_id, title, kind, claim, any_kid, day_types, show_at, due_at, expires_at, reward_kind, reward_amount, created_at)
      VALUES ('r2', 'h2', 'Theirs', 'optional', 'one', 1, '["school"]', '00:00', '23:00', '23:30', 'points', 9, '2026-01-01');
    INSERT INTO tasks (id, household_id, member_id, routine_id, date, title, show_at, due_at, expires_at, reward_kind, reward_amount, kind, claim, created_at)
      VALUES ('t2', 'h2', 'm2', 'r2', '${MONDAY}', 'Theirs', '2026-11-23T00:00:00Z', '2026-11-23T23:00:00Z', '2026-11-23T23:30:00Z', 'points', 9, 'optional', 'one', '2026-01-01');`);
  assert.equal((await m.device.post('/api/v1/jobs/r2/take')).statusCode, 404);
  assert.equal((await admin.get('/api/v1/jobs?memberId=m2')).statusCode, 404);
  assert.equal((await admin.post('/api/v1/tasks/t2/give-back')).statusCode, 404);
  assert.ok(!(await board(m.device, m.id)).jobs.some((j) => j.id === 'r2'));
});

test('a parent takes stars by house rule, most used first, never below 0', async () => {
  const { app, admin, milo: m, dana: d } = await family();
  await admin.post('/api/v1/rewards/ledger', { memberId: m.id, amount: 25, note: 'Start' });

  // "Something else" saves a house rule unless told not to.
  const first = await d.device.post('/api/v1/rewards/penalties', { memberId: m.id, title: 'Not sharing the tablet', cost: 10, note: 'Twice' });
  assert.equal(first.statusCode, 201, first.body);
  assert.equal(first.json().taken, 10);
  assert.equal(first.json().points, 15);
  const once = await d.device.post('/api/v1/rewards/penalties', { memberId: m.id, title: 'Shouting', cost: 2, save: false });
  assert.equal(once.json().rule, null);
  const { rules } = (await d.device.get('/api/v1/rewards/rules')).json();
  assert.deepEqual(rules.map((r) => [r.title, r.cost, r.uses]), [['Not sharing the tablet', 10, 1]]);

  const rude = (await admin.post('/api/v1/rewards/rules', { title: 'Rude words', cost: 5 })).json().rule;
  await d.device.post('/api/v1/rewards/penalties', { memberId: m.id, ruleId: rude.id });
  await d.device.post('/api/v1/rewards/penalties', { memberId: m.id, ruleId: rude.id });
  assert.deepEqual((await admin.get('/api/v1/rewards/rules')).json().rules.map((r) => r.title), ['Rude words', 'Not sharing the tablet']);

  // Milo has 3 left: a 10-star rule takes 3, then there's nothing to take.
  assert.equal(await stars(admin, m.id), 3);
  const capped = await d.device.post('/api/v1/rewards/penalties', { memberId: m.id, title: 'Not sharing the tablet', cost: 10, save: false });
  assert.equal(capped.json().taken, 3);
  assert.equal(capped.json().points, 0);
  const empty = await d.device.post('/api/v1/rewards/penalties', { memberId: m.id, ruleId: rude.id });
  assert.equal(empty.statusCode, 409);
  assert.match(empty.json().error, /no stars to take/);

  // Milo hears why, and it's in his history.
  const { notifications } = (await m.device.get('/api/v1/notifications')).json();
  assert.ok(notifications.some((n) => n.title === 'Dana took 10 stars: not sharing the tablet' && n.body === 'Twice'));
  const { ledger } = (await m.device.get(`/api/v1/rewards/members/${m.id}`)).json();
  assert.deepEqual(ledger.filter((e) => e.reason === 'penalty').map((e) => [e.amount, e.note]).at(-1), [-10, 'Not sharing the tablet: Twice']);
  assert.ok(app);
});

test('house rules refuse kids, bad input and other families', async () => {
  const { db, admin, milo: m } = await family();
  await admin.post('/api/v1/rewards/ledger', { memberId: m.id, amount: 30 });
  const rule = (await admin.post('/api/v1/rewards/rules', { title: 'Rude words', cost: 5 })).json().rule;
  assert.equal((await m.device.post('/api/v1/rewards/penalties', { memberId: m.id, ruleId: rule.id })).statusCode, 403);
  assert.equal((await m.device.get('/api/v1/rewards/rules')).statusCode, 403);
  assert.equal((await m.device.post('/api/v1/rewards/rules', { title: 'X', cost: 1 })).statusCode, 403);
  assert.equal((await admin.post('/api/v1/rewards/rules', { title: 'X', cost: 0 })).statusCode, 400);
  assert.equal((await admin.post('/api/v1/rewards/penalties', { memberId: m.id })).statusCode, 400);
  assert.equal((await admin.post('/api/v1/rewards/penalties', { memberId: m.id, title: 'X', cost: -5 })).statusCode, 400);

  const edited = await admin.patch(`/api/v1/rewards/rules/${rule.id}`, { cost: 8 });
  assert.equal(edited.json().rule.cost, 8);

  db.exec(`INSERT INTO households (id, name, timezone, created_at) VALUES ('h2', 'Others', 'UTC', '2026-01-01');
    INSERT INTO members (id, household_id, name, role, color, pin_hash, created_at) VALUES ('m2', 'h2', 'Other', 'kid', '#000000', 'x', '2026-01-01');
    INSERT INTO house_rules (id, household_id, title, cost, created_at) VALUES ('hr2', 'h2', 'Theirs', 3, '2026-01-01');`);
  assert.equal((await admin.post('/api/v1/rewards/penalties', { memberId: m.id, ruleId: 'hr2' })).statusCode, 404);
  assert.equal((await admin.post('/api/v1/rewards/penalties', { memberId: 'm2', ruleId: rule.id })).statusCode, 404);
  assert.equal((await admin.patch('/api/v1/rewards/rules/hr2', { cost: 1 })).statusCode, 404);
  assert.equal((await admin.delete('/api/v1/rewards/rules/hr2')).statusCode, 404);
  assert.ok(!(await admin.get('/api/v1/rewards/rules')).json().rules.some((r) => r.id === 'hr2'));
  assert.equal((await admin.delete(`/api/v1/rewards/rules/${rule.id}`)).statusCode, 204);
});
