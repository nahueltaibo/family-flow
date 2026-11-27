import { ensureMember, expect, test } from './fixtures.js';

// Stands in for the Android app: the page talks to FamilyFlowApp, which answers
// like the app would. Android allows notifications once the page asks to enable them.
const fakeApp = () => {
  window.FamilyFlowApp = {
    onmessage: null,
    postMessage(data) {
      const { id, op } = JSON.parse(data);
      if (op === 'enable') localStorage.setItem('fake.allowed', '1');
      const permission = localStorage.getItem('fake.allowed') ? 'granted' : 'denied';
      setTimeout(() => this.onmessage({ data: JSON.stringify({ id, permission, token: 'e2e-token-0123456789-abcdefghij' }) }), 0);
    },
  };
};

const phone = { viewport: { width: 390, height: 844 } };

let fern;
test.beforeEach(async ({ admin }) => {
  fern = await ensureMember(admin, { name: 'Fern', pin: '7351' });
});

test('in the app a kid turns on notifications from Today, and can turn them off again', async ({ devices }) => {
  const kid = await devices.as(fern, phone);
  await kid.context().addInitScript(fakeApp);
  await kid.reload();
  const nudge = kid.getByRole('region', { name: 'Notifications on this phone' });
  await expect(nudge).toContainText('Get a buzz when new tasks show up.');
  await nudge.getByRole('button', { name: 'Turn on' }).click();
  await expect(nudge).toHaveCount(0);

  await kid.getByRole('button', { name: /^Notifications/ }).click();
  await kid.getByRole('button', { name: 'Turn off notifications on this phone' }).click();
  await expect(kid.getByRole('button', { name: 'Turn on notifications on this phone' })).toBeVisible();
});

test('a parent can say not now, and a browser never sees the card', async ({ page, devices }) => {
  const browser = await devices.as(fern, phone);
  await expect(browser.getByRole('heading', { name: /^My tasks/ })).toBeVisible();
  await expect(browser.getByRole('region', { name: 'Notifications on this phone' })).toHaveCount(0);

  await page.setViewportSize(phone.viewport);
  await page.context().addInitScript(fakeApp);
  await page.goto('/#today');
  const nudge = page.getByRole('region', { name: 'Notifications on this phone' });
  await expect(nudge).toContainText('Get a buzz when something needs you.');
  await nudge.getByRole('button', { name: 'Not now' }).click();
  await expect(nudge).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Sections' })).toBeVisible();
  await expect(nudge).toHaveCount(0);
});
