// The walkthrough, one step per clip. Made-up family only: never real names or PINs.
import { expect } from '@playwright/test';
import { caption, device, pause, pin, tap, type } from './stage.js';

const FAMILY = 'The Rivers';
const ADMIN = { name: 'Jordan', pin: '2580' };
const PARENT = { name: 'Sam', pin: '1357' };
const MAYA = { name: 'Maya', pin: '4826' };
const LEO = { name: 'Leo', pin: '3917' };

const LAPTOP = 'Parent’s laptop';
const TABLET = 'Maya’s tablet';
const SCREEN = 'Family screen';

async function done(panes, state, keep) {
  for (const [key, pane] of Object.entries(keep ?? {})) state[key] = await pane.context.storageState();
  for (const pane of panes) await pane.context.close();
  return panes;
}

const section = (page, label) => tap(page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: label, exact: true }));

async function settings(page, tab) {
  await tap(page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: /^Settings/ }));
  await tap(page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: new RegExp(`^${tab}`) }));
}

/** In the task form's Who, picks exactly these toggles. */
async function pickWho(form, names) {
  const who = form.getByRole('group', { name: 'Who' });
  const any = who.getByRole('button', { name: 'Any kid' });
  if ((await any.getAttribute('aria-pressed')) !== 'true') await tap(any);
  if (names[0] === 'Any kid') return;
  for (const name of names) await tap(who.getByRole('button', { name, exact: true }));
}

/** The new device asks to join and shows a code; the parent types it in and says who uses it. */
async function pairDevice(laptop, newDevice, deviceName, choosing, choose) {
  await newDevice.page.goto('/');
  await caption(newDevice.page, 'A new device asks to join and shows a 6-digit code.', newDevice.label);
  await type(newDevice.page.getByLabel('Name for this device'), deviceName);
  await tap(newDevice.page.getByRole('button', { name: 'Ask to join' }));
  await expect(newDevice.page.getByRole('heading', { name: 'Show this code to an admin' })).toBeVisible();
  const code = (await newDevice.page.locator('.join-code').textContent()).replace(/\s/g, '');
  await pause(newDevice.page, 1500);

  await caption(laptop.page, 'On your device: Settings › Devices › Add a device, then type the code.');
  await settings(laptop.page, 'Devices');
  await tap(laptop.page.getByRole('button', { name: 'Add a device', exact: true }));
  const form = laptop.page.getByRole('form', { name: 'Add a device' });
  await type(form.getByLabel('Code on the new device'), `${code.slice(0, 3)} ${code.slice(3)}`);
  await caption(laptop.page, choosing);
  await choose(form);
  await tap(form.getByRole('button', { name: 'Approve' }));
  await expect(laptop.page.getByRole('region', { name: 'Devices' }).locator('.dev-row', { hasText: deviceName }).first()).toBeVisible();
  await pause(laptop.page);
}

