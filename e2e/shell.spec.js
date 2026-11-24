import { ADMIN_STATE, ensureMember, expect, test } from './fixtures.js';

const width = (locator) => locator.evaluate((el) => Math.round(el.getBoundingClientRect().width));
const fitsWindow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('a parent gets tabs under 600 px, an 88 px rail to 1279 px and the labelled side menu from 1280 px', async ({ devices }) => {
  const page = await devices.blank({ storageState: ADMIN_STATE, viewport: { width: 599, height: 900 } });
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Sections' });

  // Tabs: a row of the shell's grid at the bottom of the window, never wider than it.
  await expect(nav.getByRole('button')).toHaveText(['Today', 'Calendar', 'Routines', 'Rewards', 'More']);
  await expect(nav).toHaveCSS('position', 'sticky');
  const bar = await nav.boundingBox();
  expect(bar.width).toBeLessThanOrEqual(599);
  expect(Math.round(bar.y + bar.height)).toBe(900);
  expect(await fitsWindow(page)).toBe(true);

  // The rail carries the side menu's items and Sign out, each with its label.
  for (const w of [600, 1024, 1279]) {
    await page.setViewportSize({ width: w, height: 900 });
    await expect(page.locator('.frame.menu-folded')).toBeVisible();
    await expect.poll(() => width(page.locator('.side')), { message: `${w} px` }).toBe(88);
    await expect(nav.getByRole('link', { name: 'Calendar', exact: true })).toBeVisible();
    await expect(nav.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await expect(nav.getByRole('button', { name: /menu/ })).toHaveCount(0);
    // Every label on one line, whole words only.
    const lines = await page.locator('.side-nav .side-label').evaluateAll((labels) => labels.map((l) => Math.round(l.getBoundingClientRect().height / parseFloat(getComputedStyle(l).lineHeight))));
    expect(lines.every((n) => n === 1), `${w} px: ${lines}`).toBe(true);
    await expect(nav.getByRole('link', { name: 'Notifications' })).toContainText('Alerts');
    expect(await fitsWindow(page), `${w} px`).toBe(true);
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.locator('.frame.menu-folded')).toHaveCount(0);
  // Sections first; Notifications, Settings and Sign out pinned to the bottom under the rule.
  await expect(page.locator('.side-nav > a .side-label')).toHaveText(['Today', 'Calendar', 'Routines', 'Rewards', 'Activity']);
  await expect(page.locator('.side-end').getByRole('link').or(page.locator('.side-end').getByRole('button'))).toHaveText(['Notifications', 'Help', 'Settings', 'Sign out']);
  await expect.poll(() => width(page.locator('.side'))).toBe(240);
  // The side menu still folds to the rail on request.
  await page.getByRole('button', { name: 'Hide the menu' }).click();
  await expect.poll(() => width(page.locator('.side'))).toBe(88);
  await page.getByRole('button', { name: 'Show the menu' }).click();
  await expect.poll(() => width(page.locator('.side'))).toBe(240);
});

test('a kid gets tabs under 600 px and keeps the 88 px rail on any wider screen', async ({ admin, devices }) => {
  const linnet = await ensureMember(admin, { name: 'Linnet', pin: '2753' });
  const kid = await devices.as(linnet, { viewport: { width: 599, height: 900 } });
  await expect(kid.locator('.kid-tabs')).toHaveCSS('position', 'sticky');
  expect(await fitsWindow(kid)).toBe(true);
  for (const w of [600, 1024, 1920]) {
    await kid.setViewportSize({ width: w, height: 900 });
    await expect(kid.locator('.kid-rail')).toBeVisible();
    await expect.poll(() => width(kid.locator('.kid-rail')), { message: `${w} px` }).toBe(88);
    await expect(kid.locator('.kid-tabs')).toHaveCount(0);
    // The kid's avatar, name and stars head the rail.
    await expect(kid.locator('.kid-me')).toContainText(/Linnet\s*★ \d+/);
    expect(await fitsWindow(kid), `${w} px`).toBe(true);
  }
  // On a rail between 600 and 1023 px, Today is one column and greets the kid.
  await kid.setViewportSize({ width: 800, height: 1000 });
  await expect(kid.locator('.frame-flow .narrow-head')).toContainText('Linnet');
});
