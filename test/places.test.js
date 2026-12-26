import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isOnlineName, placeLink } from '../web/place.js';

const MAPS = 'https://www.google.com/maps/dir/?api=1&destination=';

test('a place opens Google Maps with directions to it', () => {
  assert.deepEqual(placeLink('Community pool'), { kind: 'place', href: `${MAPS}Community%20pool`, label: 'Community pool' });
  assert.deepEqual(placeLink('  Elm Street 12  '), { kind: 'place', href: `${MAPS}Elm%20Street%2012`, label: 'Elm Street 12' });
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
  assert.deepEqual(placeLink('https://meet.example.com/abc-defg'), { kind: 'url', href: 'https://meet.example.com/abc-defg', label: 'https://meet.example.com/abc-defg' });
  assert.deepEqual(placeLink(' http://example.com/call?id=7 '), { kind: 'url', href: 'http://example.com/call?id=7', label: 'http://example.com/call?id=7' });
  assert.equal(placeLink('HTTPS://Example.com').href, 'https://example.com/');
});

test('a link with any other scheme gets no link at all', () => {
  for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:msgbox', 'file:///etc/passwd', 'mailto:a@example.com']) {
    assert.equal(placeLink(bad), null, bad);
  }
});

test('an online event’s link wins over a map, named by its location or its host', () => {
  const link = 'https://zoom.example.com/j/123?pwd=abc';
  assert.deepEqual(placeLink('Zoom', link), { kind: 'url', href: link, label: 'Zoom' });
  assert.deepEqual(placeLink('Community pool', link), { kind: 'url', href: link, label: 'Community pool' });
  for (const blank of [null, '', '  ']) assert.deepEqual(placeLink(blank, link), { kind: 'url', href: link, label: 'zoom.example.com' });
  // A link that isn't http(s) is as good as none.
  assert.equal(placeLink('Community pool', 'javascript:alert(1)').kind, 'place');
  assert.equal(placeLink(null, 'javascript:alert(1)'), null);
});

test('a link written beside the name of a call opens; beside a real place it still gets directions', () => {
  assert.equal(placeLink('Zoom: https://zoom.example.com/j/1').href, 'https://zoom.example.com/j/1');
  assert.equal(placeLink('Online (https://meet.example.com/a)').href, 'https://meet.example.com/a');
  assert.equal(placeLink('Oak Street Dental https://dental.example.com').kind, 'place');
});

test('an online event with no link gets no map', () => {
  for (const name of ['Online', 'Zoom', 'Google Meet', 'Microsoft Teams Meeting', 'Online via Zoom', 'Reunión virtual', 'En línea']) {
    assert.deepEqual(placeLink(name), { kind: 'online', href: null, label: name });
  }
  for (const place of ['Community pool', 'Teams Sports Centre', 'Meeting room', 'Virtual Reality Arcade', '', null]) assert.equal(isOnlineName(place), false, place);
});

test('a location link is a 44px tap target', () => {
  const css = readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');
  const rule = css.slice(css.indexOf('a.where-link {'), css.indexOf('}', css.indexOf('a.where-link {')));
  assert.match(rule, /padding: 12px 0/);
  assert.match(rule, /line-height: 20px/);
});
