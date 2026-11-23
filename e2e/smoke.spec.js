import { ADMIN, expect, test } from './fixtures.js';

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('a parent gets the tab bar and the page fits the width', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: `Hi, ${ADMIN.name}` })).toBeVisible();
    const tabs = page.getByRole('navigation', { name: 'Sections' });
    for (const tab of ['Today', 'Calendar', 'Lists', 'Rewards', 'More']) await expect(tabs.getByRole('button', { name: tab })).toBeVisible();

    await tabs.getByRole('button', { name: 'Calendar' }).click();
    await expect(page.getByRole('heading', { name: 'Calendar' })).toBeVisible();
    await tabs.getByRole('button', { name: 'More' }).click();
    await expect(page.getByRole('button', { name: 'Routines' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });
});

test.describe('in dark mode', () => {
  test.use({ colorScheme: 'dark' });

  test('the page uses the Night colours', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: `Hi, ${ADMIN.name}` })).toBeVisible();
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(18, 23, 26)');
    await expect(page.locator('body')).toHaveCSS('color', 'rgb(238, 242, 241)');
  });
});
