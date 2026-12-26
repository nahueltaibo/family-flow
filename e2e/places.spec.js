import { call, ensureMember, expect, openSection, test, today } from './fixtures.js';

const MAPS = 'https://www.google.com/maps/dir/?api=1&destination=';
const PLACE = 'Maple Park, Oak Rd 4 & Co';
const ZOOM = 'https://zoom.example.com/j/123?pwd=abc';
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
  await add('Book club', 'Online');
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
  // Online with no link: nothing to open, and no map.
  await expect(events.getByText('💻 Online').first()).toBeVisible();
  await expect(events.getByRole('link', { name: 'Directions to Online' })).toHaveCount(0);
  // Another scheme stays text, so it can't run anything.
  await expect(events.getByText('📍 javascript:alert(1)').first()).toBeVisible();
  await expect(events.locator('a[href^="javascript:"]')).toHaveCount(0);

  await openSection(page, 'Calendar');
  await page.getByRole('button', { name: 'Month', exact: true }).click();
  await expect(directions(page.locator('.week-day'))).toHaveAttribute('href', `${MAPS}${encodeURIComponent(PLACE)}`);
});

test('a parent adds an online event, and its location opens the call', async ({ page }) => {
  await page.goto('/');
  await openSection(page, 'Calendar');
  await page.getByRole('button', { name: 'Add an event', exact: true }).click();
  const form = page.locator('form.subform');
  await form.getByLabel('What', { exact: true }).fill('Guitar class');
  await form.getByLabel('Marlowe', { exact: true }).check();
  await form.getByLabel('All day', { exact: true }).check();
  await form.getByLabel('Where', { exact: true }).fill('Zoom');
  const link = form.getByLabel(/^Online link/);
  // Not a web address: the form stays open.
  await link.fill('zoom');
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  expect(await link.evaluate((el) => el.validity.valid)).toBe(false);
  await link.fill('javascript:alert(1)');
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(form.getByText('The online link must be a web address, starting with https://.')).toBeVisible();
  await link.fill(ZOOM);
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(form).toBeHidden();

  await page.getByRole('button', { name: 'Month', exact: true }).click();
  const join = page.locator('.week-day').getByRole('link', { name: 'Open Zoom' });
  await expect(join).toHaveAttribute('href', ZOOM);
  await page.context().route('https://zoom.example.com/**', (route) => route.fulfill({ body: 'Call' }));
  const [popup] = await Promise.all([page.waitForEvent('popup'), join.click()]);
  expect(popup.url()).toBe(ZOOM);
  await popup.close();

  // Editing shows the link it has.
  await page.locator('.event', { hasText: 'Guitar class' }).getByRole('button', { name: 'Edit' }).click();
  await expect(page.locator('form.subform').getByLabel(/^Online link/)).toHaveValue(ZOOM);

  // It moves in person: with the link cleared, the place gets directions again.
  await page.locator('form.subform').getByLabel(/^Online link/).fill('');
  await page.locator('form.subform').getByLabel('Where', { exact: true }).fill('Music school');
  await page.locator('form.subform').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.week-day').getByRole('link', { name: 'Directions to Music school' })).toHaveAttribute('href', `${MAPS}Music%20school`);
});

test('an event with only a link shows its host, also to a kid', async ({ admin, devices }) => {
  const date = await today(admin);
  await call(admin, 'POST', '/events', { title: 'Chess club', link: ZOOM, allDay: true, startDate: date, endDate: date, memberIds: [marlowe.id] });
  const kid = await devices.as(marlowe);
  await expect(kid.getByRole('link', { name: 'Open zoom.example.com' }).first()).toHaveAttribute('href', ZOOM);
});

test('the shared screen says an event is online, and never shows its link', async ({ admin, devices }) => {
  const date = await today(admin);
  await call(admin, 'POST', '/events', { title: 'Coding club', location: `Zoom: ${ZOOM}`, allDay: true, startDate: date, endDate: date, memberIds: [marlowe.id] });
  const wall = await devices.blank();
  await wall.goto('/display');
  const code = (await wall.locator('.code').textContent()).replace(/\s/g, '');
  await call(admin, 'POST', '/devices/pair', { code, display: true });
  await expect(wall.locator('.ev', { hasText: 'Coding club' })).toContainText('Zoom');
  await expect(wall.locator('body')).not.toContainText('zoom.example.com');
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
