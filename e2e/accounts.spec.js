import { enterPin, ensureMember, expect, openSettings, test } from './fixtures.js';

test('an admin adds a member and approves their new device', async ({ page, devices }) => {
  await page.goto('/');
  await openSettings(page, 'Family');
  await expect(page).toHaveURL(/#settings\/family$/);
  await page.getByRole('button', { name: 'Add someone', exact: true }).click();
  const form = page.locator('form.subform');
  await form.getByLabel('Name', { exact: true }).fill('Juno');
  await form.getByLabel('Role').selectOption('kid');
  await form.getByLabel('4-digit PIN').fill('3141');
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('article', { name: 'Juno' })).toContainText('Kid');

  // A second device is its own browser, with no cookies. It sees no names, only a code to show.
  const tablet = await devices.blank();
  await tablet.goto('/');
  await expect(tablet.getByRole('heading', { name: 'Welcome to Family Flow' })).toBeVisible();
  await expect(tablet.getByText('Juno')).toHaveCount(0);
  await tablet.getByLabel('Name for this device').fill('Juno tablet');
  await tablet.getByRole('button', { name: 'Ask to join' }).click();
  await expect(tablet.getByRole('heading', { name: 'Show this code to an admin' })).toBeVisible();
  const code = (await tablet.locator('.join-code').textContent()).replace(/\s/g, '');
  expect(code).toMatch(/^\d{6}$/);

  await openSettings(page, 'Devices');
  await expect(page).toHaveURL(/#settings\/devices$/);
  await page.getByRole('button', { name: 'Add a device', exact: true }).click();
  const pairForm = page.getByRole('form', { name: 'Add a device' });
  // A wrong code is refused, and nothing is approved.
  await pairForm.getByLabel('Code on the new device').fill(code === '000000' ? '111 111' : '000 000');
  await pairForm.getByRole('checkbox', { name: 'Juno' }).check();
  await pairForm.getByRole('button', { name: 'Approve' }).click();
  await expect(pairForm.getByRole('alert')).toHaveText('No device is showing that code. Check it, or ask for a new one.');
  // Nobody ticked is refused too.
  await pairForm.getByRole('checkbox', { name: 'Juno' }).uncheck();
  await pairForm.getByLabel('Code on the new device').fill(`${code.slice(0, 3)} ${code.slice(3)}`);
  await pairForm.getByRole('button', { name: 'Approve' }).click();
  await expect(pairForm.getByRole('alert')).toHaveText('Pick who uses it, or make it the family screen or a wall display.');
  // While it waits, the tablet's own calls see no one.
  expect((await tablet.request.get('/api/v1/members')).status()).toBe(401);
  expect(await (await tablet.request.get('/api/v1/session')).json()).toMatchObject({ household: null, members: [] });
  await pairForm.getByRole('checkbox', { name: 'Juno' }).check();
  await pairForm.getByRole('button', { name: 'Approve' }).click();
  const row = page.getByRole('region', { name: 'Devices' }).locator('.dev-row', { hasText: 'Juno tablet' });
  await expect(row).toContainText('Juno');
  await row.getByRole('button', { name: 'Manage Juno tablet' }).click();
  await expect(page.getByRole('form', { name: 'Juno tablet' })).toContainText('Can use it');
  await page.getByRole('form', { name: 'Juno tablet' }).getByRole('button', { name: 'Close' }).click();

  // The tablet notices the approval by itself and shows Juno.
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
