import { addJob, call, ensureMember, expect, test } from './fixtures.js';

const needsYou = (page) => page.getByRole('region', { name: /^Needs you/ });

/** The kid asks for the starter "Screen time, 15 min" reward through the API. */
async function ask(kid) {
  const { items } = await call(kid.request, 'GET', '/rewards/catalog');
  const item = items.find((i) => i.title === 'Screen time, 15 min');
  return (await call(kid.request, 'POST', '/rewards/requests', { catalogId: item.id })).request;
}

test('a reward request waits in Needs you: Not now and Approve, with no Rewards card on Today', async ({ page, admin, devices }) => {
  const quill = await ensureMember(admin, { name: 'Quill', pin: '4826' });
  await call(admin, 'POST', '/rewards/ledger', { memberId: quill.id, amount: 30, note: 'Head start' });
  const kid = await devices.as(quill);
  await ask(kid);

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Rewards', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'All rewards ›' })).toHaveCount(0);
  const asked = needsYou(page).locator('.need', { hasText: 'Quill asked: Screen time, 15 min' });
  await expect(asked).toContainText('Reward');
  await expect(asked).toContainText('★ 15 · has ★ 30');
  await asked.getByRole('button', { name: 'Not now' }).click();
  await expect(asked).toHaveCount(0);

  await ask(kid);
  await page.reload();
  await asked.getByRole('button', { name: 'Approve' }).click();
  await expect(asked).toHaveCount(0);
  const { points } = await call(admin, 'GET', `/rewards/members/${quill.id}`);
  expect(points).toBe(15);
});

test('on a parent’s phone Needs you sits on Today, and Routines has a tab', async ({ admin, devices }) => {
  const quill = await ensureMember(admin, { name: 'Quill', pin: '4826' });
  const sasha = await ensureMember(admin, { name: 'Sasha', role: 'parent', pin: '7351' });
  await call(admin, 'POST', '/rewards/ledger', { memberId: quill.id, amount: 15, note: 'Another start' });
  await ask(await devices.as(quill));
  const phone = await devices.as(sasha, { viewport: { width: 390, height: 844 } });
  await expect(needsYou(phone).locator('.need', { hasText: 'Quill asked' })).toBeVisible();
  const tabs = phone.getByRole('navigation', { name: 'Sections' });
  await tabs.getByRole('button', { name: 'Routines' }).click();
  await expect(tabs.getByRole('button', { name: 'Routines' })).toHaveAttribute('aria-current', 'page');
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('a kid’s Today shows Saving for and the Job board where Lists was', async ({ admin, devices }) => {
  const piper = await ensureMember(admin, { name: 'Piper', pin: '6194' });
  await call(admin, 'POST', '/rewards/ledger', { memberId: piper.id, amount: 5, note: 'Head start' });
  await addJob(admin, [piper], 'Feed the fish', { stars: 4, requiredFirst: false });
  const kid = await devices.as(piper, { viewport: { width: 1280, height: 800 } });
  const saving = kid.locator('section.saving-for');
  await expect(saving.getByRole('heading', { name: 'Saving for' })).toBeVisible();
  await expect(saving.getByRole('progressbar')).toBeVisible();
  await expect(saving).toContainText(/\d+ more stars?/);
  await expect(kid.locator('.today-side .job-entry')).toContainText('Job board');
  await expect(kid.getByRole('heading', { name: 'Lists' })).toHaveCount(0);
});
