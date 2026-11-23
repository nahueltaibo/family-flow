import { addTask, ensureMember, expect, openSection, test } from './fixtures.js';

let milo;
test.beforeEach(async ({ admin }) => {
  milo = await ensureMember(admin, { name: 'Milo', pin: '1593' });
});

/** A kid's done task card. Done cards start folded away. */
async function doneCard(kid, title) {
  await expect(kid.getByRole('button', { name: `Done: ${title}` })).toHaveCount(0);
  await kid.getByRole('button', { name: /done · show$/ }).click();
  return kid.locator('.task-card', { hasText: title });
}

test('a parent adds a task, the kid ticks it and undoes it', async ({ page, devices }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Add a task' }).click();
  const form = page.locator('form.subform');
  await form.getByLabel('For', { exact: true }).selectOption({ label: 'Milo' });
  await form.getByLabel('Title').fill('Feed the fish');
  await form.getByLabel('Shows at').fill('00:00');
  await form.getByLabel('Due at').fill('23:58');
  await form.getByLabel('Expires at').fill('23:59');
  await form.getByLabel('Stars').fill('3');
  await form.getByRole('button', { name: 'Add task' }).click();
  await expect(form).toBeHidden();
  await expect(page.locator('.person-tasks', { hasText: 'Milo' })).toContainText('Feed the fish');

  const kid = await devices.as(milo);
  const done = kid.getByRole('button', { name: 'Done: Feed the fish' });
  // Kid targets are 56px; stars are gold on pale gold.
  expect(await done.boundingBox()).toMatchObject({ width: 56, height: 56 });
  const stars = kid.locator('.task-card', { hasText: 'Feed the fish' }).locator('.reward');
  await expect(stars).toHaveCSS('color', 'rgb(150, 96, 15)');
  await expect(stars).toHaveCSS('background-color', 'rgb(251, 239, 214)');
  await done.click();
  const card = await doneCard(kid, 'Feed the fish');
  await expect(card).toContainText('Done on time');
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
  await expect(page.getByText('1 task is waiting for your OK')).toBeVisible();
  await page.locator('.item', { hasText: 'Tidy the desk' }).getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('1 task is waiting for your OK')).toBeHidden();

  await kid.reload();
  await expect(await doneCard(kid, 'Tidy the desk')).toContainText('Done · approved');
});

test('a parent ticks a task for a kid', async ({ page, admin, devices }) => {
  await addTask(admin, milo, 'Pack the lunch');
  await page.goto('/');
  await page.getByRole('button', { name: 'Mark done: Pack the lunch for Milo' }).click();
  await expect(page.getByRole('button', { name: 'Mark done: Pack the lunch for Milo' })).toBeHidden();

  const kid = await devices.as(milo);
  await expect(await doneCard(kid, 'Pack the lunch')).toContainText('Done on time');
});

test('a parent adds a routine and it shows up in today’s tasks', async ({ page }) => {
  await page.goto('/');
  await openSection(page, 'Routines');
  await page.getByRole('button', { name: 'Add a routine' }).click();
  const form = page.locator('form.subform');
  await form.getByLabel('Title').fill('Brush teeth');
  await form.getByRole('group', { name: 'For' }).getByLabel('Milo').check();
  const types = form.getByRole('group', { name: 'Day types' });
  for (const type of ['School', 'Work', 'Weekend', 'Holiday']) await types.getByLabel(type).check();
  await form.getByLabel('Shows at').fill('00:00');
  await form.getByLabel('Due at').fill('23:58');
  await form.getByLabel('Expires at').fill('23:59');
  await form.getByRole('button', { name: 'Add routine' }).click();
  await expect(form).toBeHidden();
  const routines = page.locator('section', { has: page.getByRole('heading', { name: 'Routines' }) });
  await expect(routines.locator('.item', { hasText: 'Brush teeth' })).toContainText('Milo');

  await openSection(page, 'Today');
  await expect(page.locator('.person-tasks', { hasText: 'Milo' })).toContainText('Brush teeth');
});
