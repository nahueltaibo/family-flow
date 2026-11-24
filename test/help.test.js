import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HELP_PAGES, helpFor } from '../web/help.js';
import { KID_SECTIONS, sectionsFor } from '../web/layout.js';

test('Help is in every menu, and Settings stays last for an admin', () => {
  for (const role of ['admin', 'parent']) assert.ok(sectionsFor(role).some((s) => s.key === 'help'), role);
  assert.equal(sectionsFor('admin').at(-1).key, 'settings');
  assert.ok(KID_SECTIONS.some((s) => s.key === 'help'));
});

test('each help page has a unique key, a known group, and steps', () => {
  const keys = HELP_PAGES.map((p) => p.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const p of HELP_PAGES) {
    assert.match(p.key, /^[a-z-]+$/, p.key);
    assert.ok(['start', 'day', 'kids'].includes(p.group), p.key);
    assert.ok(p.title && p.line && p.steps.length >= 3, p.key);
    assert.ok(p.roles.length && p.roles.every((r) => ['admin', 'parent', 'kid'].includes(r)), p.key);
  }
});

test('a kid sees only the kid pages, and a parent never sees the admin’s', () => {
  const keys = (role) => helpFor(role).map((p) => p.key);
  assert.deepEqual(keys('kid'), ['tick', 'job-board', 'spend']);
  assert.ok(helpFor('kid').every((p) => p.group === 'kids'));
  // Adding people and devices is in Settings, which only an admin opens.
  for (const key of ['add-someone', 'add-device', 'family-screen']) assert.ok(!keys('parent').includes(key), key);
  assert.ok(keys('parent').includes('add-task') && keys('parent').includes('tick'));
  assert.equal(helpFor('admin').length, HELP_PAGES.length);
  assert.deepEqual(helpFor('nobody'), []);
});
