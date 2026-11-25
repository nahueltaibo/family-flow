import { addJob, addTask, call, enterPin, ensureMember, expect, openSection, pickOnly, test } from './fixtures.js';

// Kids of their own, with jobs only for them, so other specs never see these jobs.
let ezra;
let nell;
test.beforeEach(async ({ admin }) => {
  ezra = await ensureMember(admin, { name: 'Ezra', pin: '7314' });
  nell = await ensureMember(admin, { name: 'Nell', pin: '8426' });
});

const board = (kid) => kid.locator('section.job-board');

test('a parent adds an optional task, and the board opens once the kid’s tasks are done', async ({ page, admin, devices }) => {
  await page.goto('/');
  await openSection(page, 'Routines');
  // Today has its own Tasks heading and + Add a task, so wait for the Routines button.
  await expect(page.getByRole('button', { name: 'Add a task', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add a task' }).click();
  const form = page.locator('form.subform');
  await form.getByLabel('What', { exact: true }).fill('Wash the car');
  await form.getByLabel('Stars', { exact: true }).fill('40');
  await form.getByRole('button', { name: 'More…' }).click();
  const picker = page.getByRole('dialog', { name: 'Pick an icon' });
  await picker.getByRole('searchbox', { name: 'Search emoji' }).fill('car');
  await picker.getByRole('button', { name: 'car', exact: true }).click();
  await expect(picker).toHaveCount(0);
  await expect(form.getByRole('radiogroup', { name: 'Icon' }).getByRole('radio', { name: 'car' })).toHaveAttribute('aria-checked', 'true');
  await form.getByRole('group', { name: 'Kind' }).getByRole('button', { name: /Optional/ }).click();
  await pickOnly(form, 'Ezra');
  await expect(form.getByRole('radio', { name: /One kid takes it/ })).toBeChecked();
  await expect(form.getByRole('checkbox', { name: /Required tasks first/ })).toBeChecked();
  await form.getByRole('group', { name: 'When' }).getByRole('button', { name: 'Once' }).click();
  await form.getByLabel('Shows at').fill('00:00');
  await form.getByLabel('Gone at').fill('23:59');
  await form.getByRole('button', { name: 'Save task' }).click();
  await expect(form).toBeHidden();
  const job = page.locator('.item', { hasText: 'Wash the car' });
  await expect(job).toContainText('Ezra · One kid takes it · Once');
  await expect(job.locator('.task-icon')).toHaveText('🚗');

  // A required task keeps the board closed until it's done.
  await addTask(admin, ezra, 'Tidy your room');
  const kid = await devices.as(ezra);
  const entry = kid.locator('.job-entry');
  await expect(entry).toContainText('Finish your tasks to open it');
  await entry.getByRole('button', { name: /Job board/ }).click();
  await expect(board(kid).getByRole('status')).toContainText('Finish your task first');
  await expect(board(kid).getByRole('button', { name: 'I’ll do it: Wash the car' })).toBeDisabled();
  await expect(board(kid).getByRole('button', { name: 'I’ll do it: Wash the car' })).toHaveText('🔒 Tasks first');

  await kid.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Today', exact: true }).click();
  await kid.getByRole('button', { name: 'Done: Tidy your room' }).click();
  await expect(entry).toContainText('1 job for extra stars');
  await entry.getByRole('button', { name: /Job board/ }).click();
  await expect(board(kid).getByRole('status')).toContainText('The board is open');
  await board(kid).getByRole('button', { name: 'I’ll do it: Wash the car' }).click();

  const yours = board(kid).locator('.job-held');
  await expect(yours).toContainText('Wash the car');
  // The hold lasts until the job's Gone at.
  await expect(yours).toContainText(/Closes in \d.*, or it goes back on the board/);
  await yours.getByRole('button', { name: 'Done: Wash the car' }).click();
  await expect(board(kid).locator('.job-line', { hasText: 'Wash the car' })).toContainText('★ 40');
  // 5 for the room, 10 all-done bonus, 40 for the car.
  await expect(kid.getByRole('button', { name: '55 stars, open rewards' })).toBeVisible();
});

test('one kid takes a job, the other sees it taken, and "each" jobs are taken then ticked from the list', async ({ admin, devices }) => {
  await addJob(admin, [ezra, nell], 'Sweep the porch', { stars: 20 });
  await addJob(admin, [ezra, nell], 'Rake the leaves', { stars: 50 });
  await addJob(admin, [ezra, nell], 'Make your bed', { claim: 'each', stars: 5 });

  const kid = await devices.as(nell);
  await kid.locator('.job-entry').getByRole('button', { name: /Job board/ }).click();
  await board(kid).getByRole('button', { name: 'I’ll do it: Sweep the porch' }).click();
  await expect(board(kid).locator('.job-held')).toContainText('Sweep the porch');
  // One job at a time, but "each" jobs don't count.
  await expect(board(kid).getByRole('button', { name: 'I’ll do it: Rake the leaves' })).toBeDisabled();
  await expect(board(kid).locator('.job-card', { hasText: 'Rake the leaves' })).toContainText('finish your job first');
  await board(kid).getByRole('button', { name: 'I’ll do it: Make your bed' }).click();
  await expect(board(kid).locator('.job-held', { hasText: 'Make your bed' })).toBeVisible();

  // A taken job waits on the kid's own list, and Done there pays it.
  const sections = kid.getByRole('navigation', { name: 'Sections' });
  await sections.getByRole('button', { name: 'Today', exact: true }).click();
  // Jobs never count toward the day's required tasks.
  await expect(kid.getByRole('heading', { name: 'My tasks · 0 of 0' })).toBeVisible();
  await kid.getByRole('button', { name: 'Done: Make your bed' }).click();
  await expect(kid.getByRole('button', { name: '5 stars, open rewards' })).toBeVisible();
  await kid.locator('.job-entry').getByRole('button', { name: /Job board/ }).click();
  await expect(board(kid).locator('.job-line', { hasText: 'Make your bed' })).toBeVisible();

  // Giving it back frees the slot.
  await board(kid).locator('.job-held', { hasText: 'Sweep the porch' }).getByRole('button', { name: 'Give back' }).click();
  await expect(board(kid).getByRole('button', { name: 'I’ll do it: Rake the leaves' })).toBeEnabled();
  await board(kid).getByRole('button', { name: 'I’ll do it: Rake the leaves' }).click();

  const other = await devices.as(ezra);
  await other.locator('.job-entry').getByRole('button', { name: /Job board/ }).click();
  await expect(board(other).locator('.job-line.sunken', { hasText: 'Rake the leaves' })).toBeVisible();
  await expect(board(other).getByRole('button', { name: 'I’ll do it: Sweep the porch' })).toBeEnabled();
  // An "each kid" job can be given back too.
  await board(other).getByRole('button', { name: 'I’ll do it: Make your bed' }).click();
  await board(other).locator('.job-held', { hasText: 'Make your bed' }).getByRole('button', { name: 'Give back' }).click();
  await expect(board(other).getByRole('button', { name: 'I’ll do it: Make your bed' })).toBeEnabled();
});

test('the family screen takes a job with the kid’s PIN', async ({ page, admin, devices }) => {
  const bea = await ensureMember(admin, { name: 'Bea', pin: '5173' });
  await addJob(admin, [bea], 'Water the plants', { stars: 10 });

  const screen = await devices.screen('Hall screen');

  const card = screen.locator('.fkid', { hasText: 'Bea' });
  // Only Bea can take it, so the tap goes straight to her PIN.
  await screen.getByRole('region', { name: 'Job board' }).getByRole('button', { name: 'Take Water the plants, ★ 10' }).click();
  const pad = screen.getByRole('dialog', { name: 'Bea, your PIN to take “Water the plants”' });
  await enterPin(pad, '0000');
  await expect(pad.getByRole('alert')).toHaveText('Wrong PIN. 4 tries left.');
  await enterPin(pad, '5173');
  await expect(pad).toBeHidden();

  // The taken job is one of Bea's rows now, ticked the same way.
  const row = card.getByRole('button', { name: /^Water the plants, Closes in / });
  await row.click();
  await expect(card.getByRole('button', { name: '✓ 1 completed · show' })).toBeVisible();
});

test('a kid with no jobs today still sees where the job board is', async ({ admin, devices }) => {
  const cora = await ensureMember(admin, { name: 'Cora', pin: '6284' });
  const kid = await devices.as(cora);
  const entry = kid.locator('.job-entry');
  await expect(entry).toContainText('No jobs today');
  await entry.getByRole('button', { name: /Job board/ }).click();
  await expect(board(kid)).toContainText('No jobs today.');
});

test('a kid’s own view on the family screen shows their job board', async ({ page, admin, devices }) => {
  const otto = await ensureMember(admin, { name: 'Otto', pin: '4917' });
  await addJob(admin, [otto], 'Feed the cat', { stars: 15 });

  const screen = await devices.screen('Porch screen');

  await screen.getByRole('button', { name: 'Otto: open your own page with your PIN' }).click();
  await enterPin(screen, '4917');
  await board(screen).getByRole('button', { name: 'I’ll do it: Feed the cat' }).click();
  await expect(board(screen).locator('.job-held')).toContainText('Feed the cat');
});
