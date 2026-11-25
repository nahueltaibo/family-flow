import { ADMIN_STATE, addTask, call, ensureMember, expect, openSection, test, today } from './fixtures.js';

// Kids of their own, so the counts here don't depend on other specs.
let juniper;
let bram;
test.beforeEach(async ({ admin }) => {
  juniper = await ensureMember(admin, { name: 'Juniper', pin: '8264' });
  bram = await ensureMember(admin, { name: 'Bram', pin: '9175' });
});

test('a parent’s Today on a laptop: the well, the header, events beside tasks, and six days', async ({ page, admin }) => {
  await addTask(admin, juniper, 'Water the plants');
  const date = await today(admin);
  await call(admin, 'POST', '/events', { title: 'Juniper’s kite day', allDay: true, startDate: date, endDate: date, memberIds: [juniper.id] });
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
  await expect(events).toContainText('Juniper’s kite day');
  await expect(events.getByRole('button', { name: '+ Add an event' })).toBeVisible();
  const tasks = page.getByRole('region', { name: /^(This morning|This afternoon|This evening|Before bed)$/ });
  await expect(tasks.locator('.kidc', { hasText: 'Juniper' })).toContainText('Water the plants');
  // Events take a third of the row, This morning the other two.
  const [e, t] = [await events.boundingBox(), await tasks.boundingBox()];
  expect(Math.abs(e.y - t.y)).toBeLessThan(2);
  expect(t.width / e.width).toBeGreaterThan(1.9);
  expect(t.width / e.width).toBeLessThan(2.1);

  await expect(page.locator('.dash-days .dash-day')).toHaveCount(6);
  // One row of six, not two rows of three.
  expect(await page.locator('.dash-days').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(6);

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
  await call(admin, 'POST', '/devices/pair', { code: join.code, memberIds: [bram.id] });
  await call(tablet.request, 'POST', '/devices/request', { memberId: juniper.id });

  const sasha = await ensureMember(admin, { name: 'Sasha', role: 'parent', pin: '7351' });
  const parent = await devices.as(sasha);
  await expect(parent.getByRole('region', { name: /^Needs you/ })).toBeVisible();
  await expect(parent.locator('.need[data-kind="device"]')).toHaveCount(0);

  await page.goto('/');
  const asking = page.locator('.need', { hasText: 'Juniper on “Spare tablet”' });
  await expect(asking).toContainText('Device');
  await expect(asking.getByRole('button', { name: 'Reject' })).toBeVisible();
  await asking.getByRole('button', { name: 'Approve' }).click();
  await expect(asking).toHaveCount(0);
  const { devices: list } = await call(admin, 'GET', '/devices');
  expect(list.find((d) => d.name === 'Spare tablet').members.find((l) => l.memberId === juniper.id).status).toBe('approved');
});

test('Sign out sits in the side menu under the rule, for a parent who isn’t admin too', async ({ admin, devices }) => {
  const sasha = await ensureMember(admin, { name: 'Sasha', role: 'parent', pin: '7351' });
  const parent = await devices.as(sasha, { viewport: { width: 1440, height: 900 } });
  const nav = parent.getByRole('navigation', { name: 'Sections' });
  const out = nav.getByRole('button', { name: 'Sign out' });
  const rule = nav.locator('.side-rule');
  await expect(out).toBeVisible();
  await expect(rule).toBeVisible();
  // The menu can redraw between reads (the new device's change notices), so compare in one poll.
  await expect.poll(async () => {
    const [o, r] = await Promise.all([out.boundingBox(), rule.boundingBox()]);
    return o && r ? o.y > r.y : null;
  }).toBe(true);
  await openSection(parent, 'Calendar');
  await expect(parent.locator('.topbar').getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  await out.click();
  await expect(parent.getByRole('heading', { name: 'Who are you?' })).toBeVisible();
});

test('on a phone, Today is one column in order, the pills switch kids, and Sign out is last in More', async ({ admin, devices }) => {
  await addTask(admin, juniper, 'Feed the cat');
  await addTask(admin, bram, 'Fold the towels');
  const sasha = await ensureMember(admin, { name: 'Sasha', role: 'parent', pin: '7351' });
  const phone = await devices.as(sasha, { viewport: { width: 390, height: 844 } });
  // The order is read once, so wait until Today has drawn its last part.
  await expect(phone.locator('.frame-flow > .days-strip')).toBeVisible();

  const order = await phone.evaluate(() => [...document.querySelectorAll('.frame-flow > *, .frame > nav')].map((el) => el.getAttribute('aria-label') || el.className));
  const at = (re) => order.findIndex((x) => re.test(x));
  const sequence = [/narrow-head/, /^Now$/, /^Needs you/, /^Coming up$/, /^(This|Before)/, /^(Today|Tonight)$/, /days-strip/, /tabbar/];
  const found = sequence.map(at).filter((i) => i >= 0);
  expect(found).toEqual([...found].sort((a, b) => a - b));
  expect(at(/^Now$/)).toBeGreaterThan(0);

  const tasks = phone.getByRole('region', { name: /^(This|Before)/ });
  const pills = tasks.getByRole('group', { name: 'Whose tasks' });
  await pills.getByRole('button', { name: /^Juniper ·/ }).click();
  await expect(tasks.locator('.kidc')).toHaveCount(1);
  await expect(tasks.locator('.kidc')).toContainText('Feed the cat');
  await pills.getByRole('button', { name: /^Bram ·/ }).click();
  await expect(tasks.locator('.kidc')).toContainText('Fold the towels');
  await expect(pills.getByRole('button', { name: /^Bram ·/ })).toHaveAttribute('aria-pressed', 'true');
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // The week scrolls inside its own strip, the page doesn't.
  await expect.poll(() => phone.locator('.days-strip').evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).scrollSnapType.startsWith('x'))).toBe(true);

  const tabs = phone.getByRole('navigation', { name: 'Sections' });
  await expect(tabs.getByRole('button')).toHaveText(['🏠Today', '📅Calendar', '✅Routines', '⭐Rewards', '☰More']);
  await tabs.getByRole('button', { name: 'More' }).click();
  const more = phone.locator('section.panel', { has: phone.getByRole('heading', { name: 'More' }) });
  // Each section in More carries its emoji, like the tabs.
  await expect(more.getByRole('button', { name: 'Activity' })).toContainText('📈');
  await expect(more.getByRole('button').last()).toHaveText('Sign out');
});

