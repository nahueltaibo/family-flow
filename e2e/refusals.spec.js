import { ensureMember, expect, openSettings, test, today } from './fixtures.js';

test('a kid can’t reach parent actions', async ({ admin, devices }) => {
  const otis = await ensureMember(admin, { name: 'Otis', pin: '6060' });
  const kid = await devices.as(otis);
  await expect(kid.getByRole('heading', { name: /^My tasks/ })).toBeVisible();
  await expect(kid.getByRole('button', { name: 'Add a task' })).toHaveCount(0);
  // The kid's menu holds only what a kid can open.
  await expect(kid.getByRole('navigation', { name: 'Sections' }).locator('.kid-label'))
    .toHaveText(['Today', 'Job board', 'Rewards', 'Calendar', 'Notifications', 'Help', 'Done']);

  // A parent section remembered in the browser falls back to the kid's Today.
  await kid.evaluate(() => localStorage.setItem('ff.section', 'routines'));
  await kid.reload();
  await expect(kid.getByRole('heading', { name: /^My tasks/ })).toBeVisible();
  await expect(kid.getByRole('heading', { name: 'Tasks', exact: true })).toHaveCount(0);
  // So does a link to Settings.
  await kid.goto('/#settings/devices');
  await expect(kid.getByRole('heading', { name: /^My tasks/ })).toBeVisible();
  await expect(kid.getByRole('heading', { name: 'Settings' })).toHaveCount(0);
  await expect(kid).toHaveURL(/#today$/);

  // And the API refuses what the page doesn't show.
  const task = { memberId: otis.id, date: await today(admin), title: 'Free stars', showAt: '00:00', expiresAt: '23:59', reward: { amount: 99 } };
  expect((await kid.request.post('/api/v1/tasks', { data: task })).status()).toBe(403);
  expect((await kid.request.post('/api/v1/rewards/ledger', { data: { memberId: otis.id, amount: 99 } })).status()).toBe(403);
  expect((await kid.request.get('/api/v1/devices')).status()).toBe(403);
  expect((await kid.request.post('/api/v1/rewards/penalties', { data: { memberId: otis.id, title: 'Nothing', cost: 1 } })).status()).toBe(403);
  expect((await kid.request.post('/api/v1/routines', { data: { title: 'Free job', kind: 'optional', claim: 'one', anyKid: true, dayTypes: ['school'], showAt: '00:00', expiresAt: '23:59', reward: { amount: 99 } } })).status()).toBe(403);
});

test('empty forms don’t submit', async ({ page }) => {
  const posts = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/api/v1/')) posts.push(r.url()); });
  await page.goto('/');

  await page.getByRole('button', { name: 'Add a task' }).click();
  const taskForm = page.locator('form.subform');
  await taskForm.getByRole('button', { name: 'Save task' }).click();
  await expect(taskForm).toBeVisible();
  expect(await taskForm.getByLabel('What', { exact: true }).evaluate((el) => el.validity.valueMissing)).toBe(true);
  await taskForm.getByRole('button', { name: 'Cancel' }).click();

  await openSettings(page, 'Family');
  await page.getByRole('button', { name: 'Add someone', exact: true }).click();
  const memberForm = page.locator('form.subform');
  await memberForm.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(memberForm).toBeVisible();
  expect(await memberForm.getByLabel('Name', { exact: true }).evaluate((el) => el.validity.valueMissing)).toBe(true);

  expect(posts).toEqual([]);
});
