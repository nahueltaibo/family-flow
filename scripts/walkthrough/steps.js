// The walkthrough, one step per clip. Made-up family only: never real names or PINs.
import { expect } from '@playwright/test';
import { caption, device, pause, pin, tap, type } from './stage.js';

const FAMILY = 'The Rivers';
const ZONE = 'America/Toronto';
const ADMIN = { name: 'Jordan', pin: '2580' };
const PARENT = { name: 'Sam', pin: '1357' };
const MAYA = { name: 'Maya', pin: '4826' };
// Mason shares Maya's first two letters, so the avatars show how they're told apart.
const MASON = { name: 'Mason', pin: '3917' };

const LAPTOP = 'Parent’s laptop';
const TABLET = 'Maya’s tablet';
const SCREEN = 'Shared screen';

async function done(panes, state, keep) {
  for (const [key, pane] of Object.entries(keep ?? {})) state[key] = await pane.context.storageState();
  for (const pane of panes) await pane.context.close();
  return panes;
}

const rail = (page) => page.getByRole('navigation', { name: 'Sections' });
const section = (page, label) => tap(rail(page).getByRole('link', { name: label, exact: true }));

/** In the task form's Who, picks exactly these toggles. */
async function pickWho(form, names) {
  const who = form.getByRole('group', { name: 'Who' });
  const any = who.getByRole('button', { name: 'Any kid' });
  if ((await any.getAttribute('aria-pressed')) !== 'true') await tap(any);
  if (names[0] === 'Any kid') return;
  for (const name of names) await tap(who.getByRole('button', { name, exact: true }));
}

/** "HH:MM" two hours from now in the family's zone, or null this late in the day. */
function laterToday() {
  const [hour, minute] = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(new Date()).split(':').map(Number);
  if (hour >= 21) return null;
  return `${String(hour + 2).padStart(2, '0')}:${String(Math.floor(minute / 15) * 15).padStart(2, '0')}`;
}

