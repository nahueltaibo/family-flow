import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formAction } from '../web/tasks.js';

// A form's ctx and error line, recording what happened.
function setUp() {
  const calls = [];
  const ctx = { closeForm: () => calls.push('close'), refresh: async () => calls.push('refresh') };
  const error = { textContent: '', hidden: true };
  return { calls, ctx, error };
}

test('a form action that works closes the form and refreshes', async () => {
  const { calls, ctx, error } = setUp();
  await formAction(ctx, error, async () => ({}));
  assert.deepEqual(calls, ['close', 'refresh']);
  assert.equal(error.hidden, true);
});

test('a refused delete shows its message and keeps the form open', async () => {
  const { calls, ctx, error } = setUp();
  await formAction(ctx, error, async () => { throw new Error('No such routine.'); });
  assert.deepEqual(calls, []);
  assert.equal(error.hidden, false);
  assert.equal(error.textContent, 'No such routine.');

  // The next try hides the old message first.
  await formAction(ctx, error, async () => ({}));
  assert.equal(error.hidden, true);
  assert.deepEqual(calls, ['close', 'refresh']);
});

test('a declined confirm does nothing: the form stays open with no message', async () => {
  const { calls, ctx, error } = setUp();
  await formAction(ctx, error, () => false);
  assert.deepEqual(calls, []);
  assert.equal(error.hidden, true);
});
