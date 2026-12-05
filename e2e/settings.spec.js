import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FAMILY, call, ensureMember, expect, openSection, openSettings, test } from './fixtures.js';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

test('a request to join shows its count on Settings and leads Devices, where the admin approves it', async ({ page, admin, devices }) => {
  const rowan = await ensureMember(admin, { name: 'Rowan', pin: '4826' });
  const ash = await ensureMember(admin, { name: 'Ash', pin: '9153' });
  // Rowan's phone joins from an iPhone browser, then asks for Ash too.
  const phone = await devices.blank({ userAgent: IPHONE });
  const { join } = await call(phone.request, 'POST', '/devices/join', { deviceName: 'Rowan phone' });
  await call(admin, 'POST', '/devices/pair', { code: join.code, memberIds: [rowan.id] });
  await call(phone.request, 'POST', '/devices/request', { memberId: ash.id });

  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: /^Settings, \d+$/ })).toBeVisible();
  // Today's Needs you has it too.
  await expect(page.getByRole('region', { name: /^Needs you/ }).locator('.need', { hasText: 'Ash on “Rowan phone”' })).toContainText('Device');

  await openSettings(page, 'Devices');
  await expect(page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: /^Devices, \d+ waiting$/ })).toBeVisible();
  const row = page.getByRole('region', { name: 'Devices' }).locator('.dev-row', { hasText: 'Rowan phone' });
  await expect(row).toContainText('Phone · added');
  await expect(row).toContainText('Ash asks');

  await row.getByRole('button', { name: 'Manage Rowan phone' }).click();
  const panel = page.getByRole('form', { name: 'Rowan phone' });
  await expect(panel).toContainText('Who uses it · 1, and 1 asking');
  await panel.locator('.person-row', { hasText: 'Ash' }).getByRole('button', { name: 'Approve' }).click();
  // The panel stays open and shows the change.
  await expect(panel).toContainText('Who uses it · 2');
  await expect(row).not.toContainText('Ash asks');

  // Renaming saves from the panel too; an empty name never submits.
  await panel.getByLabel('Name').fill('');
  await panel.getByRole('button', { name: 'Save' }).click();
  expect(await panel.getByLabel('Name').evaluate((el) => el.validity.valueMissing)).toBe(true);
  await panel.getByLabel('Name').fill('Rowan’s phone');
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('region', { name: 'Devices' }).locator('.dev-row', { hasText: 'Rowan’s phone' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('form.device-panel')).toHaveCount(0);
});

test('Home and schedule holds the town, holidays, night and summary time, moved out of Calendar and Notifications', async ({ page, admin }) => {
  const { nightStart, nightEnd } = await call(admin, 'GET', '/session');
  try {
    await page.goto('/#settings/home');
    await expect(page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Home and schedule' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByLabel('Holiday region')).toBeVisible();

    const night = page.locator('section', { has: page.getByRole('heading', { name: 'Night for screens' }) });
    await night.getByLabel('Night from').fill('21:15');
    await night.getByLabel('until').fill('06:45');
    await night.getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => (await call(admin, 'GET', '/session')).nightStart).toBe('21:15');
    // The save redraws the page; start the next form on a settled one.
    await page.reload();
    await expect(night.getByLabel('Night from')).toHaveValue('21:15');

    const summary = page.locator('section', { has: page.getByRole('heading', { name: 'Evening summary' }) });
    await summary.getByLabel('Send it at').fill('19:45');
    await summary.getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => (await call(admin, 'GET', '/notifications')).summaryTime).toBe('19:45');

    // A reload opens the same tab, from the address.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Evening summary' })).toBeVisible();

    await openSection(page, 'Calendar');
    await page.getByText(/^Calendars \(/).click();
    await expect(page.getByText('Public holidays are in Settings › Home and schedule.')).toBeVisible();
    await expect(page.getByLabel('Holiday region')).toHaveCount(0);

    await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: /^Notifications/ }).click();
    await expect(page.getByText('The summary goes out at 19:45. Change the time in Settings › Home and schedule.')).toBeVisible();
  } finally {
    await call(admin, 'PUT', '/household/night', { nightStart, nightEnd });
  }
});

