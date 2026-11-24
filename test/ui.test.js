import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { layoutProps } from '../web/ui.js';

const css = readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');

test('a primitive puts its own class first and its options in custom properties', () => {
  assert.deepEqual(layoutProps('stack', { gap: '12px', class: 'needs', 'aria-label': 'Needs you' }), {
    tag: 'div', props: { 'aria-label': 'Needs you', class: 'stack needs', style: '--gap:12px' },
  });
  assert.deepEqual(layoutProps('autogrid', { min: '280px', style: 'margin:0' }).props.style, '--min:280px;margin:0');
  assert.deepEqual(layoutProps('lanes', { cols: 3, tag: 'section' }), { tag: 'section', props: { class: 'lanes', style: '--cols:3' } });
  assert.equal(layoutProps('cluster').props.style, null);
});

test('an option one primitive lacks stays an attribute, and an unknown primitive is refused', () => {
  assert.equal(layoutProps('stack', { cols: 2 }).props.cols, 2);
  assert.throws(() => layoutProps('masonry'), /Unknown layout primitive: masonry/);
});

test('every primitive has its class, reading its options with a default', () => {
  for (const [rule, reads] of [['.stack {', '--gap, var(--s2)'], ['.cluster {', 'flex-wrap: wrap'], ['.autogrid {', '--min, 260px'], ['.scroller {', 'overflow-x: auto'], ['.fill {', 'min-height: 0'], ['.lanes {', '--cols, 1'], ['.lane {', 'container: lane / inline-size']]) {
    const from = css.indexOf(`\n${rule}`);
    assert.notEqual(from, -1, rule);
    assert.ok(css.slice(from, css.indexOf('}', from)).includes(reads), rule);
  }
  // The phone Today's strips scroll as scrollers, without a component display of their own.
  assert.doesNotMatch(css, /\.dash-strip|\.dash-days\.scroll\b/);
});

test('lanes go one per kid up to three across, four as two by two, then three across in rows', async () => {
  const { laneCols } = await import('../web/ui.js');
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 9].map(laneCols), [1, 1, 2, 3, 2, 3, 3, 3]);
});
