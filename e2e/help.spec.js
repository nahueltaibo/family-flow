import { ensureMember, expect, openSection, test } from './fixtures.js';

test('an admin opens Help from the menu, follows a page, and a link opens it directly', async ({ page }) => {
  await page.goto('/');
  await openSection(page, 'Help');
  await expect(page).toHaveURL(/#help$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Help' })).toBeVisible();
  for (const group of ['Getting started', 'Every day', 'For kids']) await expect(page.getByRole('region', { name: group })).toBeVisible();

  await page.getByRole('link', { name: 'Add a tablet or phone' }).click();
  await expect(page).toHaveURL(/#help\/add-device$/);
  const article = page.getByRole('article', { name: /Add a tablet or phone/ });
  await expect(article.locator('.help-steps li')).toHaveCount(5);
  await expect(article.locator('.help-steps li').nth(3)).toHaveText('Type the code, tick who uses the device, and tap Approve.');
  await article.getByRole('link', { name: 'Next: Set up the family screen ›' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Set up the family screen/ })).toBeVisible();
  await page.getByRole('link', { name: '‹ Help' }).click();
  await expect(page).toHaveURL(/#help$/);

  // A link to a page opens it, and an unknown page shows the list.
  await page.goto('/#help/add-routine');
  await expect(page.getByRole('heading', { level: 1, name: /Add a routine/ })).toBeVisible();
  await page.goto('/#help/no-such-page');
  await expect(page.getByRole('heading', { level: 1, name: 'Help' })).toBeVisible();
});

test('a parent who isn’t an admin gets no Getting started pages, even from a link', async ({ admin, devices }) => {
  const linnea = await ensureMember(admin, { name: 'Linnea', role: 'parent', pin: '8264' });
  const laptop = await devices.as(linnea);
  await laptop.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Help' }).click();
  await expect(laptop.getByRole('region', { name: 'Every day' })).toBeVisible();
  await expect(laptop.getByRole('region', { name: 'Getting started' })).toHaveCount(0);
  await laptop.goto('/#help/add-someone');
  await expect(laptop.getByRole('heading', { level: 1, name: 'Help' })).toBeVisible();
});

test('a kid’s Help holds only the kid pages, even from a link to a parent’s', async ({ admin, devices }) => {
  const pip = await ensureMember(admin, { name: 'Pip', pin: '6152' });
  const kid = await devices.as(pip);
  await kid.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Help' }).click();
  const list = kid.locator('.help .plist');
  await expect(list.getByRole('link')).toHaveText([/Tick off a task/, /Take a job from the job board/, /Spend your stars/]);
  await expect(kid.getByRole('heading', { name: 'For kids' })).toHaveCount(0);

  await list.getByRole('link', { name: 'Spend your stars' }).click();
  await expect(kid.locator('.help-steps li').first()).toHaveText('Tap your stars, or open Rewards.');

  await kid.goto('/#help/add-device');
  await expect(kid.getByRole('heading', { level: 1, name: 'Help' })).toBeVisible();
  await expect(kid.getByText('Add a tablet or phone')).toHaveCount(0);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('a parent finds Help under More, and a kid has it under Today', async ({ page, admin, devices }) => {
    await page.goto('/');
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'More' }).click();
    await page.getByRole('button', { name: 'Help' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Help' })).toBeVisible();
    await page.getByRole('link', { name: 'Add a task for today' }).click();
    await expect(page.locator('.help-steps li').first()).toHaveText('On Today, tap Add a task.');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

    const wynn = await ensureMember(admin, { name: 'Wynn', pin: '7391' });
    const kid = await devices.as(wynn, { viewport: { width: 375, height: 812 } });
    await kid.getByRole('link', { name: 'Help', exact: true }).click();
    await expect(kid.getByRole('heading', { level: 1, name: 'Help' })).toBeVisible();
    await expect(kid.getByRole('link', { name: 'Tick off a task' })).toBeVisible();
  });
});
