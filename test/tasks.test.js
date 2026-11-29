import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEventBus } from '../src/events.js';
import { tick } from '../src/scheduler.js';
import { dateIn, zonedToUtc } from '../src/time.js';
import { addMemberWithDevice, fakeClock, setUpFamily, testApp } from './helpers.js';

const robin = { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468' };
const jo = { name: 'Jo', role: 'kid', color: '#d7a6f5', pin: '1357' };
// Monday 2026-11-23, Toronto is UTC-5.
const MONDAY = '2026-11-23';
const SATURDAY = '2026-11-28';

async function family(clock) {
  const { app } = testApp({ now: clock.now });
  const { admin, adminId } = await setUpFamily(app);
  const kid = await addMemberWithDevice(app, admin, robin);
  return { app, admin, adminId, kid };
}

const oneOff = (memberId, extra = {}) => ({
  memberId, date: MONDAY, title: 'Feed the dog', icon: '🐶',
  showAt: '07:30', expiresAt: '09:00', reward: { amount: 5 }, ...extra,
});

const tasksOf = async (c) => (await c.get('/api/v1/tasks')).json();

test('household times convert across daylight saving', () => {
  assert.equal(new Date(zonedToUtc('2026-11-23', '08:30', 'America/Toronto')).toISOString(), '2026-11-23T13:30:00.000Z');
  assert.equal(new Date(zonedToUtc('2026-07-01', '08:30', 'America/Toronto')).toISOString(), '2026-07-01T12:30:00.000Z');
  assert.equal(dateIn('America/Toronto', Date.parse('2026-11-23T03:00:00Z')), '2026-11-22');
});

test('a one-off task opens and is ticked on time', async () => {
  const clock = fakeClock();
  const { admin, kid } = await family(clock);
  const res = await admin.post('/api/v1/tasks', oneOff(kid.id));
  assert.equal(res.statusCode, 201);
  const { id } = res.json().task;

  assert.equal((await tasksOf(kid.device)).tasks[0].state, 'upcoming');
  assert.equal((await kid.device.post(`/api/v1/tasks/${id}/complete`)).statusCode, 409);

  clock.set('2026-11-23T12:45:00Z'); // 07:45
  assert.equal((await tasksOf(kid.device)).tasks[0].state, 'open');
  const done = (await kid.device.post(`/api/v1/tasks/${id}/complete`)).json().task;
  assert.equal(done.state, 'done');
  assert.equal(done.dueAt, undefined);
  assert.equal(done.late, undefined);
  assert.equal((await kid.device.post(`/api/v1/tasks/${id}/complete`)).statusCode, 409);

  // Kids can't make or delete tasks.
  assert.equal((await kid.device.post('/api/v1/tasks', oneOff(kid.id))).statusCode, 403);
  assert.equal((await kid.device.delete(`/api/v1/tasks/${id}`)).statusCode, 403);
});

test('a task stays open until Gone at, then it is missed', async () => {
  const clock = fakeClock();
  const { app, admin, kid } = await family(clock);
  const a = (await admin.post('/api/v1/tasks', oneOff(kid.id))).json().task.id;
  const b = (await admin.post('/api/v1/tasks', oneOff(kid.id, { title: 'Brush teeth' }))).json().task.id;

  clock.set('2026-11-23T13:59:00Z'); // 08:59, a minute before Gone at
  assert.equal((await tasksOf(kid.device)).tasks.find((t) => t.id === a).state, 'open');
  assert.equal((await kid.device.post(`/api/v1/tasks/${a}/complete`)).json().task.state, 'done');
  assert.equal(app.db.prepare('SELECT done_late FROM tasks WHERE id = ?').get(a).done_late, 0);

  clock.set('2026-11-23T14:00:00Z'); // 09:00, expired
  assert.equal((await kid.device.post(`/api/v1/tasks/${b}/complete`)).statusCode, 403);
  const states = (await tasksOf(kid.device)).tasks.map((t) => [t.title, t.state]).sort();
  assert.deepEqual(states, [['Brush teeth', 'missed'], ['Feed the dog', 'done']]);
});

test('the owner can undo for 10 s, a parent any time', async () => {
  const clock = fakeClock('2026-11-23T12:45:00Z');
  const { admin, kid } = await family(clock);
  const id = (await admin.post('/api/v1/tasks', oneOff(kid.id))).json().task.id;

  await kid.device.post(`/api/v1/tasks/${id}/complete`);
  clock.ms += 5_000;
  assert.equal((await kid.device.post(`/api/v1/tasks/${id}/undo`)).json().task.state, 'open');

  await kid.device.post(`/api/v1/tasks/${id}/complete`);
  clock.ms += 11_000;
  assert.equal((await kid.device.post(`/api/v1/tasks/${id}/undo`)).statusCode, 403);
  assert.equal((await admin.post(`/api/v1/tasks/${id}/undo`)).json().task.state, 'open');
});

test('a task that needs approval waits for a parent, who can send it back', async () => {
  const clock = fakeClock('2026-11-23T12:45:00Z');
  const { admin, kid } = await family(clock);
  const id = (await admin.post('/api/v1/tasks', oneOff(kid.id, { title: 'Tidy room', needsApproval: true }))).json().task.id;

  assert.equal((await kid.device.post(`/api/v1/tasks/${id}/complete`)).json().task.review, 'pending');
  assert.equal((await kid.device.post(`/api/v1/tasks/${id}/review`, { decision: 'approve' })).statusCode, 403);

  const back = (await admin.post(`/api/v1/tasks/${id}/review`, { decision: 'reject' })).json().task;
  assert.equal(back.state, 'open');
  assert.equal(back.review, 'rejected');

  await kid.device.post(`/api/v1/tasks/${id}/complete`);
  assert.equal((await admin.post(`/api/v1/tasks/${id}/review`, { decision: 'approve' })).json().task.review, 'approved');
  assert.equal((await admin.post(`/api/v1/tasks/${id}/review`, { decision: 'approve' })).statusCode, 409);
});

test('routines make tasks on matching day types and weekdays only', async () => {
  const clock = fakeClock();
  const { app, admin, kid } = await family(clock);
  const other = await addMemberWithDevice(app, admin, jo);
  const routine = {
    title: 'Get dressed', icon: '👕', memberIds: [kid.id, other.id], dayTypes: ['school'],
    showAt: '07:00', expiresAt: '08:45', reward: { amount: 10 },
  };
  assert.equal((await admin.post('/api/v1/routines', routine)).statusCode, 201);
  assert.equal((await admin.post('/api/v1/routines', { ...routine, title: 'Piano', dayTypes: ['school'], weekdays: [3] })).statusCode, 201);

  const monday = await tasksOf(kid.device);
  assert.deepEqual(monday.tasks.map((t) => t.title).sort(), ['Get dressed', 'Get dressed']);
  assert.equal(monday.tasks[0].reward.amount, 10);
  assert.equal(monday.tasks[0].showAt, '2026-11-23T12:00:00.000Z');

  // Robin is home sick: their school routine goes, Jo's stays, and nothing is missed.
  assert.equal((await admin.put(`/api/v1/days/${MONDAY}`, { memberId: kid.id, types: [], note: 'Sick' })).statusCode, 200);
  const sick = await tasksOf(kid.device);
  assert.deepEqual(sick.tasks.map((t) => t.memberId), [other.id]);
  assert.deepEqual(sick.dayTypes[kid.id], []);

  assert.equal((await admin.delete(`/api/v1/days/${MONDAY}?memberId=${kid.id}`)).statusCode, 204);
  assert.equal((await tasksOf(kid.device)).tasks.length, 2);

  clock.set(`${SATURDAY}T12:00:00Z`);
  assert.equal((await tasksOf(kid.device)).tasks.length, 0);
});

test('editing a routine updates today’s untouched tasks and keeps ticked ones', async () => {
  const clock = fakeClock('2026-11-23T12:10:00Z'); // 07:10
  const { app, admin, kid } = await family(clock);
  const other = await addMemberWithDevice(app, admin, jo);
  const { routine } = (await admin.post('/api/v1/routines', {
    title: 'Get dressed', memberIds: [kid.id, other.id], dayTypes: ['school'],
    showAt: '07:00', expiresAt: '08:45', reward: { amount: 5 },
  })).json();
  const mine = (await tasksOf(kid.device)).tasks.find((t) => t.memberId === kid.id);
  await kid.device.post(`/api/v1/tasks/${mine.id}/complete`);

  await admin.patch(`/api/v1/routines/${routine.id}`, { expiresAt: '09:00', reward: { amount: 8 } });
  const after = (await tasksOf(admin)).tasks;
  const ticked = after.find((t) => t.memberId === kid.id);
  const untouched = after.find((t) => t.memberId === other.id);
  assert.equal(ticked.id, mine.id);
  assert.equal(ticked.reward.amount, 5);
  assert.equal(untouched.reward.amount, 8);
  assert.equal(untouched.expiresAt, '2026-11-23T14:00:00.000Z');

  // A routine task can't be deleted by hand; it would come straight back.
  assert.equal((await admin.delete(`/api/v1/tasks/${untouched.id}`)).statusCode, 409);
  assert.equal((await admin.delete(`/api/v1/routines/${routine.id}`)).statusCode, 204);
  assert.deepEqual((await tasksOf(admin)).tasks.map((t) => t.id), [mine.id]);
});

test('deleting a task: a one-off goes, a routine\'s says why not, and a gone one says so', async () => {
  const clock = fakeClock();
  const { app, admin, kid } = await family(clock);
  const parent = await addMemberWithDevice(app, admin, { name: 'Sam', role: 'parent', color: '#f2a65a', pin: '9753' });
  const { id } = (await admin.post('/api/v1/tasks', oneOff(kid.id))).json().task;
  const routine = (await admin.post('/api/v1/routines', {
    title: 'Water the plants', memberIds: [kid.id], date: MONDAY, showAt: '07:00', expiresAt: '08:45', reward: { amount: 2 },
  })).json().routine;
  // A kid can't delete a routine.
  assert.equal((await kid.device.delete(`/api/v1/routines/${routine.id}`)).statusCode, 403);

  // A parent deletes the one-off; a second try finds nothing, with a message the page can show.
  assert.equal((await parent.device.delete(`/api/v1/tasks/${id}`)).statusCode, 204);
  const again = await parent.device.delete(`/api/v1/tasks/${id}`);
  assert.equal(again.statusCode, 404);
  assert.equal(again.json().error, 'No such task.');

  // A task from a routine is refused with what to do instead; the routine itself can go.
  const fromRoutine = (await tasksOf(admin)).tasks.find((t) => t.routineId === routine.id);
  const refused = await parent.device.delete(`/api/v1/tasks/${fromRoutine.id}`);
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.json().error, 'This comes from a routine. Change the routine or the day instead.');
  assert.equal((await parent.device.delete(`/api/v1/routines/${routine.id}`)).statusCode, 204);
  assert.deepEqual((await tasksOf(admin)).tasks, []);
  const gone = await parent.device.delete(`/api/v1/routines/${routine.id}`);
  assert.equal(gone.statusCode, 404);
  assert.equal(gone.json().error, 'No such routine.');
});

