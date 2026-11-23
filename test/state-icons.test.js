import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stateOf } from '../web/tasks.js';

const at = Date.parse('2026-11-23T08:00:00Z');
const task = (state, extra = {}) => ({ state, dueAt: '2026-11-23T08:15:00Z', ...extra });

test('each task state gets its icon, and an open task on time gets none', () => {
  assert.equal(stateOf(task('open'), at), null);
  assert.equal(stateOf(task('open', { dueAt: '2026-11-23T07:45:00Z' }), at), 'late');
  assert.equal(stateOf(task('done'), at), 'done');
  assert.equal(stateOf(task('done', { review: 'approved' }), at), 'done');
  assert.equal(stateOf(task('done', { review: 'pending' }), at), 'waiting');
  assert.equal(stateOf(task('upcoming'), at), 'later');
  assert.equal(stateOf(task('missed'), at), 'missed');
});

test('a task due this very minute counts as late', () => {
  assert.equal(stateOf(task('open', { dueAt: '2026-11-23T08:00:00Z' }), at), 'late');
});
