import { ADMIN, call, expect, openSettings, test } from './fixtures.js';

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('a parent gets the tab bar and the page fits the width', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: `Hi, ${ADMIN.name}` })).toBeVisible();
    const tabs = page.getByRole('navigation', { name: 'Sections' });
    for (const tab of ['Today', 'Calendar', 'Routines', 'Rewards', 'More']) await expect(tabs.getByRole('button', { name: tab })).toBeVisible();

    await tabs.getByRole('button', { name: 'Calendar' }).click();
    await expect(page.getByRole('heading', { name: 'Calendar' })).toBeVisible();
    await tabs.getByRole('button', { name: 'Routines' }).click();
    await expect(tabs.getByRole('button', { name: 'Routines' })).toHaveAttribute('aria-current', 'page');
    await tabs.getByRole('button', { name: 'More' }).click();
    await expect(page.getByRole('button', { name: 'Activity' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Lists' })).toHaveCount(0);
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

test.describe('with Dark picked for this device on a light system', () => {
  test.use({ colorScheme: 'light' });

  test('every colour switches to Night, the tinted fills too', async ({ page, admin }) => {
    const { device } = await call(admin, 'GET', '/session');
    try {
      await page.goto('/');
      await openSettings(page, 'Devices');
      await page.getByRole('button', { name: `Manage ${device.name}` }).first().click();
      const picker = page.getByRole('group', { name: `Theme on ${device.name}` });
      await picker.getByRole('button', { name: 'Dark' }).click();
      // The redraw marks Dark once the save is done; reloading sooner aborts it.
      await expect(picker.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
      await page.reload();
      await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(18, 23, 26)');
      const vars = await page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        return ['--accent-soft', '--surface-sunken', '--points', '--points-soft'].map((name) => style.getPropertyValue(name).trim());
      });
      expect(vars).toEqual(['#1e3b41', '#242c30', '#f2c14e', '#3b3121']);
    } finally {
      await call(admin, 'PATCH', `/devices/${device.id}`, { theme: 'system' });
    }
  });
});
