import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const read = (file) => readFileSync(new URL(`../web/${file}`, import.meta.url), 'utf8');
const css = read('styles.css');
const tokens = read('tokens.css');
const display = read('display.css');
const webDir = new URL('../web/', import.meta.url);
const scripts = readdirSync(webDir).filter((f) => f.endsWith('.js')).map((f) => readFileSync(new URL(f, webDir), 'utf8')).join('\n');

const declared = (text) => new Set([...text.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
const block = (start, text = css) => {
  const from = text.indexOf(start);
  assert.notEqual(from, -1, `missing ${start}`);
  return text.slice(from, text.indexOf('}', from));
};

test('every custom property the stylesheets read is set somewhere', () => {
  // Some are set at runtime, like a person's colour in --who. One read with a fallback, like a primitive's --gap, needs no setter.
  for (const [name, sheet] of [['styles.css', css], ['display.css', display]]) {
    const set = new Set([...declared(tokens), ...declared(sheet), ...[...scripts.matchAll(/(--[a-z0-9-]+)/g)].map((m) => m[1])]);
    const missing = [...new Set([...`${tokens}${sheet}`.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((m) => m[1]))].filter((v) => !set.has(v));
    assert.deepEqual(missing, [], name);
  }
});

test('the app and the wall display read one token file', () => {
  for (const [page, sheet] of [['index.html', 'styles.css'], ['display.html', 'display.css']]) {
    const html = read(page);
    assert.ok(html.indexOf('href="/tokens.css"') !== -1 && html.indexOf('href="/tokens.css"') < html.indexOf(`href="/${sheet}"`), page);
  }
  // Neither stylesheet keeps its own copy of a colour, a font or a type step.
  for (const name of ['--surface', '--ink', '--accent', '--points', '--font-sans', '--step-0', '--radius-md', '--tap']) {
    assert.ok(declared(tokens).has(name), name);
    assert.ok(!declared(css).has(name) && !declared(display).has(name), name);
  }
});

test('six type steps, each with a px size for browsers without container units', () => {
  const base = block('--font-sans:', tokens);
  assert.deepEqual([...base.matchAll(/(--step-[-0-9]+):/g)].map((m) => m[1]), ['--step--1', '--step-0', '--step-1', '--step-2', '--step-3', '--step-4']);
  const fluid = tokens.slice(tokens.indexOf('@supports (width: 1cqi)'));
  for (const step of ['--step-1', '--step-2', '--step-3', '--step-4', '--gutter']) assert.match(fluid, new RegExp(`${step}: clamp\\(`), step);
  // No literal font size is left on Today's headings and clock.
  for (const rule of ['.dash-h2 {', '.dash-clock {', '.dash-temp {', '\n.kidc-head b {']) assert.match(block(rule), /var\(--step-/, rule);
});

test('Today uses the tighter spacing defaults', () => {
  assert.match(block('--font-sans:', tokens), /--card-pad: var\(--s3\);\s+--card-gap: var\(--s2\);\s+--lane-pad: var\(--s2\);\s+--row-gap: 6px;/);
  assert.match(block('.dash-panel {'), /padding: var\(--card-pad\)/);
  assert.match(block('\n.lane {'), /gap: var\(--row-gap\); padding: var\(--lane-pad\)/);
});

test('a theme picked on the device sets every colour the system theme does', () => {
  const light = declared(block(':root, :root[data-theme="light"] {', tokens));
  const dark = declared(block('@media (prefers-color-scheme: dark)', tokens));
  const colours = [...light].filter((name) => dark.has(name));
  assert.ok(colours.includes('--points') && colours.includes('--surface-sunken'));
  const forced = declared(block(':root[data-theme="dark"] {', tokens));
  assert.deepEqual(colours.filter((name) => !forced.has(name)), []);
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
  assert.match(block('--font-sans:', tokens), /--tap: 44px/);
  assert.doesNotMatch(css, /--tap-kid|--tap-adult/);
  assert.ok(block('.tile .go {').includes('height: var(--tap)'));
  assert.match(block('.kid-item {'), /min-height: 52px/);
  assert.match(block('.kid-rail .kid-item {'), /min-height: 56px/);
  assert.ok(block('.kid-tabs .kid-item[aria-current="page"] .kid-emoji {').includes('background: var(--accent-soft)'));
  assert.ok(block('.kid-rail .kid-item[aria-current="page"] {').includes('background: var(--accent-soft)'));
  assert.ok(block('.side-nav a[aria-current="page"] {').includes('background:'));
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

test('one shell for every role: bars are rows and columns of a grid, never fixed boxes', () => {
  assert.match(block(':root {'), /--rail: 88px;/);
  assert.match(block('.frame {'), /grid-template-rows: minmax\(0, 1fr\) auto/);
  // One rail width for every role and window: no labelled menu, no toggle to show one.
  assert.match(block('.frame.with-nav {'), /grid-template-columns: var\(--rail\) minmax\(0, 1fr\)/);
  assert.doesNotMatch(css, /--side:|menu-folded|side-toggle/);
  for (const bar of ['.tabbar {', '.kid-tabs {']) {
    assert.match(block(bar), /position: sticky; bottom: 0/, bar);
    assert.doesNotMatch(block(bar), /position: fixed|left: 0|right: 0/, bar);
  }
  // No page padding left over for a fixed bar to sit in.
  assert.doesNotMatch(css, /with-tabbar|with-kid-tabs|kid-rail-on|kid-shell/);
});

test('the wall display shows a lane per kid, up to three across, and a lane never scrolls', () => {
  const lanes = block('.tasks .lanes {', display);
  assert.match(lanes, /grid-template-columns: repeat\(var\(--cols, 1\), minmax\(0, 1fr\)\)/);
  assert.match(lanes, /grid-auto-rows: minmax\(0, 1fr\)/);
  assert.match(block('.lane {', display), /overflow: hidden/);
  assert.match(read('display.js'), /const laneCols = \(n\) => \(n <= 3 \? Math.max\(n, 1\) : Math.min\(3, Math.ceil\(n \/ 2\)\)\);/);
  // The Pi's browser may lack container units and clamp(), so the display keeps px sizes.
  assert.doesNotMatch(display, /clamp\(|cqi|var\(--step-/);
});