test('bad input and other families are refused', async () => {
  const clock = fakeClock();
  const { app, db, admin, kid } = await (async () => {
    const made = testApp({ now: clock.now });
    const fam = await setUpFamily(made.app);
    const k = await addMemberWithDevice(made.app, fam.admin, robin);
    return { ...made, ...fam, kid: k };
  })();
  const backwards = await admin.post('/api/v1/tasks', oneOff(kid.id, { expiresAt: '07:00' }));
  assert.equal(backwards.statusCode, 400);
  assert.equal(backwards.json().error, 'Shows at can’t be after Gone at.');
  assert.equal((await admin.post('/api/v1/tasks', oneOff(kid.id, { showAt: undefined }))).statusCode, 400);
  assert.equal((await admin.post('/api/v1/tasks', oneOff(kid.id, { expiresAt: undefined }))).statusCode, 400);
  assert.equal((await admin.post('/api/v1/tasks', oneOff(kid.id, { title: 'X', surprise: 1 }))).statusCode, 400);
  assert.equal((await admin.post('/api/v1/tasks', oneOff(kid.id, { date: '2026-02-30' }))).statusCode, 400);
  assert.equal((await admin.post('/api/v1/tasks', oneOff('nobody'))).statusCode, 404);
  assert.equal((await admin.post('/api/v1/routines', {
    title: 'X', memberIds: ['nobody'], dayTypes: ['school'], showAt: '07:00', expiresAt: '08:00', reward: { amount: 1 },
  })).statusCode, 404);
  assert.equal((await admin.put(`/api/v1/days/${MONDAY}`, { types: ['party'] })).statusCode, 400);
  assert.equal((await admin.get('/api/v1/days?from=2026-11-01&to=2027-03-01')).statusCode, 400);

  // A task in another household looks like it doesn't exist.
  db.exec(`INSERT INTO households (id, name, timezone, created_at) VALUES ('h2', 'Others', 'UTC', '2026-01-01');
    INSERT INTO members (id, household_id, name, role, color, pin_hash, created_at) VALUES ('m2', 'h2', 'Other', 'kid', '#000000', 'x', '2026-01-01');
    INSERT INTO tasks (id, household_id, member_id, date, title, show_at, due_at, expires_at, reward_kind, reward_amount, created_at)
      VALUES ('t2', 'h2', 'm2', '${MONDAY}', 'Theirs', '2026-11-23T00:00:00Z', '2026-11-23T23:00:00Z', '2026-11-23T23:30:00Z', 'points', 1, '2026-01-01');`);
  assert.equal((await admin.post('/api/v1/tasks/t2/undo')).statusCode, 404);
  assert.equal((await admin.delete('/api/v1/tasks/t2')).statusCode, 404);
  assert.ok(!(await tasksOf(admin)).tasks.some((t) => t.id === 't2'));
  assert.ok(app);
});

