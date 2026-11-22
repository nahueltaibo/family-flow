import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseItem } from '../src/lists.js';
import { addMemberWithDevice, setUpFamily, testApp } from './helpers.js';

const robin = { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468' };

async function family() {
  const { app, db } = testApp();
  const { admin } = await setUpFamily(app);
  const kid = await addMemberWithDevice(app, admin, robin);
  const { lists } = (await admin.get('/api/v1/lists')).json();
  return { app, db, admin, kid, shopping: lists.find((l) => l.kind === 'shopping'), todo: lists.find((l) => l.kind === 'todo') };
}

const add = (c, listId, text, extra = {}) => c.post(`/api/v1/lists/${listId}/items`, { text, ...extra });
const listOf = async (c, id) => (await c.get(`/api/v1/lists/${id}`)).json();

test('quantities are split off the front, the rest stays whole', () => {
  assert.deepEqual(parseItem('2 avocados'), { quantity: '2', name: 'avocados' });
  assert.deepEqual(parseItem('1.5 kg   potatoes'), { quantity: '1.5 kg', name: 'potatoes' });
  assert.deepEqual(parseItem('Milk 2%'), { quantity: null, name: 'Milk 2%' });
  assert.deepEqual(parseItem('3 boxes cereal'), { quantity: '3 boxes', name: 'cereal' });
});

test('a family starts with a shopping list and a to-do list', async () => {
  const { admin } = await family();
  const { lists } = (await admin.get('/api/v1/lists')).json();
  assert.deepEqual(lists.map((l) => [l.name, l.kind]), [['Shopping', 'shopping'], ['To-do', 'todo']]);
  // Asking twice doesn't make more.
  assert.equal((await admin.get('/api/v1/lists')).json().lists.length, 2);
});

test('anyone adds and ticks; shopping items land in an aisle and merge', async () => {
  const { admin, kid, shopping, todo } = await family();
  assert.equal((await add(kid.device, shopping.id, '2 avocados')).statusCode, 201);
  await add(admin, shopping.id, 'Milk 2%');
  await add(admin, shopping.id, 'popcorn');
  // The same item again updates its quantity instead of a second line.
  const again = await add(admin, shopping.id, '4 avocados');
  assert.equal(again.json().merged, true);

  const { items } = await listOf(kid.device, shopping.id);
  assert.deepEqual(items.map((i) => [i.name, i.quantity, i.category]).sort(), [
    ['Milk 2%', null, 'Dairy & eggs'], ['avocados', '4', 'Produce'], ['popcorn', null, 'Snacks'],
  ]);
  assert.equal(items.find((i) => i.name === 'avocados').addedBy, 'Robin');

  const todoItem = (await add(kid.device, todo.id, 'Return library books')).json().item;
  assert.equal(todoItem.category, null);
  assert.equal((await kid.device.patch(`/api/v1/items/${todoItem.id}`, { done: true })).json().item.done, true);
  assert.equal((await kid.device.patch(`/api/v1/items/${todoItem.id}`, { done: false })).json().item.done, false);
});

test('ticking a shopping item counts as buying it; buy again and the aisle are remembered', async () => {
  const { admin, shopping } = await family();
  const coffee = (await add(admin, shopping.id, '2 bags coffee')).json().item;
  const yogurt = (await add(admin, shopping.id, 'yogurt')).json().item;
  // A parent moves coffee to Drinks; that sticks for next time.
  await admin.patch(`/api/v1/items/${coffee.id}`, { category: 'Drinks' });
  await admin.patch(`/api/v1/items/${coffee.id}`, { done: true });
  await admin.patch(`/api/v1/items/${yogurt.id}`, { done: true });

  // Both are ticked but still in the cart, so neither is offered again yet.
  let view = await listOf(admin, shopping.id);
  assert.deepEqual(view.buyAgain, []);
  assert.equal((await admin.post(`/api/v1/lists/${shopping.id}/clear-done`)).json().removed, 2);
  view = await listOf(admin, shopping.id);
  assert.deepEqual(view.buyAgain.map((b) => b.name).sort(), ['coffee', 'yogurt']);

  // Coffee comes back from "buy again" with its quantity and its aisle.
  await add(admin, shopping.id, '2 bags coffee');
  view = await listOf(admin, shopping.id);
  assert.deepEqual(view.items.map((i) => [i.name, i.quantity, i.category]), [['coffee', '2 bags', 'Drinks']]);
  assert.deepEqual(view.buyAgain.map((b) => b.name), ['yogurt']);
});

test('only parents make, rename and delete lists; one list always stays', async () => {
  const { admin, kid, shopping, todo } = await family();
  assert.equal((await kid.device.post('/api/v1/lists', { name: 'Mine' })).statusCode, 403);
  const packing = (await admin.post('/api/v1/lists', { name: 'Cottage', kind: 'packing' })).json().list;
  assert.equal((await kid.device.patch(`/api/v1/lists/${packing.id}`, { name: 'X' })).statusCode, 403);
  assert.equal((await admin.patch(`/api/v1/lists/${packing.id}`, { name: 'Cottage trip' })).json().list.name, 'Cottage trip');
  assert.equal((await kid.device.delete(`/api/v1/lists/${packing.id}`)).statusCode, 403);
  for (const l of [packing, todo]) assert.equal((await admin.delete(`/api/v1/lists/${l.id}`)).statusCode, 204);
  assert.equal((await admin.delete(`/api/v1/lists/${shopping.id}`)).statusCode, 409);

  const log = (await admin.get('/api/v1/audit')).json().entries.map((e) => e.action);
  assert.ok(log.includes('list.created') && log.includes('list.renamed') && log.includes('list.deleted'));
});

test('bad input is refused, and another family’s list looks missing', async () => {
  const { db, admin, shopping } = await family();
  assert.equal((await add(admin, shopping.id, '   ')).statusCode, 400);
  assert.equal((await add(admin, shopping.id, 'milk', { category: 'Garden' })).statusCode, 400);
  const item = (await add(admin, shopping.id, 'milk')).json().item;
  assert.equal((await admin.patch(`/api/v1/items/${item.id}`, { name: ' ' })).statusCode, 400);

  db.exec(`INSERT INTO households (id, name, timezone, created_at) VALUES ('h2', 'Others', 'UTC', '2026-01-01');
    INSERT INTO lists (id, household_id, name, kind, position, created_at) VALUES ('l2', 'h2', 'Theirs', 'shopping', 0, '2026-01-01');
    INSERT INTO list_items (id, list_id, household_id, name, created_at) VALUES ('i2', 'l2', 'h2', 'secret', '2026-01-01');`);
  assert.equal((await admin.get('/api/v1/lists/l2')).statusCode, 404);
  assert.equal((await add(admin, 'l2', 'x')).statusCode, 404);
  assert.equal((await admin.patch('/api/v1/items/i2', { done: true })).statusCode, 404);
  assert.equal((await admin.delete('/api/v1/items/i2')).statusCode, 404);
});
