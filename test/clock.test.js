import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { clockTime, minutesTime } from '../web/dom.js';

const tz = 'America/Toronto';

test('times read on a 12-hour clock in the family zone', () => {
  // Monday 2026-11-23, Toronto is UTC-5.
  assert.equal(clockTime('2026-11-23T21:30:00Z', tz), '4:30 PM');
  assert.equal(clockTime('2026-11-23T14:05:00Z', tz), '9:05 AM');
  assert.equal(clockTime('2026-11-23T05:00:00Z', tz), '12:00 AM');
  assert.equal(clockTime('2026-11-23T17:00:00Z', tz), '12:00 PM');
  assert.equal(clockTime(Date.parse('2026-11-24T04:59:00Z'), tz), '11:59 PM');
});

test('minutes after midnight read on a 12-hour clock, and the week grid marks whole hours short', () => {
  assert.equal(minutesTime(0), '12:00 AM');
  assert.equal(minutesTime(9 * 60 + 30), '9:30 AM');
  assert.equal(minutesTime(12 * 60), '12:00 PM');
  assert.equal(minutesTime(16 * 60 + 30), '4:30 PM');
  assert.equal(minutesTime(24 * 60), '12:00 AM');
  assert.equal(minutesTime(7 * 60, { short: true }), '7 AM');
  assert.equal(minutesTime(13 * 60, { short: true }), '1 PM');
  assert.equal(minutesTime(13 * 60 + 15, { short: true }), '1:15 PM');
});

test('no page formats a time in the device language, which could show a 24-hour clock', () => {
  const dir = new URL('../web/', import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.js'))) {
    const src = readFileSync(new URL(file, dir), 'utf8');
    assert.doesNotMatch(src, /toLocaleTimeString\((undefined|\[\])/, `${file} uses the device's clock style`);
  }
});