test('the scheduler builds today and tells pages when a task opens', async () => {
  const clock = fakeClock('2026-11-23T11:50:00Z'); // 06:50
  const events = createEventBus();
  const seen = [];
  events.subscribe((n) => seen.push(n.type));
  const { app } = testApp({ now: clock.now, events });
  const { admin } = await setUpFamily(app);
  const kid = await addMemberWithDevice(app, admin, robin);
  await admin.post('/api/v1/routines', {
    title: 'Get dressed', memberIds: [kid.id], dayTypes: ['school'],
    showAt: '07:00', expiresAt: '08:45', reward: { amount: 5 },
  });

  seen.length = 0;
  let last = tick(app, clock.now());
  assert.deepEqual(seen, []);
  clock.add(15); // 07:05, the task opened
  last = tick(app, last);
  assert.deepEqual(seen, ['tasks.changed', 'notifications.changed']);

  // A new day gets its tasks without anyone opening the page.
  clock.set('2026-11-24T11:00:00Z');
  tick(app, last);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE date = '2026-11-24'").get().n, 1);
});

test('once a parent approves, the kid can no longer undo', async () => {
  const clock = fakeClock('2026-11-23T12:45:00Z');
  const { admin, kid } = await family(clock);
  const id = (await admin.post('/api/v1/tasks', oneOff(kid.id, { needsApproval: true }))).json().task.id;
  await kid.device.post(`/api/v1/tasks/${id}/complete`);
  await admin.post(`/api/v1/tasks/${id}/review`, { decision: 'approve' });
  assert.equal((await kid.device.post(`/api/v1/tasks/${id}/undo`)).statusCode, 403);
  assert.equal((await admin.post(`/api/v1/tasks/${id}/undo`)).statusCode, 200);
});

