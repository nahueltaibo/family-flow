import { addJob, ensureMember, expect, test } from './fixtures.js';

// A kid of their own, so the job count on the menu is only this spec's.
let wren;
test.beforeEach(async ({ admin }) => {
  wren = await ensureMember(admin, { name: 'Wren', pin: '5173' });
});

test('from 1024 px a kid moves between sections on a rail, and Done signs out', async ({ admin, devices }) => {
  await addJob(admin, [wren], 'Water the ferns', { stars: 10, requiredFirst: false });
  const kid = await devices.as(wren);
  const rail = kid.getByRole('navigation', { name: 'Sections' });
  await expect(rail.locator('.kid-me')).toContainText('Wren');
  await expect(rail.getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-current', 'page');
  // The board's open jobs ride on its entry, and the old Back button is gone.
  await rail.getByRole('button', { name: /^Job board, \d+$/ }).click();
  await expect(kid.locator('section.job-board')).toContainText('Water the ferns');
  await expect(rail.getByRole('button', { name: /^Job board/ })).toHaveAttribute('aria-current', 'page');
  await expect(kid.getByRole('button', { name: /Back/ })).toHaveCount(0);

  await rail.getByRole('button', { name: 'Rewards', exact: true }).click();
  await expect(kid.getByRole('region', { name: 'Your rewards' })).toBeVisible();
  await rail.getByRole('button', { name: /^Notifications/ }).click();
  await expect(rail.getByRole('button', { name: /^Notifications/ })).toHaveAttribute('aria-current', 'page');

  await rail.getByRole('button', { name: 'Done, sign out' }).click();
  await expect(kid.getByRole('navigation', { name: 'Sections' })).toHaveCount(0);
});

test('on a phone a kid gets four tabs, with notifications on the bell', async ({ admin, devices }) => {
  await addJob(admin, [wren], 'Fold the towels', { stars: 5, requiredFirst: false });
  const kid = await devices.as(wren, { viewport: { width: 390, height: 844 } });
  const tabs = kid.getByRole('navigation', { name: 'Sections' });
  await expect(tabs.locator('.kid-label')).toHaveText(['Today', 'Job board', 'Rewards', 'Calendar']);
  await expect(tabs.getByRole('button', { name: /^Job board, \d+$/ })).toBeVisible();
  await expect(kid.getByRole('button', { name: /^Notifications/ })).toBeVisible();

  await tabs.getByRole('button', { name: /^Job board/ }).click();
  await expect(kid.locator('section.job-board')).toContainText('Fold the towels');
  await tabs.getByRole('button', { name: 'Calendar', exact: true }).click();
  await expect(tabs.getByRole('button', { name: 'Calendar', exact: true })).toHaveAttribute('aria-current', 'page');
  await tabs.getByRole('button', { name: 'Today', exact: true }).click();
  await expect(kid.getByRole('heading', { name: /^My tasks/ })).toBeVisible();
});

test('a parent’s phone keeps its own tab bar', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const tabs = page.getByRole('navigation', { name: 'Sections' });
  await expect(tabs.getByRole('button')).toHaveText(['🏠Today', '📅Calendar', '✅Routines', '⭐Rewards', '☰More']);
  await expect(page.getByRole('button', { name: /^Job board/ })).toHaveCount(0);
});

test('a portrait tablet gets the rail, and taking a job updates its count', async ({ admin, devices }) => {
  const juniper = await ensureMember(admin, { name: 'Juniper', pin: '3916' });
  await addJob(admin, [juniper], 'Sort the socks', { stars: 5, requiredFirst: false });
  const kid = await devices.as(juniper, { viewport: { width: 800, height: 1280 } });
  await expect(kid.locator('.kid-rail')).toBeVisible();
  await expect(kid.locator('.kid-tabs')).toHaveCount(0);

  const tabs = kid.getByRole('navigation', { name: 'Sections' });
  await tabs.getByRole('button', { name: 'Job board, 1' }).click();
  await kid.locator('section.job-board').getByRole('button', { name: 'I’ll do it: Sort the socks' }).click();
  await expect(tabs.getByRole('button', { name: 'Job board', exact: true })).toHaveAttribute('aria-current', 'page');
});
