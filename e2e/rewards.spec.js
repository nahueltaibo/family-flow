import { addTask, call, ensureMember, expect, openSection, test, today } from './fixtures.js';

const shop = (page) => page.getByRole('region', { name: 'Shop' });
const kidCard = (page, name) => page.getByRole('group', { name: 'Stars per kid' }).getByRole('button', { name: new RegExp(`^${name}:`) });
// A form opens in a sheet on a phone and in the side panel on a laptop; both hold one .subform.
const sheet = (page) => page.locator('.rw-sheet .subform');

test('Rewards has a title bar, kids as cards, the shop with ★ prices, and This week as a table', async ({ page, admin }) => {
  const juniper = await ensureMember(admin, { name: 'Juniper', pin: '3197' });
  await call(admin, 'POST', '/rewards/ledger', { memberId: juniper.id, amount: 30, note: 'Head start' });
  await page.goto('/');
  await openSection(page, 'Rewards');

  await expect(page.getByRole('heading', { level: 1, name: 'Rewards' })).toBeVisible();
  await expect(page.getByText(/^Hi, /)).toHaveCount(0);
  await expect(kidCard(page, 'Juniper')).toContainText('★ 30');
  await expect(kidCard(page, 'Juniper')).toContainText('+30 this week');
  const screenTime = shop(page).getByRole('button', { name: /^Edit Screen time, 15 min/ });
  await expect(screenTime).toContainText('★ 15');
  await expect(shop(page)).not.toContainText('stars');
  await expect(page.getByRole('button', { name: /^Edit$/ })).toHaveCount(0);

  const week = page.getByRole('region', { name: 'This week' });
  await expect(week.getByRole('columnheader')).toHaveText(['Kid', 'Done', 'Missed', 'Earned', 'Spent', 'Taken']);
  await expect(week.getByRole('row', { name: /Juniper/ })).toBeVisible();
  await week.getByRole('button', { name: 'Previous week' }).click();
  await expect(week.getByRole('button', { name: 'This week' })).toBeVisible();
  await week.getByRole('button', { name: 'This week' }).click();
  await expect(week.getByRole('button', { name: 'This week' })).toHaveCount(0);
});

test('a kid asks for a starter reward and a parent approves it', async ({ page, admin, devices }) => {
  const ivy = await ensureMember(admin, { name: 'Ivy', pin: '9753' });
  await call(admin, 'POST', '/rewards/ledger', { memberId: ivy.id, amount: 20, note: 'Head start' });

  const kid = await devices.as(ivy);
  await kid.getByRole('button', { name: '20 stars, open rewards' }).click();
  const mine = kid.getByRole('region', { name: 'Your rewards' });
  await expect(kid.getByRole('heading', { level: 1, name: 'Rewards' })).toBeVisible();
  // Stars once, with the next goal: the cheapest reward still out of reach.
  await expect(mine.locator('.rw-balance')).toHaveText('★ 20');
  await expect(mine.locator('.rw-goal')).toContainText('Next: 💵 $1 to spend · 80 to go');
  await expect(mine.getByRole('progressbar', { name: 'Saving for $1 to spend' })).toHaveAttribute('aria-valuenow', '20');
  const dollar = mine.locator('.tile', { hasText: '$1 to spend' });
  await expect(dollar).toContainText('★ 100 · 80 more to go');
  await expect(dollar).toContainText('Soon');
  await expect(dollar.getByRole('button')).toHaveCount(0);

  await mine.getByRole('button', { name: 'Ask for Screen time, 15 min' }).click();
  await expect(mine.getByText('Waiting for a parent')).toBeVisible();
  await expect(mine.locator('.tile', { hasText: 'Screen time, 15 min' }).first()).toContainText('★ 15 · asked');

  await page.goto('/');
  await openSection(page, 'Rewards');
  const asks = page.getByRole('region', { name: 'Asking to spend stars' });
  const asking = asks.locator('.rw-ask-row', { hasText: 'Ivy: Screen time, 15 min' });
  await expect(shop(page).getByRole('button', { name: /^Edit Screen time, 15 min/ })).toContainText('Ivy is asking');
  await asking.getByRole('button', { name: 'Approve' }).click();
  await expect(asking).toHaveCount(0);
  await expect(kidCard(page, 'Ivy')).toContainText('★ 5');

  await kid.reload();
  await expect(kid.getByText('✓ Screen time, 15 min approved')).toBeVisible();
  await expect(kid.locator('.rw-balance')).toHaveText('★ 5');
});

