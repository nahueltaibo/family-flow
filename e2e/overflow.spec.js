import { ADMIN_STATE, addTask, call, ensureMember, expect, test, today } from './fixtures.js';

// A 320 px phone: the narrowest the app supports. isMobile honours the viewport tag, like Chrome on Android.
const PHONE = { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true };
// No word break point, so only overflow-wrap can fit it.
const LONG = 'Supercalifragilisticexpialidocious-homework';

/**
 * Scales every font size and line height by `factor`, like Android's larger text.
 * Measured first and set after, so nested elements don't compound.
 */
async function enlargeText(page, factor) {
  await page.evaluate((f) => {
    const all = [...document.body.querySelectorAll('*')];
    const sizes = all.map((el) => {
      const cs = getComputedStyle(el);
      return [parseFloat(cs.fontSize), cs.lineHeight.endsWith('px') ? parseFloat(cs.lineHeight) : null];
    });
    all.forEach((el, i) => {
      el.style.fontSize = `${sizes[i][0] * f}px`;
      if (sizes[i][1] != null) el.style.lineHeight = `${sizes[i][1] * f}px`;
    });
  }, factor);
}

/** The page's own width with the html backstop lifted, so the check sees what the content needs. */
const pageWidth = (page) => page.evaluate(() => {
  document.documentElement.style.overflowX = 'visible';
  const width = document.documentElement.scrollWidth;
  // The innermost boxes and text past the edge, so a failure names its cause.
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walk.nextNode()) {
    const range = document.createRange();
    range.selectNodeContents(walk.currentNode);
    if (range.getBoundingClientRect().right > 320.5) texts.push(walk.currentNode.parentElement);
  }
  const past = [...new Set([...document.body.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().right > 320.5).concat(texts))];
  const causes = past.filter((el) => !past.some((other) => other !== el && el.contains(other)))
    .slice(0, 5).map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${el.textContent.slice(0, 30)}"`);
  document.documentElement.style.overflowX = '';
  return { width, window: window.innerWidth, ...(width > 320 && { causes }) };
});

/** Opens each tab fresh, at normal and at 130 % text, and checks nothing makes the page wider than the phone. */
async function fitsEveryTab(page, tabs) {
  let load = 0;
  for (const [hash, shown] of tabs) {
    for (const factor of [1, 1.3]) {
      // A new query string loads the page afresh; a new hash alone would keep the enlarged text.
      await page.goto(`/?load=${(load += 1)}#${hash}`);
      await expect(await shown(page)).toBeVisible();
      if (factor !== 1) await enlargeText(page, factor);
      expect(await pageWidth(page), `#${hash} at ${factor * 100} % text`).toEqual({ width: 320, window: 320 });
    }
  }
}

let fennel;
test.beforeEach(async ({ admin }) => {
  fennel = await ensureMember(admin, { name: 'Fennel', pin: '4826' });
});

test('at 320 px and 130 % text no parent tab is wider than the phone', async ({ admin, devices }) => {
  await addTask(admin, fennel, LONG, { stars: 150 });
  const date = await today(admin);
  await call(admin, 'POST', '/events', { title: `${LONG} fair`, allDay: true, startDate: date, endDate: date, memberIds: [fennel.id] });
  const page = await devices.blank({ ...PHONE, storageState: ADMIN_STATE });
  const tab = (name) => (p) => p.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: new RegExp(`^${name}`) }).and(p.locator('[aria-current="page"]'));
  await fitsEveryTab(page, [
    // The phone shows one kid at a time; other specs' kids may come first.
    ['today', async (p) => {
      await expect(p.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Today/ })).toHaveAttribute('aria-current', 'page');
      const pill = p.getByRole('group', { name: 'Whose tasks' }).getByRole('button', { name: /^Fennel/ });
      if (await pill.count()) await pill.click();
      return p.getByText(LONG, { exact: true }).first();
    }],
    ['calendar', tab('Calendar')],
    ['routines', tab('Routines')],
    ['rewards', tab('Rewards')],
    ['more', tab('More')],
    ['notifications', (p) => p.getByRole('heading', { name: 'Notifications', exact: true })],
    ['activity', (p) => p.getByRole('heading', { name: 'Activity', exact: true })],
    ['settings', tab('More')],
  ]);
});

