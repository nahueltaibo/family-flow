import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isIcon } from '../src/routes/tasks.js';
import { searchEmoji } from '../web/emoji-picker.js';
import { ALL_EMOJI, EMOJI_GROUPS, QUICK, REWARD_QUICK } from '../web/emoji.js';
import { addMemberWithDevice, fakeClock, setUpFamily, testApp } from './helpers.js';

const kidSam = { name: 'Sam', role: 'kid', color: '#7fd1ae', pin: '2468' };
const MONDAY = '2026-11-23';
const BAD_ICONS = ['ab', '⭐⭐', '🐶 ', ' 🐶', '<b>', '1', '🐶🐱', 'x🐶'];

async function family() {
  const { app } = testApp({ now: fakeClock().now });
  const { admin } = await setUpFamily(app);
  const kid = await addMemberWithDevice(app, admin, kidSam);
  return { app, admin, kid };
}

const routine = (memberId, extra = {}) => ({
  title: 'Feed the fish', icon: '🐟', memberIds: [memberId], dayTypes: ['school'],
  showAt: '07:00', expiresAt: '08:45', reward: { amount: 2 }, ...extra,
});
const oneOff = (memberId, extra = {}) => ({
  memberId, date: MONDAY, title: 'Water the plants', icon: '🪴', showAt: '07:30', expiresAt: '09:00', reward: { amount: 1 }, ...extra,
});

test('the picker offers 150 to 250 emoji, once each, and the server takes every one', () => {
  const all = EMOJI_GROUPS.flatMap((g) => g.items.map(([e]) => e));
  assert.ok(all.length >= 150 && all.length <= 250, `${all.length} emoji`);
  assert.equal(new Set(all).size, all.length, 'an emoji sits in two groups');
  assert.equal(ALL_EMOJI.length, all.length);
  for (const e of all) assert.ok(isIcon(e), `server refuses ${e}`);
  for (const e of [...QUICK, ...REWARD_QUICK]) assert.ok(all.includes(e), `${e} is a starter but not in the picker`);
  for (const g of EMOJI_GROUPS) assert.ok(g.key && g.short && g.label && g.items.every(([, words]) => words.trim()), g.key);
});

test('an icon is one emoji: ZWJ sequences, flags and bare emoji pass, text and pairs fail', () => {
  for (const ok of ['⭐', '🛏️', '🛏', '❤', '👨‍👩‍👧', '🇨🇦', '👍🏽', null, '']) assert.ok(isIcon(ok), JSON.stringify(ok));
  for (const bad of BAD_ICONS) assert.equal(isIcon(bad), false, JSON.stringify(bad));
});

test('search matches the start of a job word, and every term must match', () => {
  const found = (q) => searchEmoji(q).map((e) => e.emoji);
  assert.ok(found('dog').includes('🐶'));
  assert.ok(found('dog').includes('🦴'), 'a dog job finds the bone too');
  assert.deepEqual(found('br te'), ['🦷', '🪥']);
  assert.ok(found('TEETH').includes('🦷'));
  assert.deepEqual(found('unicorn'), []);
  assert.deepEqual(found('   '), []);
});

test('a routine or job takes any single emoji, and refuses anything else', async () => {
  const { admin, kid } = await family();
  const made = await admin.post('/api/v1/routines', routine(kid.id, { icon: '🦄' }));
  assert.equal(made.statusCode, 201, 'an emoji outside the picker still counts');
  const job = await admin.post('/api/v1/routines', routine(kid.id, { title: 'Wash the car', icon: '🚗', kind: 'optional', claim: 'one' }));
  assert.equal(job.statusCode, 201);
  for (const icon of BAD_ICONS) {
    const res = await admin.post('/api/v1/routines', routine(kid.id, { icon }));
    assert.equal(res.statusCode, 400, JSON.stringify(icon));
    assert.equal(res.json().error, 'The icon must be one emoji.');
  }
  const long = await admin.post('/api/v1/routines', routine(kid.id, { icon: '🐶'.repeat(20) }));
  assert.equal(long.statusCode, 400);

  const { id } = job.json().routine;
  const bad = await admin.patch(`/api/v1/routines/${id}`, { icon: 'car' });
  assert.equal(bad.statusCode, 400);
  const good = await admin.patch(`/api/v1/routines/${id}`, { icon: '🧽' });
  assert.equal(good.statusCode, 200);
  assert.equal(good.json().routine.icon, '🧽');
});

