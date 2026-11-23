import { addTask, enterPin, ensureMember, expect, test } from './fixtures.js';

test('the family screen ticks a kid’s task with their PIN', async ({ page, admin, devices }) => {
  const rosa = await ensureMember(admin, { name: 'Rosa', pin: '8642' });
  await addTask(admin, rosa, 'Water the plants');

  const screen = await devices.blank();
  await screen.goto('/');
  await screen.getByText('Use this as the family screen').click();
  await screen.getByLabel('Name for this screen').fill('Kitchen screen');
  await screen.getByRole('button', { name: 'Ask an admin' }).click();
  await expect(screen.getByRole('heading', { name: 'Waiting for an admin' })).toBeVisible();

  await page.goto('/');
  const waiting = page.locator('section', { has: page.getByRole('heading', { name: 'Waiting for you' }) });
  await waiting.locator('.item', { hasText: '“Kitchen screen” wants to be the family screen' }).getByRole('button', { name: 'Approve' }).click();
  await expect(waiting).toHaveCount(0);

  const rosaOnScreen = screen.locator('.kitchen-person', { hasText: 'Rosa' });
  const row = rosaOnScreen.getByRole('button', { name: /^Water the plants, by / });
  await expect(row).toHaveCSS('border-radius', '14px');
  expect((await row.boundingBox()).height).toBeGreaterThanOrEqual(56);
  await row.click();
  const pad = screen.getByRole('dialog', { name: 'Rosa, your PIN to tick it' });
  expect(await pad.getByRole('button', { name: '5', exact: true }).boundingBox()).toMatchObject({ width: 56, height: 56 });
  await enterPin(pad, '0000');
  await expect(pad.getByRole('alert')).toHaveText('Wrong PIN. 4 tries left.');
  await enterPin(pad, '8642');
  await expect(pad).toBeHidden();
  await expect(rosaOnScreen).toContainText('1 of 1 done');
  await rosaOnScreen.getByRole('button', { name: '✓ 1 done · show' }).click();
  await expect(rosaOnScreen.getByRole('button', { name: /^Water the plants, done\./ }).locator('.state-icon.state-done')).toBeVisible();
});
