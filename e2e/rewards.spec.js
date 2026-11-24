import { call, ensureMember, expect, openSection, test } from './fixtures.js';

const catalogPanel = (page) => page.locator('section', { has: page.getByRole('heading', { name: 'What stars buy' }) });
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

test('a parent adds, edits and removes a reward and its star cost', async ({ page }) => {
  await page.goto('/');
  await openSection(page, 'Rewards');
  const panel = catalogPanel(page);
  await expect(panel.locator('.item', { hasText: 'Screen time, 15 min' })).toContainText('= 15 stars');
  await expect(panel.locator('.item', { hasText: '$1 to spend' })).toContainText('= 100 stars');

  await panel.getByRole('button', { name: 'Add a reward' }).click();
  let form = panel.locator('form.subform');
  await form.getByLabel('What the kid gets').fill('Pick the movie');
  await form.getByRole('radio', { name: '🎬' }).click();
  await form.getByLabel('Cost in stars').fill('30');
  await expect(form.locator('.take-preview')).toHaveText('🎬 Pick the movie = 30 stars');
  await form.getByRole('button', { name: 'Add reward' }).click();
  const movie = panel.locator('.item', { hasText: 'Pick the movie' });
  await expect(movie).toContainText('= 30 stars');

  await panel.getByRole('button', { name: 'Edit Pick the movie' }).click();
  form = panel.locator('form.subform');
  await form.getByLabel('Cost in stars').fill('0');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeVisible();
  await form.getByLabel('Cost in stars').fill('40');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(movie).toContainText('= 40 stars');

  await panel.getByRole('button', { name: 'Edit Pick the movie' }).click();
  await panel.locator('form.subform').getByRole('button', { name: 'Remove' }).click();
  await expect(movie).toHaveCount(0);
  await expect(panel.locator('.item', { hasText: 'Screen time, 15 min' })).toContainText('= 15 stars');
});

test('a parent who isn’t the admin sets a reward’s price on a phone, and the kid sees it', async ({ admin, devices }) => {
  const sage = await ensureMember(admin, { name: 'Sage', role: 'parent', pin: '5173' });
  const ember = await ensureMember(admin, { name: 'Ember', pin: '6284' });
  const phone = await devices.as(sage, { viewport: { width: 390, height: 844 } });
  await phone.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Rewards' }).click();
  const panel = catalogPanel(phone);
  await panel.getByRole('button', { name: 'Add a reward' }).click();
  const form = panel.locator('form.subform');
  await form.getByLabel('What the kid gets').fill('Ice cream trip');
  await form.getByRole('radio', { name: '🍦' }).click();
  await form.getByLabel('Cost in stars').fill('-3');
  await form.getByRole('button', { name: 'Add reward' }).click();
  await expect(form).toBeVisible();
  await expect(panel.locator('.item', { hasText: 'Ice cream trip' })).toHaveCount(0);
  await form.getByLabel('Cost in stars').fill('25');
  await expect(form.locator('.take-preview')).toHaveText('🍦 Ice cream trip = 25 stars');
  await form.getByRole('button', { name: 'Add reward' }).click();
  await expect(panel.locator('.item', { hasText: 'Ice cream trip' })).toContainText('= 25 stars');

  const kid = await devices.as(ember);
  await kid.getByRole('button', { name: '0 stars, open rewards' }).click();
  await expect(kid.locator('.item', { hasText: 'Ice cream trip' })).toContainText('★ 25 · 25 more to go');
  await expect(kid.getByRole('button', { name: 'Add a reward' })).toHaveCount(0);

  await panel.getByRole('button', { name: 'Edit Ice cream trip' }).click();
  await panel.locator('form.subform').getByRole('button', { name: 'Remove' }).click();
  await expect(panel.locator('.item', { hasText: 'Ice cream trip' })).toHaveCount(0);
});

test('a parent takes stars by house rule, and the kid sees why', async ({ page, admin, devices }) => {
  const remy = await ensureMember(admin, { name: 'Remy', pin: '3852' });
  await call(admin, 'POST', '/rewards/ledger', { memberId: remy.id, amount: 25, note: 'Head start' });
  await page.goto('/');
  await openSection(page, 'Rewards');
  const panel = rewardsPanel(page);
  const take = async () => {
    await panel.getByRole('button', { name: 'Take stars' }).click();
    const form = panel.locator('form.take-form');
    await form.getByRole('group', { name: 'From' }).getByRole('button', { name: /^Remy/ }).click();
    return form;
  };

  // "Something else" names it, and saves it as a house rule by default.
  let form = await take();
  await form.getByRole('radio', { name: 'Something else' }).check();
  await form.getByLabel('What happened', { exact: true }).fill('Not sharing the tablet');
  await form.getByLabel('Stars to take').fill('10');
  await expect(form.getByRole('checkbox', { name: /Save as a house rule/ })).toBeChecked();
  await form.getByLabel('Note for Remy (optional)').fill('Twice today');
  await expect(form.locator('.take-preview')).toHaveText('Remy sees: “Dana took 10 stars: not sharing the tablet.” Stars never go below 0.');
  await form.getByRole('button', { name: 'Take 10 stars' }).click();
  await expect(form).toBeHidden();
  await expect(panel.locator('.item', { hasText: 'Remy' })).toContainText('★ 15');
  const rules = page.locator('section', { has: page.getByRole('heading', { name: 'House rules' }) });
  await expect(rules.locator('.item', { hasText: 'Not sharing the tablet' })).toContainText('1 time');

  // Next time it's one tap, and it never takes more than Remy has.
  form = await take();
  await form.getByRole('radio', { name: /Not sharing the tablet/ }).check();
  await form.getByRole('button', { name: 'Take 10 stars' }).click();
  await expect(panel.locator('.item', { hasText: 'Remy' })).toContainText('★ 5');
  form = await take();
  await form.getByRole('radio', { name: /Not sharing the tablet/ }).check();
  await expect(form.getByRole('button', { name: 'Take 5 stars' })).toBeVisible();
  await form.getByRole('button', { name: 'Cancel' }).click();

  const kid = await devices.as(remy);
  await kid.getByRole('button', { name: '5 stars, open rewards' }).click();
  await kid.getByText('History').click();
  await expect(kid.locator('.history .item', { hasText: 'Taken: Not sharing the tablet: Twice today' })).toContainText('−★ 10');
});
