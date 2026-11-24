import { call, ensureMember, expect, openSettings, test } from './fixtures.js';

test('the server owner invites a family from Settings › Families, copies the link once and revokes it', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await openSettings(page, 'Families');

  const form = page.getByRole('form', { name: 'Invite a family' });
  // An empty name never submits.
  await form.getByRole('button', { name: 'Make a link' }).click();
  expect(await form.getByLabel('Who it’s for').evaluate((el) => el.validity.valueMissing)).toBe(true);

  // Spaces only reach the server, which says what's wrong.
  await form.getByLabel('Who it’s for').fill('   ');
  await form.getByRole('button', { name: 'Make a link' }).click();
  await expect(page.getByRole('alert')).toHaveText('Name the family the link is for.');

  await form.getByLabel('Who it’s for').fill('The Okafors');
  await form.getByRole('button', { name: 'Make a link' }).click();

  const fresh = page.getByRole('region', { name: 'New invite link' });
  await expect(fresh).toContainText('Link for The Okafors');
  const link = await fresh.getByLabel('Invite link').inputValue();
  expect(link).toMatch(/\/#\/invite\/[\w-]{40,}$/);
  await fresh.getByRole('button', { name: 'Copy link' }).click();
  await expect(fresh.getByRole('status')).toHaveText('Copied.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);

  const list = page.getByRole('region', { name: 'Invites' });
  const row = list.locator('.item', { hasText: 'The Okafors' });
  await expect(row).toContainText('Waiting');

  // After Done, the link is gone for good: the list never shows it.
  await fresh.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('region', { name: 'New invite link' })).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(link.split('/#/invite/')[1]);

  await row.getByRole('button', { name: 'Revoke' }).click();
  await expect(row).toContainText('Revoked');
  await expect(row.getByRole('button', { name: 'Revoke' })).toHaveCount(0);
});

test('another admin sees no Families tab, and the API refuses them', async ({ admin, devices }) => {
  const other = await ensureMember(admin, { name: 'Morgan', role: 'admin', pin: '3141' });
  const page = await devices.as(other);
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: /^Settings/ }).click();
  await expect(page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: /^Devices/ })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Families' })).toHaveCount(0);
  const res = await page.request.fetch('/api/v1/invites');
  expect(res.status()).toBe(403);
  // The owner still can.
  await call(admin, 'GET', '/invites');
});
