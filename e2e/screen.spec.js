import { ADMIN, addJob, addTask, call, enterPin, ensureMember, expect, openSettings, test } from './fixtures.js';

test('the family screen ticks a kid’s task with their PIN', async ({ page, admin, devices }) => {
  const rosa = await ensureMember(admin, { name: 'Rosa', pin: '8642' });
  await addTask(admin, rosa, 'Water the plants');
  await addJob(admin, [rosa], 'Dust the shelves', { stars: 8, requiredFirst: false });

  const screen = await devices.blank();
  await screen.goto('/');
  await screen.getByLabel('Name for this device').fill('Kitchen screen');
  await screen.getByRole('button', { name: 'Ask to join' }).click();
  const code = (await screen.locator('.join-code').textContent()).replace(/\s/g, '');

  await page.goto('/');
  await openSettings(page, 'Devices');
  await page.getByRole('button', { name: 'Add a device', exact: true }).click();
  const pairForm = page.getByRole('form', { name: 'Add a device' });
  await pairForm.getByLabel('Code on the new device').fill(code);
  await pairForm.getByRole('checkbox', { name: /The family screen/ }).check();
  await expect(pairForm.getByRole('checkbox', { name: 'Rosa' })).toBeDisabled();
  await pairForm.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('region', { name: 'Devices' }).locator('.dev-row', { hasText: 'Kitchen screen' }).first()).toContainText('Family screen');

  // The Job board sits in the well, so kids see the extra stars.
  const board = screen.getByRole('complementary', { name: 'Now' }).getByRole('region', { name: 'Job board' });
  await expect(board).toContainText(/🧰 Job board · \d+ open/);
  await expect(board.getByRole('button', { name: 'Take Dust the shelves, ★ 8' })).toBeVisible();
  await expect(screen.getByPlaceholder('Add to the list')).toHaveCount(0);

  const rosaOnScreen = screen.locator('.fkid', { hasText: 'Rosa' });
  const row = rosaOnScreen.getByRole('button', { name: /^Water the plants, Closes in / });
  await expect(row).toHaveCSS('border-radius', '12px');
  expect((await row.boundingBox()).height).toBeGreaterThanOrEqual(52);
  await row.click();
  const pad = screen.getByRole('dialog', { name: 'Rosa, your PIN to tick it' });
  expect(await pad.getByRole('button', { name: '5', exact: true }).boundingBox()).toMatchObject({ width: 56, height: 56 });
  await enterPin(pad, '0000');
  await expect(pad.getByRole('alert')).toHaveText('Wrong PIN. 4 tries left.');
  await enterPin(pad, '8642');
  await expect(pad).toBeHidden();
  await expect(rosaOnScreen).toContainText('Rosa · 1 of 1');
  await rosaOnScreen.getByRole('button', { name: '✓ 1 completed · show' }).click();
  await expect(rosaOnScreen.getByRole('button', { name: /^Water the plants, done\./ }).locator('.state-icon.state-done')).toBeVisible();
});

test('on the family screen a parent marks a missed task done with their PIN', async ({ admin, devices }) => {
  const bramble = await ensureMember(admin, { name: 'Bramble', pin: '6174' });
  const date = (await call(admin, 'GET', '/tasks')).today;
  await call(admin, 'POST', '/tasks', {
    memberId: bramble.id, date, title: 'Hang the coat', icon: '🧥', showAt: '00:00', expiresAt: '02:00', reward: { amount: 2 }, needsApproval: false,
  });
  const screen = await devices.screen('Hall screen');
  const person = screen.locator('.fkid', { hasText: 'Bramble' });
  const row = person.getByRole('button', { name: /^Hang the coat, missed\./ });
  await row.click({ button: 'right' });
  const sheet = screen.getByRole('dialog', { name: 'Parent options' });
  await sheet.getByRole('button', { name: 'Mark done for Bramble' }).click();
  // With more than one parent the sheet asks who first.
  const dana = sheet.getByRole('button', { name: 'Dana' });
  if (await dana.isVisible()) await dana.click();
  const pad = screen.getByRole('dialog', { name: 'Dana, your PIN to mark done for Bramble' });
  await enterPin(pad, ADMIN.pin);
  await expect(pad).toBeHidden();
  await expect(person).toContainText('Bramble · 1 of 1');
});

