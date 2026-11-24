import { addJob, call, ensureMember, expect, test } from './fixtures.js';

const rewardsCard = (page) => page.locator('section.today-rewards');

/** The kid asks for the starter "Screen time, 15 min" reward through the API. */
async function ask(kid) {
  const { items } = await call(kid.request, 'GET', '/rewards/catalog');
  const item = items.find((i) => i.title === 'Screen time, 15 min');
  return (await call(kid.request, 'POST', '/rewards/requests', { catalogId: item.id })).request;
}

test('a parent’s Today has a Rewards card: Not now and Approve, and each kid’s saving for', async ({ page, admin, devices }) => {
  const quill = await ensureMember(admin, { name: 'Quill', pin: '4826' });
  await call(admin, 'POST', '/rewards/ledger', { memberId: quill.id, amount: 30, note: 'Head start' });
  const kid = await devices.as(quill);
  await ask(kid);

  await page.goto('/');
  const card = rewardsCard(page);
  await expect(card.getByRole('heading', { name: 'Rewards', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Lists' })).toHaveCount(0);
  const asked = card.locator('.asked', { hasText: 'Quill: Screen time, 15 min' });
  await expect(asked).toContainText('★ 15 · has ★ 30');
  await asked.getByRole('button', { name: 'Not now' }).click();
  await expect(asked).toHaveCount(0);

  await ask(kid);
  await page.reload();
  await card.locator('.asked', { hasText: 'Quill: Screen time, 15 min' }).getByRole('button', { name: 'Approve' }).click();
  await expect(card.locator('.asked', { hasText: 'Quill' })).toHaveCount(0);
  await expect(card.locator('.goal', { hasText: 'Quill' })).toContainText(/★ 15 \/ \d+/);
  await card.getByRole('button', { name: 'All rewards ›' }).click();
  await expect(page.getByRole('heading', { name: 'What stars buy' })).toBeVisible();
});

test('on a parent’s phone the Rewards card sits on Today, and Routines has a tab', async ({ admin, devices }) => {
  const quill = await ensureMember(admin, { name: 'Quill', pin: '4826' });
  const sasha = await ensureMember(admin, { name: 'Sasha', role: 'parent', pin: '7351' });
  const phone = await devices.as(sasha, { viewport: { width: 390, height: 844 } });
  await expect(rewardsCard(phone).locator('.goal', { hasText: quill.name })).toBeVisible();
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