/** The new device asks to join and shows its code; the wizard on the laptop takes the code and who uses it. */
async function pairInWizard(laptop, newDevice, deviceName, choosing, chip) {
  await newDevice.page.goto('/');
  await caption(newDevice.page, 'On the new device, open Family Flow and tap Ask to join.', newDevice.label);
  await type(newDevice.page.getByLabel('Name for this device'), deviceName);
  await tap(newDevice.page.getByRole('button', { name: 'Ask to join' }));
  await expect(newDevice.page.getByRole('heading', { name: 'Show this code to an admin' })).toBeVisible();
  const code = (await newDevice.page.locator('.join-code').textContent()).replace(/\s/g, '');
  await caption(newDevice.page, 'It shows a 6-digit code.');

  const add = laptop.page.getByRole('form', { name: 'Add the kids’ devices' }).getByRole('group', { name: 'Add a device' });
  await caption(laptop.page, 'Type the code into the wizard.');
  await type(add.getByLabel('Code on the device'), `${code.slice(0, 3)} ${code.slice(3)}`);
  await caption(laptop.page, choosing);
  await tap(add.getByRole('group', { name: 'Who uses it' }).getByRole('button', { name: chip }));
  await tap(add.getByRole('button', { name: 'Add this device' }));
  await expect(laptop.page.getByRole('list', { name: 'Devices added' })).toContainText(deviceName);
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
      await caption(page, '1 · Open Family Flow for the first time, and a short wizard sets up your family.', LAPTOP);
      const form = page.getByRole('form', { name: 'Let’s set up your family' });
      await expect(form).toBeVisible();
      await type(form.getByLabel('Family name'), FAMILY);
      await caption(page, 'Add your name and a 4-digit PIN. You’re the family’s admin.');
      await type(form.getByLabel('Your name'), ADMIN.name);
      await type(form.getByLabel('Your 4-digit PIN'), ADMIN.pin);
      await type(form.getByLabel('PIN again'), ADMIN.pin);
      await tap(form.getByRole('button', { name: 'Create our family' }));

      const place = page.getByRole('form', { name: 'Where do you live?' });
      await expect(place).toBeVisible();
      await caption(page, 'Step 2: your town gives Today its weather, and the calendar its holidays.');
      await type(place.getByLabel('Town'), 'Toronto');
      await tap(place.getByRole('button', { name: 'Search' }));
      // The search goes out to Open-Meteo. Offline, the time zone and holidays still get set by hand.
      const found = place.getByRole('group', { name: 'Places found' }).getByRole('button').first();
      const online = await found.waitFor({ timeout: 10_000 }).then(() => true, () => false);
      if (online) {
        await tap(found);
        await expect(page.getByRole('form', { name: 'Where do you live?' }).getByText(/Saved:/)).toBeVisible();
      }
      const holidays = page.getByRole('form', { name: 'Where do you live?' }).getByLabel('Public holidays');
      if (!(await holidays.inputValue())) await holidays.selectOption({ label: 'Ontario, Canada' });
      await pause(page, 1500);
      await tap(page.getByRole('form', { name: 'Where do you live?' }).getByRole('button', { name: 'Continue' }));
      await expect(page.getByRole('form', { name: 'Who’s in your family?' })).toBeVisible();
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
      const people = page.getByRole('form', { name: 'Who’s in your family?' });
      await expect(people).toBeVisible();
      await caption(page, '2 · Step 3: who’s in your family. Each person gets a colour and a 4-digit PIN.', LAPTOP);
      for (const [m, role, text] of [
        [PARENT, 'Parent', 'A second parent first.'],
        [MAYA, 'Kid', 'Then the kids. A kid ticks tasks and earns stars.'],
        [MASON, 'Kid', null],
      ]) {
        const add = page.getByRole('form', { name: 'Who’s in your family?' }).getByRole('group', { name: 'Add someone' });
        if (text) await caption(page, text);
        await type(add.getByLabel('Name'), m.name);
        await tap(add.getByRole('group', { name: 'They are' }).getByRole('button', { name: role, exact: true }));
        await type(add.getByLabel('Their 4-digit PIN'), m.pin);
        await tap(add.getByRole('button', { name: '＋ Add' }));
        await expect(page.getByRole('list', { name: 'Family' })).toContainText(m.name);
      }
      await page.getByRole('list', { name: 'Family' }).scrollIntoViewIfNeeded();
      await caption(page, 'Avatars show two letters. Maya is Ma, so Mason becomes Ms.');
      await pause(page, 1500);
      await tap(page.getByRole('form', { name: 'Who’s in your family?' }).getByRole('button', { name: 'Continue' }));
      await expect(page.getByRole('form', { name: 'Pick a first routine' })).toBeVisible();
      return done([laptop], state);
    },
  },
  {
    id: 'routine',
    title: 'Pick a first routine',
    async run({ browser, base, state }) {
      const laptop = await device(browser, base, 'laptop', state.admin);
      const { page } = laptop;
      await page.goto('/');
      const pick = page.getByRole('form', { name: 'Pick a first routine' });
      await expect(pick).toBeVisible();
      await caption(page, '3 · Step 4: start a routine from a template.', LAPTOP);
      await tap(pick.getByRole('radio', { name: /Bedtime/ }));
      await caption(page, 'It’s for both kids. Next, check its tasks.');
      await tap(pick.getByRole('button', { name: 'Next: check the tasks' }));
      const tasks = page.getByRole('form', { name: '🌙 Bedtime' });
      await expect(tasks).toBeVisible();
      await caption(page, 'Untick what you don’t want, and set when it opens and closes.');
      // Open all day, so the kid's clip finds it open whenever this is recorded.
      await tasks.getByLabel('Shows from').fill('00:00');
      await tasks.getByLabel('Closes at').fill('23:59');
      await pause(page, 1200);
      await tap(tasks.getByRole('button', { name: 'Add the routine' }));
      await expect(page.getByRole('form', { name: 'Add the kids’ devices' })).toBeVisible();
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
      await caption(laptop.page, '4 · Step 5: the kids’ devices. First, Maya’s tablet.', LAPTOP);
      await pairInWizard(laptop, tablet, 'Maya’s tablet', 'Pick who uses it, then Add this device.', MAYA.name);
      await caption(tablet.page, 'The tablet sees the approval by itself. Maya signs in with her PIN.');
      await tap(tablet.page.getByRole('button', { name: /Maya/ }));
      await pin(tablet.page, MAYA.pin);
      await expect(tablet.page.getByRole('heading', { level: 1, name: /Maya$/ })).toBeVisible();
      await caption(tablet.page, 'Maya’s own page, with her bedtime routine already on it.');
      await pause(tablet.page, 2000);
      return done([laptop, tablet], state, { tablet });
    },
  },
  {
    id: 'pair-screen',
    title: 'Pair the shared screen',
    async run({ browser, base, state }) {
      const laptop = { ...(await device(browser, base, 'laptop', state.admin)), label: LAPTOP };
      const screen = { ...(await device(browser, base, 'screen')), label: SCREEN };
      await laptop.page.goto('/');
      await caption(laptop.page, 'A screen in the kitchen becomes the shared screen.', LAPTOP);
      await pairInWizard(laptop, screen, 'Kitchen screen', 'Pick “A shared screen” instead of a person.', 'A shared screen');
      await expect(screen.page.getByRole('region', { name: 'Tasks' }).getByRole('region', { name: MAYA.name })).toBeVisible();
      await caption(screen.page, 'Everyone’s day on one screen. Kids tap their name and type their PIN for their own.');

      const { page } = laptop;
      await tap(page.getByRole('button', { name: 'Finish' }));
      const ready = page.getByRole('region', { name: 'You’re set' });
      await expect(ready).toBeVisible();
      await caption(page, 'Done. The wizard sums up what’s set, and anything you skipped.');
      await pause(page, 1500);
      await tap(ready.getByRole('button', { name: 'Go to Today' }));
      await expect(page.getByRole('heading', { name: `Hi, ${ADMIN.name}` })).toBeVisible();
      await caption(page, 'Today. The thin rail on the left has every section, one emoji each.');
      await pause(page, 1500);
      return done([laptop, screen], state, { screen });
    },
  },
  {
    id: 'add-tasks',
    title: 'Add tasks, a job and an event',
    async run({ browser, base, state }) {
      const laptop = await device(browser, base, 'laptop', state.admin);
      const { page } = laptop;
      await page.goto('/');
      await caption(page, '5 · Add a one-off task from Today › Add a task.', LAPTOP);
      await tap(page.getByRole('button', { name: 'Add a task' }));
      let form = page.locator('form.subform');
      await type(form.getByLabel('What', { exact: true }), 'Feed the fish');
      await caption(page, 'Pick its emoji. More… opens the picker, with a search.');
      await tap(form.getByRole('radiogroup', { name: 'Icon' }).getByRole('button', { name: 'More…' }));
      const picker = page.locator('dialog.emoji-dialog');
      await type(picker.getByRole('searchbox', { name: 'Search emoji' }).or(picker.getByLabel('Search emoji')).first(), 'fish');
      await tap(picker.getByRole('group', { name: 'Matches' }).getByRole('button').first());
      await expect(picker).toBeHidden();
      await caption(page, 'Then who, when it shows and when it’s gone, and the stars.');
      await pickWho(form, [MAYA.name]);
      await form.getByLabel('Shows at').fill('00:00');
      await form.getByLabel('Gone at').fill('23:59');
      await type(form.getByLabel('Stars', { exact: true }), '3');
      await tap(form.getByRole('button', { name: 'Save task' }));
      await expect(form).toBeHidden();

      await tap(page.getByRole('button', { name: 'Add a task' }));
      form = page.locator('form.subform');
      await type(form.getByLabel('What', { exact: true }), 'Water the plants');
      await caption(page, 'Tick “Needs your OK” to check it before the stars land.');
      await pickWho(form, [MAYA.name]);
      await form.getByLabel('Shows at').fill('00:00');
      await form.getByLabel('Gone at').fill('23:59');
      await type(form.getByLabel('Stars', { exact: true }), '5');
      await tap(form.getByText('Needs your OK'));
      await pause(page, 600);
      await tap(form.getByRole('button', { name: 'Save task' }));
      await expect(form).toBeHidden();

      const later = laterToday();
      state.upcoming = Boolean(later);
      if (later) {
        await tap(page.getByRole('button', { name: 'Add a task' }));
        form = page.locator('form.subform');
        await type(form.getByLabel('What', { exact: true }), 'Practice piano');
        await caption(page, 'A task that opens later in the day…');
        await pickWho(form, [MAYA.name]);
        await form.getByLabel('Shows at').fill(later);
        await form.getByLabel('Gone at').fill('23:59');
        await tap(form.getByRole('button', { name: 'Save task' }));
        await expect(form).toBeHidden();
        const fold = page.locator('.kidc', { hasText: MAYA.name }).getByRole('button', { name: '⏳ 1 upcoming · show' });
        await fold.scrollIntoViewIfNeeded();
        await caption(page, '…waits behind “⏳ 1 upcoming”, so today’s list stays short.');
        await tap(fold);
        await pause(page, 1500);
      }

      await caption(page, 'Routines holds the bedtime tasks from the wizard. An optional task goes on the job board.');
      await section(page, 'Routines');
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
      await pause(page, 1200);

      await caption(page, 'Events go in the Calendar.');
      await section(page, 'Calendar');
      await tap(page.getByRole('button', { name: 'Add an event', exact: true }));
      form = page.locator('form.subform');
      await type(form.getByLabel('What', { exact: true }), 'Swim lesson');
      await type(form.getByLabel('Where', { exact: true }), 'Community pool');
      await tap(form.getByRole('button', { name: 'Add', exact: true }));
      await expect(form).toBeHidden();
      await caption(page, 'It shows on everyone’s calendar.');
      await pause(page, 2000);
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
      await caption(page, '6 · Maya’s tablet shows her tasks for today.', TABLET);
      await expect(page.getByRole('button', { name: 'Done: Feed the fish' })).toBeVisible();
      await caption(page, 'She taps a task when it’s done, and the stars land.');
      await tap(page.getByRole('button', { name: 'Done: Feed the fish' }));
      await pause(page);
      await caption(page, 'Her bedtime routine too.');
      for (const title of ['Brush teeth', 'Put on pyjamas', 'Tidy room']) {
        await tap(page.getByRole('button', { name: `Done: ${title}` }));
        await pause(page, 600);
      }
      await caption(page, '“Water the plants” needs a parent’s OK, so it waits.');
      await tap(page.getByRole('button', { name: 'Done: Water the plants' }));
      await pause(page, 800);
      const fold = page.getByRole('button', { name: /completed · show$/ });
      if (await fold.count()) await tap(fold);
      await expect(page.locator('.task-card', { hasText: 'Water the plants' })).toContainText('waiting for a parent');
      await page.locator('.task-card', { hasText: 'Water the plants' }).scrollIntoViewIfNeeded();
      await pause(page, 1800);
      if (state.upcoming) {
        await caption(page, 'Piano practice opens later. It’s behind “⏳ 1 upcoming”.');
        await tap(page.getByRole('button', { name: '⏳ 1 upcoming · show' }));
        await pause(page, 1500);
      }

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
      await pause(page, 2000);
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
      await screen.page.goto('/display');
      await caption(screen.page, 'The shared screen shows the same progress.', SCREEN);
      await page.goto('/');
      await caption(page, '7 · Today shows each kid’s progress.', LAPTOP);
      await expect(page.locator('.kidc', { hasText: MAYA.name })).toBeVisible();
      await pause(page, 1500);
      await caption(page, 'Anything waiting for you sits in Needs you.');
      const asking = page.getByRole('region', { name: /^Needs you/ }).locator('.need', { hasText: 'Maya · Water the plants' });
      await asking.scrollIntoViewIfNeeded();
      await pause(page, 1200);
      await caption(page, 'Approve it, and Maya’s stars land.');
      await tap(asking.getByRole('button', { name: 'Approve' }));
      await expect(asking).toHaveCount(0);
      await pause(page, 1200);
      await caption(page, 'A parent can also tick a task for a kid from here.');
      const mark = page.getByRole('button', { name: 'Mark done: Brush teeth for Mason' });
      await tap(mark);
      await expect(mark).toBeHidden();
      await pause(page, 2000);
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
      await caption(laptop.page, '8 · Rewards: what stars buy.', LAPTOP);
      await caption(tablet.page, 'Maya taps her stars to open the shop.', TABLET);
      await tap(tablet.page.getByRole('button', { name: /stars, open rewards$/ }));
      const mine = tablet.page.getByRole('region', { name: 'Your rewards' });
      await expect(mine).toBeVisible();
      await pause(tablet.page, 1200);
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
      await pause(page, 1200);

      await caption(page, 'Take stars for a house rule. Maya sees why.');
      await tap(page.locator('header.page-bar').getByRole('button', { name: 'Take stars' }));
      const form = page.locator('form.take-form');
      await tap(form.getByRole('group', { name: 'From' }).getByRole('button', { name: /^Maya/ }));
      await tap(form.getByRole('radio', { name: 'Something else' }));
      await type(form.getByLabel('What happened', { exact: true }), 'Left the bike in the rain');
      await type(form.getByLabel('Stars to take'), '5');
      await pause(page, 1200);
      await tap(form.getByRole('button', { name: 'Take 5 stars' }));
      await expect(form).toBeHidden();
      await tablet.page.reload();
      await caption(tablet.page, 'Her stars and history update.');
      await pause(page, 1500);
      return done([laptop, tablet], state);
    },
  },
  {
    id: 'help',
    title: 'Help pages',
    async run({ browser, base, state }) {
      const laptop = await device(browser, base, 'laptop', state.admin);
      const { page } = laptop;
      await page.goto('/');
      await caption(page, '9 · Stuck? Help, at the bottom of the rail, has a page for each job.', LAPTOP);
      await tap(rail(page).getByRole('link', { name: /Help/ }));
      await expect(page.getByRole('heading', { name: 'Help', level: 1 })).toBeVisible();
      await pause(page, 1200);
      await tap(page.getByRole('link', { name: 'Add a task for today' }));
      await expect(page.getByRole('heading', { name: /Add a task for today/ })).toBeVisible();
      await caption(page, 'Each one walks you through it, step by step. Kids see only theirs.');
      await pause(page, 1200);
      await caption(page, 'That’s Family Flow: tasks, a job board, and stars to spend.');
      await pause(page, 2500);
      return done([laptop], state);
    },
  },
];
