import { addLaterTask, addTask, call, ensureMember, expect, test } from './fixtures.js';

// Each test's family lives where it's about noon, so a task from 22:00 hasn't opened yet.

test('a kid’s tasks that open later fold behind a link between the open list and the completed one', async ({ admin, devices }) => {
  const saoirse = await ensureMember(admin, { name: 'Saoirse', pin: '4826' });
  await addTask(admin, saoirse, 'Feed the fish');
  const done = await addTask(admin, saoirse, 'Make the bed');
  await call(admin, 'POST', `/tasks/${done.id}/complete`);
  await addLaterTask(admin, saoirse, 'Lay the table');
  await addLaterTask(admin, saoirse, 'Pack the bag');

  const kid = await devices.as(saoirse);
  const panel = kid.locator('.my-tasks');
  const later = panel.getByRole('button', { name: '⏳ 2 upcoming · show' });
  await expect(later).toBeVisible();
  await expect(panel.locator('.task-card', { hasText: 'Lay the table' })).toHaveCount(0);
  // Open tasks, then upcoming, then completed.
  await expect(panel.locator('.fold')).toHaveText(['⏳ 2 upcoming · show', '✓ 1 completed · show']);
  const open = await panel.locator('.task-card', { hasText: 'Feed the fish' }).boundingBox();
  expect((await later.boundingBox()).y).toBeGreaterThan(open.y);

  await later.click();
  const card = panel.locator('.tile[data-s="later"]', { hasText: 'Lay the table' });
  await expect(card.locator('.state-line.is-later')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Done: Lay the table' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: '⏳ 2 upcoming · hide' })).toHaveAttribute('aria-expanded', 'true');
  // Unfolded stays unfolded through a redraw.
  await addTask(admin, saoirse, 'Water the cress');
  await expect(panel.locator('.task-card', { hasText: 'Water the cress' })).toBeVisible();
  await expect(card).toBeVisible();

  await panel.getByRole('button', { name: '⏳ 2 upcoming · hide' }).click();
  await expect(card).toHaveCount(0);
});

test('with nothing still to open, a kid sees no upcoming link', async ({ admin, devices }) => {
  const ives = await ensureMember(admin, { name: 'Ives', pin: '9157' });
  await addTask(admin, ives, 'Brush the dog');
  const kid = await devices.as(ives);
  await expect(kid.locator('.task-card', { hasText: 'Brush the dog' })).toBeVisible();
  await expect(kid.getByRole('button', { name: /upcoming/ })).toHaveCount(0);
});

test('a parent’s lane folds a kid’s later tasks the same way', async ({ page, admin }) => {
  const odile = await ensureMember(admin, { name: 'Odile', pin: '3719' });
  await addTask(admin, odile, 'Sort the socks');
  await addLaterTask(admin, odile, 'Bath time');
  await page.goto('/');
  const lane = page.locator('.kidc', { hasText: 'Odile' });
  await expect(lane.locator('.tk', { hasText: 'Sort the socks' })).toBeVisible();
  await expect(lane.locator('.tk', { hasText: 'Bath time' })).toHaveCount(0);
  await lane.getByRole('button', { name: '⏳ 1 upcoming · show' }).click();
  await expect(lane.locator('.tk[data-s="later"]', { hasText: 'Bath time' })).toContainText('From');
  await lane.getByRole('button', { name: '⏳ 1 upcoming · hide' }).click();
  await expect(lane.locator('.tk', { hasText: 'Bath time' })).toHaveCount(0);
});

test('the family screen folds a kid’s later tasks, and shows no link when there are none', async ({ admin, devices }) => {
  const pim = await ensureMember(admin, { name: 'Pim', pin: '6391' });
  const tove = await ensureMember(admin, { name: 'Tove', pin: '2753' });
  await addTask(admin, pim, 'Hang the towels');
  await addLaterTask(admin, pim, 'Read a chapter');
  await addTask(admin, tove, 'Tidy the shoes');

  const screen = await devices.screen('Landing screen');
  const card = screen.locator('.fkid', { hasText: 'Pim' });
  await expect(card.getByRole('button', { name: /^Hang the towels, Closes in / })).toBeVisible();
  await expect(card.getByRole('button', { name: /^Read a chapter,/ })).toHaveCount(0);
  await card.getByRole('button', { name: '⏳ 1 upcoming · show' }).click();
  const row = card.getByRole('button', { name: /^Read a chapter, from / });
  await expect(row).toHaveAttribute('data-s', 'later');
  // Not open yet, so a tap asks nobody for a PIN.
  await row.click();
  await expect(screen.getByRole('dialog')).toHaveCount(0);
  await card.getByRole('button', { name: '⏳ 1 upcoming · hide' }).click();
  await expect(row).toHaveCount(0);

  const other = screen.locator('.fkid', { hasText: 'Tove' });
  await expect(other.getByRole('button', { name: /^Tidy the shoes,/ })).toBeVisible();
  await expect(other.getByRole('button', { name: /upcoming/ })).toHaveCount(0);
});
