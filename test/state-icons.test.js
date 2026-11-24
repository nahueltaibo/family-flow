import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stateOf } from '../web/tasks.js';

const task = (state, extra = {}) => ({ state, expiresAt: '2026-11-23T09:00:00Z', ...extra });

test('each task state gets its icon, and an open task gets none', () => {
  assert.equal(stateOf(task('open')), null);
  assert.equal(stateOf(task('done')), 'done');
  assert.equal(stateOf(task('done', { review: 'approved' })), 'done');
  assert.equal(stateOf(task('done', { review: 'pending' })), 'waiting');
  assert.equal(stateOf(task('upcoming')), 'later');
  assert.equal(stateOf(task('missed')), 'missed');
});

test('nothing is late anymore: an open task is open until Gone at, even with an old due time', () => {
  assert.equal(stateOf(task('open', { dueAt: '2000-01-01T00:00:00Z' })), null);
});
