import { expect, openSection, test } from './fixtures.js';

// A 24-hour language, so the 12-hour times below come from the app and not the browser.
test.use({ locale: 'en-GB' });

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
  // Times read on a 12-hour clock: the grid's hour marks and the event's start.
  await expect(page.locator('.wg-hours span', { hasText: /^4 PM$/ })).toBeVisible();
  await expect(page.locator('.wg-hours:not(.wg-allday-label)')).not.toContainText(/\b1[3-9]:00\b/);
  await expect(page.getByRole('button', { name: /^Edit Swim lesson, / })).toContainText('4:00 PM');

  await page.getByRole('button', { name: 'Month', exact: true }).click();
  await expect(page.locator('.week-day')).toContainText('Swim lesson');
  await expect(page.locator('.week-day')).toContainText('Community pool');
});
