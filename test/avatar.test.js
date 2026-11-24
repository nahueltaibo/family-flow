import assert from 'node:assert/strict';
import { test } from 'node:test';
import { avatarLetters, avatarText, initials, useMembers } from '../web/dom.js';

test('a one-word name shows its first two letters, the first capitalized', () => {
  assert.equal(initials('Mia'), 'Mi');
  assert.equal(initials('Max'), 'Ma');
  assert.equal(initials('MIA'), 'Mi');
  assert.equal(initials('zoe'), 'Zo');
  assert.equal(initials('  Ivy  '), 'Iv');
});

test('a name of two or more words shows the first and last initials', () => {
  assert.equal(initials('Mary Ann'), 'MA');
  assert.equal(initials('mary ann'), 'MA');
  assert.equal(initials('Anne-Marie'), 'AM');
  assert.equal(initials('Mary Ann Lee'), 'ML');
});

test('short and one-letter names show what they have', () => {
  assert.equal(initials('Al'), 'Al');
  assert.equal(initials('J'), 'J');
  assert.equal(initials('J R'), 'JR');
});

test('emoji are skipped when a name has letters, and shown when it has none', () => {
  assert.equal(initials('🦊 Fox'), 'Fo');
  assert.equal(initials('Fox 🦊'), 'Fo');
  assert.equal(initials('🦊'), '🦊');
  // A family emoji is one grapheme of several code points.
  assert.equal(initials('👨‍👩‍👧'), '👨‍👩‍👧');
  assert.equal(initials(''), '?');
});

test('letters are counted as graphemes, so accents and other scripts stay whole', () => {
  assert.equal(initials('Élodie'), 'Él');
  // "E" with a combining acute accent is one letter, not two.
  assert.equal(initials('Émile'), 'Ém');
  assert.equal(initials('李明'), '李明');
  assert.equal(initials('さくら'), 'さく');
  assert.equal(initials('अनु'), 'अनु');
  assert.equal(initials('Ольга'), 'Ол');
  assert.equal(initials('ömer'), 'Öm');
});

test('kids whose names start with the same letter get different letters', () => {
  const letters = avatarLetters([{ id: 'a', name: 'Mia' }, { id: 'b', name: 'Max' }]);
  assert.equal(letters.get('a'), 'Mi');
  assert.equal(letters.get('b'), 'Ma');
});

test('when two members would still match, the later one takes the next letter that tells them apart', () => {
  const letters = avatarLetters([{ id: 'a', name: 'Max' }, { id: 'b', name: 'Maxine' }, { id: 'c', name: 'Mary Ann' }]);
  assert.equal(letters.get('a'), 'Ma');
  assert.equal(letters.get('b'), 'Mx');
  // "MA" and "Ma" read the same, so Mary Ann moves on too.
  assert.equal(letters.get('c'), 'Mr');
});

test('a fallback never lands on letters another member shows naturally', () => {
  // Mxyz's natural letters are "Mx", so Maxine skips to "Mi".
  const letters = avatarLetters([{ id: 'a', name: 'Max' }, { id: 'b', name: 'Maxine' }, { id: 'c', name: 'Mxyz' }]);
  assert.deepEqual([...letters.values()], ['Ma', 'Mi', 'Mx']);
});

test('identical names differ too, until a name runs out of letters', () => {
  assert.deepEqual([...avatarLetters([{ id: 'a', name: 'Sam' }, { id: 'b', name: 'Sam' }]).values()], ['Sa', 'Sm']);
  // Nothing left to swap in, so colour alone tells two Als apart.
  assert.deepEqual([...avatarLetters([{ id: 'a', name: 'Al' }, { id: 'b', name: 'Al' }]).values()], ['Al', 'Al']);
});

test('an avatar shows the member’s own emoji first, then the household letters', () => {
  useMembers([{ id: 'a', name: 'Max' }, { id: 'b', name: 'Maxine' }]);
  assert.equal(avatarText({ id: 'b', name: 'Maxine' }), 'Mx');
  assert.equal(avatarText({ id: 'b', name: 'Maxine', avatar: '🦊' }), '🦊');
  // Someone the page hasn't loaded yet still gets their own letters.
  assert.equal(avatarText({ id: 'z', name: 'Leo' }), 'Le');
  useMembers([]);
});