export const STEPS = [
  {
    id: 'setup',
    title: 'Register a new family',
    async run({ browser, base, state }) {
      const laptop = await device(browser, base, 'laptop');
      const { page } = laptop;
      await page.goto('/');
      await caption(page, '1 · Open Family Flow for the first time to set up your family.', LAPTOP);
      const form = page.getByRole('form', { name: 'Let’s set up your family' });
      await expect(form).toBeVisible();
      await type(form.getByLabel('Family name'), FAMILY);
      await caption(page, 'Add your name and a 4-digit PIN.');
      await type(form.getByLabel('Your name'), ADMIN.name);
      await type(form.getByLabel('Your 4-digit PIN'), ADMIN.pin);
      await type(form.getByLabel('PIN again'), ADMIN.pin);
      await tap(form.getByRole('button', { name: 'Create our family' }));
      // The setup wizard follows. The next clips show each part in Settings, so this one skips it.
      await expect(page.getByRole('form', { name: 'Where do you live?' })).toBeVisible();
      await caption(page, 'A short setup follows: your town, the family, a first routine, the kids’ devices. Each can wait.');
      await pause(page, 1500);
      for (const step of ['Where do you live?', 'Who’s in your family?', 'Pick a first routine', 'Add the kids’ devices']) {
        await tap(page.getByRole('form', { name: step }).getByRole('button', { name: 'Skip for now' }));
      }
      await tap(page.getByRole('region', { name: 'You’re set' }).getByRole('button', { name: 'Go to Today' }));
      await expect(page.getByRole('heading', { name: `Hi, ${ADMIN.name}` })).toBeVisible();
      await caption(page, 'Done. You’re the family’s admin, signed in on this device.');
      await pause(page, 2500);
      return done([laptop], state, { admin: laptop });
    },
  },
  {
    id: 'members',
    title: 'Add family members',
    async run({ browser, base, state }) {
      const laptop = await device(browser, base, 'laptop', state.admin);
      const { page } = laptop;
      await page.goto('/');
      await caption(page, '2 · Add the family in Settings › Family.', LAPTOP);
      await settings(page, 'Family');
      for (const [m, role, text] of [
        [PARENT, 'parent', 'A second parent. Each person gets their own PIN.'],
        [MAYA, 'kid', 'Then the kids. A kid ticks tasks and earns stars.'],
        [LEO, 'kid', null],
      ]) {
        await tap(page.getByRole('button', { name: 'Add someone', exact: true }));
        if (text) await caption(page, text);
        const form = page.locator('form.subform');
        await type(form.getByLabel('Name', { exact: true }), m.name);
        await form.getByLabel('Role').selectOption(role);
        await pause(page, 400);
        await type(form.getByLabel('4-digit PIN'), m.pin);
        await tap(form.getByRole('button', { name: 'Add', exact: true }));
        await expect(page.getByRole('article', { name: m.name })).toBeVisible();
      }
      await caption(page, 'The Rivers: Jordan and Sam, with Maya and Leo.');
      await pause(page, 2500);
      return done([laptop], state);
    },
  },
  {
    id: 'pair-tablet',
    title: 'Pair a kid’s tablet',
    async run({ browser, base, state }) {
      const laptop = { ...(await device(browser, base, 'laptop', state.admin)), label: LAPTOP };
      const tablet = { ...(await device(browser, base, 'tablet')), label: TABLET };
      await laptop.page.goto('/');
      await caption(laptop.page, '3 · Pair Maya’s tablet.', LAPTOP);
      await pairDevice(laptop, tablet, 'Maya’s tablet', 'Tick who uses it, then Approve.', (form) => tap(form.getByRole('checkbox', { name: MAYA.name })));
      await caption(tablet.page, 'The tablet sees the approval by itself. Maya signs in with her PIN.');
      await tap(tablet.page.getByRole('button', { name: /Maya/ }));
      await pin(tablet.page, MAYA.pin);
      await expect(tablet.page.getByRole('heading', { level: 1, name: /Maya$/ })).toBeVisible();
      await caption(tablet.page, 'Maya’s own page. Nothing on it yet.');
      await pause(tablet.page, 2500);
      return done([laptop, tablet], state, { tablet });
    },
  },
  {
    id: 'pair-screen',
    title: 'Pair the family screen',
    async run({ browser, base, state }) {
      const laptop = { ...(await device(browser, base, 'laptop', state.admin)), label: LAPTOP };
      const screen = { ...(await device(browser, base, 'screen')), label: SCREEN };
      await laptop.page.goto('/');
      await caption(laptop.page, '3 · A shared tablet or screen in the kitchen becomes the family screen.', LAPTOP);
      await pairDevice(laptop, screen, 'Kitchen screen', 'Tick “The family screen” instead of a person, then Approve.', (form) => tap(form.getByRole('checkbox', { name: /The family screen/ })));
      await expect(screen.page.locator('.fkid', { hasText: MAYA.name })).toBeVisible();
      await caption(screen.page, 'Everyone’s day on one screen. Kids tick here with their PIN.');
      await pause(screen.page, 2500);
      return done([laptop, screen], state, { screen });
    },
  },
  {
    id: 'add-tasks',
    title: 'Add tasks, a routine and an event',
    async run({ browser, base, state }) {
      const laptop = await device(browser, base, 'laptop', state.admin);
      const { page } = laptop;
      await page.goto('/');
      await caption(page, '4 · Add a task for today from Today › Add a task.', LAPTOP);
      for (const t of [
        { title: 'Feed the fish', stars: '3', text: 'Pick who, when it shows and when it’s gone, and the stars.' },
        { title: 'Tidy your room', stars: '5', ok: true, text: 'Tick “Needs your OK” to check it before the stars land.' },
      ]) {
        await tap(page.getByRole('button', { name: 'Add a task' }));
        const form = page.locator('form.subform');
        await type(form.getByLabel('What', { exact: true }), t.title);
        await caption(page, t.text);
        await pickWho(form, [MAYA.name]);
        await form.getByLabel('Shows at').fill('00:00');
        await form.getByLabel('Gone at').fill('23:59');
        await type(form.getByLabel('Stars', { exact: true }), t.stars);
        if (t.ok) await tap(form.getByText('Needs your OK'));
        await pause(page, 600);
        await tap(form.getByRole('button', { name: 'Save task' }));
        await expect(form).toBeHidden();
      }
      await pause(page);

      await caption(page, 'A routine repeats. Add it in Routines.');
      await section(page, 'Routines');
      await tap(page.getByRole('button', { name: 'Add a task' }));
      let form = page.locator('form.subform');
      await type(form.getByLabel('What', { exact: true }), 'Brush teeth');
      await pickWho(form, [MAYA.name, LEO.name]);
      await caption(page, 'Pick the day types it runs on: school days, weekends, holidays.');
      const types = form.getByRole('group', { name: 'Day types' });
      for (const t of ['Work', 'Weekend', 'Holiday']) {
        if ((await types.getByRole('button', { name: t }).getAttribute('aria-pressed')) !== 'true') await tap(types.getByRole('button', { name: t }));
      }
      await form.getByLabel('Shows at').fill('00:00');
      await form.getByLabel('Gone at').fill('23:59');
      await tap(form.getByRole('button', { name: 'Save task' }));
      await expect(form).toBeHidden();

      await caption(page, 'An optional task goes on the job board, for extra stars.');
      await tap(page.getByRole('button', { name: 'Add a task' }));
      form = page.locator('form.subform');
      await type(form.getByLabel('What', { exact: true }), 'Wash the car');
      await type(form.getByLabel('Stars', { exact: true }), '20');
      await tap(form.getByRole('group', { name: 'Kind' }).getByRole('button', { name: /Optional/ }));
      await pickWho(form, ['Any kid']);
      await tap(form.getByRole('group', { name: 'When' }).getByRole('button', { name: 'Once' }));
      await form.getByLabel('Shows at').fill('00:00');
      await form.getByLabel('Gone at').fill('23:59');
      await tap(form.getByRole('button', { name: 'Save task' }));
      await expect(form).toBeHidden();
      await pause(page, 1500);

      await caption(page, 'Events go in the Calendar.');
      await section(page, 'Calendar');
      await tap(page.getByRole('button', { name: 'Add an event', exact: true }));
      form = page.locator('form.subform');
      await type(form.getByLabel('What', { exact: true }), 'Swim lesson');
      await type(form.getByLabel('Where', { exact: true }), 'Community pool');
      await tap(form.getByRole('button', { name: 'Add', exact: true }));
      await expect(form).toBeHidden();
      await caption(page, 'It shows on everyone’s calendar.');
      await pause(page, 2500);
      return done([laptop], state);
    },
  },
  {
    id: 'kid-flow',
    title: 'The kid’s side',
    async run({ browser, base, state }) {
      const tablet = await device(browser, base, 'tablet', state.tablet);
      const { page } = tablet;
      await page.goto('/');
      await caption(page, '5 · Maya’s tablet shows her tasks for today.', TABLET);
      await expect(page.getByRole('button', { name: 'Done: Feed the fish' })).toBeVisible();
      await pause(page);
      await caption(page, 'She taps a task when it’s done, and the stars land.');
      await tap(page.getByRole('button', { name: 'Done: Feed the fish' }));
      await pause(page);
      await tap(page.getByRole('button', { name: 'Done: Brush teeth' }));
      await pause(page);
      await caption(page, '“Tidy your room” needs a parent’s OK, so it waits.');
      await tap(page.getByRole('button', { name: 'Done: Tidy your room' }));
      await pause(page, 800);
      const fold = page.getByRole('button', { name: /completed · show$/ });
      if (await fold.count()) await tap(fold);
      await expect(page.locator('.task-card', { hasText: 'Tidy your room' })).toContainText('waiting for a parent');
      await page.locator('.task-card', { hasText: 'Tidy your room' }).scrollIntoViewIfNeeded();
      await pause(page, 2200);

      await caption(page, 'With her tasks done, the job board opens.');
      const entry = page.locator('.job-entry');
      await entry.scrollIntoViewIfNeeded();
      await pause(page);
      await tap(entry.getByRole('button', { name: /Job board/ }));
      const board = page.locator('section.job-board');
      await caption(page, 'She takes a job. It’s hers until Gone at.');
      await tap(board.getByRole('button', { name: 'I’ll do it: Wash the car' }));
      await expect(board.locator('.job-held')).toContainText('Wash the car');
      await pause(page);
      await caption(page, 'When it’s done, she ticks it for the extra stars.');
      await tap(board.locator('.job-held').getByRole('button', { name: 'Done: Wash the car' }));
      await pause(page, 2500);
      return done([tablet], state, { tablet });
    },
  },
  {
    id: 'parent-flow',
    title: 'The parent’s side',
    async run({ browser, base, state }) {
      const laptop = await device(browser, base, 'laptop', state.admin);
      const screen = await device(browser, base, 'screen', state.screen);
      const { page } = laptop;
      await screen.page.goto('/');
      await caption(screen.page, 'The family screen shows the same progress.', SCREEN);
      await page.goto('/');
      await caption(page, '6 · Today shows each kid’s progress.', LAPTOP);
      await expect(page.locator('.kidc', { hasText: MAYA.name })).toBeVisible();
      await pause(page, 2000);
      await caption(page, 'Anything waiting for you sits in Needs you.');
      const asking = page.getByRole('region', { name: /^Needs you/ }).locator('.need', { hasText: 'Maya · Tidy your room' });
      await asking.scrollIntoViewIfNeeded();
      await pause(page, 1500);
      await caption(page, 'Approve it, and Maya’s stars land.');
      await tap(asking.getByRole('button', { name: 'Approve' }));
      await expect(asking).toHaveCount(0);
      await pause(page, 1500);
      await caption(page, 'A parent can also tick a task for a kid from here.');
      const mark = page.getByRole('button', { name: 'Mark done: Brush teeth for Leo' });
      await tap(mark);
      await expect(mark).toBeHidden();
      await pause(page, 2500);
      return done([laptop, screen], state);
    },
  },
  {
    id: 'rewards',
    title: 'Rewards',
    async run({ browser, base, state }) {
      const laptop = await device(browser, base, 'laptop', state.admin);
      const tablet = await device(browser, base, 'tablet', state.tablet);
      await laptop.page.goto('/');
      await tablet.page.goto('/');
      await caption(laptop.page, '7 · Rewards: what stars buy.', LAPTOP);
      await caption(tablet.page, 'Maya taps her stars to open the shop.', TABLET);
      await tap(tablet.page.getByRole('button', { name: /stars, open rewards$/ }));
      const mine = tablet.page.getByRole('region', { name: 'Your rewards' });
      await expect(mine).toBeVisible();
      await pause(tablet.page, 1500);
      await caption(tablet.page, 'She asks for a reward she can afford.');
      await tap(mine.getByRole('button', { name: 'Ask for Screen time, 15 min' }));
      await expect(mine.getByText('Waiting for a parent')).toBeVisible();
      await pause(tablet.page);

      const { page } = laptop;
      await section(page, 'Rewards');
      await caption(page, 'Her ask waits on Rewards. Approve it, and the stars are spent.');
      const asking = page.getByRole('region', { name: 'Asking to spend stars' }).locator('.rw-ask-row', { hasText: 'Maya' });
      await pause(page);
      await tap(asking.getByRole('button', { name: 'Approve' }));
      await expect(asking).toHaveCount(0);
      await tablet.page.reload();
      await caption(tablet.page, 'Maya sees it approved.');
      await pause(page, 1500);

      await caption(page, 'Take stars for a house rule. Maya sees why.');
      await tap(page.locator('header.page-bar').getByRole('button', { name: 'Take stars' }));
      const form = page.locator('form.take-form');
      await tap(form.getByRole('group', { name: 'From' }).getByRole('button', { name: /^Maya/ }));
      await tap(form.getByRole('radio', { name: 'Something else' }));
      await type(form.getByLabel('What happened', { exact: true }), 'Left the bike in the rain');
      await type(form.getByLabel('Stars to take'), '5');
      await pause(page, 1500);
      await tap(form.getByRole('button', { name: 'Take 5 stars' }));
      await expect(form).toBeHidden();
      await tablet.page.reload();
      await caption(tablet.page, 'Her stars and history update.');
      await caption(page, 'That’s Family Flow: tasks, a job board, and stars to spend.');
      await pause(page, 3000);
      return done([laptop, tablet], state);
    },
  },
];
