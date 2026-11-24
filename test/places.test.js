import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { placeLink } from '../web/dom.js';

const MAPS = 'https://www.google.com/maps/dir/?api=1&destination=';

test('a place opens Google Maps with directions to it', () => {
  assert.deepEqual(placeLink('Community pool'), { kind: 'place', href: `${MAPS}Community%20pool` });
  assert.deepEqual(placeLink('  Elm Street 12  '), { kind: 'place', href: `${MAPS}Elm%20Street%2012` });
});

test('special characters in a place are encoded, so they stay part of the destination', () => {
  const href = placeLink('Café & Co, 5th Ave #2 / Room 3?x=1').href;
  assert.equal(href, `${MAPS}Caf%C3%A9%20%26%20Co%2C%205th%20Ave%20%232%20%2F%20Room%203%3Fx%3D1`);
  assert.equal(new URL(href).searchParams.get('destination'), 'Café & Co, 5th Ave #2 / Room 3?x=1');
  assert.equal(placeLink('<b>Gym</b> "north"').href, `${MAPS}%3Cb%3EGym%3C%2Fb%3E%20%22north%22`);
  assert.equal(placeLink('Room 3: Gym').kind, 'place');
});

test('an empty or blank location gets no link', () => {
  for (const blank of [null, undefined, '', '   ', '\n\t']) assert.equal(placeLink(blank), null);
});

test('an http or https location links to itself', () => {
  assert.deepEqual(placeLink('https://meet.example.com/abc-defg'), { kind: 'url', href: 'https://meet.example.com/abc-defg' });
  assert.deepEqual(placeLink(' http://example.com/call?id=7 '), { kind: 'url', href: 'http://example.com/call?id=7' });
  assert.equal(placeLink('HTTPS://Example.com').href, 'https://example.com/');
});

test('a link with any other scheme gets no link at all', () => {
  for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:msgbox', 'file:///etc/passwd', 'mailto:a@example.com']) {
    assert.equal(placeLink(bad), null, bad);
  }
});

test('the shared screen keeps locations as plain text', () => {
  const screen = readFileSync(new URL('../web/screen.js', import.meta.url), 'utf8');
  assert.match(screen, /eventsPanel\(d, \{ screen: true \}\)/);
  const today = readFileSync(new URL('../web/today.js', import.meta.url), 'utf8');
  assert.match(today, /plain: screen/);
});

test('a location link is a 44px tap target', () => {
  const css = readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');
  const rule = css.slice(css.indexOf('a.where-link {'), css.indexOf('}', css.indexOf('a.where-link {')));
  assert.match(rule, /padding: 12px 0/);
  assert.match(rule, /line-height: 20px/);
});
