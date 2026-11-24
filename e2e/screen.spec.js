import { ADMIN, addJob, addTask, call, enterPin, ensureMember, expect, openSection, test } from './fixtures.js';

test('the family screen ticks a kid’s task with their PIN', async ({ page, admin, devices }) => {
  const rosa = await ensureMember(admin, { name: 'Rosa', pin: '8642' });
  await addTask(admin, rosa, 'Water the plants');
  await addJob(admin, [rosa], 'Dust the shelves', { stars: 8, requiredFirst: false });

  const screen = await devices.blank();
  await screen.goto('/');
  await screen.getByLabel('Name for this device').fill('Kitchen screen');
  await screen.getByRole('button', { name: 'Ask to join' }).click();
  const code = (await screen.locator('.join-code').textContent()).replace(/\s/g, '');

  await page.goto('/');
  await openSection(page, 'Family and devices');
  const devicesPanel = page.locator('section', { has: page.getByRole('heading', { name: 'Devices', exact: true }) });
  await devicesPanel.getByRole('button', { name: 'Add a device' }).click();
  const pairForm = devicesPanel.locator('form.subform');
  await pairForm.getByLabel('Code on the new device').fill(code);
  await pairForm.getByRole('checkbox', { name: /The family screen/ }).check();
  await expect(pairForm.getByRole('checkbox', { name: 'Rosa' })).toBeDisabled();
  await pairForm.getByRole('button', { name: 'Approve' }).click();
  await expect(devicesPanel.locator('.device', { hasText: 'Kitchen screen' })).toContainText('Family screen');

  // The Job board sits where the shopping list was, so kids see the extra stars.
  const board = screen.locator('.kitchen-board');
  await expect(board.getByRole('heading', { name: /^🧰 Job board · \d+ open$/ })).toBeVisible();
  await expect(board.locator('.kitchen-job', { hasText: 'Dust the shelves' })).toContainText('★ 8');
  await expect(screen.getByPlaceholder('Add to the list')).toHaveCount(0);

  const rosaOnScreen = screen.locator('.kitchen-person', { hasText: 'Rosa' });
  const row = rosaOnScreen.getByRole('button', { name: /^Water the plants, until 11:59 PM/ });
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

test('on the family screen a parent marks a missed task done with their PIN', async ({ admin, devices }) => {
  const bramble = await ensureMember(admin, { name: 'Bramble', pin: '6174' });
  const date = (await call(admin, 'GET', '/tasks')).today;
  await call(admin, 'POST', '/tasks', {
    memberId: bramble.id, date, title: 'Hang the coat', icon: '🧥', showAt: '00:00', expiresAt: '02:00', reward: { amount: 2 }, needsApproval: false,
  });
  const screen = await devices.screen('Hall screen');
  const person = screen.locator('.kitchen-person', { hasText: 'Bramble' });
  const row = person.getByRole('button', { name: /^Hang the coat, missed\./ });
  await row.click({ button: 'right' });
  const sheet = screen.getByRole('dialog', { name: 'Parent options' });
  await sheet.getByRole('button', { name: 'Mark done for Bramble' }).click();
  // With more than one parent the sheet asks who first.
  const dana = sheet.getByRole('button', { name: 'Dana' });
  if (await dana.isVisible()) await dana.click();
  const pad = screen.getByRole('dialog', { name: 'Dana, your PIN to mark done for Bramble' });
  await enterPin(pad, ADMIN.pin);
  await expect(pad).toBeHidden();
  await expect(person).toContainText('1 of 1 done');
});
