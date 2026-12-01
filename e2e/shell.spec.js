import { ADMIN_STATE, ensureMember, expect, test } from './fixtures.js';

const width = (locator) => locator.evaluate((el) => Math.round(el.getBoundingClientRect().width));
const fitsWindow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('a parent gets emoji tabs under 600 px and the 88 px emoji rail at every width from 600 px', async ({ devices }) => {
  const page = await devices.blank({ storageState: ADMIN_STATE, viewport: { width: 599, height: 900 } });
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Sections' });

  // Tabs: a row of the shell's grid at the bottom of the window, never wider than it.
  await expect(nav.getByRole('button')).toHaveText(['🏠Today', '📅Calendar', '✅Routines', '⭐Rewards', '☰More']);
  await expect(nav.getByRole('button', { name: 'Today' })).toBeVisible();
  await expect(nav).toHaveCSS('position', 'sticky');
  const bar = await nav.boundingBox();
  expect(bar.width).toBeLessThanOrEqual(599);
  expect(Math.round(bar.y + bar.height)).toBe(900);
  expect(await fitsWindow(page)).toBe(true);

  // The rail carries the menu's items and Sign out, each an emoji over a short label, at any width.
  for (const w of [600, 1024, 1279, 1280, 1440, 1920]) {
    await page.setViewportSize({ width: w, height: 900 });
    await expect.poll(() => width(page.locator('.side')), { message: `${w} px` }).toBe(88);
    await expect(nav.getByRole('link', { name: 'Calendar', exact: true })).toBeVisible();
    await expect(nav.getByRole('button', { name: 'Sign out' })).toBeVisible();
    // No labelled menu to show, so no toggle for it.
    await expect(page.getByRole('button', { name: /menu/ })).toHaveCount(0);
    // Every label on one line, whole words only.
    // A change notice can redraw the rail between finding the labels and measuring them, so measure until it settles.
    await expect.poll(() => page.locator('.side-nav .side-label').evaluateAll((labels) => labels.length > 0
      && labels.every((l) => Math.round(l.getBoundingClientRect().height / parseFloat(getComputedStyle(l).lineHeight)) === 1)), { message: `${w} px` }).toBe(true);
    expect(await fitsWindow(page), `${w} px`).toBe(true);
  }

  // At desktop width: sections first, then Notifications, Help, Settings and Sign out under the rule,
  // each with its emoji. A shortened label keeps the full name for screen readers and as a tooltip.
  await expect(page.locator('.side-nav > a')).toHaveText(['🏠Today', '📅Calendar', '✅Routines', '⭐Rewards', '📈Activity']);
  await expect(page.locator('.side-end').getByRole('link').or(page.locator('.side-end').getByRole('button')))
    .toHaveText(['🔔Alerts', '❓Help', '⚙️Settings', '👋Sign out']);
  const alerts = nav.getByRole('link', { name: 'Notifications' });
  await expect(alerts).toHaveAttribute('title', 'Notifications');
  await expect(page.locator('.side .menu-emoji').first()).toHaveAttribute('aria-hidden', 'true');
  await expect(page.locator('.side svg')).toHaveCount(0);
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
    await expect(kid.locator('.kid-rail .kid-item').first()).toHaveText('🏠Today');
    expect(await fitsWindow(kid), `${w} px`).toBe(true);
  }
  // On a rail between 600 and 1023 px, Today is one column and greets the kid.
  await kid.setViewportSize({ width: 800, height: 1000 });
  await expect(kid.locator('.frame-flow .narrow-head')).toContainText('Linnet');
});
