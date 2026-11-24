import { call, ensureMember, expect, openSection, test, today } from './fixtures.js';

const MAPS = 'https://www.google.com/maps/dir/?api=1&destination=';
const PLACE = 'Maple Park, Oak Rd 4 & Co';
const CALL = 'https://meet.example.com/abc-defg';

// A kid of their own, so the events here don't land on other specs' days.
let marlowe;
test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: 'e2e/.auth/admin.json' });
  const admin = context.request;
  marlowe = await ensureMember(admin, { name: 'Marlowe', pin: '5392' });
  const date = await today(admin);
  const add = (title, location) => call(admin, 'POST', '/events', { title, location, allDay: true, startDate: date, endDate: date, memberIds: [marlowe.id] });
  await add('Kite flying', PLACE);
  await add('Video chat with Gran', CALL);
  await add('Odd link', 'javascript:alert(1)');
  await context.close();
});

const directions = (scope) => scope.getByRole('link', { name: `Directions to ${PLACE}` });

test('a location opens Google Maps directions in a new tab, and a call link opens itself', async ({ page }) => {
  await page.goto('/');
  const events = page.locator('.dash-events');
  const maps = directions(events).first();
  await expect(maps).toHaveAttribute('href', `${MAPS}${encodeURIComponent(PLACE)}`);
  await expect(maps).toHaveAttribute('target', '_blank');
  await expect(maps).toHaveAttribute('rel', 'noopener');
  expect((await maps.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await expect(events.getByRole('link', { name: `Open ${CALL}` }).first()).toHaveAttribute('href', CALL);
  // Another scheme stays text, so it can't run anything.
  await expect(events.getByText('📍 javascript:alert(1)').first()).toBeVisible();
  await expect(events.locator('a[href^="javascript:"]')).toHaveCount(0);

  await openSection(page, 'Calendar');
  await page.getByRole('button', { name: 'Month', exact: true }).click();
  await expect(directions(page.locator('.week-day'))).toHaveAttribute('href', `${MAPS}${encodeURIComponent(PLACE)}`);
});

test('on a phone the link is on Today and the kid’s own day', async ({ page, devices }) => {
  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
  await page.setViewportSize(phone.viewport);
  await page.goto('/');
  const card = page.locator('.dash-events');
  expect((await directions(card).boundingBox()).height).toBeGreaterThanOrEqual(44);

  const kid = await devices.as(marlowe, phone);
  // Maps answers locally, so the run never leaves the machine.
  await kid.context().route('https://www.google.com/**', (route) => route.fulfill({ body: 'Maps' }));
  const [popup] = await Promise.all([kid.waitForEvent('popup'), directions(kid.getByRole('region', { name: /^(My day|Tonight)$/ })).click()]);
  expect(popup.url()).toContain('google.com/maps');
  await popup.close();
});

test('the family screen shows the location as plain text', async ({ devices }) => {
  const screen = await devices.screen('Hall screen');
  await expect(screen.locator('.ahead-where', { hasText: PLACE }).first()).toBeVisible();
  await expect(screen.locator('.ahead a.where-link')).toHaveCount(0);
});
