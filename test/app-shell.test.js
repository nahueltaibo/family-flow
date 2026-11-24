import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { summarize } from '../web/tasks.js';
import { testApp } from './helpers.js';

test('the app can be installed: manifest, icons and worker are served', async () => {
  const { app } = testApp();
  const manifest = await app.inject('/manifest.webmanifest');
  assert.equal(manifest.statusCode, 200);
  assert.match(manifest.headers['content-type'], /application\/manifest\+json/);
  const body = manifest.json();
  assert.equal(body.display, 'standalone');
  assert.ok(body.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
  for (const icon of body.icons) {
    const res = await app.inject(icon.src);
    assert.equal(res.statusCode, 200, icon.src);
    assert.match(res.headers['content-type'], /image\/png/);
  }
  assert.equal((await app.inject('/icons/apple-touch-icon.png')).statusCode, 200);

  const worker = await app.inject('/sw.js');
  assert.equal(worker.statusCode, 200);
  assert.equal(worker.headers['cache-control'], 'no-cache');

  // Every file of the app revalidates, so a deploy reaches phones on the next load.
  for (const path of ['/', '/app.js', '/dom.js', '/tokens.css', '/styles.css']) {
    assert.equal((await app.inject(path)).headers['cache-control'], 'no-cache', path);
  }

  const page = (await app.inject('/')).body;
  assert.match(page, /rel="manifest"/);
  assert.match(page, /apple-touch-icon/);
});

test('the worker caches only files that exist, and never the API', async () => {
  const { app } = testApp();
  const source = fs.readFileSync(new URL('../web/sw.js', import.meta.url), 'utf8');
  const shell = JSON.parse(source.match(/const SHELL = (\[.*?\]);/)[1].replace(/'/g, '"'));
  for (const path of shell) assert.equal((await app.inject(path)).statusCode, 200, path);
  assert.ok(!shell.some((p) => p.startsWith('/api/')));
  assert.match(source, /pathname\.startsWith\('\/api\/'\)\) return;/);
});

test('the Today summary counts done, waiting and missed', () => {
  const task = (state, extra = {}) => ({ state, review: null, ...extra });
  const s = summarize([
    task('done'),
    task('done', { review: 'pending' }),
    task('open'),
    task('missed'),
    task('upcoming'),
    task('open', { kind: 'optional' }),
  ]);
  assert.deepEqual(s, { total: 5, done: 2, waiting: 1, missed: 1 });
  assert.deepEqual(summarize([]), { total: 0, done: 0, waiting: 0, missed: 0 });
});