test('the family screen at 1280×800: the parent grid, each kid’s stars, and a shared job asks who', async ({ admin, devices }) => {
  const fern = await ensureMember(admin, { name: 'Fern', pin: '3197' });
  const moss = await ensureMember(admin, { name: 'Moss', pin: '7319' });
  await call(admin, 'POST', '/rewards/ledger', { memberId: fern.id, amount: 7, note: 'Head start' });
  await addTask(admin, fern, 'Brush the dog');
  await addJob(admin, [fern, moss], 'Rake the yard', { stars: 6, requiredFirst: false });
  await addJob(admin, [fern], 'Brush the cat', { stars: 3, requiredFirst: false });
  const screen = await devices.screen('Den screen', { viewport: { width: 1280, height: 800 } });
  // Nothing the screen reads is refused: it has its own route for the kids' stars.
  const refused = [];
  screen.on('response', (r) => { if (r.status() === 403) refused.push(r.url()); });
  await screen.reload();

  await expect(screen.getByRole('complementary', { name: 'Now' }).locator('.dash-clock')).toHaveText(/^\d{1,2}:\d{2}$/);
  await expect(screen.getByText('Family Screen · no sign-in')).toBeVisible();
  const events = screen.getByRole('region', { name: /^(Today|Tonight)$/ });
  const tasks = screen.getByRole('region', { name: 'Tasks', exact: true });
  await expect(events).toBeVisible();
  await expect(tasks).toBeVisible();
  const [e, t] = [await events.boundingBox(), await tasks.boundingBox()];
  expect(t.width / e.width).toBeGreaterThan(1.9);
  await expect(events.getByRole('button', { name: /\+ Add/ })).toHaveCount(0);
  await expect(screen.locator('.dash-days .dash-day')).toHaveCount(5);
  await expect(screen.locator('.fkid', { hasText: 'Fern' }).locator('.kidc-head')).toContainText(/★ \d+/);
  expect(await screen.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(800);
  expect(refused).toEqual([]);
  await expect(screen.getByRole('region', { name: 'Job board' }).locator('.fjob', { hasText: 'Brush the cat' })).toContainText('For Fern');

  await screen.getByRole('region', { name: 'Job board' }).getByRole('button', { name: 'Take Rake the yard, ★ 6' }).click();
  const who = screen.getByRole('dialog', { name: 'Who’s taking “Rake the yard”?' });
  await who.getByRole('button', { name: 'Moss' }).click();
  const pad = screen.getByRole('dialog', { name: 'Moss, your PIN to take “Rake the yard”' });
  await enterPin(pad, '7319');
  await expect(pad).toBeHidden();
  await expect(screen.getByRole('region', { name: 'Job board' }).locator('.fjob', { hasText: 'Rake the yard' })).toContainText('Moss has it');
});

test('a change notice while a kid types their PIN keeps the digits pressed so far', async ({ admin, devices }) => {
  const ines = await ensureMember(admin, { name: 'Ines', pin: '3816' });
  const screen = await devices.screen('Den screen');
  await screen.getByRole('button', { name: 'Ines: open your own page with your PIN' }).click();
  await enterPin(screen, '38');
  await expect(screen.locator('.dots .dot.on')).toHaveCount(2);

  // A listener of our own tells us when the notice has reached the page.
  await screen.evaluate(() => new Promise((listening) => {
    const source = new EventSource('/api/v1/stream');
    window.testNotice = new Promise((resolve) => source.addEventListener('tasks.changed', () => { source.close(); resolve(); }));
    source.addEventListener('open', listening);
  }));
  await addTask(admin, ines, 'Feed the fish');
  await screen.evaluate(() => window.testNotice);

  await expect(screen.locator('.dots .dot.on')).toHaveCount(2);
  await enterPin(screen, '16');
  await expect(screen.getByRole('heading', { name: 'Hi, Ines' })).toBeVisible();
  await expect(screen.getByRole('button', { name: 'Done: Feed the fish' })).toBeVisible();
});