test('a parent can tick a kid’s task, which counts as approved; a sibling can’t', async () => {
  const clock = fakeClock('2026-11-23T12:45:00Z'); // 07:45
  const { app, admin } = await family(clock);
  const kid = (await admin.get('/api/v1/members')).json().members.find((m) => m.name === 'Robin');
  const sibling = await addMemberWithDevice(app, admin, jo);
  const { id } = (await admin.post('/api/v1/tasks', oneOff(kid.id, { needsApproval: true }))).json().task;

  assert.equal((await sibling.device.post(`/api/v1/tasks/${id}/complete`)).statusCode, 403);
  const done = (await admin.post(`/api/v1/tasks/${id}/complete`)).json().task;
  assert.equal(done.state, 'done');
  assert.equal(done.review, 'approved');
  assert.equal((await admin.get(`/api/v1/rewards/members/${kid.id}`)).json().points, 5 + 10); // reward plus the all-done bonus
  const entry = (await admin.get('/api/v1/audit')).json().entries.find((e) => e.action === 'task.completed');
  assert.equal(entry.detail.for, 'Robin');
  const notice = app.db.prepare("SELECT title FROM notifications WHERE member_id = ? AND kind = 'review'").get(kid.id);
  assert.match(notice.title, /marked “.*” done/);
});

