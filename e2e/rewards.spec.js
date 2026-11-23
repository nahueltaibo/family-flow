import { call, ensureMember, expect, openSection, test } from './fixtures.js';

const rewardsPanel = (page) => page.locator('section', { has: page.getByRole('heading', { name: 'Rewards', exact: true }) });

test('a kid asks for a starter reward and a parent approves it', async ({ page, admin, devices }) => {
  const ivy = await ensureMember(admin, { name: 'Ivy', pin: '9753' });
  await call(admin, 'POST', '/rewards/ledger', { memberId: ivy.id, amount: 20, note: 'Head start' });

  const kid = await devices.as(ivy);
  await kid.getByRole('button', { name: '20 stars, open rewards' }).click();
  const screenTime = kid.locator('.item', { hasText: 'Screen time, 15 min' });
  const dollar = kid.locator('.item', { hasText: '$1 to spend' });
  await expect(screenTime).toContainText('★ 15');
  await expect(dollar).toContainText('★ 100 · 80 more to go');
  await expect(dollar.getByRole('button', { name: 'Ask for it' })).toBeDisabled();

  await screenTime.getByRole('button', { name: 'Ask for it' }).click();
  await expect(kid.getByText('Waiting for a parent')).toBeVisible();
  await expect(kid.getByText('Screen time, 15 min · ★ 15')).toBeVisible();

  await page.goto('/');
  await openSection(page, 'Rewards');
  const asking = rewardsPanel(page).locator('.item', { hasText: 'Ivy: Screen time, 15 min' });
  await asking.getByRole('button', { name: 'Approve' }).click();
  await expect(asking).toHaveCount(0);
  await expect(rewardsPanel(page).locator('.item', { hasText: 'Ivy' })).toContainText('★ 5');

  await kid.reload();
  await expect(kid.getByText('✓ Screen time, 15 min approved')).toBeVisible();
  await expect(kid.locator('.balance')).toHaveText('★ 5');
});

test('a parent adjusts stars, and an adjustment below 0 is refused', async ({ page, admin }) => {
  await ensureMember(admin, { name: 'Wren', pin: '4826' });
  await page.goto('/');
  await openSection(page, 'Rewards');
  const panel = rewardsPanel(page);
  const row = panel.locator('.item', { hasText: 'Wren' });

  await row.getByRole('button', { name: 'Adjust' }).click();
  let form = panel.locator('form.subform');
  await form.getByLabel('Stars to add (+) or take away (−)').fill('12');
  await form.getByLabel('Note').fill('Raked the leaves');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeHidden();
  await expect(row).toContainText('★ 12');

  await row.getByRole('button', { name: 'Adjust' }).click();
  form = panel.locator('form.subform');
  await form.getByLabel('Stars to add (+) or take away (−)').fill('-20');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByRole('alert')).toHaveText('Wren only has 12 stars.');
  await form.getByRole('button', { name: 'Cancel' }).click();
  await expect(row).toContainText('★ 12');
});

test('a parent adds, edits and removes a reward', async ({ page }) => {
  await page.goto('/');
  await openSection(page, 'Rewards');
  const panel = rewardsPanel(page);
  await panel.getByText(/^Things stars buy/).click();
  await expect(panel.getByText('Screen time, 15 min · ★ 15')).toBeVisible();
  await expect(panel.getByText('$1 to spend · ★ 100')).toBeVisible();

  await panel.getByRole('button', { name: 'Add something' }).click();
  let form = panel.locator('form.subform');
  await form.getByLabel('What it is').fill('Pick the movie');
  await form.getByLabel('Stars it costs').fill('30');
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(panel.getByText('Pick the movie · ★ 30')).toBeVisible();

  await panel.locator('.item', { hasText: 'Pick the movie' }).getByRole('button', { name: 'Edit' }).click();
  form = panel.locator('form.subform');
  await form.getByLabel('Stars it costs').fill('40');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(panel.getByText('Pick the movie · ★ 40')).toBeVisible();

  await panel.locator('.item', { hasText: 'Pick the movie' }).getByRole('button', { name: 'Edit' }).click();
  await panel.locator('form.subform').getByRole('button', { name: 'Remove' }).click();
  await expect(panel.getByText(/Pick the movie/)).toHaveCount(0);
  await expect(panel.getByText('Screen time, 15 min · ★ 15')).toBeVisible();
});