test('tapping a kid opens Adjust, and an adjustment below 0 is refused', async ({ page, admin }) => {
  await ensureMember(admin, { name: 'Wren', pin: '4826' });
  await page.goto('/');
  await openSection(page, 'Rewards');
  const card = kidCard(page, 'Wren');

  await card.click();
  let form = sheet(page);
  await expect(form.getByRole('heading', { name: 'Adjust Wren’s stars' })).toBeVisible();
  await form.getByLabel('Stars to add (+) or take away (−)').fill('12');
  await form.getByLabel('Note').fill('Raked the leaves');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeHidden();
  await expect(card).toContainText('★ 12');

  await card.click();
  form = sheet(page);
  await form.getByLabel('Stars to add (+) or take away (−)').fill('-20');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByRole('alert')).toHaveText('Wren only has 12 stars.');
  await form.getByRole('button', { name: 'Cancel' }).click();
  await expect(form).toBeHidden();
  await expect(card).toContainText('★ 12');
});

test('a parent adds, edits and removes a reward by tapping its tile', async ({ page }) => {
  await page.goto('/');
  await openSection(page, 'Rewards');
  await expect(shop(page).getByRole('button', { name: /^Edit \$1 to spend/ })).toContainText('★ 100');

  await shop(page).getByRole('button', { name: '＋ Add a reward' }).click();
  let form = sheet(page);
  await form.getByLabel('What the kid gets').fill('Pick the movie');
  // The task form's picker, leading with treats, worded for rewards.
  const icons = form.getByRole('radiogroup', { name: 'Icon' });
  await icons.getByRole('button', { name: 'More…' }).click();
  const picker = page.getByRole('dialog', { name: 'Pick an icon' });
  const headings = picker.locator('.emoji-group h3');
  await expect(headings.filter({ hasNotText: 'Used before' }).first()).toHaveText('Treats and outings');
  await expect(picker.getByRole('searchbox', { name: 'Search emoji' })).toHaveAttribute('placeholder', 'Search: ice cream, movie, park…');
  await picker.getByRole('searchbox', { name: 'Search emoji' }).fill('qqq');
  await expect(picker).toContainText('Try a treat or an outing');
  await picker.getByRole('searchbox', { name: 'Search emoji' }).fill('movie');
  await picker.getByRole('button', { name: 'movie', exact: true }).click();
  await expect(picker).toHaveCount(0);
  await expect(icons.getByRole('radio', { name: 'movie' })).toHaveAttribute('aria-checked', 'true');
  await form.getByLabel('Cost in stars').fill('30');
  await expect(form.locator('.take-preview')).toHaveText('🎬 Pick the movie · ★ 30');
  await form.getByRole('button', { name: 'Add reward' }).click();
  const movie = shop(page).getByRole('button', { name: /^Edit Pick the movie/ });
  await expect(movie).toContainText('★ 30');

  await movie.click();
  form = sheet(page);
  await form.getByLabel('Cost in stars').fill('0');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeVisible();
  await form.getByLabel('Cost in stars').fill('40');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(movie).toContainText('★ 40');

  // Escape closes the side panel without saving.
  await movie.click();
  await sheet(page).getByLabel('Cost in stars').fill('99');
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(movie).toContainText('★ 40');

  await movie.click();
  await sheet(page).getByRole('button', { name: 'Remove' }).click();
  await expect(movie).toHaveCount(0);
});