test('at 1024 px nothing overlaps: the countdowns sit under the greeting, and the tick sits right of a task in lanes three across', async ({ page, admin }) => {
  await addTask(admin, juniper, 'Sort the recycling bins');
  await addTask(admin, bram, 'Fold the dish towels');
  const wren = await ensureMember(admin, { name: 'Wren', pin: '6402' });
  await addTask(admin, wren, 'Water the basil');
  // A countdown three days out, so the header has cards to wrap.
  const inThree = new Date(Date.parse(`${await today(admin)}T12:00:00Z`) + 3 * 86_400_000).toISOString().slice(0, 10);
  await call(admin, 'POST', '/events', { title: 'Juniper’s school play', allDay: true, startDate: inThree, endDate: inThree, memberIds: [], countdown: true });
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/');
  const hello = await page.locator('.dash-hello').boundingBox();
  const counts = page.locator('.dash-counts');
  expect((await counts.boundingBox()).y).toBeGreaterThanOrEqual(hello.y + hello.height);
  const row = page.locator('.kidc', { hasText: 'Juniper' }).locator('.tk', { hasText: 'Sort the recycling bins' });
  const [name, button] = [await row.locator('.tk-body b').boundingBox(), await row.getByRole('button', { name: /^Mark done/ }).boundingBox()];
  const overlaps = name.x < button.x + button.width && button.x < name.x + name.width && name.y < button.y + button.height && button.y < name.y + name.height;
  expect(overlaps).toBe(false);
  // The tick is on the task's row, to the right of its name, not under it.
  expect(button.x).toBeGreaterThanOrEqual(name.x + name.width);
  expect(button.y).toBeLessThan(name.y + name.height);
  const tops = await page.locator('.kid-lanes > .lane').evaluateAll((lanes) => lanes.slice(0, 3).map((l) => Math.round(l.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024);
});

test('Send back in Needs you returns the task to the kid’s list', async ({ page, admin, devices }) => {
  await addTask(admin, bram, 'Hang up the coat', { needsApproval: true });
  const kid = await devices.as(bram);
  await kid.getByRole('button', { name: 'Done: Hang up the coat' }).click();
  await page.goto('/');
  const asking = page.locator('.need', { hasText: 'Bram · Hang up the coat' });
  await asking.getByRole('button', { name: 'Send back' }).click();
  await expect(asking).toHaveCount(0);
  await expect(page.locator('.kidc', { hasText: 'Bram' }).locator('.tk', { hasText: 'Hang up the coat' }).getByRole('button', { name: /^Mark done/ })).toBeVisible();
});

test('at 1920 px the Yesterday list sits under the kid cards, never over them', async ({ page, admin }) => {
  // Enough tasks to make the panel taller than its row, so it has to scroll.
  for (const title of ['Stack the logs', 'Sweep the porch', 'Rake the leaves', 'Wash the bowls', 'Fold the blankets', 'Fill the bird feeder', 'Wipe the table', 'Sort the shoes', 'Pair the socks', 'Dust the shelf']) {
    await addTask(admin, juniper, title);
  }
  const yesterday = new Date(Date.parse(`${await today(admin)}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  await call(admin, 'POST', '/tasks', {
    memberId: juniper.id, date: yesterday, title: 'Oil the hinges', icon: '🔧', showAt: '00:00', expiresAt: '02:00', reward: { amount: 2 },
  });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/');
  const list = page.locator('.yesterday');
  await list.getByRole('button', { name: /from yesterday · show$/ }).click();
  await expect(list).toContainText('Oil the hinges');
  // Each card's own bottom: a squeezed grid box can end above cards that spill out of it.
  const bottoms = await page.locator('.kidc').evaluateAll((cards) => cards.map((c) => c.getBoundingClientRect().bottom));
  expect((await list.boundingBox()).y).toBeGreaterThanOrEqual(Math.max(...bottoms));
});

test('on a phone the Yesterday list stays folded under the lane until Show, and folds again after a reload', async ({ page, admin }) => {
  await addTask(admin, juniper, 'Brush the dog');
  const yesterday = new Date(Date.parse(`${await today(admin)}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  await call(admin, 'POST', '/tasks', {
    memberId: juniper.id, date: yesterday, title: 'Wind the clock', icon: '🕰️', showAt: '00:00', expiresAt: '02:00', reward: { amount: 1 },
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const list = page.locator('.yesterday');
  const fold = list.getByRole('button', { name: /from yesterday · show$/ });
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await expect(list.locator('.tk')).toHaveCount(0);
  await fold.click();
  await expect(list.locator('.tk', { hasText: 'Wind the clock' })).toBeVisible();
  await page.reload();
  await expect(list.locator('.tk')).toHaveCount(0);
});

test('finished tasks fold behind a count, not their titles', async ({ page, admin }) => {
  const task = await addTask(admin, juniper, 'Shell the peas');
  await call(admin, 'POST', `/tasks/${task.id}/complete`);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/');
  const card = page.locator('.kidc', { hasText: 'Juniper' });
  const fold = card.locator('.fold');
  await expect(fold).toHaveText(/^✓ \d+ completed · show$/);
  await expect(card.locator('.tk', { hasText: 'Shell the peas' })).toHaveCount(0);
  await fold.click();
  await expect(card.locator('.fold')).toHaveText(/^✓ \d+ completed · hide$/);
  await expect(card.locator('.tk', { hasText: 'Shell the peas' })).toBeVisible();
});

test('earlier events fold only when the day doesn’t fit', async ({ page, admin, devices }) => {
  const date = await today(admin);
  // Ten events that ended just after midnight in the family's zone, where it's about noon now.
  const made = [];
  for (let i = 0; i < 10; i += 1) {
    const at = `00:${String(i * 5).padStart(2, '0')}`;
    const end = `00:${String(i * 5 + 4).padStart(2, '0')}`;
    made.push((await call(admin, 'POST', '/events', { title: `Juniper’s early bell ${i + 1}`, allDay: false, startDate: date, startTime: at, endDate: date, endTime: end, memberIds: [juniper.id] })).event);
  }
  try {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto('/');
    const events = page.getByRole('region', { name: /^(Today|Tonight)$/ });
    const fold = events.getByRole('button', { name: /^↑ \d+ earlier events · show$/ });
    await expect(fold).toBeVisible();
    await expect(events.getByText('Juniper’s early bell 1', { exact: true })).toBeHidden();
    await fold.click();
    await expect(events.getByText('Juniper’s early bell 1', { exact: true })).toBeVisible();
    await expect(fold).toBeHidden();

    // A phone's list grows with the page, so it always fits and never folds.
    const sasha = await ensureMember(admin, { name: 'Sasha', role: 'parent', pin: '7351' });
    const phone = await devices.as(sasha, { viewport: { width: 390, height: 844 } });
    const list = phone.getByRole('region', { name: /^(Today|Tonight)$/ });
    await expect(list.getByText('Juniper’s early bell 1', { exact: true })).toBeVisible();
    await expect(list.getByRole('button', { name: /earlier events/ })).toBeHidden();
  } finally {
    for (const e of made) await call(admin, 'DELETE', `/events/${e.id}`);
  }
});

test('a parent’s tick asks first: dismissing leaves the task open, and on a phone the kid’s dot sits beside an event’s title', async ({ page, admin, devices }) => {
  await addTask(admin, juniper, 'Feed the goldfish');
  await page.goto('/');
  const row = page.locator('.kidc', { hasText: 'Juniper' }).locator('.tk', { hasText: 'Feed the goldfish' });
  page.removeAllListeners('dialog');
  page.once('dialog', (d) => d.dismiss());
  await row.getByRole('button', { name: 'Mark done: Feed the goldfish for Juniper' }).click();
  await expect(row).toHaveAttribute('data-s', 'open');
  page.on('dialog', (d) => d.accept());

  const date = await today(admin);
  await call(admin, 'POST', '/events', { title: 'Juniper’s violin', allDay: true, startDate: date, endDate: date, memberIds: [juniper.id] });
  const phone = await devices.blank({ storageState: ADMIN_STATE, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.goto('/');
  const ev = phone.locator('.ev', { hasText: 'Juniper’s violin' });
  const [title, dot] = [await ev.locator('.ev-title').boundingBox(), await ev.locator('.dash-dots').boundingBox()];
  expect(dot.y).toBeGreaterThanOrEqual(title.y);
  expect(dot.y + dot.height).toBeLessThanOrEqual(title.y + title.height);
});
