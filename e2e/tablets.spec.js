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
  const bodhi = await ensureMember(admin, { name: 'Bodhi', pin: '6142' });
  const kid = await devices.as(bodhi);
  await kid.getByRole('navigation', { name: 'Sections' }).getByText('Rewards').click();
  await expect(kid.getByRole('region', { name: 'Your rewards' })).toBeVisible();
  await expect(card(kid)).toHaveCount(0);

  await page.goto('/');
  await openSection(page, 'Rewards');
  await panel(page).getByRole('button', { name: 'Set up Bodhi’s tablet' }).click();
  await form(page).getByLabel('Lock it until minutes are earned').check();
  await expect(form(page).getByLabel('Which tablet')).toContainText('Bodhi tablet');
  await form(page).getByLabel('Minutes a day, at most').fill('45');
  await form(page).getByLabel('Bedtime').fill('20:30');
  await form(page).getByRole('button', { name: 'Save' }).click();
  await expect(form(page).getByRole('alert')).toHaveText('Set both bedtime hours, or neither.');
  await form(page).getByLabel('Bedtime').fill('');
  await form(page).getByRole('button', { name: 'Save' }).click();

  await expect(row(page, 'Bodhi')).toContainText('Bodhi · nothing earned yet');
  await expect(row(page, 'Bodhi')).toContainText('Lock not working');
  await expect(row(page, 'Bodhi')).toContainText('Finish on Bodhi’s tablet. Update the Family Flow app there, sign in as Bodhi and tap Allow on Today.');
  await expect(card(kid)).toContainText('of 45 today');
  await report(kid);
  await expect(row(page, 'Bodhi')).not.toContainText('Finish on');
  await report(kid, { canLock: false });
  await expect(row(page, 'Bodhi')).toContainText('The lock is off on Bodhi’s tablet. Open the Family Flow app there as Bodhi and tap Allow on Today.');
});

