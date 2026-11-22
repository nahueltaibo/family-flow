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

const json = (cookie, body) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie },
  body: JSON.stringify(body),
});

test('a known device hears changes as id-only notices, a stranger hears nothing', async () => {
  const { app } = testApp();
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  try {
    assert.equal((await fetch(`${base}/api/v1/stream`)).status, 401);

    const setup = await fetch(`${base}/api/v1/setup`, json('', validSetup));
    const cookie = setup.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    const res = await fetch(`${base}/api/v1/stream`, { headers: { cookie } });
    assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    const reader = res.body.getReader();
    await readUntil(reader, 'retry:');

    const created = await fetch(`${base}/api/v1/members`, json(cookie, { name: 'Mia', role: 'kid', color: '#7fd1ae', pin: '2468' }));
    const { member } = await created.json();

    const seen = await readUntil(reader, 'event: member.changed');
    const data = JSON.parse(seen.split('event: member.changed\ndata: ')[1].split('\n')[0]);
    assert.equal(data.id, member.id);
    assert.equal(data.name, undefined);
    await reader.cancel();
  } finally {
    await app.close();
  }
});
