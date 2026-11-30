import { FAMILY, call, expect, mailTo, openSettings, test } from './fixtures.js';

const GUEST = { email: 'lindqvist@example.net', family: 'The Lindqvists', name: 'Saga', pin: '8642' };

/** A second family on the server, made through an invite, on its own device. */
async function guestFamily(admin, devices) {
  await call(admin, 'POST', '/invites', { email: GUEST.email });
  const [link] = await mailTo(GUEST.email, /\/#\/invite\/[\w-]{40,}/);
  const token = link.split('/#/invite/')[1];
  const phone = await devices.blank();
  await call(phone.request, 'POST', `/invites/${token}/code`);
  const [code] = await mailTo(GUEST.email, /\b\d{6}\b/);
  await call(phone.request, 'POST', `/invites/${token}/accept`, {
    code, deviceName: 'Saga’s phone',
    household: { name: GUEST.family, timezone: 'Europe/Stockholm' },
    admin: { name: GUEST.name, pin: GUEST.pin, color: '#d7a6f5' },
  });
  return phone;
}

test('the server owner deletes another family after typing its name', async ({ page, admin, devices }) => {
  const phone = await guestFamily(admin, devices);
  expect((await call(phone.request, 'GET', '/session')).household.name).toBe(GUEST.family);

  await page.goto('/');
  await openSettings(page, 'Families');
  const list = page.getByRole('region', { name: 'Families on this server' });
  // The owner's own family has no Delete.
  await expect(list.locator('.item', { hasText: FAMILY })).toContainText('yours');
  await expect(list.locator('.item', { hasText: FAMILY }).getByRole('button', { name: 'Delete' })).toHaveCount(0);

  const row = list.locator('.item', { hasText: GUEST.family });
  await row.getByRole('button', { name: 'Delete' }).click();
  const form = page.getByRole('form', { name: `Delete ${GUEST.family}` });
  const confirm = form.getByRole('button', { name: 'Delete family' });
  await expect(confirm).toBeDisabled();
  await expect(form).toContainText('There’s no undo.');
  for (const wrong of ['the lindqvists', 'The Lind']) {
    await form.getByLabel(`Type “${GUEST.family}” to confirm`).fill(wrong);
    await expect(confirm).toBeDisabled();
  }

  // Cancel keeps it.
  await form.getByRole('button', { name: 'Cancel' }).click();
  await expect(form).toHaveCount(0);
  await row.getByRole('button', { name: 'Delete' }).click();
  await form.getByLabel(`Type “${GUEST.family}” to confirm`).fill(GUEST.family);
  await confirm.click();

  await expect(list.getByRole('status')).toHaveText(`${GUEST.family} was deleted.`);
  await expect(list.locator('.item', { hasText: GUEST.family })).toHaveCount(0);
  // Its invite stays, saying the family is gone.
  await expect(page.getByRole('region', { name: 'Invites' }).locator('.item', { hasText: GUEST.email })).toContainText('family since deleted');

  // The guest's phone is a stranger now.
  expect((await call(phone.request, 'GET', '/session')).household).toBeNull();
  await phone.reload();
  await expect(phone.getByText(GUEST.name)).toHaveCount(0);
});
