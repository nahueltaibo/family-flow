import { call, ensureMember, expect, test, today } from './fixtures.js';

const cssVar = (page, name) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
const fontSize = async (locator) => parseFloat(await locator.evaluate((el) => getComputedStyle(el).fontSize));

test('the app and the wall display read the same colours and fonts from one token file', async ({ page, devices }) => {
  await page.goto('/');
  const wall = await devices.blank({ viewport: { width: 1920, height: 1080 } });
  await wall.goto('/display');
  await expect(wall.getByRole('heading', { name: 'Set up this display' })).toBeVisible();
  for (const name of ['--surface', '--accent', '--points', '--font-display']) {
    expect(await cssVar(wall, name), name).toBe(await cssVar(page, name));
  }
  expect(await cssVar(page, '--accent')).toBe('#23707f');
  await expect(wall.getByRole('heading', { name: 'Set up this display' })).toHaveCSS('font-family', /^Outfit/);
});

test('the well’s clock grows with the well: 80 px in a 360 px well, smaller in a 250 px one, always on one line', async ({ page, admin, devices }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/');
  const clock = page.getByRole('complementary', { name: 'Now' }).locator('.dash-clock');
  await expect(clock).toBeVisible();
  expect(await fontSize(clock)).toBe(80);

  const kid = await devices.as(await ensureMember(admin, { name: 'Tamsin', pin: '6284' }), { viewport: { width: 1024, height: 768 } });
  const kidClock = kid.getByRole('complementary', { name: 'Now' }).locator('.dash-clock');
  await expect(kidClock).toBeVisible();
  const size = await fontSize(kidClock);
  expect(size).toBeGreaterThan(50);
  expect(size).toBeLessThan(80);
  const box = await kidClock.boundingBox();
  expect(box.height).toBeLessThan(size * 1.5);
});

test('in a narrow events panel the “In … min” chip moves under the title instead of being cut off', async ({ admin, devices }) => {
  const tamsin = await ensureMember(admin, { name: 'Tamsin', pin: '6284' });
  const date = await today(admin);
  const { household } = await call(admin, 'GET', '/session');
  // An event two and a half hours away, so the chip says "In 2 h 30 min", in the family's time zone, so the chip shows.
  const local = (ms) => new Date(ms).toLocaleString('sv-SE', { timeZone: household.timezone, hour12: false }).slice(11, 16);
  const start = local(Date.now() + 150 * 60_000);
  const end = local(Date.now() + 170 * 60_000);
  test.skip(start > end || start < '02:30', 'Too close to midnight for an event later today');
  await call(admin, 'POST', '/events', { title: 'Tamsin’s kite lesson', allDay: false, startDate: date, endDate: date, startTime: start, endTime: end, memberIds: [tamsin.id] });

  const kid = await devices.as(tamsin, { viewport: { width: 1024, height: 768 } });
  const panel = kid.getByRole('region', { name: /^(My day|Tonight)$/ });
  const chip = panel.locator('.ev[data-next="true"] .chip');
  await expect(chip).toHaveText(/^In /);
  const [c, p] = [await chip.boundingBox(), await panel.boundingBox()];
  expect(c.x + c.width).toBeLessThanOrEqual(p.x + p.width);
  expect(await panel.locator('.dash-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});
