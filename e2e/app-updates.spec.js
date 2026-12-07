import { ensureMember, expect, test } from './fixtures.js';

// Stands in for the Android app's update questions. The first check finds 0.1.80;
// the first install needs Android's permission, and the second one starts the download.
const fakeApp = () => {
  let update = { status: 'idle', waitingForPermission: false };
  window.FamilyFlowApp = {
    onmessage: null,
    postMessage(data) {
      const { id, op } = JSON.parse(data);
      if (op === 'update-check') update = { status: 'available', version: '0.1.80', waitingForPermission: false };
      if (op === 'update-install') {
        update = update.waitingForPermission
          ? { status: 'downloading', version: '0.1.80', progress: 0.5, waitingForPermission: false }
          : { ...update, waitingForPermission: true };
      }
      const reply = op === 'app' || op.startsWith('update-') ? { version: '0.1.79', update } : { permission: 'denied', token: 'e2e-token-0123456789-abcdefghij' };
      setTimeout(() => this.onmessage({ data: JSON.stringify({ id, ...reply }) }), 0);
    },
  };
};

const phone = { viewport: { width: 390, height: 844 } };

let fern;
test.beforeEach(async ({ admin }) => {
  fern = await ensureMember(admin, { name: 'Fern', pin: '7351' });
});

test('in the app a kid checks for an update and installs it from Notifications', async ({ devices }) => {
  const kid = await devices.as(fern, phone);
  await kid.context().addInitScript(fakeApp);
  await kid.reload();
  await kid.getByRole('button', { name: /^Notifications/ }).click();

  const panel = kid.getByRole('region', { name: 'App updates' });
  await expect(panel).toContainText('Family Flow app 0.1.79');
  await panel.getByRole('button', { name: 'Check for updates' }).click();
  await expect(panel.getByRole('status')).toHaveText('Version 0.1.80 is ready to install.');

  // Android hasn't allowed installs yet: the page says what to do, and Update tries again.
  await panel.getByRole('button', { name: 'Update' }).click();
  await expect(panel.getByRole('status')).toHaveText('Allow Family Flow to install apps in Android’s settings, then come back here.');
  await panel.getByRole('button', { name: 'Update' }).click();
  await expect(panel.getByRole('status')).toHaveText('Downloading version 0.1.80… 50%');
  await expect(panel.getByRole('button')).toHaveCount(0);
});

test('a browser never shows the app’s updates', async ({ page }) => {
  await page.setViewportSize(phone.viewport);
  await page.goto('/#notifications');
  await expect(page.getByRole('region', { name: 'Notification settings' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'App updates' })).toHaveCount(0);
});

// An app that answers every update question with one fixed state, or with an error like an older app.
const fixedApp = (reply) => {
  window.FamilyFlowApp = {
    onmessage: null,
    postMessage(data) {
      const { id } = JSON.parse(data);
      setTimeout(() => this.onmessage({ data: JSON.stringify({ id, ...reply }) }), 0);
    },
  };
};

test('a failed install offers Try again', async ({ page }) => {
  await page.setViewportSize(phone.viewport);
  await page.context().addInitScript(fixedApp, { version: '0.1.79', update: { status: 'failed', version: '0.1.80', error: 'Android didn’t install the update: INSTALL_FAILED_UPDATE_INCOMPATIBLE' } });
  await page.goto('/#notifications');
  const panel = page.getByRole('region', { name: 'App updates' });
  await expect(panel.getByRole('status')).toHaveText('Android didn’t install the update: INSTALL_FAILED_UPDATE_INCOMPATIBLE');
  await expect(panel.getByRole('button')).toHaveText('Try again');
});

test('a failed check offers Check again', async ({ page }) => {
  await page.setViewportSize(phone.viewport);
  await page.context().addInitScript(fixedApp, { version: '0.1.79', update: { status: 'failed', error: 'Couldn’t check for updates: GitHub answered 403' } });
  await page.goto('/#notifications');
  const panel = page.getByRole('region', { name: 'App updates' });
  await expect(panel.getByRole('status')).toHaveText('Couldn’t check for updates: GitHub answered 403');
  await expect(panel.getByRole('button')).toHaveText('Check again');
});

test('an app too old to know about updates shows no panel', async ({ page }) => {
  await page.setViewportSize(phone.viewport);
  await page.context().addInitScript(fixedApp, { error: 'Unknown question: app' });
  await page.goto('/#notifications');
  await expect(page.getByRole('region', { name: 'Notification settings' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'App updates' })).toHaveCount(0);
});
