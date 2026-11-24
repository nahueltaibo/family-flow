import { ADMIN_STATE, addTask, call, ensureMember, expect, test, today } from './fixtures.js';

// Two kids whose names share their first two letters, so the second one needs a third.
const ZELDA = 'Zelda';
const ZENO = 'Zeno';
let kids;
test.beforeEach(async ({ admin }) => {
  kids = [];
  for (const [i, name] of [ZELDA, ZENO].entries()) {
    const kid = await ensureMember(admin, { name, pin: `${7300 + i}` });
    kids.push(kid);
    await addTask(admin, kid, `Feed ${name}’s fish`);
  }
});

/** True when every avatar's letters sit inside its circle. */
const lettersFit = (avatars) => avatars.evaluateAll((all) => all.every((a) => {
  const range = document.createRange();
  range.selectNodeContents(a);
  const text = range.getBoundingClientRect();
  const box = a.getBoundingClientRect();
  return text.width <= box.width + 0.5 && text.height <= box.height + 0.5;
}));

test('kids whose names start alike show two letters that tell them apart, and the letters fit', async ({ devices }) => {
  const phone = await devices.blank({ storageState: ADMIN_STATE, viewport: { width: 360, height: 780 } });
  await phone.goto('/');
  const rings = phone.getByRole('group', { name: 'Whose tasks' });
  await expect(rings.getByRole('button', { name: new RegExp(`^${ZELDA} · `) }).locator('.avatar')).toHaveText('Ze');
  await expect(rings.getByRole('button', { name: new RegExp(`^${ZENO} · `) }).locator('.avatar')).toHaveText('Zn');
  expect(await lettersFit(phone.locator('.avatar:visible'))).toBe(true);
});

test('the letters fit every avatar on a parent’s wide Today', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/');
  await expect(page.locator('.kid-lanes .lane', { hasText: ZENO })).toBeVisible();
  const avatars = page.locator('.avatar:visible');
  expect(await avatars.count()).toBeGreaterThan(0);
  expect(await lettersFit(avatars)).toBe(true);
});

test('two kids’ letters fit inside one Days cell on a 360 px phone', async ({ admin, devices }) => {
  // Two months ahead, where no other spec changes a day.
  const ahead = new Date(`${await today(admin)}T12:00:00Z`);
  ahead.setUTCDate(1);
  ahead.setUTCMonth(ahead.getUTCMonth() + 2);
  const date = `${ahead.toISOString().slice(0, 7)}-22`;
  for (const kid of kids) await call(admin, 'PUT', `/days/${date}`, { memberId: kid.id, types: ['holiday'], note: 'Trip' });

  const phone = await devices.blank({ storageState: ADMIN_STATE, viewport: { width: 360, height: 780 } });
  await phone.goto('/#routines');
  const days = phone.locator('section.days-cal');
  for (let i = 0; i < 2; i++) await days.getByRole('button', { name: 'Next month' }).click();
  const cell = days.getByRole('button', { name: new RegExp(`^${date}: `) });
  await expect.poll(async () => (await cell.locator('.dc-who').allTextContents()).sort()).toEqual(['Ze', 'Zn']);
  expect(await lettersFit(cell.locator('.dc-who'))).toBe(true);
  // The pills stay inside their cell, side by side, neither covering the other.
  expect(await cell.evaluate((c) => c.scrollWidth <= c.clientWidth)).toBe(true);
  const [a, b] = await cell.locator('.dc-who').evaluateAll((all) => all.map((p) => p.getBoundingClientRect().toJSON()).sort((x, y) => x.left - y.left));
  expect(a.right).toBeLessThanOrEqual(b.left);
});
