import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CATALOG } from '../src/agent.js';
import { addMemberWithDevice, fakeClock, setUpFamily, testApp } from './helpers.js';

const robin = { name: 'Robin', role: 'kid', color: '#7fd1ae', pin: '2468' };
const sam = { name: 'Sam', role: 'parent', color: '#f2a65a', pin: '5678' };

async function family() {
  const clock = fakeClock('2026-11-23T15:00:00Z');
  const { app, db } = testApp({ now: clock.now });
  const { admin, adminId } = await setUpFamily(app);
  const kid = await addMemberWithDevice(app, admin, robin);
  const parent = await addMemberWithDevice(app, admin, sam);
  return { app, db, admin, adminId, kid, parent };
}

/** Calls the API with a bearer token, as Claude would. */
function bearer(app, token) {
  const call = (method) => (url, payload) => app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
  return { get: call('GET'), post: call('POST'), patch: call('PATCH'), put: call('PUT'), delete: call('DELETE') };
}

const event = { title: 'Swim', allDay: false, startDate: '2026-11-24', startTime: '16:00', endDate: '2026-11-24', endTime: '17:00' };
const task = (memberId, amount = 0) => ({
  memberId, date: '2026-11-23', title: 'Feed the dog', showAt: '09:00', expiresAt: '11:00', reward: { amount },
});

test('parents make tokens for themselves; only an admin lets Claude act on its own', async () => {
  const { app, admin, kid, parent } = await family();
  assert.equal((await kid.device.post('/api/v1/agent/tokens', { name: 'Robin tablet' })).statusCode, 403);
  assert.equal((await parent.device.post('/api/v1/agent/tokens', { name: 'Sam', onItsOwn: true })).statusCode, 403);

  const mine = (await parent.device.post('/api/v1/agent/tokens', { name: 'Sam laptop' })).json();
  assert.match(mine.token, /^ff_/);
  const own = (await admin.post('/api/v1/agent/tokens', { name: 'Mail', onItsOwn: true })).json();
  assert.equal(own.onItsOwn, true);

  // The token is shown once, never listed again.
  const listed = (await parent.device.get('/api/v1/agent/tokens')).json().tokens;
  assert.deepEqual(listed.map((t) => [t.name, t.token]), [['Sam laptop', undefined]]);
  assert.deepEqual((await admin.get('/api/v1/agent/tokens')).json().tokens.map((t) => t.name), ['Mail']);

  assert.equal((await bearer(app, mine.token).get('/api/v1/agent/me')).json().actingFor.name, 'Sam');
  // Sam can't disconnect the admin's token; Sam can disconnect Sam's.
  assert.equal((await parent.device.delete(`/api/v1/agent/tokens/${own.id}`)).statusCode, 404);
  assert.equal((await parent.device.delete(`/api/v1/agent/tokens/${mine.id}`)).statusCode, 204);
  assert.equal((await bearer(app, mine.token).get('/api/v1/agent/me')).statusCode, 401);
  assert.equal((await bearer(app, 'ff_made_up').get('/api/v1/members')).statusCode, 401);
});

test('acting for a parent, Claude does what they can, minus ticks, approvals, rewards, people and devices', async () => {
  const { app, admin, kid } = await family();
  const { token } = (await admin.post('/api/v1/agent/tokens', { name: 'Laptop' })).json();
  const claude = bearer(app, token);

  assert.equal((await claude.post('/api/v1/events', event)).statusCode, 201);
  assert.equal((await claude.post('/api/v1/routines', {
    title: 'Brush teeth', memberIds: [kid.id], dayTypes: ['school'], showAt: '07:00', expiresAt: '08:00', reward: { amount: 5 },
  })).statusCode, 201);
  const t = (await claude.post('/api/v1/tasks', task(kid.id, 5))).json().task;
  assert.equal(t.reward.amount, 5);

  for (const [method, url, body] of [
    ['post', `/api/v1/tasks/${t.id}/complete`],
    ['post', `/api/v1/tasks/${t.id}/review`, { decision: 'approve' }],
    ['post', '/api/v1/rewards/ledger', { memberId: kid.id, amount: 100 }],
    ['post', '/api/v1/members', { name: 'X', role: 'kid', color: '#000000', pin: '1111' }],
    ['get', '/api/v1/devices'],
    ['post', '/api/v1/feeds', { name: 'X', url: 'https://example.com/x.ics' }],
    ['post', '/api/v1/agent/tokens', { name: 'More' }],
    ['get', '/api/v1/stream'],
  ]) {
    assert.equal((await claude[method](url, body)).statusCode, 403, `${method} ${url}`);
  }
  // Refused before the body is even checked.
  assert.equal((await claude.post('/api/v1/rewards/ledger', {})).statusCode, 403);

  // Its changes are its own lines in the log.
  const log = (await admin.get('/api/v1/audit')).json().entries;
  const byClaude = log.filter((e) => e.actor.type === 'ai').map((e) => [e.actor.name, e.action]);
  assert.deepEqual(byClaude, [['Claude, for Nahuel', 'task.created'], ['Claude, for Nahuel', 'routine.created'], ['Claude, for Nahuel', 'event.created']]);
});

