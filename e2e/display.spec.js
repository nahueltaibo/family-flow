import { addJob, addLaterTask, addTask, call, ensureMember, expect, openSettings, test, today } from './fixtures.js';

const FULL_HD = { viewport: { width: 1920, height: 1080 } };

test('a wall display shows its code, an admin approves it, and it keeps itself current', async ({ page, admin, devices }) => {
  const juno = await ensureMember(admin, { name: 'Sable', pin: '8531' });
  const date = await today(admin);
  await call(admin, 'POST', '/events', { title: 'Sable’s recital', allDay: true, startDate: date, endDate: date, memberIds: [juno.id] });
  await addTask(admin, juno, 'Pack the violin');

  // Nobody touches the display: it asks to join by itself and shows a code.
  const wall = await devices.blank(FULL_HD);
  const errors = [];
  wall.on('pageerror', (e) => errors.push(String(e)));
  wall.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await wall.goto('/display');
  await expect(wall.getByRole('heading', { name: 'Set up this display' })).toBeVisible();
  await expect(wall.getByRole('status')).toHaveText('Connected to Family Flow. Waiting for an admin to approve.');
  const code = (await wall.locator('.code').textContent()).replace(/\s/g, '');
  expect(code).toMatch(/^\d{6}$/);

  await page.goto('/');
  await openSettings(page, 'Devices');
  await page.getByRole('button', { name: 'Add a device', exact: true }).click();
  const pairForm = page.getByRole('form', { name: 'Add a device' });
  await pairForm.getByLabel('Code on the new device').fill(code);
  await pairForm.getByRole('checkbox', { name: /A wall display/ }).check();
  await expect(pairForm.getByRole('checkbox', { name: 'Sable' })).toBeDisabled();
  await expect(pairForm.getByRole('checkbox', { name: /The family screen/ })).toBeDisabled();
  await pairForm.getByRole('button', { name: 'Approve' }).click();
  // It sits with the shared screens, and its panel has nobody to approve.
  const row = page.getByRole('region', { name: 'Devices' }).locator('.dev-row', { hasText: 'Wall display · read-only' }).first();
  await expect(row).toContainText('Nobody uses it');
  await row.getByRole('button', { name: /^Manage/ }).click();
  const card = page.locator('form.device-panel');
  await expect(card).toContainText('Nobody signs in there');
  await expect(card.getByRole('button', { name: 'Allow' })).toHaveCount(0);

  // It fills in by itself, in the family screen's layout, at full HD with nothing scrolled or cut off.
  const todayPanel = wall.getByRole('region', { name: 'Today', exact: true });
  await expect(todayPanel).toContainText('Sable’s recital');
  await expect(wall.getByRole('heading', { level: 1 })).toHaveText(/^Good (morning|afternoon|evening)$/);
  const lane = wall.getByRole('region', { name: 'Tasks' }).getByRole('region', { name: 'Sable' });
  await expect(lane.locator('.lane-who')).toHaveText(/Sable.*0 of 1/);
  await expect(lane.locator('.tk', { hasText: 'Pack the violin' })).toContainText(/Closes in/);
  await expect(lane).toContainText('★');
  // A wall can't be tapped: what opens later is a quiet count, not a fold.
  await addLaterTask(admin, juno, 'Practise scales');
  await expect(lane.locator('.tally')).toHaveText('1 upcoming');
  await expect(lane.getByRole('button')).toHaveCount(0);
  // The job board sits in the well, read-only.
  await addJob(admin, [juno], 'Sweep the porch', { requiredFirst: false });
  const jobs = wall.getByRole('region', { name: 'Job board' });
  await expect(jobs.locator('.job', { hasText: 'Sweep the porch' })).toContainText('For Sable');
  await expect(jobs.getByRole('button')).toHaveCount(0);
  await expect(wall.getByText(/^Shopping/)).toHaveCount(0);
  // Nothing on the wall is a control.
  await expect(wall.locator('button, a, input')).toHaveCount(0);
  expect(await wall.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([1920, 1080]);
  expect(errors).toEqual([]);

  // A change elsewhere shows up without a reload.
  await call(admin, 'POST', '/events', { title: 'Sable’s bake sale', allDay: true, startDate: date, endDate: date, memberIds: [juno.id] });
  await expect(todayPanel).toContainText('Sable’s bake sale');

  // The app on a display goes straight back to the display.
  await wall.goto('/');
  await expect(wall).toHaveURL(/\/display$/);
  await expect(todayPanel).toContainText('Sable’s recital');

  // Revoked, it's a stranger again and shows a new code by itself.
  await card.getByRole('button', { name: 'Revoke device' }).click();
  await expect(wall.getByRole('heading', { name: 'Set up this display' })).toBeVisible();
  expect((await wall.locator('.code').textContent()).replace(/\s/g, '')).not.toBe(code);
});

test('a device approved for a person can’t use the display page', async ({ admin, devices }) => {
  const juno = await ensureMember(admin, { name: 'Sable', pin: '8531' });
  const tablet = await devices.as(juno, FULL_HD);
  await tablet.goto('/display');
  await expect(tablet.getByRole('heading', { name: 'This screen isn’t a display' })).toBeVisible();
  const res = await tablet.request.get('/api/v1/display');
  expect(res.status()).toBe(403);
});

test('a display goes dark for the night, and keeps its last data when the server is away', async ({ admin, devices }) => {
  const sable = await ensureMember(admin, { name: 'Sable', pin: '8531' });
  const date = await today(admin);
  await call(admin, 'POST', '/events', { title: 'Sable’s swim meet', allDay: true, startDate: date, endDate: date, memberIds: [sable.id] });
  const wall = await devices.blank(FULL_HD);
  await wall.goto('/display');
  const code = (await wall.locator('.code').textContent()).replace(/\s/g, '');
  await call(admin, 'POST', '/devices/pair', { code, display: true });
  const todayPanel = wall.getByRole('region', { name: 'Today', exact: true });
  await expect(todayPanel).toContainText('Sable’s swim meet');
  await expect(wall.locator('html')).toHaveAttribute('data-theme', 'light');

  // Night hours that cover now: the display turns dark by itself, then back.
  try {
    await call(admin, 'PUT', '/household/night', { nightStart: '00:00', nightEnd: '23:59' });
    await expect(wall.getByRole('region', { name: 'Tomorrow' })).toBeVisible();
    await expect(wall.locator('html')).toHaveAttribute('data-theme', 'dark');
  } finally {
    await call(admin, 'PUT', '/household/night', { nightStart: '20:30', nightEnd: '06:30' });
  }
  await expect(todayPanel).toBeVisible();

  // An admin sets the display's theme: it shows without a reload.
  const { device } = await call(wall.request, 'GET', '/session');
  try {
    await call(admin, 'PATCH', `/devices/${device.id}`, { theme: 'dark' });
    await expect(wall.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(todayPanel).toBeVisible();
  } finally {
    await call(admin, 'PATCH', `/devices/${device.id}`, { theme: 'system' });
  }
  await expect(wall.locator('html')).toHaveAttribute('data-theme', 'light');

  // The server goes away: the last data stays, with a warning.
  await wall.route('**/api/v1/display', (route) => route.abort());
  await call(admin, 'POST', '/events', { title: 'Sable’s late event', allDay: true, startDate: date, endDate: date, memberIds: [] });
  await expect(wall.getByRole('status')).toContainText('Can’t reach Family Flow since');
  await expect(todayPanel).toContainText('Sable’s swim meet');
  await expect(todayPanel).not.toContainText('Sable’s late event');
});

test('with six kids the wall shows three lanes across, every lane inside its panel', async ({ admin, devices }) => {
  const names = ['Alder', 'Birch', 'Cedar', 'Hazel', 'Larch', 'Wilhelmina'];
  const kids = [];
  for (const [i, name] of names.entries()) kids.push(await ensureMember(admin, { name, pin: `${7100 + i}` }));
  // More than a lane holds, one of them missed: the missed one stays in sight, the open ones make way.
  const date = await today(admin);
  const wilhelmina = kids.at(-1);
  await call(admin, 'POST', '/tasks', { memberId: wilhelmina.id, date, title: 'Feed the hens', icon: '🐔', showAt: '00:00', expiresAt: '00:01', reward: { amount: 2 }, needsApproval: false });
  for (let i = 1; i <= 8; i += 1) await addTask(admin, wilhelmina, `Chore ${i}`);
  const wall = await devices.blank(FULL_HD);
  // The test family has many kids; the wall gets just these six.
  await wall.route('**/api/v1/display', async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    if (json.kids) {
      const six = new Set(json.members.filter((m) => names.includes(m.name)).map((m) => m.id));
      json.kids = json.kids.filter((k) => six.has(k.memberId));
    }
    await route.fulfill({ response: res, json });
  });
  await wall.goto('/display');
  const code = (await wall.locator('.code').textContent()).replace(/\s/g, '');
  await call(admin, 'POST', '/devices/pair', { code, display: true });

  const panel = wall.getByRole('region', { name: 'Tasks' });
  await expect(panel.locator('.lane')).toHaveCount(6);
  expect(await panel.locator('.lanes').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(3);
  const bottom = await panel.evaluate((el) => el.getBoundingClientRect().bottom);
  for (const b of await panel.locator('.lane').evaluateAll((lanes) => lanes.map((l) => l.getBoundingClientRect().bottom))) expect(b).toBeLessThanOrEqual(bottom);
  // A lane never scrolls: what doesn't fit becomes "+N more".
  for (const el of await panel.locator('.lane').all()) expect(await el.evaluate((n) => n.scrollHeight <= n.clientHeight + 1)).toBe(true);
  const lane = panel.getByRole('region', { name: 'Wilhelmina' });
  await expect(lane.locator('.tk', { hasText: 'Feed the hens' })).toContainText('Missed');
  await expect(lane.locator('.more')).toHaveText(/^\+\d+ more$/);
  // Names show whole, on one line: never cut to an ellipsis or broken mid-word.
  for (const el of await panel.locator('.lane-name').all()) {
    expect(await el.evaluate((n) => n.scrollWidth <= n.clientWidth && n.getClientRects().length === 1 && n.offsetHeight < 1.5 * parseFloat(getComputedStyle(n).lineHeight)), await el.textContent()).toBe(true);
  }
  expect(await wall.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([1920, 1080]);
});
