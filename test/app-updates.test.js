import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appUpdatesPanel, updateLine } from '../web/app-updates.js';

test('a newer version offers Update, and says what to allow while Android waits', () => {
  assert.deepEqual(updateLine({ status: 'available', version: '0.1.80' }),
    { text: 'Version 0.1.80 is ready to install.', action: 'install', label: 'Update' });
  assert.deepEqual(updateLine({ status: 'available', version: '0.1.80', waitingForPermission: true }),
    { text: 'Allow Family Flow to install apps in Android’s settings, then come back here.', action: 'install', label: 'Update' });
});

test('a download shows its progress, and nothing can be pressed while it runs', () => {
  assert.deepEqual(updateLine({ status: 'downloading', version: '0.1.80', progress: 0.426 }), { text: 'Downloading version 0.1.80… 43%' });
  assert.deepEqual(updateLine({ status: 'downloading', version: '0.1.80' }), { text: 'Downloading version 0.1.80…' });
  assert.deepEqual(updateLine({ status: 'installing', version: '0.1.80' }), { text: 'Installing version 0.1.80…' });
  assert.deepEqual(updateLine({ status: 'checking' }), { text: 'Checking for updates…' });
});

test('a failed install retries the install, and a failed check checks again', () => {
  assert.deepEqual(updateLine({ status: 'failed', version: '0.1.80', error: 'The update failed: connection reset' }),
    { text: 'The update failed: connection reset', action: 'install', label: 'Try again' });
  assert.deepEqual(updateLine({ status: 'failed', error: 'Couldn’t check for updates: GitHub answered 403' }),
    { text: 'Couldn’t check for updates: GitHub answered 403', action: 'check', label: 'Check again' });
  assert.deepEqual(updateLine({ status: 'failed' }), { text: 'Couldn’t check for updates.', action: 'check', label: 'Check again' });
});

test('up to date, or not checked yet, offers a check', () => {
  assert.deepEqual(updateLine({ status: 'up_to_date' }), { text: 'This is the newest version.', action: 'check', label: 'Check for updates' });
  assert.deepEqual(updateLine({ status: 'idle' }), { text: '', action: 'check', label: 'Check for updates' });
  assert.deepEqual(updateLine(undefined), { text: '', action: 'check', label: 'Check for updates' });
});

test('outside the app there is no panel', async () => {
  assert.equal(await appUpdatesPanel(), null);
});
