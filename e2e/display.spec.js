import { addLaterTask, addTask, call, ensureMember, expect, openSettings, test, today } from './fixtures.js';

const FULL_HD = { viewport: { width: 1920, height: 1080 } };

test('a wall display shows its code, an admin approves it, and it keeps itself current', async ({ page, admin, devices }) => {
  const juno = await ensureMember(admin, { name: 'Sable', pin: '8531' });
  const date = await today(admin);
  await call(admin, 'POST', '/events', { title: 'Sable’s recital', allDay: true, startDate: date, endDate: date, memberIds: [juno.id] });
  await addTask(admin, juno, 'Pack the violin');

  // Nobody touches the display: it asks to join by itself and shows a code.
  const wall = await devices.blank(FULL_HD);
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

  // It fills in by itself, at full HD with nothing scrolled or cut off.
  const todayPanel = wall.getByRole('region', { name: 'Today', exact: true });
  await expect(todayPanel).toContainText('Sable’s recital');
  const junoRow = wall.getByRole('region', { name: 'Kids today' }).locator('.kid', { hasText: 'Sable' });
  await expect(junoRow).toContainText('Sable · 0 of 1');
  await expect(junoRow).toContainText('Next: Pack the violin');
  // A wall can't be tapped: what opens later is a quiet count, not a link.
  await addLaterTask(admin, juno, 'Practise scales');
  await expect(junoRow.locator('.kid-later')).toHaveText(/· 1 upcoming$/);
  await expect(junoRow.getByRole('button')).toHaveCount(0);
  // Stars, read-only, where the shopping card was.
  const stars = wall.locator('.stars');
  await expect(stars).toContainText('Stars');
  await expect(stars.locator('.star-row', { hasText: 'Sable' })).toContainText('★');
  await expect(wall.getByText(/^Shopping/)).toHaveCount(0);
  expect(await wall.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([1920, 1080]);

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

  // The server goes away: the last data stays, with a warning.
  await wall.route('**/api/v1/display', (route) => route.abort());
  await call(admin, 'POST', '/events', { title: 'Sable’s late event', allDay: true, startDate: date, endDate: date, memberIds: [] });
  await expect(wall.getByRole('status')).toContainText('Can’t reach Family Flow since');
  await expect(todayPanel).toContainText('Sable’s swim meet');
  await expect(todayPanel).not.toContainText('Sable’s late event');
});

test('with six kids the wall shows them two across, every row inside its panel', async ({ admin, devices }) => {
  const names = ['Alder', 'Birch', 'Cedar', 'Hazel', 'Larch', 'Maple'];
  for (const [i, name] of names.entries()) await ensureMember(admin, { name, pin: `${7100 + i}` });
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

  const panel = wall.getByRole('region', { name: 'Kids today' });
  await expect(panel.locator('.kid')).toHaveCount(6);
  expect(await panel.locator('.kid-rows').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(2);
  const bottom = await panel.evaluate((el) => el.getBoundingClientRect().bottom);
  for (const b of await panel.locator('.kid').evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().bottom))) expect(b).toBeLessThanOrEqual(bottom);
  await expect(wall.locator('.stars.compact .star-row')).toHaveCount(6);
  // Names and counts show whole: nothing cut to an ellipsis.
  for (const el of await wall.locator('.kid-head .clip, .star-row .clip').all()) expect(await el.evaluate((n) => n.scrollWidth <= n.clientWidth), await el.textContent()).toBe(true);
  expect(await wall.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([1920, 1080]);
});