test('an older page that still sends a due time saves, and the due time is ignored', async () => {
  const clock = fakeClock('2026-11-23T12:10:00Z'); // 07:10
  const { app, admin, kid } = await family(clock);
  const task = await admin.post('/api/v1/tasks', oneOff(kid.id, { dueAt: '07:15' }));
  assert.equal(task.statusCode, 201);
  assert.equal(task.json().task.dueAt, undefined);
  // A bad old due time doesn't matter either: the field is dropped before it's checked.
  assert.equal((await admin.post('/api/v1/tasks', oneOff(kid.id, { dueAt: 'soon' }))).statusCode, 201);

  const made = await admin.post('/api/v1/routines', {
    title: 'Get dressed', memberIds: [kid.id], dayTypes: ['school'], showAt: '07:00', dueAt: '07:15', expiresAt: '08:45', reward: { amount: 5 },
  });
  assert.equal(made.statusCode, 201);
  const { routine } = made.json();
  assert.equal(routine.dueAt, undefined);
  assert.equal((await admin.patch(`/api/v1/routines/${routine.id}`, { dueAt: '07:20', title: 'Get dressed fast' })).statusCode, 200);
  // A patch with only the old field has nothing left to change.
  assert.equal((await admin.patch(`/api/v1/routines/${routine.id}`, { dueAt: '07:20' })).statusCode, 400);
  const row = app.db.prepare('SELECT due_at, expires_at FROM routines WHERE id = ?').get(routine.id);
  assert.equal(row.due_at, row.expires_at);

  clock.set('2026-11-23T13:30:00Z'); // 08:30, past the old due time
  const mine = (await tasksOf(kid.device)).tasks.find((t) => t.routineId === routine.id);
  assert.equal(mine.state, 'open');
  assert.equal((await kid.device.post(`/api/v1/tasks/${mine.id}/complete`)).json().task.state, 'done');
  assert.equal(app.db.prepare("SELECT SUM(amount) AS n FROM ledger WHERE task_id = ? AND reason = 'task'").get(mine.id).n, 5);
  // Kids still can't make routines, old field or not.
  assert.equal((await kid.device.post('/api/v1/routines', {
    title: 'X', memberIds: [kid.id], dayTypes: ['school'], showAt: '07:00', dueAt: '07:15', expiresAt: '08:45', reward: { amount: 5 },
  })).statusCode, 403);
});

test('a parent marks a missed task done: it pays once, counts as approved, and can be undone', async () => {
  const clock = fakeClock('2026-11-23T12:45:00Z'); // 07:45
  const { app, admin, kid } = await family(clock);
  const { id } = (await admin.post('/api/v1/tasks', oneOff(kid.id, { needsApproval: true }))).json().task;
  const points = async () => (await admin.get(`/api/v1/rewards/members/${kid.id}`)).json().points;
  const paid = () => app.db.prepare("SELECT SUM(amount) AS n FROM ledger WHERE task_id = ? AND reason = 'task'").get(id).n ?? 0;

  clock.set('2026-11-23T15:00:00Z'); // 10:00, an hour past Gone at
  const refused = await kid.device.post(`/api/v1/tasks/${id}/complete`);
  assert.equal(refused.statusCode, 403);
  assert.match(refused.json().error, /Ask a parent/);
  assert.equal(await points(), 0);

  const done = (await admin.post(`/api/v1/tasks/${id}/complete`)).json().task;
  assert.equal(done.state, 'done');
  assert.equal(done.review, 'approved');
  assert.equal(done.afterGoneAt, true);
  assert.equal(await points(), 5 + 10); // the task and the all-done bonus, as if ticked on time

  // A double tap is refused and pays nothing more.
  assert.equal((await admin.post(`/api/v1/tasks/${id}/complete`)).statusCode, 409);
  assert.equal(paid(), 5);

  const entry = (await admin.get('/api/v1/audit')).json().entries.find((e) => e.action === 'task.completed');
  assert.deepEqual(entry.detail, { for: 'Robin', afterGoneAt: true });
  const notice = app.db.prepare("SELECT title, body FROM notifications WHERE member_id = ? AND kind = 'review'").get(kid.id);
  assert.match(notice.title, /marked “Feed the dog” done/);
  assert.match(notice.body, /After Gone at/);

  // Undo takes the stars and bonus back; marking it again pays them once more, never twice.
  const undone = (await admin.post(`/api/v1/tasks/${id}/undo`)).json().task;
  assert.equal(undone.state, 'missed');
  assert.equal(await points(), 0);
  assert.equal((await kid.device.post(`/api/v1/tasks/${id}/complete`)).statusCode, 403);
  await admin.post(`/api/v1/tasks/${id}/complete`);
  assert.equal(paid(), 5);
  assert.equal(await points(), 5 + 10);
});