test('acting for a kid, Claude gets no more than the kid', async () => {
  const { app, kid } = await family();
  // Tokens are for parents, but if a kid's existed it would still be limited to the kid.
  const { hashToken } = await import('../src/auth.js');
  app.db.prepare("INSERT INTO agent_tokens (id, household_id, member_id, name, token_hash, created_at) SELECT 't-kid', household_id, id, 'kid', ?, 'x' FROM members WHERE name = 'Robin'")
    .run(hashToken('ff_kid'));
  const claude = bearer(app, 'ff_kid');
  assert.equal((await claude.get('/api/v1/events?from=2026-11-23&to=2026-11-29')).statusCode, 200);
  assert.equal((await claude.post('/api/v1/events', event)).statusCode, 403);
  assert.equal((await claude.post('/api/v1/tasks', task(kid.id))).statusCode, 403);
});

test('on its own, Claude adds events, list items and reward-free tasks, and nothing else', async () => {
  const { app, admin, kid } = await family();
  const { token } = (await admin.post('/api/v1/agent/tokens', { name: 'Mail', onItsOwn: true })).json();
  const claude = bearer(app, token);
  const me = (await claude.get('/api/v1/agent/me')).json();
  assert.equal(me.onItsOwn, true);
  assert.equal(me.today, '2026-11-23');

  assert.equal((await claude.post('/api/v1/events', event)).statusCode, 201);
  const { lists } = (await claude.get('/api/v1/lists')).json();
  assert.equal((await claude.post(`/api/v1/lists/${lists[0].id}/items`, { text: '2 avocados' })).statusCode, 201);
  assert.equal((await claude.post('/api/v1/tasks', task(kid.id, 0))).statusCode, 201);
  const paid = await claude.post('/api/v1/tasks', task(kid.id, 5));
  assert.equal(paid.statusCode, 403);
  assert.match(paid.json().error, /no reward/);

  for (const [method, url, body] of [
    ['post', '/api/v1/routines', { title: 'X', memberIds: [kid.id], dayTypes: ['school'], showAt: '07:00', expiresAt: '08:00', reward: { amount: 0 } }],
    ['put', '/api/v1/days/2026-11-24', { types: [] }],
    ['post', '/api/v1/lists', { name: 'Mine' }],
    ['get', `/api/v1/rewards/members/${kid.id}`],
  ]) {
    assert.equal((await claude[method](url, body)).statusCode, 403, `${method} ${url}`);
  }
  const names = (await claude.get('/api/v1/actions')).json().actions.map((a) => a.name);
  assert.ok(names.includes('add_event') && !names.includes('add_routine') && !names.includes('get_rewards'));
  assert.equal((await admin.get('/api/v1/audit')).json().entries[0].actor.name, 'Claude');
});

test('every catalogued action is a real route, with its schema', async () => {
  const { app } = await family();
  assert.equal(app.actions.length, Object.keys(CATALOG).length);
  const add = app.actions.find((a) => a.name === 'add_event');
  assert.equal(add.method, 'POST');
  assert.ok(add.body.required.includes('title'));
  assert.deepEqual(app.actions.find((a) => a.name === 'delete_event').params, ['id']);
  assert.equal(new Set(app.actions.map((a) => a.name)).size, app.actions.length);
  // Tasks have no due time, so Claude's tools never offer one.
  for (const name of ['add_task', 'add_routine', 'update_routine']) {
    assert.ok(!('dueAt' in app.actions.find((a) => a.name === name).body.properties), name);
  }
});

test('a real MCP client connects, lists tools and calls them', async () => {
  const { app, admin } = await family();
  const { token } = (await admin.post('/api/v1/agent/tokens', { name: 'Laptop' })).json();
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const connect = async (headers) => {
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers } }));
    return client;
  };
  try {
    await assert.rejects(connect({}));
    await assert.rejects(connect({ authorization: 'Bearer ff_wrong' }));

    const client = await connect({ authorization: `Bearer ${token}` });
    assert.match(client.getInstructions(), /whoami/);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    assert.ok(names.includes('whoami') && names.includes('add_list_item') && names.includes('add_routine'));
    assert.ok(!names.some((n) => /approve|complete|ledger|device/.test(n)));
    assert.deepEqual(tools.find((t) => t.name === 'delete_event').inputSchema.required, ['id']);

    const who = JSON.parse((await client.callTool({ name: 'whoami', arguments: {} })).content[0].text);
    assert.equal(who.actingFor.name, 'Nahuel');

    const { lists } = JSON.parse((await client.callTool({ name: 'list_lists', arguments: {} })).content[0].text);
    const added = await client.callTool({ name: 'add_list_item', arguments: { id: lists[0].id, text: '2 avocados' } });
    assert.equal(added.isError, false);
    assert.equal(JSON.parse(added.content[0].text).item.quantity, '2');

    const bad = await client.callTool({ name: 'add_event', arguments: { title: 'X', allDay: false, startDate: '2026-11-24', endDate: '2026-11-23' } });
    assert.equal(bad.isError, true);
    const events = JSON.parse((await client.callTool({ name: 'list_events', arguments: { from: '2026-11-23', to: '2026-11-29' } })).content[0].text);
    assert.deepEqual(events.occurrences, []);
    await client.close();

    // A page on another site can't use the endpoint, even with a token.
    const cross = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(cross.status, 403);
  } finally {
    await app.close();
  }
});
