import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');
const webDir = new URL('../web/', import.meta.url);
const scripts = readdirSync(webDir).filter((f) => f.endsWith('.js')).map((f) => readFileSync(new URL(f, webDir), 'utf8')).join('\n');

const declared = (text) => new Set([...text.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
const block = (start) => {
  const from = css.indexOf(start);
  assert.notEqual(from, -1, `missing ${start}`);
  return css.slice(from, css.indexOf('}', from));
};

test('every custom property the stylesheet reads is set somewhere', () => {
  // Some are set at runtime, like a person's colour in --who.
  const set = new Set([...declared(css), ...[...scripts.matchAll(/(--[a-z0-9-]+)/g)].map((m) => m[1])]);
  const missing = [...new Set([...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]))].filter((name) => !set.has(name));
  assert.deepEqual(missing, []);
});

test('a theme picked on the device sets every colour the system theme does', () => {
  const light = declared(block(':root {'));
  const dark = declared(block('@media (prefers-color-scheme: dark)'));
  const colours = [...light].filter((name) => dark.has(name));
  assert.ok(colours.includes('--points') && colours.includes('--surface-sunken'));
  for (const theme of [':root[data-theme="light"]', ':root[data-theme="dark"]']) {
    const forced = declared(block(theme));
    assert.deepEqual(colours.filter((name) => !forced.has(name)), [], theme);
  }
});

test('stars use the points colours', () => {
  for (const rule of ['.stars-chip {', '.reward {', '.balance {']) {
    const body = block(rule);
    assert.match(body, /background: var\(--points-soft\)/, rule);
    assert.match(body, /color: var\(--points\)/, rule);
  }
});

test('no weight heavier than the fonts we load', () => {
  assert.doesNotMatch(css, /font-weight:\s*(700|800|900|bold)/);
  assert.doesNotMatch(css, /font:\s*(700|800|900|bold)\s/);
});

test('kids get the same tap size as everyone, and the current menu item is more than colour', () => {
  assert.match(block(':root {'), /--tap: 44px/);
  assert.doesNotMatch(css, /--tap-kid|--tap-adult/);
  assert.ok(block('.tile .go {').includes('height: var(--tap)'));
  assert.match(block('.kid-item {'), /min-height: 52px/);
  assert.match(block('.kid-rail .kid-item {'), /min-height: 56px/);
  assert.ok(block('.kid-tabs .kid-item[aria-current="page"] .kid-emoji {').includes('background: var(--accent-soft)'));
  assert.ok(block('.kid-rail .kid-item[aria-current="page"] {').includes('background: var(--accent-soft)'));
  assert.ok(block('.kid-shell {').includes('grid-template-columns: var(--kid-rail)'));
});

test('nothing can make the page wider than the window', () => {
  assert.match(block('html {'), /overflow-x: clip/);
  // Text in a cell wraps; a no-wrap label gets an ellipsis.
  assert.match(block('.t {'), /min-width: 0; overflow-wrap: anywhere/);
  assert.match(block('.clip {'), /text-overflow: ellipsis/);
  assert.match(block('.tk-body b {'), /overflow-wrap: anywhere/);
  // The kid header wraps its buttons under the greeting instead of pushing past the edge.
  assert.match(block('.narrow-head {'), /flex-wrap: wrap/);
  // Strips scroll inside their own box: a negative side margin would poke past the page padding.
  assert.doesNotMatch(css, /margin: 0 -\d+px/);
});
