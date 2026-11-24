import { addTask, call, ensureMember, expect, openSection, test, today } from './fixtures.js';

// Kids of their own, so the counts here don't depend on other specs.
let wren;
let ezra;
test.beforeEach(async ({ admin }) => {
  wren = await ensureMember(admin, { name: 'Wren', pin: '8264' });
  ezra = await ensureMember(admin, { name: 'Ezra', pin: '9175' });
});

test('a parent’s Today on a laptop: the well, the header, events beside tasks, and six days', async ({ page, admin }) => {
  await addTask(admin, wren, 'Water the plants');
  const date = await today(admin);
  await call(admin, 'POST', '/events', { title: 'Wren’s kite day', allDay: true, startDate: date, endDate: date, memberIds: [wren.id] });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/');

  const well = page.getByRole('complementary', { name: 'Now' });
  await expect(well.locator('.dash-clock')).toHaveText(/^\d{1,2}:\d{2}$/);
  await expect(well.getByRole('region', { name: /^Needs you, \d+$/ })).toBeVisible();
  expect((await well.boundingBox()).width).toBe(360);

  // The header greets and counts down; Sign out and the "need you" chip are gone from it.
  const head = page.locator('.dash-head');
  await expect(head.getByRole('heading', { name: 'Hi, Dana' })).toBeVisible();
  await expect(head).toContainText(/Good (morning|afternoon|evening)/);
  await expect(page.locator('.shell-main').getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  await expect(page.getByText(/needs? you$/)).toHaveCount(0);

  const events = page.getByRole('region', { name: /^(Today|Tonight)$/ });
  await expect(events).toContainText('Wren’s kite day');
  await expect(events.getByRole('button', { name: '+ Add an event' })).toBeVisible();
  const tasks = page.getByRole('region', { name: /^(This morning|This afternoon|This evening|Before bed)$/ });
  await expect(tasks.locator('.kidc', { hasText: 'Wren' })).toContainText('Water the plants');
  // This morning gets the wider column.
  const [e, t] = [await events.boundingBox(), await tasks.boundingBox()];
  expect(Math.abs(e.y - t.y)).toBeLessThan(2);
  expect(t.width).toBeGreaterThan(e.width);

  await expect(page.locator('.dash-days .dash-day')).toHaveCount(6);

  // + Add an event opens the event form over the calendar.
  await events.getByRole('button', { name: '+ Add an event' }).click();
  await expect(page.locator('form.subform')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Calendar' })).toHaveAttribute('aria-current', 'page');
});

test('after the night start, Today turns to Tonight and Tomorrow, and the tasks to Before bed', async ({ page, admin }) => {
  await call(admin, 'PUT', '/household/night', { nightStart: '00:00', nightEnd: '23:59' });
  try {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Tonight', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Before bed', exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Tonight' })).toContainText('Tomorrow ·');
    await expect(page.locator('.dash-day.first')).toContainText('Tomorrow');
  } finally {
    await call(admin, 'PUT', '/household/night', { nightStart: '20:30', nightEnd: '06:30' });
  }
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
});

test('an admin approves a device asking to join from Needs you, and a parent who isn’t admin doesn’t see it', async ({ page, admin, devices }) => {
  const tablet = await devices.blank();
  const { join } = await call(tablet.request, 'POST', '/devices/join', { deviceName: 'Spare tablet' });
  await call(admin, 'POST', '/devices/pair', { code: join.code, memberIds: [ezra.id] });
  await call(tablet.request, 'POST', '/devices/request', { memberId: wren.id });

  const sasha = await ensureMember(admin, { name: 'Sasha', role: 'parent', pin: '7351' });
  const parent = await devices.as(sasha);
  await expect(parent.getByRole('region', { name: /^Needs you/ })).toBeVisible();
  await expect(parent.locator('.need[data-kind="device"]')).toHaveCount(0);

  await page.goto('/');
  const asking = page.locator('.need', { hasText: 'Wren on “Spare tablet”' });
  await expect(asking).toContainText('Device');
  await expect(asking.getByRole('button', { name: 'Reject' })).toBeVisible();
  await asking.getByRole('button', { name: 'Approve' }).click();
  await expect(asking).toHaveCount(0);
  const { devices: list } = await call(admin, 'GET', '/devices');
  expect(list.find((d) => d.name === 'Spare tablet').members.find((l) => l.memberId === wren.id).status).toBe('approved');
});

test('Sign out sits in the side menu under the rule, for a parent who isn’t admin too', async ({ admin, devices }) => {
  const sasha = await ensureMember(admin, { name: 'Sasha', role: 'parent', pin: '7351' });
  const parent = await devices.as(sasha, { viewport: { width: 1440, height: 900 } });
  const nav = parent.getByRole('navigation', { name: 'Sections' });
  const out = nav.getByRole('button', { name: 'Sign out' });
  await expect(out).toBeVisible();
  expect((await out.boundingBox()).y).toBeGreaterThan((await nav.locator('.side-rule').boundingBox()).y);
  await openSection(parent, 'Calendar');
  await expect(parent.locator('.topbar').getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  await out.click();
  await expect(parent.getByRole('heading', { name: 'Who are you?' })).toBeVisible();
});

test('on a phone, Today is one column in order, the pills switch kids, and Sign out is last in More', async ({ admin, devices }) => {
  await addTask(admin, wren, 'Feed the cat');
  await addTask(admin, ezra, 'Fold the towels');
  const sasha = await ensureMember(admin, { name: 'Sasha', role: 'parent', pin: '7351' });
  const phone = await devices.as(sasha, { viewport: { width: 390, height: 844 } });

  const order = await phone.evaluate(() => [...document.querySelectorAll('#view > *')].map((el) => el.getAttribute('aria-label') || el.className));
  const at = (re) => order.findIndex((x) => re.test(x));
  const sequence = [/narrow-head/, /^Now$/, /^Needs you/, /^Coming up$/, /^(This|Before)/, /^(Today|Tonight)$/, /dash-days/, /tabbar/];
  const found = sequence.map(at).filter((i) => i >= 0);
  expect(found).toEqual([...found].sort((a, b) => a - b));
  expect(at(/^Now$/)).toBeGreaterThan(0);

  const tasks = phone.getByRole('region', { name: /^(This|Before)/ });
  const pills = tasks.getByRole('group', { name: 'Whose tasks' });
  await pills.getByRole('button', { name: /Wren/ }).click();
  await expect(tasks.locator('.kidc')).toHaveCount(1);
  await expect(tasks.locator('.kidc')).toContainText('Feed the cat');
  await pills.getByRole('button', { name: /Ezra/ }).click();
  await expect(tasks.locator('.kidc')).toContainText('Fold the towels');
  await expect(pills.getByRole('button', { name: /Ezra/ })).toHaveAttribute('aria-pressed', 'true');
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  const tabs = phone.getByRole('navigation', { name: 'Sections' });
  await expect(tabs.getByRole('button')).toHaveText(['Today', 'Calendar', 'Routines', 'Rewards', 'More']);
  await tabs.getByRole('button', { name: 'More' }).click();
  const more = phone.locator('section.panel', { has: phone.getByRole('heading', { name: 'More' }) });
  await expect(more.getByRole('button').last()).toHaveText('Sign out');
});