test('a missed task can be marked done until the end of the next day, and recounts that day’s streak', async () => {
  const clock = fakeClock('2026-11-23T12:45:00Z'); // Monday 07:45
  const { app, admin, kid } = await family(clock);
  const monday = (await admin.post('/api/v1/tasks', oneOff(kid.id))).json().task.id;
  const sunday = (await admin.post('/api/v1/tasks', oneOff(kid.id, { date: '2026-11-22', title: 'Water plants' }))).json().task.id;
  const rewards = async () => (await admin.get(`/api/v1/rewards/members/${kid.id}`)).json();

  clock.set('2026-11-24T14:00:00Z'); // Tuesday 09:00: Monday was yesterday
  assert.equal((await admin.get('/api/v1/tasks?date=2026-11-23')).json().tasks[0].state, 'missed');
  assert.equal((await admin.post(`/api/v1/tasks/${monday}/complete`)).json().task.state, 'done');
  // Monday's all-done bonus comes back, so the streak counts it.
  assert.equal((await rewards()).points, 5 + 10);
  assert.equal((await rewards()).streak, 1);

  // Sunday is two days back: too long ago.
  const old = await admin.post(`/api/v1/tasks/${sunday}/complete`);
  assert.equal(old.statusCode, 409);
  assert.match(old.json().error, /Too long ago/);
  assert.equal(app.db.prepare('SELECT done_at FROM tasks WHERE id = ?').get(sunday).done_at, null);
});

test('a parent can mark a kid’s expired taken job done; another household’s task stays hidden', async () => {
  const clock = fakeClock('2026-11-23T16:00:00Z'); // 11:00
  const { app, admin, kid } = await family(clock);
  const { db } = app;
  await admin.post('/api/v1/routines', {
    title: 'Wash the car', icon: '🚗', kind: 'optional', claim: 'one', anyKid: true, dayTypes: ['school'],
    showAt: '10:00', expiresAt: '12:00', reward: { amount: 20 }, requiredFirst: false,
  });
  const board = (await kid.device.get(`/api/v1/jobs?memberId=${kid.id}`)).json();
  const taken = (await kid.device.post(`/api/v1/jobs/${board.jobs[0].id}/take`)).json().task;

  clock.set('2026-11-23T17:30:00Z'); // 12:30, past Gone at
  assert.equal((await kid.device.post(`/api/v1/tasks/${taken.id}/complete`)).statusCode, 403);
  const done = (await admin.post(`/api/v1/tasks/${taken.id}/complete`)).json().task;
  assert.equal(done.state, 'done');
  assert.equal(app.db.prepare("SELECT SUM(amount) AS n FROM ledger WHERE task_id = ? AND reason = 'task'").get(taken.id).n, 20);

  db.exec(`INSERT INTO households (id, name, timezone, created_at) VALUES ('h2', 'Others', 'UTC', '2026-01-01');
    INSERT INTO members (id, household_id, name, role, color, pin_hash, created_at) VALUES ('m2', 'h2', 'Other', 'kid', '#000000', 'x', '2026-01-01');
    INSERT INTO tasks (id, household_id, member_id, date, title, show_at, due_at, expires_at, reward_kind, reward_amount, created_at)
      VALUES ('t2', 'h2', 'm2', '${MONDAY}', 'Theirs', '2026-11-23T00:00:00Z', '2026-11-23T01:00:00Z', '2026-11-23T01:00:00Z', 'points', 1, '2026-01-01');`);
  assert.equal((await admin.post('/api/v1/tasks/t2/complete')).statusCode, 404);
  assert.equal(db.prepare("SELECT done_at FROM tasks WHERE id = 't2'").get().done_at, null);
});