test('a kid fills the bar, uses the minutes, and later stars add to the time left', async ({ page, admin, devices }) => {
  const zinnia = await ensureMember(admin, { name: 'Zinnia', pin: '7351' });
  const beds = await addTask(admin, zinnia, 'Make the beds', { stars: 40 });
  await addTask(admin, zinnia, 'Sweep the porch', { stars: 30 });
  const kid = await devices.as(zinnia);
  await setUp(admin, kid, zinnia);
  await kid.reload();
  await kid.getByRole('button', { name: 'Tablet: 0 minutes earned. Open rewards' }).click();
  await expect(card(kid)).toContainText('Make the beds ★ 40');
  await expect(card(kid).getByRole('button', { name: /^Use my/ })).toHaveCount(0);

  await call(kid.request, 'POST', `/tasks/${beds.id}/complete`);
  await expect(card(kid)).toContainText('40 minutes earned');
  await expect(card(kid)).toContainText('20 to go: ⭐ Sweep the porch ★ 30');
  await expect(card(kid).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
  await card(kid).getByRole('button', { name: 'Use my 40 minutes' }).click();
  await expect(card(kid)).toContainText('40 min left');
  await expect(kid.locator('.rw-balance')).toHaveText('★ 0');

  const date = await today(kid.request);
  await report(kid, { date, usedSeconds: 600 });
  await expect(card(kid)).toContainText('30 min left');
  await expect(card(kid)).toContainText('Timer runs while the screen is on');
  await page.goto('/');
  await openSection(page, 'Rewards');
  await expect(row(page, 'Zinnia')).toContainText('In use now');

  // 30 more stars: 20 fill the bar and 10 are saved.
  const { tasks } = await call(kid.request, 'GET', '/tasks');
  await call(kid.request, 'POST', `/tasks/${tasks.find((t) => t.title === 'Sweep the porch').id}/complete`);
  await expect(card(kid)).toContainText('50 min left');
  await expect(card(kid)).toContainText('The bar is full.');
  await expect(kid.locator('.rw-balance')).toHaveText('★ 10');

  // Taking the first tick back leaves 30 stars: 20 more minutes go, and the saved stars pay for 10.
  await call(kid.request, 'POST', `/tasks/${beds.id}/undo`);
  await expect(card(kid)).toContainText('20 min left');
  await kid.getByText('History').click();
  await expect(kid.getByText('Tablet minutes given back').first()).toBeVisible();

  await report(kid, { date, usedSeconds: 3600 });
  await expect(card(kid)).toContainText('Time’s up');
});

test('a parent locks, unlocks and gives minutes, and the kid can’t', async ({ page, admin, devices }) => {
  const marlow = await ensureMember(admin, { name: 'Marlow', pin: '8264' });
  const kid = await devices.as(marlow);
  await setUp(admin, kid, marlow);
  await kid.getByRole('navigation', { name: 'Sections' }).getByText('Rewards').click();
  await page.goto('/');
  await openSection(page, 'Rewards');
  const mine = row(page, 'Marlow');

  await mine.getByRole('button', { name: 'Give Marlow 15 minutes' }).click();
  await expect(mine).toContainText('Marlow · 15 min left');
  await expect(card(kid)).toContainText('15 min left');
  await mine.getByRole('button', { name: 'Lock now' }).click();
  await expect(mine).toContainText('locked by a parent');
  await expect(card(kid)).toContainText('Locked by a parent');
  await expect(card(kid)).toContainText('15 min saved for later');
  // More minutes while it's locked wait there too.
  await mine.getByRole('button', { name: 'Give Marlow 15 minutes' }).click();
  await expect(card(kid)).toContainText('30 min saved for later');
  const refused = await kid.request.post(`/api/v1/tablets/${marlow.id}/lock`, { data: { locked: false } });
  expect(refused.status()).toBe(403);
  await mine.getByRole('button', { name: 'Unlock' }).click();
  await expect(card(kid)).toContainText('30 min left');

  await openSection(page, 'Activity');
  for (const line of ['Dana gave Marlow 15 tablet minutes', 'Dana locked Marlow’s tablet', 'Dana unlocked Marlow’s tablet']) {
    await expect(page.getByText(line).first()).toBeVisible();
  }
});

test('at bedtime the kid’s card says when the tablet is back, and turning the lock off takes it away', async ({ page, admin, devices }) => {
  const soren = await ensureMember(admin, { name: 'Soren', pin: '9318' });
  await addTask(admin, soren, 'Set the table', { stars: 20 });
  const kid = await devices.as(soren);
  // The run's family lives where it's about noon, so this bedtime is on now.
  await setUp(admin, kid, soren, { bedStart: '09:00', bedEnd: '16:00' });
  await report(kid, { counting: false });
  await kid.getByRole('navigation', { name: 'Sections' }).getByText('Rewards').click();
  await expect(card(kid)).toContainText('Bedtime');
  await expect(card(kid)).toContainText('Back at 4:00 PM');
  await expect(card(kid).getByRole('button')).toHaveCount(0);
  await kid.getByRole('navigation', { name: 'Sections' }).getByText('Today').click();
  await expect(kid.getByRole('button', { name: 'Tablet: Bedtime. Open rewards' })).toContainText('Back at 4:00 PM');
  await kid.getByRole('navigation', { name: 'Sections' }).getByText('Rewards').click();

  await page.goto('/');
  await openSection(page, 'Rewards');
  const mine = row(page, 'Soren');
  await expect(mine.getByRole('button', { name: /^Give/ })).toHaveCount(0);
  await mine.getByRole('button', { name: 'Lock now' }).click();
  await expect(mine).toContainText('Until 4:00 PM, then locked by a parent');
  await mine.getByRole('button', { name: 'Unlock' }).click();
  await expect(mine.getByRole('button', { name: 'Lock now' })).toBeVisible();

  await mine.getByRole('button', { name: 'Soren’s tablet settings' }).click();
  await form(page).getByLabel('Lock it until minutes are earned').uncheck();
  await form(page).getByRole('button', { name: 'Save' }).click();
  await expect(panel(page).getByRole('button', { name: 'Set up Soren’s tablet' })).toContainText('Lock is off');
  await expect(card(kid)).toHaveCount(0);
});

test('settings refuse a bedtime with no length and a silly limit, and Cancel or Escape saves nothing', async ({ page, admin, devices }) => {
  const kid = await ensureMember(admin, { name: 'Oriel', pin: '4917' });
  await setUp(admin, await devices.as(kid), kid);
  await page.goto('/');
  await openSection(page, 'Rewards');
  const settings = row(page, 'Oriel').getByRole('button', { name: 'Oriel’s tablet settings' });
  const limit = form(page).getByLabel('Minutes a day, at most');
  await settings.click();
  await form(page).getByLabel('Bedtime').fill('20:30');
  await form(page).getByLabel('Until', { exact: true }).fill('20:30');
  await form(page).getByRole('button', { name: 'Save' }).click();
  await expect(form(page).getByRole('alert')).toHaveText('Bedtime has to end at another time than it starts.');
  // Changing something takes the old message away.
  await limit.fill('1000');
  await expect(form(page).getByRole('alert')).toBeHidden();
  await form(page).getByRole('button', { name: 'Save' }).click();
  expect(await limit.evaluate((el) => el.validity.rangeOverflow)).toBe(true);
  await form(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(form(page)).toHaveCount(0);
  await settings.click();
  await expect(limit).toHaveValue('60');
  await limit.fill('90');
  await page.keyboard.press('Escape');
  await expect(form(page)).toHaveCount(0);
  await settings.click();
  await expect(limit).toHaveValue('60');
});

test('a parent who isn’t the admin controls a tablet and has its Help page, and a kid doesn’t', async ({ admin, devices }) => {
  const kidMember = await ensureMember(admin, { name: 'Fenton', pin: '5829' });
  const kid = await devices.as(kidMember);
  await setUp(admin, kid, kidMember);
  const parent = await devices.as(await ensureMember(admin, { name: 'Anselm', role: 'parent', pin: '7043' }));
  await openSection(parent, 'Rewards');
  await row(parent, 'Fenton').getByRole('button', { name: 'Lock now' }).click();
  await expect(row(parent, 'Fenton').getByRole('button', { name: 'Unlock' })).toBeVisible();
  await parent.goto('/#help');
  await expect(parent.getByText('Lock a tablet until minutes are earned')).toBeVisible();
  await kid.goto('/#help');
  await expect(kid.getByRole('heading', { name: 'Help' })).toBeVisible();
  await expect(kid.getByText('Lock a tablet until minutes are earned')).toHaveCount(0);
});

test('in the app on the tablet, the card asks for what the lock still needs until it’s allowed', async ({ admin, devices }) => {
  const member = await ensureMember(admin, { name: 'Corwin', pin: '6395' });
  const kid = await devices.as(member);
  await setUp(admin, kid, member);
  // The Android app's side of the page: two things to allow, one after the other.
  await kid.addInitScript(() => {
    const steps = ['First, let it run in the background.', 'Turn on “Display over other apps”.'];
    let allowed = 0;
    globalThis.FamilyFlowApp = {
      postMessage(text) {
        const { id, op } = JSON.parse(text);
        if (op === 'tablet.allow') allowed += 1;
        const reply = op.startsWith('tablet') ? { id, on: true, canLock: allowed >= 2, next: steps[allowed] ?? '' } : { id, error: 'Not here.' };
        setTimeout(() => this.onmessage({ data: JSON.stringify(reply) }));
      },
    };
  });
  await kid.reload();
  // Today asks too, so nobody has to find Rewards first.
  await expect(kid.locator('.tb-today')).toContainText('First, let it run in the background.');
  await kid.locator('.tb-today').getByRole('button', { name: 'Allow' }).click();
  await kid.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(kid.locator('.tb-today')).toContainText('Turn on “Display over other apps”.');
  // The page's stand-in for the app starts over with a reload.
  await kid.reload();
  await kid.getByRole('navigation', { name: 'Sections' }).getByText('Rewards').click();
  await expect(card(kid)).toContainText('First, let it run in the background.');
  await card(kid).getByRole('button', { name: 'Allow' }).click();
  // Coming back from Android's settings.
  await kid.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(card(kid)).toContainText('Turn on “Display over other apps”.');
  await card(kid).getByRole('button', { name: 'Allow' }).click();
  await kid.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(card(kid).getByRole('button', { name: 'Allow' })).toHaveCount(0);
});

test('an app from before the lock asks for an update, and a device that isn’t the one picked says so', async ({ admin, devices }) => {
  const member = await ensureMember(admin, { name: 'Isolde', pin: '4827' });
  const tablet = await devices.as(member);
  await setUp(admin, tablet, member);
  const other = await devices.as(member);
  for (const page of [tablet, other]) {
    await page.addInitScript(() => {
      globalThis.FamilyFlowApp = {
        postMessage(text) {
          const { id, op } = JSON.parse(text);
          setTimeout(() => this.onmessage({ data: JSON.stringify({ id, error: `Unknown question: ${op}` }) }));
        },
      };
    });
    await page.reload();
  }
  await expect(tablet.locator('.tb-today')).toContainText('update the Family Flow app');
  await expect(tablet.getByRole('button', { name: 'Allow' })).toHaveCount(0);
  await expect(other.locator('.tb-today')).toContainText('The tablet lock is set for another device.');

  // Once the picked tablet checks in, the kid's other device has nothing to say.
  await report(tablet);
  await other.reload();
  await expect(other.getByRole('button', { name: /^Tablet: / })).toBeVisible();
  await expect(other.locator('.tb-today .tb-warn')).toHaveCount(0);
});