test('on a phone a parent who isn’t the admin sets a price in a sheet, and the kid sees it', async ({ admin, devices }) => {
  const sage = await ensureMember(admin, { name: 'Sage', role: 'parent', pin: '5173' });
  const ember = await ensureMember(admin, { name: 'Ember', pin: '6284' });
  const phone = await devices.as(sage, { viewport: { width: 390, height: 844 } });
  await phone.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Rewards' }).click();
  await expect(phone.getByRole('heading', { level: 1, name: 'Rewards' })).toBeVisible();
  await shop(phone).getByRole('button', { name: '＋ Add a reward' }).click();
  const form = sheet(phone);
  // The sheet rises from the bottom over the page.
  const box = await form.boundingBox();
  expect(Math.round(box.y + box.height)).toBe(844);
  await form.getByLabel('What the kid gets').fill('Ice cream trip');
  await form.getByRole('button', { name: 'More…' }).click();
  const picker = phone.getByRole('dialog', { name: 'Pick an icon' });
  await picker.getByRole('button', { name: 'Treats', exact: true }).click();
  await picker.getByRole('button', { name: 'cone', exact: true }).click();
  await expect(form.locator('.take-preview')).toHaveText(/^🍦 Ice cream trip/);
  await form.getByLabel('Cost in stars').fill('-3');
  await form.getByRole('button', { name: 'Add reward' }).click();
  await expect(form).toBeVisible();
  await form.getByLabel('Cost in stars').fill('25');
  await form.getByRole('button', { name: 'Add reward' }).click();
  await expect(shop(phone).getByRole('button', { name: /^Edit Ice cream trip/ })).toContainText('★ 25');

  // Tapping outside the sheet cancels it.
  await shop(phone).getByRole('button', { name: /^Edit Ice cream trip/ }).click();
  await phone.locator('.rw-sheet').click({ position: { x: 20, y: 20 } });
  await expect(sheet(phone)).toHaveCount(0);

  const kid = await devices.as(ember);
  await kid.getByRole('button', { name: '0 stars, open rewards' }).click();
  await expect(kid.locator('.tile', { hasText: 'Ice cream trip' })).toContainText('★ 25 · 25 more to go');
  await expect(kid.getByRole('button', { name: /Add a reward/ })).toHaveCount(0);

  await shop(phone).getByRole('button', { name: /^Edit Ice cream trip/ }).click();
  await sheet(phone).getByRole('button', { name: 'Remove' }).click();
  await expect(shop(phone).getByRole('button', { name: /^Edit Ice cream trip/ })).toHaveCount(0);
});

test('a parent takes stars by house rule, edits the rule and the bonus from their rows', async ({ page, admin, devices }) => {
  const remy = await ensureMember(admin, { name: 'Remy', pin: '3852' });
  await call(admin, 'POST', '/rewards/ledger', { memberId: remy.id, amount: 25, note: 'Head start' });
  await page.goto('/');
  await openSection(page, 'Rewards');
  const take = async () => {
    await page.locator('header.page-bar').getByRole('button', { name: 'Take stars' }).click();
    const form = page.locator('form.take-form');
    await form.getByRole('group', { name: 'From' }).getByRole('button', { name: /^Remy/ }).click();
    return form;
  };

  // "Something else" names it, and saves it as a house rule by default.
  let form = await take();
  await form.getByRole('radio', { name: 'Something else' }).check();
  await form.getByLabel('What happened', { exact: true }).fill('Not sharing the tablet');
  await form.getByLabel('Stars to take').fill('10');
  await expect(form.getByRole('checkbox', { name: /Save as a house rule/ })).toBeChecked();
  await form.getByLabel('Note for Remy (optional)').fill('Twice today');
  await expect(form.locator('.take-preview')).toHaveText('Remy sees: “Dana took 10 stars: not sharing the tablet.” Stars never go below 0.');
  await form.getByRole('button', { name: 'Take 10 stars' }).click();
  await expect(form).toBeHidden();
  await expect(kidCard(page, 'Remy')).toContainText('★ 15');

  // House rules is a row that opens the list; each rule opens its form.
  await page.getByRole('button', { name: /^House rules/ }).click();
  await expect(sheet(page).getByRole('button', { name: 'Edit Not sharing the tablet' })).toContainText('1 time · −★ 10');
  await sheet(page).getByRole('button', { name: 'Edit Not sharing the tablet' }).click();
  await sheet(page).getByLabel('Stars it takes').fill('8');
  await sheet(page).getByRole('button', { name: 'Save' }).click();
  await expect(sheet(page)).toHaveCount(0);

  // Next time it's one tap, and it never takes more than Remy has.
  form = await take();
  await form.getByRole('radio', { name: /Not sharing the tablet/ }).check();
  await form.getByRole('button', { name: 'Take 8 stars' }).click();
  await expect(kidCard(page, 'Remy')).toContainText('★ 7');
  form = await take();
  await form.getByRole('radio', { name: /Not sharing the tablet/ }).check();
  await form.getByRole('button', { name: 'Cancel' }).click();

  // The all-done bonus row opens its form.
  const bonus = page.getByRole('button', { name: /^All-done bonus/ });
  await bonus.click();
  await sheet(page).getByLabel(/Stars when every task of a day is done/).fill('0');
  await sheet(page).getByRole('button', { name: 'Save' }).click();
  await expect(bonus).toContainText('Off');
  await bonus.click();
  await sheet(page).getByLabel(/Stars when every task of a day is done/).fill('10');
  await sheet(page).getByRole('button', { name: 'Save' }).click();
  await expect(bonus).toContainText('★ 10 when every task of a day is done');

  const kid = await devices.as(remy);
  await kid.getByRole('button', { name: '7 stars, open rewards' }).click();
  await kid.getByText('History').click();
  await expect(kid.locator('.history .item', { hasText: 'Taken: Not sharing the tablet: Twice today' })).toContainText('−★ 10');
});

