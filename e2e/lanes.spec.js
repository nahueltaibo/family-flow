import { ADMIN_STATE, addTask, ensureMember, expect, test } from './fixtures.js';

// Six kids of this spec's own, each with a task, so every count here has at least six lanes.
const NAMES = ['Alder', 'Birch', 'Cedar', 'Hazel', 'Larch', 'Maple'];
let kids;
test.beforeEach(async ({ admin }) => {
  kids = [];
  for (const [i, name] of NAMES.entries()) {
    const kid = await ensureMember(admin, { name, pin: `${7100 + i}` });
    kids.push(kid);
    await addTask(admin, kid, `Water ${name}’s plant`);
  }
});

const columns = (locator) => locator.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
/** True when no two lanes' boxes cross. */
const apart = (lanes) => lanes.evaluateAll((all) => {
  const boxes = all.map((l) => l.getBoundingClientRect());
  return boxes.every((a, i) => boxes.every((b, j) => i === j || a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1));
});

test('a parent’s Today shows every kid’s lane, three across at most, nothing hidden past the third', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/');
  const lanes = page.locator('.kid-lanes');
  for (const name of NAMES) await expect(lanes.locator('.lane', { hasText: name })).toHaveCount(1);
  expect(await columns(lanes)).toBe(3);
  // Each lane sits inside the panel, so the panel's scroll reaches it.
  const panel = await page.locator('.dash-tasks').boundingBox();
  for (const box of await lanes.locator('.lane').evaluateAll((all) => all.map((l) => l.getBoundingClientRect().toJSON()))) {
    expect(box.left).toBeGreaterThanOrEqual(panel.x - 1);
    expect(box.right).toBeLessThanOrEqual(panel.x + panel.width + 1);
  }
});

test('in a tight panel lanes drop a column instead of going under 180 px', async ({ page }) => {
  for (const width of [1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    const lanes = page.locator('.kid-lanes .lane');
    await expect(lanes.filter({ hasText: 'Alder' })).toBeVisible();
    const widths = await lanes.evaluateAll((all) => all.map((l) => l.getBoundingClientRect().width));
    expect(Math.min(...widths), `${width} px`).toBeGreaterThanOrEqual(180);
    expect(await apart(lanes), `${width} px`).toBe(true);
    // A short title beside its tick takes two lines at most, never a word per line.
    const title = lanes.filter({ hasText: 'Alder' }).locator('.tk-body b').first();
    const box = await title.boundingBox();
    expect(box.height, `${width} px`).toBeLessThan(50);
    expect(box.width, `${width} px`).toBeGreaterThan(80);
    // The kid's name in the lane head is never split mid-word.
    expect(await lanes.locator('.kidc-head > b').evaluateAll((all) => all.every((b) => { const w = b.textContent.split(' ')[0]; const probe = document.createElement('span'); probe.style.cssText = 'position:absolute;white-space:nowrap'; probe.textContent = w; b.append(probe); const ok = b.clientWidth >= probe.getBoundingClientRect().width - 1; probe.remove(); return ok; })), `${width} px`).toBe(true);
  }
});

test('a lane under 300 px drops the task icon and keeps the title and its tick', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/');
  const lane = page.locator('.kid-lanes .lane', { hasText: 'Alder' });
  await expect(lane).toBeVisible();
  // Pin the lanes at 220 px to see the lane's own container query at work.
  await page.locator('.kid-lanes').evaluate((el) => { el.style.gridTemplateColumns = 'repeat(auto-fill, 220px)'; });
  await expect.poll(async () => (await lane.boundingBox()).width).toBe(220);
  const row = lane.locator('.tk', { hasText: 'Water Alder’s plant' }).first();
  await expect(row.locator('.tk-icon')).toBeHidden();
  await expect(row.getByRole('button', { name: /^Mark done/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('on a 360 px phone a ring per kid picks whose lane shows', async ({ devices }) => {
  const phone = await devices.blank({ storageState: ADMIN_STATE, viewport: { width: 360, height: 780 } });
  await phone.goto('/');
  const rings = phone.getByRole('group', { name: 'Whose tasks' });
  await rings.getByRole('button', { name: /^Hazel · / }).click();
  await expect(rings.getByRole('button', { name: /^Hazel · / })).toHaveAttribute('aria-pressed', 'true');
  await expect(phone.locator('.kid-lanes .lane')).toHaveCount(1);
  await expect(phone.locator('.kid-lanes .lane')).toContainText('Water Hazel’s plant');
  // Each ring keeps its full size; past six kids they scroll inside the switcher, not the page.
  // A redraw can swap the ring out between finding it and measuring it, so measure until it settles.
  const ring = rings.getByRole('button', { name: /^Hazel · / }).locator('.kid-ring');
  await expect.poll(async () => (await ring.boundingBox())?.width).toBe(44);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('the family screen shows every kid’s lane on a tablet, and one at a time on a phone', async ({ devices }) => {
  const screen = await devices.screen('Lanes screen', { viewport: { width: 1280, height: 800 } });
  const lanes = screen.locator('.kid-lanes');
  for (const name of NAMES) await expect(lanes.locator('.fkid', { hasText: name })).toHaveCount(1);
  expect(await columns(lanes)).toBe(3);
  // A tall lane pushes the next row down; it never runs under it.
  expect(await apart(lanes.locator('.fkid'))).toBe(true);
  await expect(screen.getByRole('group', { name: 'Whose tasks' })).toBeHidden();

  await screen.setViewportSize({ width: 390, height: 844 });
  const rings = screen.getByRole('group', { name: 'Whose tasks' });
  await rings.getByRole('button', { name: /^Cedar · / }).click();
  await expect(lanes.locator('.fkid:visible')).toHaveCount(1);
  await expect(lanes.locator('.fkid:visible')).toContainText('Water Cedar’s plant');
  expect(await screen.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
