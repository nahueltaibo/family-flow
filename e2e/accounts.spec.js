import { enterPin, ensureMember, expect, openSection, test } from './fixtures.js';

test('an admin adds a member and approves their new device', async ({ page, devices }) => {
  await page.goto('/');
  await openSection(page, 'Family and devices');
  await page.getByRole('button', { name: 'Add someone' }).click();
  const form = page.locator('form.subform');
  await form.getByLabel('Name', { exact: true }).fill('Juno');
  await form.getByLabel('Role').selectOption('kid');
  await form.getByLabel('4-digit PIN').fill('3141');
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  const family = page.locator('section', { has: page.getByRole('heading', { name: 'Family', exact: true }) });
  await expect(family.locator('.item', { hasText: 'Juno' })).toContainText('Kid');

  // A second device is its own browser, with no cookies.
  const tablet = await devices.blank();
  await tablet.goto('/');
  await tablet.getByRole('button', { name: /Juno/ }).click();
  await tablet.getByLabel('Name for this device').fill('Juno tablet');
  await tablet.getByRole('button', { name: 'Ask for access' }).click();
  await expect(tablet.getByRole('button', { name: /Juno/ })).toContainText('Waiting for an admin');

  const waiting = page.locator('section', { has: page.getByRole('heading', { name: 'Waiting for you' }) });
  await waiting.locator('.item', { hasText: 'Juno on “Juno tablet”' }).getByRole('button', { name: 'Approve' }).click();
  await expect(waiting).toHaveCount(0);

  // The tablet hears about the approval live.
  await expect(tablet.getByRole('button', { name: /Juno/ })).toContainText('Enter PIN');
  await tablet.getByRole('button', { name: /Juno/ }).click();
  await enterPin(tablet, '3141');
  await expect(tablet.getByRole('heading', { name: 'Hi, Juno' })).toBeVisible();
});

test('PIN sign-in refuses a wrong PIN, then lets the right one in', async ({ admin, devices }) => {
  const theo = await ensureMember(admin, { name: 'Theo', role: 'parent', pin: '7272' });
  const phone = await devices.as(theo, { signIn: false });
  await phone.getByRole('button', { name: /Theo/ }).click();
  await expect(phone.getByRole('heading', { name: 'Hi, Theo' })).toBeVisible();

  await enterPin(phone, '1111');
  await expect(phone.getByRole('alert')).toHaveText('Wrong PIN. 4 tries left.');
  await expect(phone.locator('.dot.on')).toHaveCount(0);

  await enterPin(phone, '7272');
  await expect(phone.getByRole('heading', { name: 'Hi, Theo' })).toBeVisible();
  await expect(phone.getByRole('button', { name: 'Sign out' })).toBeVisible();
});
