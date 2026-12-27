import { addTask, call, ensureMember, expect, openSection, test, today } from './fixtures.js';

const panel = (page) => page.getByRole('region', { name: 'Tablets' });
const row = (page, name) => panel(page).getByRole('group', { name: `${name}’s tablet` });
const card = (kid) => kid.getByRole('region', { name: 'Tablet time' });
const form = (page) => page.locator('.rw-sheet .subform');

/** What the lock in the Android app sends, from the kid's own device. */
const report = (kid, body) => call(kid.request, 'POST', '/tablets/device', { screenOn: true, counting: true, canLock: true, usedSeconds: 0, ...body });

async function setUp(admin, kid, member, extra = {}) {
  const { tablets } = await call(admin, 'GET', '/tablets');
  const deviceId = tablets.find((t) => t.memberId === member.id).devices[0].id;
  await call(admin, 'PUT', `/tablets/${member.id}`, { enabled: true, deviceId, limit: 60, bedStart: null, bedEnd: null, ...extra });
}

test('a parent sets up a kid’s tablet, and half a bedtime is refused', async ({ page, admin, devices }) => {
  const thistle = await ensureMember(admin, { name: 'Thistle', pin: '6142' });
  const kid = await devices.as(thistle);
  await kid.getByRole('navigation', { name: 'Sections' }).getByText('Rewards').click();
  await expect(kid.getByRole('region', { name: 'Your rewards' })).toBeVisible();
  await expect(card(kid)).toHaveCount(0);

  await page.goto('/');
  await openSection(page, 'Rewards');
  await panel(page).getByRole('button', { name: 'Set up Thistle’s tablet' }).click();
  await form(page).getByLabel('Lock it until minutes are earned').check();
  await expect(form(page).getByLabel('Which tablet')).toContainText('Thistle tablet');
  await form(page).getByLabel('Minutes a day, at most').fill('45');
  await form(page).getByLabel('Bedtime').fill('20:30');
  await form(page).getByRole('button', { name: 'Save' }).click();
  await expect(form(page).getByRole('alert')).toHaveText('Set both bedtime hours, or neither.');
  await form(page).getByLabel('Bedtime').fill('');
  await form(page).getByRole('button', { name: 'Save' }).click();

  await expect(row(page, 'Thistle')).toContainText('Thistle · nothing earned yet');
  await expect(row(page, 'Thistle')).toContainText('Finish on Thistle’s tablet.');
  await expect(card(kid)).toContainText('of 45 a day');
  await report(kid);
  await expect(row(page, 'Thistle')).not.toContainText('Finish on');
});

test('a kid fills the bar, uses the minutes, and later stars add to the time left', async ({ page, admin, devices }) => {
  const olive = await ensureMember(admin, { name: 'Olive', pin: '7351' });
  const beds = await addTask(admin, olive, 'Make the beds', { stars: 40 });
  await addTask(admin, olive, 'Sweep the porch', { stars: 30 });
  const kid = await devices.as(olive);
  await setUp(admin, kid, olive);
  await kid.reload();
  await kid.getByRole('button', { name: 'Tablet: 0 minutes yet. Open rewards' }).click();
  await expect(card(kid)).toContainText('Make the beds ★ 40');
  await expect(card(kid).getByRole('button', { name: /^Use my/ })).toHaveCount(0);

  await call(kid.request, 'POST', `/tasks/${beds.id}/complete`);
  await expect(card(kid)).toContainText('40 minutes ready');
  await expect(card(kid)).toContainText('20 to go: ⭐ Sweep the porch ★ 30');
  await expect(card(kid).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
  await card(kid).getByRole('button', { name: 'Use my 40 minutes' }).click();
  await expect(card(kid)).toContainText('40 min left');
  await expect(kid.locator('.rw-balance')).toHaveText('★ 0');

  const date = await today(kid.request);
  await report(kid, { date, usedSeconds: 600 });
  await expect(card(kid)).toContainText('30 min left');
  await expect(card(kid)).toContainText('The timer runs while the screen is on');
  await page.goto('/');
  await openSection(page, 'Rewards');
  await expect(row(page, 'Olive')).toContainText('In use now');

  // 30 more stars: 20 fill the bar and 10 are saved.
  const { tasks } = await call(kid.request, 'GET', '/tasks');
  await call(kid.request, 'POST', `/tasks/${tasks.find((t) => t.title === 'Sweep the porch').id}/complete`);
  await expect(card(kid)).toContainText('50 min left');
  await expect(card(kid)).toContainText('The bar is full.');
  await expect(kid.locator('.rw-balance')).toHaveText('★ 10');

  await report(kid, { date, usedSeconds: 3600 });
  await expect(card(kid)).toContainText('Time’s up');
});

test('a parent locks, unlocks and gives minutes, and the kid can’t', async ({ page, admin, devices }) => {
  const bramble = await ensureMember(admin, { name: 'Bramble', pin: '8264' });
  const kid = await devices.as(bramble);
  await setUp(admin, kid, bramble);
  await kid.getByRole('navigation', { name: 'Sections' }).getByText('Rewards').click();
  await page.goto('/');
  await openSection(page, 'Rewards');
  const mine = row(page, 'Bramble');

  await mine.getByRole('button', { name: 'Give Bramble 15 minutes' }).click();
  await expect(mine).toContainText('Bramble · 15 min left');
  await expect(card(kid)).toContainText('15 min left');
  await mine.getByRole('button', { name: 'Lock now' }).click();
  await expect(mine).toContainText('locked by a parent');
  await expect(card(kid)).toContainText('Locked by a parent');
  await expect(card(kid)).toContainText('15 min saved for later');
  const refused = await kid.request.post(`/api/v1/tablets/${bramble.id}/lock`, { data: { locked: false } });
  expect(refused.status()).toBe(403);
  await mine.getByRole('button', { name: 'Unlock' }).click();
  await expect(card(kid)).toContainText('15 min left');
});

test('at bedtime the kid’s card says when the tablet is back', async ({ admin, devices }) => {
  const clover = await ensureMember(admin, { name: 'Clover', pin: '9318' });
  await addTask(admin, clover, 'Set the table', { stars: 20 });
  const kid = await devices.as(clover);
  // The run's family lives where it's about noon, so this bedtime is on now.
  await setUp(admin, kid, clover, { bedStart: '09:00', bedEnd: '16:00' });
  await kid.getByRole('navigation', { name: 'Sections' }).getByText('Rewards').click();
  await expect(card(kid)).toContainText('Bedtime');
  await expect(card(kid)).toContainText('Back at 4:00 PM');
  await expect(card(kid).getByRole('button')).toHaveCount(0);
});
