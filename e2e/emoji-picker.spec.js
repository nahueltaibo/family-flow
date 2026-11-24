import { call, ensureMember, expect, pickOnly, test } from './fixtures.js';

let briar;
test.beforeEach(async ({ admin }) => {
  briar = await ensureMember(admin, { name: 'Briar', pin: '3141' });
});

async function openForm(page) {
  await page.goto('/#routines');
  await page.getByRole('button', { name: 'Add a task' }).click();
  return page.locator('form.subform');
}

const pickerOf = (page) => page.getByRole('dialog', { name: 'Pick an icon' });

test('More opens a picker by group; search, keyboard and Escape work, and the pick fills the form', async ({ page, admin }) => {
  const form = await openForm(page);
  await form.getByLabel('What', { exact: true }).fill('Feed the hamster');
  await pickOnly(form, 'Briar');
  const icons = form.getByRole('radiogroup', { name: 'Icon' });
  const more = icons.getByRole('button', { name: 'More…' });

  // Escape closes without changing the icon, and focus goes back to More.
  await more.click();
  const picker = pickerOf(page);
  await expect(picker).toBeVisible();
  await expect(picker.getByRole('heading', { name: 'Hygiene' })).toBeVisible();
  await expect(picker.getByRole('button', { name: 'star', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(icons.getByRole('radio', { name: 'star' })).toHaveAttribute('aria-checked', 'true');

  // Tab stays inside the dialog.
  await more.click();
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('dialog[open]')))).toBe(true);
  }

  // A jump chip goes to its group; arrows move inside the grid.
  await picker.getByRole('button', { name: 'Pets', exact: true }).click();
  await expect(picker.getByRole('button', { name: 'dog', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(picker.getByRole('button', { name: 'cat', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(picker.getByRole('button', { name: 'dog', exact: true })).toBeFocused();

  // Search narrows to matches; one that finds nothing says so.
  const search = picker.getByRole('searchbox', { name: 'Search emoji' });
  await search.fill('unicorn');
  await expect(picker).toContainText('Nothing for “unicorn”');
  await search.fill('hamster');
  await expect(picker.getByRole('status')).toHaveText('1 matches “hamster”');
  await page.keyboard.press('Enter');
  await expect(picker).toHaveCount(0);

  // The pick joins the row, ticked, and saves with the task.
  await expect(icons.getByRole('radio', { name: 'hamster' })).toHaveAttribute('aria-checked', 'true');
  await form.getByLabel('Shows at').fill('00:00');
  await form.getByLabel('Gone at').fill('23:59');
  await form.getByRole('button', { name: 'Save task' }).click();
  await expect(form).toBeHidden();
  await expect(page.locator('.item', { hasText: 'Feed the hamster' }).locator('.task-icon')).toHaveText('🐹');

  // Next time it's in the row and under Used before.
  const again = await openForm(page);
  await expect(again.getByRole('radiogroup', { name: 'Icon' }).getByRole('radio', { name: 'hamster' })).toBeVisible();
  await again.getByRole('button', { name: 'More…' }).click();
  const used = pickerOf(page).locator('section', { has: page.getByRole('heading', { name: 'Used before' }) });
  await expect(used.getByRole('button', { name: 'hamster' })).toBeVisible();

  const { routines } = await call(admin, 'GET', '/routines');
  expect(routines.find((r) => r.title === 'Feed the hamster').icon).toBe('🐹');
});

test('on a phone the picker is a sheet you tap, and a tap outside closes it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const form = await openForm(page);
  await form.getByRole('button', { name: 'More…' }).click();
  const picker = pickerOf(page);
  const box = await picker.boundingBox();
  expect(box.width).toBe(390);
  expect(Math.round(box.y + box.height)).toBe(844);
  const choice = await picker.getByRole('button', { name: 'bed', exact: true }).boundingBox();
  expect(choice.height).toBeGreaterThanOrEqual(44);
  await page.mouse.click(195, 20);
  await expect(picker).toHaveCount(0);

  await form.getByRole('button', { name: 'More…' }).click();
  await picker.getByRole('button', { name: 'bike', exact: true }).click();
  await expect(form.getByRole('radiogroup', { name: 'Icon' }).getByRole('radio', { name: 'bike' })).toHaveAttribute('aria-checked', 'true');
});

test('a bad icon from the API is refused with a plain message', async ({ admin }) => {
  const res = await admin.fetch('/api/v1/routines', {
    method: 'POST',
    data: { title: 'Rake leaves', icon: 'leaves', memberIds: [briar.id], dayTypes: ['school'], showAt: '07:00', expiresAt: '08:00', reward: { amount: 1 } },
  });
  expect(res.status()).toBe(400);
  expect((await res.json()).error).toBe('The icon must be one emoji.');
});