const activity = (page) => page.getByRole('heading', { name: 'Activity', exact: true }).locator('..');
const usDay = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

test('a parent ticking all of today’s tasks pays no bonus yet: nothing in the kid’s history or Activity', async ({ page, admin, devices }) => {
  const teasel = await ensureMember(admin, { name: 'Teasel', pin: '6284' });
  for (const title of ['Feed the guinea pig', 'Hang up the coat']) {
    const task = await addTask(admin, teasel, title);
    await call(admin, 'POST', `/tasks/${task.id}/complete`);
  }

  const kid = await devices.as(teasel);
  await kid.getByRole('button', { name: '10 stars, open rewards' }).click();
  await kid.getByText('History').click();
  await expect(kid.locator('.history .item')).toHaveCount(2);
  await expect(kid.locator('.history')).not.toContainText('All done');

  await page.goto('/#activity');
  await expect(activity(page)).toContainText('marked “Hang up the coat” done for Teasel');
  await expect(activity(page)).not.toContainText('Teasel earned the all-done bonus');
});

test('marking yesterday’s task done logs the bonus in Activity, and undoing it logs it taken back', async ({ page, admin }) => {
  const bryony = await ensureMember(admin, { name: 'Bryony', pin: '9172' });
  const date = new Date(Date.parse(`${await today(admin)}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const { task } = await call(admin, 'POST', '/tasks', {
    memberId: bryony.id, date, title: 'Brush the dog', icon: '🐕', showAt: '00:00', expiresAt: '23:59', reward: { amount: 5 }, needsApproval: false,
  });
  try {
    await call(admin, 'POST', `/tasks/${task.id}/complete`);
    await page.goto('/#activity');
    await expect(activity(page)).toContainText(`Bryony earned the all-done bonus for ${usDay(date)} · ★ 10`);

    await call(admin, 'POST', `/tasks/${task.id}/undo`);
    await page.reload();
    await expect(activity(page)).toContainText(`Bryony lost the all-done bonus for ${usDay(date)} · −★ 10`);
  } finally {
    // The parent's Today folds yesterday's missed tasks for the whole family.
    await call(admin, 'DELETE', `/tasks/${task.id}`);
  }
});

test('a form stays open when a slower redraw from before it finishes', async ({ page, admin }) => {
  const kid = await ensureMember(admin, { name: 'Lark', pin: '6183' });
  await page.goto('/');
  await openSection(page, 'Rewards');
  await expect(kidCard(page, 'Lark')).toBeVisible();

  // Hold the redraw that a change elsewhere sets off, until the form is up.
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let holding = true;
  await page.route('**/api/v1/rewards/overview', async (route) => {
    if (holding) { holding = false; await held; }
    await route.continue();
  });
  const asked = page.waitForRequest('**/api/v1/rewards/overview');
  await call(admin, 'POST', '/rewards/ledger', { memberId: kid.id, amount: 3, note: 'Helped out' });
  await asked;
  await page.locator('header.page-bar').getByRole('button', { name: 'Take stars' }).click();
  const form = page.locator('form.take-form');
  await expect(form).toBeVisible();
  const late = page.waitForResponse('**/api/v1/rewards/overview');
  release();
  await (await late).finished();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await expect(form).toBeVisible();
});