test('Claude and email in Settings has the family’s part; a parent who isn’t an admin keeps only their own', async ({ page, admin, devices }) => {
  await page.goto('/');
  await openSettings(page, 'Claude and email');
  await expect(page.getByRole('heading', { name: 'The family’s Claude' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Claude', exact: true })).toBeVisible();
  await expect(page.getByText('Email or forward things to family@taibo.ca')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Claude and email' })).toHaveCount(0);

  const ellis = await ensureMember(admin, { name: 'Ellis', role: 'parent', pin: '3719' });
  const laptop = await devices.as(ellis);
  const menu = laptop.getByRole('navigation', { name: 'Sections' });
  await expect(menu.getByRole('link', { name: /^Settings/ })).toHaveCount(0);
  await expect(menu.getByRole('link', { name: 'Activity' })).toBeVisible();
  await menu.getByRole('link', { name: 'Claude and email' }).click();
  await expect(laptop.getByRole('heading', { name: 'Claude', exact: true })).toBeVisible();
  await expect(laptop.getByRole('heading', { name: 'The family’s Claude' })).toHaveCount(0);
  await expect(laptop.getByText('Email or forward things to family@taibo.ca')).toBeVisible();
  // A link to Settings opens Today instead.
  await laptop.goto('/#settings/devices');
  await expect(laptop.getByRole('heading', { name: 'Settings' })).toHaveCount(0);
  await expect(laptop.getByRole('complementary', { name: 'Now' })).toBeVisible();
  await expect(laptop).toHaveURL(/#today$/);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('More › Settings lists four pages, and a device opens as its own page', async ({ page, admin }) => {
    const { device } = await call(admin, 'GET', '/session');
    await page.goto('/');
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'More' }).click();
    await page.getByRole('button', { name: /^Settings/ }).click();
    await expect(page).toHaveURL(/#settings$/);
    const pages = page.locator('.plist');
    for (const label of ['Family', 'Devices', 'Home and schedule', 'Claude and email']) await expect(pages.getByRole('link', { name: new RegExp(`^${label}`) })).toBeVisible();

    await pages.getByRole('link', { name: /^Devices/ }).click();
    await expect(page.getByRole('heading', { name: 'Devices', exact: true, level: 1 })).toBeVisible();
    await page.getByRole('button', { name: `Manage ${device.name}` }).first().click();
    await expect(page).toHaveURL(new RegExp(`#settings/devices/${device.id}$`));
    await expect(page.getByRole('heading', { name: device.name, level: 1 })).toBeVisible();
    // The device in hand can't revoke itself.
    await expect(page.getByRole('button', { name: 'Revoke device' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

    await page.getByRole('link', { name: '‹ Devices' }).click();
    await page.getByRole('link', { name: '‹ Settings' }).click();
    await expect(page.locator('.plist')).toBeVisible();
  });
});

/** Puts a fact in the test family's memory, as the mail agent would after an email. Mail needs Claude, which e2e doesn't run. */
function rememberFact(text) {
  const db = new DatabaseSync(path.join(tmpdir(), `ff-e2e-${process.env.E2E_PORT ?? 18090}`, 'family-flow.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  const id = `e2e-${Date.now()}`;
  db.prepare('INSERT INTO mail_facts (id, household_id, text, created_at) SELECT ?, id, ?, ? FROM households WHERE name = ?').run(id, text, new Date().toISOString(), FAMILY);
  db.close();
  return id;
}

test('a parent sees what Claude remembers from emails, and makes it forget one', async ({ page, devices, admin }) => {
  const fact = 'Juniper goes to Maple Grove PS, grade 2.';
  rememberFact(fact);
  const quinn = await ensureMember(admin, { name: 'Quinn', role: 'parent', pin: '2591' });
  const laptop = await devices.as(quinn);
  await laptop.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Claude and email' }).click();
  const memory = laptop.getByRole('region', { name: 'What Claude remembers' });
  await expect(memory).toContainText(fact);
  await expect(memory).toContainText('Learned from your emails');
  await memory.getByRole('button', { name: `Forget: ${fact}` }).click();
  await expect(memory).not.toContainText(fact);

  // It shows in Activity under the parent's name.
  await page.goto('/');
  await openSection(page, 'Activity');
  await expect(page.getByText(`Quinn forgot “${fact}”`)).toBeVisible();
});

test('Connect Claude makes a token, shows its command once, and Disconnect removes it', async ({ page, admin, devices }) => {
  await page.goto('/');
  await openSettings(page, 'Claude and email');
  await page.getByRole('button', { name: 'Connect Claude' }).click();
  await page.getByLabel('Name this connection').fill('Dana laptop');
  await page.getByRole('checkbox', { name: /Claude on its own/ }).check();
  await page.getByRole('button', { name: 'Make a token' }).click();
  await expect(page.getByText('“Dana laptop” is ready. Copy this now: it won’t show again.')).toBeVisible();
  await expect(page.locator('code.secret')).toContainText('claude mcp add --transport http family-flow');
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('code.secret')).toHaveCount(0);
  const row = page.locator('.item', { hasText: 'Dana laptop' });
  await expect(row).toContainText('Claude on its own');
  await row.getByRole('button', { name: 'Disconnect' }).click();
  await expect(row).toHaveCount(0);

  // A parent who isn't an admin can connect Claude as themselves, but not on its own.
  const linden = await ensureMember(admin, { name: 'Linden', role: 'parent', pin: '5827' });
  const laptop = await devices.as(linden);
  await laptop.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Claude and email' }).click();
  await laptop.getByRole('button', { name: 'Connect Claude' }).click();
  await expect(laptop.getByRole('checkbox', { name: /Claude on its own/ })).toHaveCount(0);
  await laptop.getByLabel('Name this connection').fill('Linden laptop');
  await laptop.getByRole('button', { name: 'Make a token' }).click();
  await laptop.getByRole('button', { name: 'Done' }).click();
  await expect(laptop.locator('.item', { hasText: 'Linden laptop' })).toContainText('Acts as you');
});
