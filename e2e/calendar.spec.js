import { expect, openSection, test } from './fixtures.js';

test('a parent adds an event', async ({ page }) => {
  await page.goto('/');
  await openSection(page, 'Calendar');
  await page.getByRole('button', { name: 'Add an event', exact: true }).click();
  const form = page.locator('form.subform');
  await form.getByLabel('What', { exact: true }).fill('Swim lesson');
  await form.getByLabel('Where', { exact: true }).fill('Community pool');
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(form).toBeHidden();
  await expect(page.getByRole('button', { name: /^Edit Swim lesson, .*Everyone$/ })).toBeVisible();

  await page.getByRole('button', { name: 'Month', exact: true }).click();
  await expect(page.locator('.week-day')).toContainText('Swim lesson');
  await expect(page.locator('.week-day')).toContainText('Community pool');
});
