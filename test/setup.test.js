import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyPin } from '../src/pin.js';
import { testApp, validSetup } from './helpers.js';

test('health and meta answer', async () => {
  const { app } = testApp();
  assert.deepEqual((await app.inject('/healthz')).json(), { ok: true });
  const meta = (await app.inject('/api/v1/meta')).json();
  assert.equal(meta.apiVersion, 1);
});

test('first-run setup creates the household and its admin once', async () => {
  const { app, db } = testApp();
  assert.deepEqual((await app.inject('/api/v1/setup')).json(), { needed: true });

  const res = await app.inject({ method: 'POST', url: '/api/v1/setup', payload: validSetup });
  assert.equal(res.statusCode, 201);
  const { household, admin } = res.json();
  assert.equal(household.name, 'The Taibos');
  assert.equal(admin.role, 'admin');

  const row = db.prepare('SELECT household_id, pin_hash FROM members WHERE id = ?').get(admin.id);
  assert.equal(row.household_id, household.id);
  assert.notEqual(row.pin_hash, '1234');
  assert.ok(await verifyPin('1234', row.pin_hash));
  assert.ok(!(await verifyPin('4321', row.pin_hash)));

  assert.deepEqual((await app.inject('/api/v1/setup')).json(), { needed: false });
  const again = await app.inject({ method: 'POST', url: '/api/v1/setup', payload: validSetup });
  assert.equal(again.statusCode, 409);
});

test('setup rejects bad input', async () => {
  const { app } = testApp();
  const cases = [
    { ...validSetup, admin: { name: 'Nahuel', pin: '12' } },
    { ...validSetup, admin: { name: 'Nahuel', pin: 'abcd' } },
    { ...validSetup, admin: { name: '   ', pin: '1234' } },
    { ...validSetup, household: { name: 'X', timezone: 'Mars/Olympus' } },
    { household: validSetup.household },
  ];
  for (const payload of cases) {
    const res = await app.inject({ method: 'POST', url: '/api/v1/setup', payload });
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
  }
  assert.deepEqual((await app.inject('/api/v1/setup')).json(), { needed: true });
});

test('unknown API paths are JSON 404s, other paths get the page', async () => {
  const { app } = testApp();
  const api = await app.inject('/api/v1/nope');
  assert.equal(api.statusCode, 404);
  assert.equal(api.json().error, 'Not found.');
  const page = await app.inject('/kid/today');
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /<title>Family Flow<\/title>/);
});
