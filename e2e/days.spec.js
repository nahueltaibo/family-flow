import { call, expect, openSection, test, today } from './fixtures.js';

const monthName = (ym) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const nextMonth = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

test('the Days calendar moves between months, and a day changes and goes back to normal', async ({ page, admin }) => {
  const thisMonth = (await today(admin)).slice(0, 7);
  const next = nextMonth(thisMonth);
  // Next month, so no test's tasks for today get rebuilt.
  const date = `${next}-15`;

  await page.goto('/');
  await openSection(page, 'Routines');
  const days = page.locator('section.days-cal');
  const month = days.locator('.dc-month');
  await expect(month).toHaveText(monthName(thisMonth));
  await days.getByRole('button', { name: 'Next month' }).click();
  await expect(month).toHaveText(monthName(next));

  const cell = days.getByRole('button', { name: new RegExp(`^${date}: `) });
  await cell.click();
  await expect(cell).toHaveAttribute('aria-pressed', 'true');
  await days.getByRole('button', { name: 'Change' }).click();
  const form = days.locator('form.subform');
  const types = form.getByRole('group', { name: 'Day types' });
  for (const type of ['School', 'Work', 'Weekend']) await types.getByLabel(type).uncheck();
  await types.getByLabel('Holiday').check();
  await form.getByLabel('Note').fill('PD day');
  await form.getByRole('button', { name: 'Save' }).click();

  await expect(form).toBeHidden();
  await expect(cell).toHaveAccessibleName(`${date}: Holiday, PD day`);
  await expect(days.locator('.dc-detail')).toContainText('Everyone: Holiday · PD day');

  await days.getByRole('button', { name: 'Back to normal' }).click();
  await expect(days.locator('.dc-detail')).not.toContainText('PD day');
  await expect(cell).not.toHaveAccessibleName(/Holiday/);
  await expect(days.getByRole('button', { name: 'Back to normal' })).toHaveCount(0);

  await days.getByRole('button', { name: 'Previous month' }).click();
  await expect(month).toHaveText(monthName(thisMonth));
});

test('Back to normal in the day form says why when another device already undid the change', async ({ page, admin }) => {
  const next = nextMonth((await today(admin)).slice(0, 7));
  const date = `${next}-20`;
  await call(admin, 'PUT', `/days/${date}`, { memberId: null, types: ['holiday'], note: 'Trip' });
  // No live updates, so the page still shows the change.
  await page.route('**/api/v1/stream', (route) => route.abort());
  await page.goto('/');
  await openSection(page, 'Routines');
  const days = page.locator('section.days-cal');
  await days.getByRole('button', { name: 'Next month' }).click();
  await days.getByRole('button', { name: new RegExp(`^${date}: `) }).click();
  await days.getByRole('button', { name: 'Change' }).click();
  const form = days.locator('form.subform');
  await expect(form.getByLabel('Note')).toHaveValue('Trip');
  await call(admin, 'DELETE', `/days/${date}`);
  await form.getByRole('button', { name: 'Back to normal' }).click();
  await expect(form.getByRole('alert')).toHaveText('Nothing changed on that day.');
  await expect(form).toBeVisible();
});
