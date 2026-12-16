import { ADMIN, addJob, addLaterTask, addTask, call, doneYesterday, enterPin, ensureMember, expect, openSettings, test, today } from './fixtures.js';

const FULL_HD = { viewport: { width: 1920, height: 1080 } };
// The DP101 frame: 1280×800, so the 1422-wide stage grows to 889 tall at 0.9.
const FRAME = { viewport: { width: 1280, height: 800 } };

// Night and screens-off are the run's shared family settings: every test leaves them at their defaults.
test.afterEach(async ({ admin }) => {
  await call(admin, 'PUT', '/household/screens', { offStart: '00:00', offEnd: '06:00', idleSeconds: 15 });
  await call(admin, 'PUT', '/household/night', { nightStart: '20:30', nightEnd: '06:30' });
});

/** Night lays out inside the screen: Tonight and Tomorrow in view, and nothing scrolls. */
async function nightFits(wall) {
  for (const name of ['Tonight', 'Tomorrow']) {
    const box = await wall.getByRole('region', { name }).boundingBox();
    expect(box && box.width > 0 && box.height > 0, name).toBe(true);
    expect(box.x + box.width, name).toBeLessThanOrEqual(1280);
    expect(box.y + box.height, name).toBeLessThanOrEqual(800);
  }
  expect(await wall.evaluate(() => document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

/** A shared screen's code, read off its pairing page. */
const codeOf = async (wall) => (await wall.locator('.code').textContent()).replace(/\s/g, '');

test('a shared screen shows its code, an admin approves it for touch, and it keeps itself current', async ({ page, admin, devices }) => {
  const sable = await ensureMember(admin, { name: 'Sable', pin: '8531' });
  const date = await today(admin);
  await call(admin, 'POST', '/events', { title: 'Sable’s recital', allDay: true, startDate: date, endDate: date, memberIds: [sable.id] });
  await addTask(admin, sable, 'Pack the violin');

  // Nobody touches the screen: it asks to join by itself and shows a code.
  const wall = await devices.blank(FULL_HD);
  const errors = [];
  wall.on('pageerror', (e) => errors.push(String(e)));
  wall.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await wall.goto('/display');
  await expect(wall.getByRole('heading', { name: 'Set up this screen' })).toBeVisible();
  await expect(wall.getByRole('status')).toHaveText('Connected to Family Flow. Waiting for an admin to approve.');
  const code = await codeOf(wall);
  expect(code).toMatch(/^\d{6}$/);

  await page.goto('/');
  await openSettings(page, 'Devices');
  await page.getByRole('button', { name: 'Add a device', exact: true }).click();
  const pairForm = page.getByRole('form', { name: 'Add a device' });
  await pairForm.getByLabel('Code on the new device').fill(code);
  await expect(pairForm.getByRole('checkbox', { name: /^Read-only/ })).toBeDisabled();
  await pairForm.getByRole('checkbox', { name: /A shared screen/ }).check();
  await expect(pairForm.getByRole('checkbox', { name: 'Sable' })).toBeDisabled();
  await expect(pairForm.getByRole('checkbox', { name: /^Read-only/ })).not.toBeChecked();
  await pairForm.getByRole('button', { name: 'Approve' }).click();
  const row = page.getByRole('region', { name: 'Devices' }).locator('.dev-row', { hasText: 'Shared screen · kids sign in with their PIN' }).first();
  await expect(row).toContainText('Kids, with their PIN');
  await row.getByRole('button', { name: /^Manage/ }).click();
  const card = page.locator('form.device-panel');
  await expect(card.getByRole('checkbox', { name: /^Read-only/ })).not.toBeChecked();
  await expect(card.getByRole('button', { name: 'Allow' })).toHaveCount(0);

  // It fills in by itself, at full HD with nothing scrolled or cut off.
  const todayPanel = wall.getByRole('region', { name: 'Today', exact: true });
  await expect(todayPanel).toContainText('Sable’s recital');
  await expect(wall.getByRole('heading', { level: 1 })).toHaveText(/^Good (morning|afternoon|evening)$/);
  const lane = wall.getByRole('region', { name: 'Tasks' }).getByRole('region', { name: 'Sable' });
  await expect(lane.locator('.lane-line')).toHaveText(/Sable.*0 of 1/);
  await expect(lane.getByRole('button', { name: /^Pack the violin, Sable: until \d/ })).toBeVisible();
  await expect(lane).toContainText('★');
  // Kids only: no parent's face to tap.
  await expect(wall.getByRole('button', { name: 'Sable: open your screen' })).toBeVisible();
  await expect(wall.getByRole('button', { name: `${ADMIN.name}: open your screen` })).toHaveCount(0);
  await expect(todayPanel.getByRole('button', { name: /Calendar/ })).toBeVisible();
  // What opens later is a quiet count.
  await addLaterTask(admin, sable, 'Practise scales');
  await expect(lane.locator('.tally')).toHaveText('1 upcoming');
  expect(await wall.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([1920, 1080]);
  // Every tap target is 56 stage px or more: 75 px here at 1.35.
  for (const box of await wall.locator('.tgt').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(56 * 1.35 - 1);
  expect(errors).toEqual([]);

  // A change elsewhere shows up without a reload.
  await call(admin, 'POST', '/events', { title: 'Sable’s bake sale', allDay: true, startDate: date, endDate: date, memberIds: [sable.id] });
  await expect(todayPanel).toContainText('Sable’s bake sale');

  // The app on a shared screen goes straight back to the dashboard.
  await wall.goto('/');
  await expect(wall).toHaveURL(/\/display$/);
  await expect(todayPanel).toContainText('Sable’s recital');

  // Revoked, it's a stranger again and shows a new code by itself.
  await card.getByRole('button', { name: 'Revoke device' }).click();
  await expect(wall.getByRole('heading', { name: 'Set up this screen' })).toBeVisible();
  expect(await codeOf(wall)).not.toBe(code);
});

test('a device approved for a person can’t use the dashboard', async ({ admin, devices }) => {
  const sable = await ensureMember(admin, { name: 'Sable', pin: '8531' });
  const tablet = await devices.as(sable, FULL_HD);
  await tablet.goto('/display');
  await expect(tablet.getByRole('heading', { name: 'This isn’t a shared screen' })).toBeVisible();
  expect((await tablet.request.get('/api/v1/display')).status()).toBe(403);
});

test('a kid taps their name, types their PIN, and gets their own screen until Done', async ({ admin, devices }) => {
  const pippin = await ensureMember(admin, { name: 'Pippin', pin: '4826' });
  await addTask(admin, pippin, 'Feed the rabbit');
  const wall = await devices.wall({ ...FRAME, kids: [pippin] });
  // The DP101 uses the whole screen: no letterbox, no scroll.
  expect(await wall.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([1280, 800]);
  await expect(wall.locator('.tapcue')).toHaveCount(1);

  await wall.getByRole('button', { name: /^Feed the rabbit, Pippin/ }).click();
  const pad = wall.getByRole('dialog', { name: 'Pippin’s PIN' });
  await expect(pad).toContainText('It closes 15 s after your last touch.');
  await enterPin(pad, '0000');
  await expect(pad.getByRole('alert')).toHaveText('Wrong PIN. 4 tries left.');
  await pad.getByRole('button', { name: 'Cancel' }).click();
  await expect(pad).toBeHidden();

  await wall.getByRole('button', { name: 'Pippin: open your screen' }).click();
  await enterPin(pad, pippin.pin);
  // Their own kid screen, the same as on their tablet, with the session bar on top and no Done in the menu.
  const bar = wall.getByRole('region', { name: 'Signed in on the shared screen' });
  await expect(bar).toContainText('Pippin’s screen');
  await expect(bar.getByRole('timer')).toHaveText(/^Closes in \d+ s$/);
  await expect(wall.getByRole('button', { name: 'Done: Feed the rabbit' })).toBeVisible();
  await expect(wall.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Done, sign out' })).toHaveCount(0);
  await wall.getByRole('button', { name: 'Done: Feed the rabbit' }).click();

  await bar.getByRole('button', { name: /^Done/ }).click();
  await expect(wall).toHaveURL(/\/display$/);
  await expect(wall.getByRole('region', { name: 'Tasks' }).getByRole('region', { name: 'Pippin' }).locator('.lane-line')).toHaveText(/1 of 1/);
  expect((await call(wall.request, 'GET', '/session')).member).toBeNull();
});

test('with no touch the kid’s screen warns at 5 s, then closes back to the dashboard', async ({ admin, devices }) => {
  const odette = await ensureMember(admin, { name: 'Odette', pin: '3958' });
  const wall = await devices.wall({ ...FRAME, kids: [odette], clock: true });
  await wall.getByRole('button', { name: 'Odette: open your screen' }).click();
  await enterPin(wall.getByRole('dialog', { name: 'Odette’s PIN' }), odette.pin);
  const bar = wall.getByRole('region', { name: 'Signed in on the shared screen' });
  await expect(bar.getByRole('timer')).toHaveText(/^Closes in 1[45] s$/);

  await wall.clock.fastForward(11_000);
  await expect(bar).toHaveAttribute('data-warn', 'true');
  await expect(bar.getByRole('timer')).toHaveText(/^Closing in [1-5] s · touch to stay$/);
  // A touch starts the 15 s again.
  await bar.locator('.who').click();
  await expect(bar).toHaveAttribute('data-warn', 'false');

  await wall.clock.fastForward(16_000);
  await expect(wall).toHaveURL(/\/display$/);
  await expect(wall.getByRole('button', { name: 'Odette: open your screen' })).toBeVisible();
  expect((await call(wall.request, 'GET', '/session')).member).toBeNull();
});

test('five wrong PINs lock that kid for 30 s, with a countdown on the pad', async ({ admin, devices }) => {
  const indigo = await ensureMember(admin, { name: 'Indigo', pin: '6174' });
  const wall = await devices.wall({ ...FRAME, kids: [indigo], clock: true });
  await wall.getByRole('button', { name: 'Indigo: open your screen' }).click();
  const pad = wall.getByRole('dialog', { name: 'Indigo’s PIN' });
  for (let left = 4; left >= 1; left -= 1) {
    await enterPin(pad, '0000');
    await expect(pad.getByRole('alert')).toHaveText(`Wrong PIN. ${left} ${left === 1 ? 'try' : 'tries'} left.`);
  }
  await enterPin(pad, '0000');
  await expect(pad.getByRole('alert')).toHaveText(/^Too many wrong PINs\. Try again in (30|29) s\.$/);
  await expect(pad.getByRole('button', { name: '5', exact: true })).toBeDisabled();
  await wall.clock.fastForward(10_000);
  await expect(pad.getByRole('alert')).toHaveText(/^Too many wrong PINs\. Try again in (20|19) s\.$/);
  // The server holds the lock too: the right PIN is refused until it runs out.
  const res = await wall.request.post('/api/v1/session', { data: { memberId: indigo.id, pin: indigo.pin } });
  expect(res.status()).toBe(429);
  await pad.getByRole('button', { name: 'Cancel' }).click();
  await expect(pad).toBeHidden();
});

test('a PIN pad or “Who’s taking it?” left untouched closes after the idle time', async ({ admin, devices }) => {
  const clover = await ensureMember(admin, { name: 'Clover', pin: '5826' });
  await addJob(admin, [clover], 'Shake the rugs', { stars: 3, requiredFirst: false });
  const wall = await devices.wall({ ...FRAME, kids: [clover], jobs: ['Shake the rugs'], clock: true });
  await wall.getByRole('button', { name: 'Clover: open your screen' }).click();
  const pad = wall.getByRole('dialog', { name: 'Clover’s PIN' });
  await enterPin(pad, '58');
  await wall.clock.fastForward(10_000);
  await expect(pad).toBeVisible();
  await wall.clock.fastForward(6_000);
  await expect(pad).toBeHidden();

  await wall.getByRole('button', { name: 'Shake the rugs, ★ 3. Choose who takes it.' }).click();
  const who = wall.getByRole('dialog', { name: 'Who’s taking Shake the rugs?' });
  await expect(who).toBeVisible();
  await wall.clock.fastForward(16_000);
  await expect(who).toBeHidden();
});

test('a job asks who’s taking it, greys out who can’t yet, then the PIN opens their job board with it taken', async ({ admin, devices }) => {
  const oakley = await ensureMember(admin, { name: 'Oakley', pin: '5173' });
  const thistle = await ensureMember(admin, { name: 'Thistle', pin: '7319' });
  await addTask(admin, thistle, 'Unpack the lunchbox');
  await addJob(admin, [oakley, thistle], 'Rake the yard', { stars: 9, requiredFirst: true });
  const wall = await devices.wall({ ...FRAME, kids: [oakley, thistle], jobs: ['Rake the yard'] });

  await wall.getByRole('region', { name: 'Job board' }).getByRole('button', { name: 'Rake the yard, ★ 9. Choose who takes it.' }).click();
  const who = wall.getByRole('dialog', { name: 'Who’s taking Rake the yard?' });
  await expect(who.getByRole('button', { name: /^Thistle/ })).toBeDisabled();
  await expect(who.getByRole('button', { name: /^Thistle/ })).toContainText('Finish your tasks first · 1 left');
  await who.getByRole('button', { name: /^Oakley/ }).click();
  const pad = wall.getByRole('dialog', { name: 'Oakley’s PIN' });
  await expect(pad).toContainText('to take “Rake the yard”.');
  await enterPin(pad, oakley.pin);

  await expect(wall.getByRole('region', { name: 'Signed in on the shared screen' })).toContainText('Oakley’s screen');
  await expect(wall.locator('.job-held')).toContainText('Rake the yard');
});

test('the job board title asks who’s looking, then the PIN opens their board with nothing taken', async ({ admin, devices }) => {
  const bramble = await ensureMember(admin, { name: 'Bramble', pin: '6284' });
  const larkspur = await ensureMember(admin, { name: 'Larkspur', pin: '3917' });
  await addTask(admin, larkspur, 'Polish the spoons');
  await addJob(admin, [bramble, larkspur], 'Wash the bikes', { stars: 6, requiredFirst: true });
  const wall = await devices.wall({ ...FRAME, kids: [bramble, larkspur], jobs: ['Wash the bikes'], clock: true });
  const title = wall.getByRole('button', { name: 'Job board, 1 open. Choose who’s looking.' });
  expect((await title.boundingBox()).height).toBeGreaterThanOrEqual(44);

  await title.click();
  const who = wall.getByRole('dialog', { name: 'Who’s looking at the job board?' });
  await expect(who.getByRole('button', { name: /^Bramble/ })).toContainText('Board open · 1 job');
  // Tasks left don't stop a kid looking: their board shows the jobs locked.
  await expect(who.getByRole('button', { name: /^Larkspur/ })).toBeEnabled();
  await expect(who.getByRole('button', { name: /^Larkspur/ })).toContainText('Finish your tasks first · 1 left');
  await wall.keyboard.press('Escape');
  await expect(who).toBeHidden();
  await title.click();
  await who.getByRole('button', { name: 'Cancel' }).click();
  await expect(who).toBeHidden();

  await title.click();
  await who.getByRole('button', { name: /^Larkspur/ }).click();
  const pad = wall.getByRole('dialog', { name: 'Larkspur’s PIN' });
  await expect(pad).toContainText('to open your job board.');
  await enterPin(pad, '0000');
  await expect(pad.getByRole('alert')).toHaveText('Wrong PIN. 4 tries left.');
  await expect(wall).toHaveURL(/\/display$/);
  await enterPin(pad, larkspur.pin);

  await expect(wall.getByRole('region', { name: 'Signed in on the shared screen' })).toContainText('Larkspur’s screen');
  await expect(wall.getByText('🔒 Finish your task first. Then the board opens.')).toBeVisible();
  await expect(wall.locator('.job-held')).toHaveCount(0);
  await wall.clock.fastForward(16_000);
  await expect(wall).toHaveURL(/\/display$/);
  await expect(wall.getByRole('region', { name: 'Job board' })).toContainText('Wash the bikes');
  await expect(wall.getByRole('region', { name: 'Job board' })).not.toContainText('has it');
});

test('with one kid on the board, its title goes straight to their PIN', async ({ admin, devices }) => {
  const quince = await ensureMember(admin, { name: 'Quince', pin: '5048' });
  await addJob(admin, [quince], 'Dust the shelves', { stars: 2, requiredFirst: false });
  const wall = await devices.wall({ ...FRAME, kids: [quince], jobs: ['Dust the shelves'] });
  await wall.getByRole('button', { name: 'Job board, 1 open. Choose who’s looking.' }).click();
  const pad = wall.getByRole('dialog', { name: 'Quince’s PIN' });
  await expect(pad).toContainText('to open your job board.');
  await enterPin(pad, quince.pin);
  await expect(wall.getByRole('region', { name: 'Signed in on the shared screen' })).toContainText('Quince’s screen');
  await expect(wall.locator('.job-held')).toHaveCount(0);
});

test('the calendar opens with no PIN, in week and month, and goes back by itself', async ({ admin, devices }) => {
  const heather = await ensureMember(admin, { name: 'Heather', pin: '2753' });
  const date = await today(admin);
  // A busy day: more cards than the row has room for, so they swipe sideways.
  for (let i = 1; i <= 7; i += 1) {
    await call(admin, 'POST', '/events', { title: `Heather’s errand ${i}`, allDay: false, startDate: date, startTime: '23:00', endDate: date, endTime: '23:30', memberIds: [heather.id] });
  }
  await call(admin, 'POST', '/events', { title: 'Heather’s field trip', allDay: true, startDate: date, endDate: date, memberIds: [heather.id], notes: 'Packed lunch, no nuts.' });
  const wall = await devices.wall({ ...FRAME, kids: [heather], clock: true });

  await expect(wall.locator('.clock')).toHaveText(/^\d{1,2}:\d{2} (AM|PM)$/);
  await wall.getByRole('region', { name: 'Today', exact: true }).getByRole('button', { name: /Calendar/ }).click();
  await expect(wall.getByRole('heading', { level: 1 })).toHaveText(/^\w{3} \d+ to (\w{3} )?\d+$/);
  const day = wall.locator('.drow[data-today="true"]');
  await expect(day).toContainText('Heather’s field trip');
  await expect(wall.locator('.drow')).toHaveCount(7);
  await expect(wall.locator('[data-left]')).toHaveText(/^Back in \d+ s$/);
  await expect(day).toContainText(/\d+ events · swipe ›/);
  // Event times read on a 12-hour clock.
  await expect(day).toContainText('11:00 PM');
  await expect(day).not.toContainText('23:00');
  expect(await day.locator('.evs').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);

  // A minute passing doesn't redraw the open calendar, so a swipe stays where it was.
  const cards = day.locator('.evs');
  await cards.evaluate((el) => { el.dataset.kept = 'yes'; });
  for (let i = 0; i < 7; i += 1) {
    await wall.clock.fastForward(10_000);
    await wall.mouse.click(5, 300);
  }
  await expect(day.locator('.evs[data-kept="yes"]')).toHaveCount(1);

  await wall.getByRole('navigation', { name: 'View' }).getByRole('button', { name: 'Month' }).click();
  await expect(wall.locator('.cell')).toHaveCount(42);
  const picked = wall.getByRole('complementary', { name: 'Picked day' });
  await expect(picked).toContainText('Heather’s field trip');
  await expect(picked).toContainText('Packed lunch, no nuts.');
  await wall.getByRole('button', { name: 'Next month' }).click();
  await wall.locator('.cell:not([data-out])').first().click();
  await expect(picked).not.toContainText('Heather’s field trip');

  await wall.getByRole('button', { name: '‹ Dashboard' }).click();
  await expect(wall.getByRole('region', { name: 'Tasks' })).toBeVisible();

  // Left open with no touch, it goes back to the dashboard by itself.
  await wall.getByRole('region', { name: 'Today', exact: true }).getByRole('button', { name: /Calendar/ }).click();
  await expect(wall.locator('.drow')).toHaveCount(7);
  await wall.clock.fastForward(16_000);
  await expect(wall.getByRole('region', { name: 'Tasks' })).toBeVisible();
});

test('a read-only screen hides every way in, and a tap does nothing', async ({ admin, devices }) => {
  const marigold = await ensureMember(admin, { name: 'Marigold', pin: '9264' });
  await addTask(admin, marigold, 'Water the ferns');
  await addJob(admin, [marigold], 'Sweep the steps', { stars: 4, requiredFirst: false });
  const wall = await devices.wall({ ...FRAME, readOnly: true, kids: [marigold], jobs: ['Sweep the steps'] });
  await expect(wall.getByRole('region', { name: 'Tasks' }).getByRole('region', { name: 'Marigold' })).toContainText('Water the ferns');
  await expect(wall.getByRole('region', { name: 'Job board' })).toContainText('Sweep the steps');
  await expect(wall.locator('button, a, input')).toHaveCount(0);
  await expect(wall.locator('.tapcue, .chev, .cal-link')).toHaveCount(0);
  await wall.getByText('Water the ferns').click({ force: true });
  await wall.getByText('Sweep the steps').click({ force: true });
  await expect(wall.getByRole('dialog')).toHaveCount(0);
  expect((await wall.request.post('/api/v1/session', { data: { memberId: marigold.id, pin: marigold.pin } })).status()).toBe(403);
});

test('offline, a tap says it can’t sign in, and the warnings come in stages', async ({ admin, devices }) => {
  const tarragon = await ensureMember(admin, { name: 'Tarragon', pin: '8462' });
  const date = await today(admin);
  await call(admin, 'POST', '/events', { title: 'Tarragon’s swim meet', allDay: true, startDate: date, endDate: date, memberIds: [tarragon.id] });
  await addJob(admin, [tarragon], 'Rinse the jars', { stars: 2, requiredFirst: false });
  const wall = await devices.wall({ ...FRAME, kids: [tarragon], jobs: ['Rinse the jars'], clock: true });
  const todayPanel = wall.getByRole('region', { name: 'Today', exact: true });
  await expect(todayPanel).toContainText('Tarragon’s swim meet');

  // A quiet household: nothing changes for 10 minutes, so the last good read is old before the outage starts.
  await wall.clock.fastForward('10:00');
  // The server goes away, and the next fetch finds out. Under 5 minutes of outage nothing shows, but a tap gets no PIN pad.
  let failed = false;
  wall.on('requestfailed', (r) => { if (r.url().endsWith('/api/v1/display')) failed = true; });
  await wall.route('**/api/v1/display', (route) => route.abort());
  await call(admin, 'POST', '/events', { title: 'Tarragon’s late event', allDay: true, startDate: date, endDate: date, memberIds: [] });
  await expect(async () => {
    await wall.clock.fastForward(1_000);
    expect(failed).toBe(true);
  }).toPass();
  await wall.getByRole('button', { name: 'Tarragon: open your screen' }).click();
  const sheet = wall.getByRole('dialog', { name: 'Can’t sign in right now' });
  await expect(sheet).toBeVisible();
  await expect(wall.getByRole('button', { name: '5', exact: true })).toHaveCount(0);
  await expect(wall.locator('.offline')).toHaveCount(0);
  await wall.clock.fastForward(16_000);
  await expect(sheet).toBeHidden();

  // Past 5 minutes: a banner, "as of", and the last data it had.
  await wall.clock.fastForward('06:00');
  await expect(wall.getByRole('status')).toContainText('Can’t reach Family Flow since');
  await expect(todayPanel).toContainText(/as of \d/);
  await expect(todayPanel).toContainText('Tarragon’s swim meet');
  await expect(todayPanel).not.toContainText('Tarragon’s late event');
  await expect(wall.getByRole('region', { name: 'Job board' })).toContainText('Job board · 1 open');
  await expect(wall.getByRole('button', { name: /^Job board/ })).toHaveCount(0);

  // Past 3 hours: only the clock, the date and one line.
  await wall.clock.fastForward('03:00:00');
  await expect(wall.getByRole('status')).toHaveText(/^Offline since .+\. It reconnects by itself\.$/);
  await expect(wall.getByRole('region', { name: 'Tasks' })).toHaveCount(0);
});

test('night shows each kid’s bedtime list, and screens off go black until a touch', async ({ admin, devices }) => {
  test.setTimeout(60_000);
  const fern = await ensureMember(admin, { name: 'Fernando', pin: '1593' });
  await addTask(admin, fern, 'Brush teeth');
  const wall = await devices.wall({ ...FRAME, kids: [fern], clock: true });
  await expect(wall.locator('html')).toHaveAttribute('data-theme', 'light');
  try {
    await call(admin, 'PUT', '/household/night', { nightStart: '00:00', nightEnd: '23:59' });
    await expect(wall.getByRole('region', { name: 'Tomorrow' })).toBeVisible();
    await expect(wall.locator('html')).toHaveAttribute('data-theme', 'dark');
    await nightFits(wall);
    await expect(wall.getByRole('region', { name: 'Tonight' }).getByRole('button', { name: /Calendar/ })).toBeVisible();
    const kid = wall.getByRole('region', { name: 'Fernando' });
    await expect(kid.getByRole('button', { name: /^Fernando, before bed, 0 of 1 done/ })).toBeVisible();
    await kid.getByRole('button', { name: /^Brush teeth, Fernando/ }).click();
    await expect(wall.getByRole('dialog', { name: 'Fernando’s PIN' })).toBeVisible();
    await wall.getByRole('button', { name: 'Cancel' }).click();

    // Screens off all day: black, and a touch wakes it to Night for 15 s.
    await call(admin, 'PUT', '/household/screens', { offStart: '00:00', offEnd: '23:59', idleSeconds: 15 });
    await expect(wall.locator('.off')).toBeVisible();
    await expect(wall.getByRole('region', { name: 'Tomorrow' })).toHaveCount(0);
    await wall.mouse.click(640, 400);
    await expect(wall.getByRole('region', { name: 'Tomorrow' })).toBeVisible();
    await nightFits(wall);
    // A second touch keeps it lit for 15 s from then, not from the first.
    await wall.clock.fastForward(10_000);
    await wall.mouse.click(640, 400);
    await wall.clock.fastForward(10_000);
    await expect(wall.getByRole('region', { name: 'Tomorrow' })).toBeVisible();
    await wall.clock.fastForward(6_000);
    await expect(wall.locator('.off')).toBeVisible();
  } finally {
    await call(admin, 'PUT', '/household/screens', { offStart: '00:00', offEnd: '06:00', idleSeconds: 15 });
    await call(admin, 'PUT', '/household/night', { nightStart: '20:30', nightEnd: '06:30' });
  }
});

test('a kid’s row shows their streak beside their stars, by day and at night', async ({ admin, devices }) => {
  const yarrow = await ensureMember(admin, { name: 'Yarrow', pin: '7531' });
  const cleanUp = await doneYesterday(admin, yarrow, 'Feed the hens');
  await addTask(admin, yarrow, 'Brush teeth');
  const wall = await devices.wall({ ...FRAME, kids: [yarrow] });
  const head = wall.getByRole('region', { name: 'Yarrow' }).locator('.lane-head');
  await expect(head.locator('.points')).toHaveText('★ 15 · 🔥 1');
  await expect(head).toHaveAccessibleName(/15 stars, a 1-day streak/);
  try {
    await call(admin, 'PUT', '/household/night', { nightStart: '00:00', nightEnd: '23:59' });
    await expect(wall.getByRole('region', { name: 'Tomorrow' })).toBeVisible();
    await expect(head.locator('.points')).toHaveText('★ 15 · 🔥 1');
    await nightFits(wall);
  } finally {
    await call(admin, 'PUT', '/household/night', { nightStart: '20:30', nightEnd: '06:30' });
    await cleanUp();
  }
});

test('an admin sets screens off, the touch timeout and Read-only in Settings', async ({ page, admin, devices }) => {
  const wall = await devices.wall(FRAME);
  const { device } = await call(wall.request, 'GET', '/session');
  await page.goto('/');
  await openSettings(page, 'Home and schedule');
  const form = page.getByRole('form', { name: 'Shared screens' });
  await expect(form.getByLabel('Sign kids out after')).toHaveValue('15');
  try {
    await form.getByLabel('Screens off from').fill('23:30');
    await form.getByLabel('Sign kids out after').selectOption('30');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => (await call(admin, 'GET', '/session')).wallIdleSeconds).toBe(30);
    expect((await call(admin, 'GET', '/session')).offStart).toBe('23:30');
  } finally {
    await call(admin, 'PUT', '/household/screens', { offStart: '00:00', offEnd: '06:00', idleSeconds: 15 });
  }

  await openSettings(page, 'Devices');
  await page.getByRole('button', { name: `Manage ${device.name}` }).first().click();
  const card = page.locator('form.device-panel');
  await card.getByRole('checkbox', { name: /^Read-only/ }).check();
  await expect(wall.locator('.cal-link')).toHaveCount(0);
  await expect(wall.locator('button')).toHaveCount(0);
});

test('with six kids the dashboard shows three blocks across, every block inside its panel', async ({ admin, devices }) => {
  const names = ['Alder', 'Birch', 'Cedar', 'Hazel', 'Larch', 'Wilhelmina'];
  const kids = [];
  for (const [i, name] of names.entries()) kids.push(await ensureMember(admin, { name, pin: `${7100 + i}` }));
  // More than a block holds, one of them missed: the missed one stays in sight, the open ones make way.
  const date = await today(admin);
  const wilhelmina = kids.at(-1);
  await call(admin, 'POST', '/tasks', { memberId: wilhelmina.id, date, title: 'Feed the hens', icon: '🐔', showAt: '00:00', expiresAt: '00:01', reward: { amount: 2 }, needsApproval: false });
  for (let i = 1; i <= 8; i += 1) await addTask(admin, wilhelmina, `Chore ${i}`);
  const wall = await devices.wall({ ...FULL_HD, kids });

  const panel = wall.getByRole('region', { name: 'Tasks' });
  await expect(panel.locator('.lane')).toHaveCount(6);
  expect(await panel.locator('.lanes').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(3);
  const bottom = await panel.evaluate((el) => el.getBoundingClientRect().bottom);
  for (const b of await panel.locator('.lane').evaluateAll((lanes) => lanes.map((l) => l.getBoundingClientRect().bottom))) expect(b).toBeLessThanOrEqual(bottom);
  // A block never scrolls: what doesn't fit becomes "+N more".
  for (const el of await panel.locator('.lane').all()) expect(await el.evaluate((n) => n.scrollHeight <= n.clientHeight + 1)).toBe(true);
  const lane = panel.getByRole('region', { name: 'Wilhelmina' });
  await expect(lane.locator('.tk', { hasText: 'Feed the hens' })).toContainText('Missed');
  await expect(lane.locator('.more')).toHaveText(/^\+\d+ more$/);
  // Names show whole: never cut to an ellipsis or broken mid-word.
  for (const el of await panel.locator('.lane-name').all()) {
    expect(await el.evaluate((n) => n.scrollWidth <= n.clientWidth), await el.textContent()).toBe(true);
  }
  expect(await wall.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([1920, 1080]);
});
