import { call, ensureMember, expect, mailTo, openSettings, test } from './fixtures.js';

test('the server owner emails an invite from Settings › Families, and revokes it', async ({ page, devices }) => {
  await page.goto('/');
  await openSettings(page, 'Families');

  const form = page.getByRole('form', { name: 'Invite a family' });
  // An empty or broken address never submits.
  await form.getByRole('button', { name: 'Send invite' }).click();
  expect(await form.getByLabel('Their email').evaluate((el) => el.validity.valueMissing)).toBe(true);
  await form.getByLabel('Their email').fill('not an address');
  await form.getByRole('button', { name: 'Send invite' }).click();
  expect(await form.getByLabel('Their email').evaluate((el) => el.validity.typeMismatch)).toBe(true);

  await form.getByLabel('Their email').fill('okafor@example.net');
  await form.getByRole('button', { name: 'Send invite' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Invite sent to okafor@example.net.' })).toBeVisible();

  // The link goes to that inbox, and the page never shows it.
  const [link] = await mailTo('okafor@example.net', /https?:\/\/[^\s]+\/#\/invite\/[\w-]{40,}/);
  await expect(page.locator('body')).not.toContainText(link.split('/#/invite/')[1]);

  const row = page.getByRole('region', { name: 'Invites' }).locator('.item', { hasText: 'okafor@example.net' });
  await expect(row).toContainText('Waiting');
  await row.getByRole('button', { name: 'Revoke' }).click();
  await expect(row).toContainText('Revoked');
  await expect(row.getByRole('button', { name: 'Revoke' })).toHaveCount(0);

  // The revoked link is dead on the friend's device too.
  const friend = await devices.blank();
  await friend.goto(link.slice(link.indexOf('/#/invite/')));
  await expect(friend.getByRole('heading', { name: 'This invite link doesn’t work any more' })).toBeVisible();
});

test('another admin sees no Families tab, and the API refuses them', async ({ admin, devices }) => {
  const other = await ensureMember(admin, { name: 'Morgan', role: 'admin', pin: '3141' });
  const page = await devices.as(other);
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: /^Settings/ }).click();
  await expect(page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: /^Devices/ })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Families' })).toHaveCount(0);
  const res = await page.request.fetch('/api/v1/invites');
  expect(res.status()).toBe(403);
  expect((await page.request.fetch('/api/v1/families')).status()).toBe(403);
  const [owners] = (await call(admin, 'GET', '/families')).families;
  expect((await page.request.fetch(`/api/v1/families/${owners.id}`, { method: 'DELETE', data: { name: owners.name } })).status()).toBe(403);
  // The owner still can.
  await call(admin, 'GET', '/invites');
});
