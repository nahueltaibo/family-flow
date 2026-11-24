import { ADMIN, ADMIN_STATE, FAMILY, expect, noonZone, test } from './fixtures.js';

// The browser's zone is where the family's starts, so a task open 00:00–23:59 stays open for the run.
test.use({ timezoneId: noonZone() });

// Runs first, on the empty database, and leaves the admin's device for every other spec.
test('first-run setup creates the family, and the wizard can be skipped to Today', async ({ page }) => {
  await page.goto('/');
  const form = page.getByRole('form', { name: 'Let’s set up your family' });
  await expect(form).toBeVisible();
  await expect(form).toContainText('Step 1 of 5');
  await expect(form.getByLabel('Family name')).toHaveAttribute('placeholder', 'The Rivers');
  await expect(form.getByLabel('Time zone')).toHaveCount(0);

  await form.getByLabel('Family name').fill(FAMILY);
  await form.getByLabel('Your name').fill(ADMIN.name);
  await form.getByLabel('Your 4-digit PIN').fill(ADMIN.pin);
  await form.getByLabel('PIN again').fill('1357');
  await form.getByRole('button', { name: 'Create our family' }).click();
  await expect(form.getByRole('alert')).toHaveText('The two PINs don’t match.');

  await form.getByLabel('PIN again').fill(ADMIN.pin);
  await form.getByRole('button', { name: 'Create our family' }).click();

  // Step 2 starts from the browser's time zone. Every later step can be skipped.
  const place = page.getByRole('form', { name: 'Where do you live?' });
  await expect(place).toContainText('Step 2 of 5');
  await expect(place.getByLabel('Time zone')).toHaveValue(noonZone());
  await place.getByRole('button', { name: 'Search' }).click();
  await expect(place.getByRole('alert')).toHaveText('Type at least two letters of your town.');
  await place.getByRole('button', { name: 'Skip for now' }).click();
  for (const step of ['Who’s in your family?', 'Pick a first routine', 'Add the kids’ devices']) {
    await page.getByRole('form', { name: step }).getByRole('button', { name: 'Skip for now' }).click();
  }

  // Done names each skipped step and where to do it later.
  const done = page.getByRole('region', { name: 'You’re set' });
  await expect(done.getByRole('heading', { name: `You’re set, ${ADMIN.name}` })).toBeVisible();
  await expect(done.getByRole('list', { name: 'When you’re ready' }).getByRole('listitem')).toHaveText([
    /Your town/, /The rest of the family/, /A first routine/, /The kids’ devices/,
  ]);
  // Leaving the page doesn't lose the place: it opens on the same step.
  await page.reload();
  await done.getByRole('button', { name: 'Go to Today' }).click();
  await expect(page.getByRole('heading', { name: `Hi, ${ADMIN.name}` })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Sections' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: `Hi, ${ADMIN.name}` })).toBeVisible();

  await page.context().storageState({ path: ADMIN_STATE });
});
