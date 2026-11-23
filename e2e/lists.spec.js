import { ensureMember, expect, openSection, test } from './fixtures.js';

/** Adds an item. A redraw from the tab click or a live update can wipe the box, so it types again until the item shows. */
async function addItem(page, list, text, name) {
  await expect(async () => {
    await page.getByLabel(`Add to ${list}`).fill(text);
    await page.getByLabel(`Add to ${list}`).press('Enter');
    await expect(page.getByRole('button', { name: `Edit ${name}` })).toBeVisible({ timeout: 1000 });
  }).toPass();
}

test('a parent adds and ticks a shopping item', async ({ page }) => {
  await page.goto('/');
  await openSection(page, 'Lists');
  await page.getByRole('tab', { name: /^Shopping/ }).click();
  await addItem(page, 'Shopping', '2 avocados', 'avocados');

  const item = page.getByRole('button', { name: 'Edit avocados' });
  await expect(item).toContainText('2');
  await page.getByRole('checkbox', { name: 'Done: avocados' }).check();
  await expect(page.getByRole('checkbox', { name: 'Done: avocados' })).toHaveCount(0);
  await page.getByText(/^In the cart \(\d+\)$/).click();
  await expect(page.getByRole('checkbox', { name: 'Not done: avocados' })).toBeChecked();
});

test('a kid adds to the to-do list and a parent sees it live', async ({ page, admin, devices }) => {
  const pip = await ensureMember(admin, { name: 'Pip', pin: '5150' });
  await page.goto('/');
  await openSection(page, 'Lists');
  await page.getByRole('tab', { name: /^To-do/ }).click();

  const kid = await devices.as(pip);
  await kid.getByRole('button', { name: /^To-do/ }).click();
  await addItem(kid, 'To-do', 'Pack the swim bag', 'Pack the swim bag');
  await kid.getByRole('checkbox', { name: 'Done: Pack the swim bag' }).check();
  await expect(kid.getByText(/^Done \(\d+\)$/)).toBeVisible();

  await expect(page.getByText(/^Done \(\d+\)$/)).toBeVisible();
  await page.getByText(/^Done \(\d+\)$/).click();
  await expect(page.getByRole('checkbox', { name: 'Not done: Pack the swim bag' })).toBeChecked();
});