test('an edit that leaves the icon alone keeps one saved before the check', async () => {
  const { app, admin, kid } = await family();
  const { id } = (await admin.post('/api/v1/routines', routine(kid.id))).json().routine;
  app.db.prepare('UPDATE routines SET icon = ? WHERE id = ?').run('old', id);
  const res = await admin.patch(`/api/v1/routines/${id}`, { title: 'Feed the cat' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().routine.icon, 'old');
});

test('a reward takes any single emoji or none, and refuses anything else, like a task', async () => {
  const { app, admin, kid } = await family();
  const add = (icon) => admin.post('/api/v1/rewards/catalog', { title: 'Bubble tea', icon, cost: 30 });
  // A treat from the picker, one outside it, and none at all.
  for (const icon of ['🧋', '🦄', undefined, null, '']) assert.equal((await add(icon)).statusCode, 201, JSON.stringify(icon));
  for (const icon of [...BAD_ICONS, '🐶'.repeat(20)]) {
    const res = await add(icon);
    assert.equal(res.statusCode, 400, JSON.stringify(icon));
  }
  assert.equal((await add('ice cream')).json().error, 'The icon must be one emoji.');

  const { id } = (await add('🍦')).json().item;
  const bad = await admin.patch(`/api/v1/rewards/catalog/${id}`, { icon: 'cone' });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error, 'The icon must be one emoji.');
  const good = await admin.patch(`/api/v1/rewards/catalog/${id}`, { icon: '🎡' });
  assert.equal(good.json().item.icon, '🎡');
  // An edit that leaves the icon alone keeps one saved before the check.
  app.db.prepare('UPDATE catalog SET icon = ? WHERE id = ?').run('old', id);
  const renamed = await admin.patch(`/api/v1/rewards/catalog/${id}`, { title: 'Big bubble tea' });
  assert.equal(renamed.statusCode, 200);
  assert.equal(renamed.json().item.icon, 'old');
  // A kid still can't change one.
  assert.equal((await kid.device.patch(`/api/v1/rewards/catalog/${id}`, { icon: '🍭' })).statusCode, 403);
});

test('the reward form finds treats and outings, and leads with groups that exist', () => {
  for (const key of ['treats', 'screens', 'money']) assert.ok(EMOJI_GROUPS.some((g) => g.key === key), key);
  const found = (q) => searchEmoji(q).map((e) => e.emoji);
  assert.ok(found('ice').includes('🍦'));
  assert.ok(found('zoo').includes('🦁'));
  assert.ok(found('cake').includes('🍰'));
});

test('a one-off task refuses a bad icon too', async () => {
  const { admin, kid } = await family();
  assert.equal((await admin.post('/api/v1/tasks', oneOff(kid.id, { icon: '🫧' }))).statusCode, 201);
  const res = await admin.post('/api/v1/tasks', oneOff(kid.id, { icon: 'plants' }));
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().error, 'The icon must be one emoji.');
});

test('a kid can’t add or change a task’s icon', async () => {
  const { admin, kid } = await family();
  const { id } = (await admin.post('/api/v1/routines', routine(kid.id))).json().routine;
  assert.equal((await kid.device.post('/api/v1/routines', routine(kid.id, { icon: '🎮' }))).statusCode, 403);
  assert.equal((await kid.device.patch(`/api/v1/routines/${id}`, { icon: '🎮' })).statusCode, 403);
  assert.equal((await kid.device.post('/api/v1/tasks', oneOff(kid.id, { icon: '🎮' }))).statusCode, 403);
  const [saved] = (await admin.get('/api/v1/routines')).json().routines;
  assert.equal(saved.icon, '🐟');
});

test('every emoji has its own spoken name', () => {
  const names = ALL_EMOJI.map((e) => e.words.split(' ')[0]);
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), []);
});
