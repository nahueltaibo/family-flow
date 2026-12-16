import { addJob, addTask, call, doneYesterday, ensureMember, expect, test } from './fixtures.js';

const needsYou = (page) => page.getByRole('region', { name: /^Needs you/ });

/** The kid asks for the starter "Screen time, 15 min" reward through the API. */
async function ask(kid) {
  const { items } = await call(kid.request, 'GET', '/rewards/catalog');
  const item = items.find((i) => i.title === 'Screen time, 15 min');
  return (await call(kid.request, 'POST', '/rewards/requests', { catalogId: item.id })).request;
}

test('a reward request waits in Needs you: Not now and Approve, with no Rewards card on Today', async ({ page, admin, devices }) => {
  const quill = await ensureMember(admin, { name: 'Quill', pin: '4826' });
  await call(admin, 'POST', '/rewards/ledger', { memberId: quill.id, amount: 30, note: 'Head start' });
  const kid = await devices.as(quill);
  await ask(kid);

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Rewards', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'All rewards ›' })).toHaveCount(0);
  const asked = needsYou(page).locator('.need', { hasText: 'Quill asked: Screen time, 15 min' });
  await expect(asked).toContainText('Reward');
  await expect(asked).toContainText('★ 15 · has ★ 30');
  await asked.getByRole('button', { name: 'Not now' }).click();
  await expect(asked).toHaveCount(0);

  await ask(kid);
  await page.reload();
  await asked.getByRole('button', { name: 'Approve' }).click();
  await expect(asked).toHaveCount(0);
  const { points } = await call(admin, 'GET', `/rewards/members/${quill.id}`);
  expect(points).toBe(15);
});