test('at 320 px and 130 % text no kid tab is wider than the phone', async ({ admin, devices }) => {
  await addTask(admin, fennel, LONG, { stars: 150 });
  const page = await devices.as(fennel, PHONE);
  const tab = (name) => (p) => p.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: new RegExp(`^${name}`) }).and(p.locator('[aria-current="page"]'));
  await fitsEveryTab(page, [
    ['today', (p) => p.getByText(LONG, { exact: true }).first()],
    ['jobs', tab('Job board')],
    ['rewards', tab('Rewards')],
    ['calendar', tab('Calendar')],
    ['notifications', (p) => p.getByRole('heading', { name: 'Notifications', exact: true })],
  ]);
});

test('at 320 px and 130 % text the family screen is no wider than the phone', async ({ admin, devices }) => {
  await addTask(admin, fennel, LONG, { stars: 150 });
  const page = await devices.screen('Narrow screen', PHONE);
  await fitsEveryTab(page, [['', (p) => p.getByText(LONG).first()]]);
});

test('at 320 px headings keep their words whole, and a kid’s header wraps its buttons only when it must', async ({ devices }) => {
  const parent = await devices.blank({ ...PHONE, storageState: ADMIN_STATE });
  await parent.goto('/#routines');
  // One line of the Days heading, its word inside its own box rather than under the buttons.
  const days = parent.getByRole('heading', { name: 'Days', exact: true });
  await expect(days).toBeVisible();
  expect((await days.boundingBox()).height).toBeLessThan(40);
  expect(await days.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  const kid = await devices.as(fennel, PHONE);
  const head = kid.locator('.narrow-head');
  const greeting = head.getByRole('heading', { level: 1 });
  const done = head.getByRole('button', { name: 'Done' });
  await expect(done).toBeVisible();
  // The greeting never splits a word.
  const wholeWords = () => greeting.evaluate((el) => {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;white-space:nowrap';
    probe.textContent = el.textContent.split(' ').reduce((a, b) => (a.length >= b.length ? a : b));
    el.append(probe);
    const word = probe.getBoundingClientRect().width;
    probe.remove();
    return el.getBoundingClientRect().width >= word - 1;
  });
  expect(await wholeWords()).toBe(true);
  // At 320 px Done drops under the greeting; at 390 px everything sits in one row.
  expect((await done.boundingBox()).y).toBeGreaterThan((await greeting.boundingBox()).y + 10);
  await kid.setViewportSize({ width: 390, height: 844 });
  const middle = async (l) => { const box = await l.boundingBox(); return box.y + box.height / 2; };
  await expect.poll(async () => Math.abs(await middle(done) - await middle(greeting))).toBeLessThan(12);
  // Every phone width in between keeps the greeting's words whole too.
  for (let width = 320; width <= 420; width += 5) {
    await kid.setViewportSize({ width, height: 844 });
    expect(await wholeWords(), `greeting at ${width} px`).toBe(true);
  }
});

test('on a 390 px phone a kid’s Done stays on the greeting’s row, and sections sit 8 px apart', async ({ devices }) => {
  const kid = await devices.as(fennel, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const head = kid.locator('.narrow-head');
  const greeting = head.getByRole('heading', { level: 1 });
  const done = head.getByRole('button', { name: 'Done' });
  await expect(done).toBeVisible();
  const [g, d] = [await greeting.boundingBox(), await done.boundingBox()];
  expect(d.y).toBeLessThan(g.y + g.height);
  expect(await kid.evaluate(() => getComputedStyle(document.querySelector('.frame-flow')).rowGap)).toBe('8px');
});
