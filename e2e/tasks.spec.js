import { addTask, call, ensureMember, expect, openSection, pickOnly, test, today } from './fixtures.js';

let milo;
test.beforeEach(async ({ admin }) => {
  milo = await ensureMember(admin, { name: 'Milo', pin: '1593' });
});

/**
 * Milo's lane on Today at phone width, where one kid's lane fills the screen: a lane under
 * 300 px drops the ✕, and how wide lanes are depends on how many kids the run has made.
 */
async function miloLane(page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Tasks' })).toBeVisible();
  // The rings only show when more than one kid has tasks today.
  const rings = page.getByRole('group', { name: 'Whose tasks' });
  if (await rings.count()) {
    // Picking redraws the page, so wait until that's done before anything else changes.
    const ring = rings.getByRole('button', { name: /^Milo · / });
    if ((await ring.getAttribute('aria-pressed')) !== 'true') await ring.click();
    await expect(ring).toHaveAttribute('aria-pressed', 'true');
  }
  return page.locator('.kidc', { hasText: 'Milo' });
}

/** Back to the laptop layout and its side menu, on a fresh load. */
async function laptop(page) {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');
}

/** A kid's done task card. Done cards start folded away. */
async function doneCard(kid, title) {
  await expect(kid.getByRole('button', { name: `Done: ${title}` })).toHaveCount(0);
  await kid.getByRole('button', { name: /completed · show$/ }).click();
  return kid.locator('.task-card', { hasText: title });
}

test('a parent adds a task, the kid ticks it and undoes it', async ({ page, devices }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Add a task' }).click();
  const form = page.locator('form.subform');
  // From Today the form starts as a one-off for today.
  await expect(form.getByRole('group', { name: 'When' }).getByRole('button', { name: 'Once' })).toHaveAttribute('aria-pressed', 'true');
  await form.getByLabel('What', { exact: true }).fill('Feed the fish');
  await pickOnly(form, 'Milo');
  // A task has two times: no due time.
  await expect(form.getByLabel('Due', { exact: true })).toHaveCount(0);
  await form.getByLabel('Shows at').fill('00:00');
  await form.getByLabel('Gone at').fill('23:59');
  await form.getByLabel('Stars', { exact: true }).fill('3');
  await form.getByRole('button', { name: 'Save task' }).click();
  await expect(form).toBeHidden();
  await expect(page.locator('.kidc', { hasText: 'Milo' })).toContainText('Feed the fish');

  const kid = await devices.as(milo);
  const done = kid.getByRole('button', { name: 'Done: Feed the fish' });
  // Kids get the same 44px tap size as everyone; stars are gold on pale gold.
  expect(await done.boundingBox()).toMatchObject({ width: 44, height: 44 });
  const stars = kid.locator('.task-card', { hasText: 'Feed the fish' }).locator('.reward');
  await expect(stars).toHaveCSS('color', 'rgb(150, 96, 15)');
  await expect(stars).toHaveCSS('background-color', 'rgb(251, 239, 214)');
  await done.click();
  const card = await doneCard(kid, 'Feed the fish');
  await expect(card.locator('.state-line')).toHaveText('Done');
  await expect(card.locator('.state-icon.state-done')).toBeVisible();
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect(kid.getByRole('button', { name: 'Done: Feed the fish' })).toBeVisible();
});

test('a task that needs approval waits for a parent, who approves it', async ({ page, admin, devices }) => {
  await addTask(admin, milo, 'Tidy the desk', { needsApproval: true });
  const kid = await devices.as(milo);
  await kid.getByRole('button', { name: 'Done: Tidy the desk' }).click();
  const waiting = await doneCard(kid, 'Tidy the desk');
  await expect(waiting).toContainText('Done · waiting for a parent');
  await expect(waiting.locator('.state-icon.state-waiting')).toHaveCSS('color', 'rgb(168, 98, 10)');

  await page.goto('/');
  // The approval waits in Needs you, never in the kid's task list.
  const needs = page.getByRole('region', { name: /^Needs you/ });
  const asking = needs.locator('.need', { hasText: 'Milo · Tidy the desk' });
  await expect(asking).toContainText('Task');
  await expect(page.locator('.kidc', { hasText: 'Milo' })).not.toContainText('Tidy the desk');
  await asking.getByRole('button', { name: 'Approve' }).click();
  await expect(asking).toHaveCount(0);
  // Approved, it folds in with the kid's finished tasks.
  const miloCard = page.locator('.kidc', { hasText: 'Milo' });
  await miloCard.locator('.fold').click();
  await expect(miloCard.locator('.tk[data-s="done"]', { hasText: 'Tidy the desk' })).toBeVisible();

  await kid.reload();
  await expect(await doneCard(kid, 'Tidy the desk')).toContainText('Done · approved');
});