test('on a parent’s phone Needs you sits on Today, and Routines has a tab', async ({ admin, devices }) => {
  const quill = await ensureMember(admin, { name: 'Quill', pin: '4826' });
  const sasha = await ensureMember(admin, { name: 'Sasha', role: 'parent', pin: '7351' });
  await call(admin, 'POST', '/rewards/ledger', { memberId: quill.id, amount: 15, note: 'Another start' });
  await ask(await devices.as(quill));
  const phone = await devices.as(sasha, { viewport: { width: 390, height: 844 } });
  await expect(needsYou(phone).locator('.need', { hasText: 'Quill asked' })).toBeVisible();
  const tabs = phone.getByRole('navigation', { name: 'Sections' });
  await tabs.getByRole('button', { name: 'Routines' }).click();
  await expect(tabs.getByRole('button', { name: 'Routines' })).toHaveAttribute('aria-current', 'page');
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('a kid’s Today on a tablet: the grid, their stars in the well, and no Saving for', async ({ admin, devices }) => {
  const piper = await ensureMember(admin, { name: 'Piper', pin: '6194' });
  await call(admin, 'POST', '/rewards/ledger', { memberId: piper.id, amount: 5, note: 'Head start' });
  await addJob(admin, [piper], 'Feed the fish', { stars: 4, requiredFirst: false });
  const kid = await devices.as(piper, { viewport: { width: 1280, height: 800 } });
  const well = kid.getByRole('complementary', { name: 'Now' });
  await expect(well.locator('.dash-clock')).toHaveText(/^\d{1,2}:\d{2} (AM|PM)$/);
  const stars = well.getByRole('region', { name: 'My stars' });
  await expect(stars).toContainText(/★ \d+/);
  await expect(kid.getByRole('heading', { name: /^(Morning|Afternoon|Evening), Piper$/ })).toBeVisible();
  await expect(kid.getByText('Saving for')).toHaveCount(0);

  // My day takes a third of the row, My tasks the rest, with the Job board closing it.
  const day = kid.getByRole('region', { name: /^(My day|Tonight)$/ });
  const tasks = kid.getByRole('region', { name: /^(My tasks|Before bed)$/ });
  const [d, t] = [await day.boundingBox(), await tasks.boundingBox()];
  expect(Math.abs(d.y - t.y)).toBeLessThan(2);
  expect(t.width / d.width).toBeGreaterThan(1.9);
  await expect(tasks.locator('.job-entry')).toContainText('Job board');
  await expect(kid.locator('.dash-days .dash-day')).toHaveCount(5);
  // Nothing for parents.
  await expect(kid.getByRole('button', { name: /^\+ Add/ })).toHaveCount(0);
  await expect(kid.getByRole('region', { name: /^Needs you/ })).toHaveCount(0);
  expect(await kid.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(800);

  await stars.getByRole('button', { name: '⭐ Rewards' }).click();
  await expect(kid.getByRole('region', { name: 'Your rewards' })).toBeVisible();
});

test('a kid’s My stars shows their streak and counts down to today’s all-done bonus, paid at midnight', async ({ admin, devices }) => {
  const odin = await ensureMember(admin, { name: 'Odin', pin: '3917' });
  const cleanUp = await doneYesterday(admin, odin, 'Feed the hens');
  try {
    await addTask(admin, odin, 'Water the basil');
    await addTask(admin, odin, 'Pack the lunchbox');
    await addJob(admin, [odin], 'Fold the towels', { stars: 3, requiredFirst: false });
    const kid = await devices.as(odin, { viewport: { width: 1280, height: 800 } });
    const stars = kid.getByRole('complementary', { name: 'Now' }).getByRole('region', { name: 'My stars' });
    // A job never counts toward the bonus.
    await expect(stars.locator('.my-bonus')).toHaveText('2 left for today’s bonus');
    // Yesterday's bonus is paid, so it counts; today can't until midnight.
    await expect(stars.locator('.my-streak')).toHaveText('🔥 1-day streak');

    await kid.getByRole('button', { name: 'Done: Water the basil' }).click();
    await expect(stars.locator('.my-bonus')).toHaveText('1 left for today’s bonus');
    await kid.getByRole('button', { name: 'Done: Pack the lunchbox' }).click();
    await expect(stars.locator('.my-bonus')).toHaveText('All done so far · +10 at midnight');
    // Yesterday's task and bonus, and today's two tasks: today's bonus waits.
    await expect(stars.getByRole('button', { name: '25 stars, open rewards' })).toBeVisible();
    await expect(stars.locator('.my-streak')).toHaveText('🔥 1-day streak');
  } finally {
    await cleanUp();
  }
});

test('a kid’s Today on a phone: one column in order, and a taken job tinted as theirs', async ({ admin, devices }) => {
  const piper = await ensureMember(admin, { name: 'Piper', pin: '6194' });
  await addJob(admin, [piper], 'Sweep the steps', { stars: 3, requiredFirst: false });
  const kid = await devices.as(piper, { viewport: { width: 390, height: 844 } });
  await kid.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Job board/ }).click();
  await kid.locator('section.job-board').getByRole('button', { name: 'I’ll do it: Sweep the steps' }).click();
  await kid.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Today', exact: true }).click();
  await expect(kid.getByRole('region', { name: /^(My day|Tonight)$/ })).toBeVisible();
  await expect(kid.locator('.frame-flow > .days-strip')).toBeVisible();

  const order = await kid.evaluate(() => [...document.querySelectorAll('.frame-flow > *, .frame > nav')].map((el) => el.getAttribute('aria-label') || el.className));
  const at = (re) => order.findIndex((x) => re.test(x));
  const sequence = [/narrow-head/, /^Now$/, /^(My tasks|Before bed)$/, /^(My day|Tonight)$/, /days-strip/, /^Sections$/];
  expect(sequence.map(at), order.join(' | ')).not.toContain(-1);
  expect(sequence.map(at)).toEqual([...sequence.map(at)].sort((a, b) => a - b));
  await expect(kid.getByRole('heading', { name: /^(Morning|Afternoon|Evening), Piper$/ })).toBeVisible();

  const job = kid.locator('.tile[data-s="job"]', { hasText: 'Sweep the steps' });
  await expect(job).toContainText('Your job');
  await expect(job.getByRole('button', { name: 'Done: Sweep the steps' })).toBeVisible();
  expect(await kid.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('a kid’s long list scrolls inside My tasks, keeping the Job board entry in view', async ({ admin, devices }) => {
  const sorrel = await ensureMember(admin, { name: 'Sorrel', pin: '2741' });
  for (const t of ['Brush teeth', 'Pack the bag', 'Make the bed', 'Feed the fish', 'Water the ferns', 'Read a book', 'Sweep the porch']) await call(admin, 'POST', '/tasks', {
    memberId: sorrel.id, date: (await call(admin, 'GET', '/tasks')).today, title: t, icon: '⭐', showAt: '00:00', expiresAt: '23:59', reward: { amount: 5 },
  });
  const kid = await devices.as(sorrel, { viewport: { width: 1280, height: 800 } });
  const entry = kid.getByRole('region', { name: /^(My tasks|Before bed)$/ }).locator('.job-entry');
  await expect(entry).toBeInViewport({ ratio: 1 });
  expect(await kid.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(800);
});
