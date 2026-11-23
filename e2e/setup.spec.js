import { ADMIN, ADMIN_STATE, FAMILY, expect, noonZone, test } from './fixtures.js';

// Runs first, on the empty database, and leaves the admin's device for every other spec.
test('first-run setup creates the family and signs the admin in', async ({ page }) => {
  await page.goto('/');
  const form = page.locator('form', { has: page.getByRole('heading', { name: 'Set up your family' }) });
  await expect(form).toBeVisible();

  await form.getByLabel('Family name').fill(FAMILY);
  await form.getByLabel('Time zone').fill(noonZone());
  await form.getByLabel('Your name').fill(ADMIN.name);
  await form.getByLabel('Your 4-digit PIN').fill(ADMIN.pin);
  await form.getByLabel('PIN again').fill('1357');
  await form.getByRole('button', { name: 'Create our family' }).click();
  await expect(form.getByRole('alert')).toHaveText('The two PINs don’t match.');

  await form.getByLabel('PIN again').fill(ADMIN.pin);
  await form.getByRole('button', { name: 'Create our family' }).click();
  await expect(page.getByRole('heading', { name: `Hi, ${ADMIN.name}` })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Sections' })).toBeVisible();

  await page.context().storageState({ path: ADMIN_STATE });
});