test('a parent ticks a task for a kid', async ({ page, admin, devices }) => {
  await addTask(admin, milo, 'Pack the lunch');
  await page.goto('/');
  // The confirm only names the task and the kid: nothing is ever past due.
  const asked = page.waitForEvent('dialog').then((d) => d.message());
  await page.getByRole('button', { name: 'Mark done: Pack the lunch for Milo' }).click();
  expect(await asked).toBe('Mark “Pack the lunch” done for Milo?');
  await expect(page.getByRole('button', { name: 'Mark done: Pack the lunch for Milo' })).toBeHidden();

  const kid = await devices.as(milo);
  await expect((await doneCard(kid, 'Pack the lunch')).locator('.state-line')).toHaveText('Done');
});

test('a parent adds a repeating task and it shows up in today’s tasks', async ({ page }) => {
  await page.goto('/');
  await openSection(page, 'Routines');
  // Today has its own Tasks heading and + Add a task, so wait for the Routines button.
  await expect(page.getByRole('button', { name: 'Add a task', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add a task' }).click();
  const form = page.locator('form.subform');
  await form.getByLabel('What', { exact: true }).fill('Brush teeth');
  const icons = form.getByRole('radiogroup', { name: 'Icon' });
  await expect(icons.getByRole('radio', { name: 'star' })).toHaveAttribute('aria-checked', 'true');
  await icons.getByRole('radio', { name: 'teeth' }).click();
  await expect(icons.getByRole('radio', { name: 'teeth' })).toHaveAttribute('aria-checked', 'true');
  await pickOnly(form, 'Milo');
  await expect(form.getByRole('group', { name: 'When' }).getByRole('button', { name: 'Repeats' })).toHaveAttribute('aria-pressed', 'true');
  const types = form.getByRole('group', { name: 'Day types' });
  for (const type of ['Work', 'Weekend', 'Holiday']) await types.getByRole('button', { name: type }).click();
  await form.getByLabel('Shows at').fill('00:00');
  await form.getByLabel('Gone at').fill('23:59');
  await form.getByRole('button', { name: 'Save task' }).click();
  await expect(form).toBeHidden();
  const list = page.locator('section', { has: page.getByRole('heading', { name: 'Tasks', exact: true }) });
  await expect(list.locator('.item', { hasText: 'Brush teeth' })).toContainText('Milo');
  await expect(list.locator('.item', { hasText: 'Brush teeth' }).locator('.task-icon')).toHaveText('🦷');
  await expect(list.locator('.item', { hasText: 'Brush teeth' })).toContainText('School, Work, Weekend, Holiday · 00:00–23:59 · ★');
  await expect(list.locator('.item', { hasText: 'Brush teeth' })).not.toContainText('due');

  await openSection(page, 'Today');
  await expect(page.locator('.kidc', { hasText: 'Milo' })).toContainText('Brush teeth');
});

test('a parent saves a task with two schedules and sees which one applied today', async ({ page, admin }) => {
  await ensureMember(admin, { name: 'Ottilie', pin: '8642' });
  await page.goto('/');
  await openSection(page, 'Routines');
  await expect(page.getByRole('heading', { name: 'Tasks', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add a task' }).click();
  const form = page.locator('form.subform');
  await form.getByLabel('What', { exact: true }).fill('Floss');
  await pickOnly(form, 'Ottilie');
  const types = form.getByRole('group', { name: 'Day types' });
  for (const type of ['Work', 'Weekend', 'Holiday']) await types.getByRole('button', { name: type }).click();
  await form.getByLabel('Shows at').fill('00:00');
  await form.getByLabel('Gone at').fill('23:59');

  // The days split: the weekday types stay, Weekend and Holiday move to a new card with the same times.
  await form.getByRole('button', { name: '＋ Add another schedule' }).click();
  const first = form.getByRole('region', { name: 'Schedule: School days and work days' });
  const second = form.getByRole('region', { name: 'Schedule: Weekends and holidays' });
  await expect(first.getByLabel('Gone at')).toHaveValue('23:59');
  await expect(second.getByLabel('Gone at')).toHaveValue('23:59');
  // A day type the other card has shows dashed.
  await expect(second.getByRole('button', { name: /^🏫 School/ })).toHaveClass(/taken/);
  await second.getByLabel('Gone at').fill('23:58');
  await form.getByRole('button', { name: 'Save task' }).click();
  await expect(form).toBeHidden();

  const list = page.locator('section', { has: page.getByRole('heading', { name: 'Tasks', exact: true }) });
  await expect(list.locator('.item', { hasText: 'Floss' })).toContainText('Ottilie · School, Work 00:00–23:59 · Weekend, Holiday 00:00–23:58 · ★');

  // Opening it again shows the two cards.
  await list.getByRole('button', { name: 'Edit Floss' }).click();
  await expect(form.getByRole('region', { name: /^Schedule: / })).toHaveCount(2);
  await form.getByRole('button', { name: 'Cancel' }).click();

  await openSection(page, 'Today');
  const lane = page.locator('.kidc', { hasText: 'Ottilie' });
  await lane.getByRole('button', { name: 'Which schedule: Floss' }).click();
  await expect(lane.locator('.why-pop')).toContainText(/School days and work days|Weekends and holidays/);
  await expect(lane.locator('.why-pop')).toContainText('so Floss runs');
});

test('a kid gets their own schedule, overlaps are refused, and one card turns back into the simple form', async ({ page, admin }) => {
  await ensureMember(admin, { name: 'Ottilie', pin: '8642' });
  await ensureMember(admin, { name: 'Fenna', pin: '7531' });
  await page.goto('/');
  await openSection(page, 'Routines');
  await expect(page.getByRole('heading', { name: 'Tasks', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add a task' }).click();
  const form = page.locator('form.subform');
  await form.getByLabel('What', { exact: true }).fill('Water plants');
  await pickOnly(form, 'Ottilie');
  await form.getByRole('group', { name: 'Who' }).getByRole('button', { name: 'Fenna' }).click();
  for (const type of ['Work', 'Weekend', 'Holiday']) await form.getByRole('group', { name: 'Day types' }).getByRole('button', { name: type }).click();
  await form.getByLabel('Shows at').fill('00:00');
  await form.getByLabel('Gone at').fill('23:59');
  await form.getByRole('button', { name: '＋ Add another schedule' }).click();

  // School on both cards, both on Monday: the server refuses the clash.
  const school = form.getByRole('region', { name: 'Schedule: School days and work days' });
  await school.getByRole('group', { name: /^Weekdays for/ }).getByLabel('Mon').click();
  const weekendCard = form.getByRole('region', { name: 'Schedule: Weekends and holidays' });
  await weekendCard.getByRole('button', { name: /^🏫 School/ }).click();
  const both = form.getByRole('region', { name: 'Schedule: School days, weekends and holidays' });
  await both.getByRole('group', { name: /^Weekdays for/ }).getByLabel('Mon').click();
  await form.getByRole('button', { name: 'Save task' }).click();
  await expect(form.getByRole('alert')).toHaveText('School is in two schedules. Move it to one, or pick weekdays to split it.');
  const clashing = form.getByRole('region', { name: 'Schedule: School days, weekends and holidays · Mon' });
  await clashing.getByRole('group', { name: /^Weekdays for/ }).getByLabel('Mon').click();
  await form.getByRole('region', { name: 'Schedule: School days, weekends and holidays' }).getByRole('button', { name: /^🏫 School/ }).click();
  await form.getByRole('region', { name: 'Schedule: School days and work days · Mon' }).getByRole('group', { name: /^Weekdays for/ }).getByLabel('Mon').click();

  // Fenna gets her own times in the weekend card.
  const weekend = form.getByRole('region', { name: 'Schedule: Weekends and holidays' });
  await weekend.getByRole('button', { name: '🧒 Different for one kid' }).click();
  await weekend.getByRole('group', { name: /^Which kid differs/ }).getByRole('button', { name: 'Fenna' }).click();
  await expect(weekend.getByLabel('Fenna: gone at')).toHaveValue('23:59');
  await weekend.getByLabel('Fenna: gone at').fill('12:00');
  await form.getByRole('button', { name: 'Save task' }).click();
  await expect(form).toBeHidden();
  const list = page.locator('section', { has: page.getByRole('heading', { name: 'Tasks', exact: true }) });
  await expect(list.locator('.item', { hasText: 'Water plants' })).toContainText('Fenna differs');

  // Removing a card and Fenna's own schedule leaves one plain schedule: the simple form.
  await list.getByRole('button', { name: 'Edit Water plants' }).click();
  await form.getByRole('button', { name: 'Remove Weekends and holidays' }).click();
  await expect(form.getByRole('region', { name: /^Schedule: / })).toHaveCount(0);
  await expect(form.getByRole('group', { name: 'Day types' })).toBeVisible();
  await form.getByRole('button', { name: 'Save task' }).click();
  await expect(form).toBeHidden();
  await expect(list.locator('.item', { hasText: 'Water plants' })).not.toContainText('differs');
});

test('an open task has no icon until Gone at; later and missed show theirs in the state colour', async ({ page, admin, devices }) => {
  // The run's family lives where it's about noon, so these times are past, future and past.
  const juno = await ensureMember(admin, { name: 'Juno', pin: '3141' });
  const date = await today(admin);
  const add = (title, showAt, expiresAt) => call(admin, 'POST', '/tasks', {
    memberId: juno.id, date, title, icon: '⭐', showAt, expiresAt, reward: { amount: 1 }, needsApproval: false,
  });
  await add('Make the bed', '00:00', '23:59');
  await add('Practise piano', '23:00', '23:59');
  await add('Feed the cat', '00:00', '02:00');

  const kid = await devices.as(juno);
  // Open since midnight, so long past any old due time, and still not late.
  const open = kid.locator('.task-card', { hasText: 'Make the bed' });
  await expect(open.locator('.state-line')).toContainText('Closes in');
  await expect(open.locator('.state-icon')).toHaveCount(0);
  await expect(open).not.toContainText(/late|due/i);
  await kid.getByRole('button', { name: '⏳ 1 upcoming · show' }).click();
  await expect(kid.locator('.tile[data-s="later"]', { hasText: 'Practise piano' }).locator('.state-line.is-later')).toBeVisible();
  await expect(kid.locator('.state-line.is-missed')).toContainText('Feed the cat');
  await expect(kid.locator('.state-line.is-missed')).toHaveCSS('color', 'rgb(179, 38, 30)');

  await page.goto('/');
  const row = page.locator('.kidc', { hasText: 'Juno' }).locator('.tk', { hasText: 'Make the bed' });
  await expect(row.locator('.state-line')).toContainText('Closes in');
  await expect(row.locator('.state-icon')).toHaveCount(0);
});

test('a parent marks a missed task done, today or yesterday, and the kid gets its stars', async ({ page, admin, devices }) => {
  const tansy = await ensureMember(admin, { name: 'Tansy', pin: '2718' });
  const date = await today(admin);
  const yesterday = new Date(Date.parse(`${date}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const add = (title, day, stars) => call(admin, 'POST', '/tasks', {
    memberId: tansy.id, date: day, title, icon: '🧦', showAt: '00:00', expiresAt: '02:00', reward: { amount: stars }, needsApproval: true,
  });
  await add('Sort the socks', date, 4);
  await add('Water the fern', yesterday, 3);
  // Two days back is too long ago, so it never shows.
  await add('Fold the towels', new Date(Date.parse(`${date}T12:00:00Z`) - 2 * 86_400_000).toISOString().slice(0, 10), 2);

  // The kid has no way to tick a missed task.
  const kid = await devices.as(tansy);
  await expect(kid.locator('.state-line.is-missed')).toContainText('Sort the socks');
  await expect(kid.getByRole('button', { name: 'Done: Sort the socks' })).toHaveCount(0);

  await page.goto('/');
  const asked = page.waitForEvent('dialog').then((d) => d.message());
  await page.getByRole('button', { name: 'Mark done: Sort the socks for Tansy' }).click();
  expect(await asked).toBe('Mark “Sort the socks” done for Tansy? It’s past Gone at, and Tansy still gets ★ 4.');
  await expect(page.getByRole('button', { name: 'Mark done: Sort the socks for Tansy' })).toBeHidden();

  // Yesterday's missed task waits folded under today's, and can be marked done and undone there.
  const past = page.locator('.yesterday');
  await expect(past.getByRole('heading')).toHaveCount(0);
  await expect(past.locator('.tk')).toHaveCount(0);
  await past.getByRole('button', { name: '🕘 1 from yesterday · show' }).click();
  await expect(past.getByRole('button', { name: '🕘 1 from yesterday · hide' })).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('Fold the towels')).toHaveCount(0);
  await past.getByRole('button', { name: 'Mark done: Water the fern for Tansy' }).click();
  const row = past.locator('.tk', { hasText: 'Water the fern' });
  await expect(row.locator('.state-line')).toContainText('Done · approved · after Gone at');
  await row.getByRole('button', { name: 'Undo: Water the fern for Tansy' }).click();
  await expect(past.getByRole('button', { name: 'Mark done: Water the fern for Tansy' })).toBeVisible();
  // It stays open through those redraws, and Hide folds it again.
  await past.getByRole('button', { name: '🕘 1 from yesterday · hide' }).click();
  await expect(past.locator('.tk')).toHaveCount(0);

  await kid.reload();
  await expect(kid.locator('.yesterday')).toHaveCount(0);
  await expect(await doneCard(kid, 'Sort the socks')).toContainText('Done · approved · after Gone at');
  await openSection(page, 'Activity');
  await expect(page.getByText('Dana marked “Sort the socks” done for Tansy, after Gone at')).toBeVisible();
  // Today's stars stay paid; yesterday's were paid, then taken back by the undo.
  const { ledger } = await call(admin, 'GET', `/rewards/members/${tansy.id}`);
  expect(ledger.filter((e) => e.reason === 'task').reduce((n, e) => n + e.amount, 0)).toBe(4);
});

test('a parent deletes a task from Today and from the task form', async ({ page, admin }) => {
  await addTask(admin, milo, 'Sort the spoons');
  const { routine } = await call(admin, 'POST', '/routines', {
    title: 'Rake the gravel', icon: '🍂', kind: 'required', memberIds: [milo.id], date: await today(admin),
    showAt: '00:00', expiresAt: '23:59', reward: { amount: 2 },
  });
  const card = await miloLane(page);
  const asked = page.waitForEvent('dialog').then((d) => d.message());
  await card.getByRole('button', { name: 'Delete Sort the spoons' }).click();
  expect(await asked).toBe('Delete “Sort the spoons”?');
  await expect(card).not.toContainText('Sort the spoons');
  // A routine's task has no ✕ on Today: it goes from its form.
  await expect(card).toContainText('Rake the gravel');
  await expect(card.getByRole('button', { name: 'Delete Rake the gravel' })).toHaveCount(0);

  await laptop(page);
  await openSection(page, 'Routines');
  await page.getByRole('button', { name: 'Edit Rake the gravel' }).click();
  const form = page.locator('form.subform');
  // Saying no to the confirm leaves the form as it was.
  page.removeAllListeners('dialog');
  page.once('dialog', (d) => d.dismiss());
  await form.getByRole('button', { name: 'Delete' }).click();
  await expect(form).toBeVisible();
  await expect(form.getByRole('alert')).toBeHidden();
  page.on('dialog', (d) => d.accept());
  await form.getByRole('button', { name: 'Delete' }).click();
  await expect(form).toBeHidden();
  await expect(page.getByRole('button', { name: 'Edit Rake the gravel' })).toHaveCount(0);
  expect((await call(admin, 'GET', '/routines')).routines.some((r) => r.id === routine.id)).toBe(false);
});

test('a delete that is refused says why instead of doing nothing', async ({ page, admin }) => {
  const task = await addTask(admin, milo, 'Wipe the window');
  const { routine } = await call(admin, 'POST', '/routines', {
    title: 'Fold the napkins', icon: '🧺', kind: 'required', memberIds: [milo.id], date: await today(admin),
    showAt: '00:00', expiresAt: '23:59', reward: { amount: 2 },
  });
  // No live updates, so the page still shows what another device already deleted.
  await page.route('**/api/v1/stream', (route) => route.abort());
  const card = await miloLane(page);
  await expect(card).toContainText('Wipe the window');
  await call(admin, 'DELETE', `/tasks/${task.id}`);
  await card.getByRole('button', { name: 'Delete Wipe the window' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'No such task.' })).toBeVisible();

  await laptop(page);
  await openSection(page, 'Routines');
  await page.getByRole('button', { name: 'Edit Fold the napkins' }).click();
  const form = page.locator('form.subform');
  await expect(form.getByRole('button', { name: 'Delete' })).toBeVisible();
  await call(admin, 'DELETE', `/routines/${routine.id}`);
  await form.getByRole('button', { name: 'Delete' }).click();
  // The form stays open with the server's reason.
  await expect(form.getByRole('alert')).toHaveText('No such routine.');
  await expect(form).toBeVisible();
});
