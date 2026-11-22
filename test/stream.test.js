import assert from 'node:assert/strict';
import { test } from 'node:test';
import { testApp, validSetup } from './helpers.js';

async function readUntil(reader, text) {
  const decoder = new TextDecoder();
  let seen = '';
  while (!seen.includes(text)) {
    const { value, done } = await reader.read();
    if (done) break;
    seen += decoder.decode(value, { stream: true });
  }
  return seen;
}

test('a change reaches open streams as an id-only notice', async () => {
  const { app } = testApp();
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  try {
    const res = await fetch(`${base}/api/v1/stream`);
    assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    const reader = res.body.getReader();
    await readUntil(reader, 'retry:');

    const setup = await fetch(`${base}/api/v1/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(validSetup),
    });
    const { household } = await setup.json();

    const seen = await readUntil(reader, 'event: household.created');
    const data = JSON.parse(seen.split('event: household.created\ndata: ')[1].split('\n')[0]);
    assert.equal(data.id, household.id);
    assert.equal(data.name, undefined);
    await reader.cancel();
  } finally {
    await app.close();
  }
});
