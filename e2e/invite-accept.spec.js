import { ADMIN, FAMILY, call, enterPin, expect, mailTo, test } from './fixtures.js';

const GUEST = { email: 'kim.okafor@example.net', family: 'The Okafors', name: 'Kim', pin: '9753' };
const KID = { name: 'Ari', role: 'kid', pin: '1357', color: '#7fd1ae' };
const LINK = /\/#\/invite\/[\w-]{40,}/;
const CODE = /\b\d{6}\b/;

test('a friend proves their email, names their family, and their kid sees only that family', async ({ admin, devices }) => {
  // The server owner invites an address through the API; the link arrives by email.
  await call(admin, 'POST', '/invites', { email: GUEST.email });
  const [path] = await mailTo(GUEST.email, LINK);

  // A phone that isn't set up opens it. First it proves the inbox.
  const phone = await devices.blank();
  // A fake clock that still runs, so the test can jump past the page's 15 s redraw.
  await phone.clock.install();
  await phone.goto(path);
  const invite = phone.getByRole('region', { name: 'Invite' });
  await expect(invite).toContainText('This invite was sent to k•••@example.net');
  await expect(phone.getByLabel('Family name')).toHaveCount(0);
  await invite.getByRole('button', { name: 'Email me a code' }).click();
  const [code] = await mailTo(GUEST.email, CODE);

  const check = phone.getByRole('form', { name: 'Invite code' });
  // A new code waits a minute, so the link can't flood the inbox.
  await check.getByRole('button', { name: 'Send a new code' }).click();
  await expect(check.getByRole('alert')).toContainText('A code was just sent. Ask again in');
  await check.getByLabel('Code from the email').fill(code === '000000' ? '111111' : '000000');
  await check.getByRole('button', { name: 'Continue' }).click();
  await expect(check.getByRole('alert')).toHaveText('Wrong code. 4 tries left.');
  await check.getByLabel('Code from the email').fill(code);
  await check.getByRole('button', { name: 'Continue' }).click();

  // Then the family form, which names who invited them and leaves the family name to them.
  const form = phone.getByRole('form', { name: `You’re invited by ${ADMIN.name}` });
  await expect(form.getByLabel('Family name')).toHaveValue('');
  await form.getByLabel('Family name').fill(GUEST.family);
  await form.getByLabel('Your name').fill(GUEST.name);
  await form.getByRole('radio', { name: 'Purple' }).click();
  await form.getByLabel('Your 4-digit PIN').fill(GUEST.pin);
  await form.getByLabel('PIN again').fill('1111');
  await form.getByRole('button', { name: 'Create our family' }).click();
  await expect(form.getByRole('alert')).toHaveText('The two PINs don’t match.');
  await form.getByLabel('PIN again').fill(GUEST.pin);
  await form.getByRole('button', { name: 'Create our family' }).click();

  // The setup wizard follows. Step 2: the time zone, picked by hand (a town search would leave the test machine).
  const place = phone.getByRole('form', { name: 'Where do you live?' });
  await place.getByLabel('Time zone').selectOption('Europe/Lisbon');
  await expect.poll(async () => (await call(phone.request, 'GET', '/session')).household.timezone).toBe('Europe/Lisbon');
  await place.getByRole('button', { name: 'Continue' }).click();

  // Step 3: a kid, after a try with no name.
  const people = phone.getByRole('form', { name: 'Who’s in your family?' });
  const add = people.getByRole('group', { name: 'Add someone' });
  await add.getByRole('button', { name: '＋ Add' }).click();
  await expect(add.getByRole('alert')).toHaveText('Type their name.');
  await add.getByLabel('Name').fill(KID.name);
  await add.getByRole('radio', { name: 'Green' }).click();
  await add.getByLabel('Their 4-digit PIN').fill(KID.pin);
  await add.getByRole('button', { name: '＋ Add' }).click();
  await expect(people.getByRole('list', { name: 'Family' }).getByRole('listitem')).toHaveText([/Kim\s*You · Admin/, /Ari\s*Kid/]);
  await people.getByRole('button', { name: 'Continue' }).click();

  // Step 4: a template, one task left out.
  const pick = phone.getByRole('form', { name: 'Pick a first routine' });
  await pick.getByRole('radio', { name: /School morning/ }).click();
  await expect(pick.getByRole('group', { name: 'For' }).getByRole('button', { name: KID.name })).toHaveAttribute('aria-pressed', 'true');
  await pick.getByRole('button', { name: 'Next: check the tasks' }).click();
  const tasks = phone.getByRole('form', { name: '🌅 School morning' });
  await tasks.getByLabel('Closes at').fill('08:30');
  await tasks.getByRole('checkbox', { name: 'Make bed' }).uncheck();
  // Neither a change elsewhere in the family nor the timed redraw wipes picks not saved yet.
  await call(phone.request, 'PUT', '/household/night', { nightStart: '21:00', nightEnd: '06:30' });
  await phone.clock.runFor(16_000);
  await expect(tasks.getByRole('checkbox', { name: 'Make bed' })).not.toBeChecked();
  await expect(tasks.getByLabel('Closes at')).toHaveValue('08:30');
  await tasks.getByRole('button', { name: 'Add the routine' }).click();

  // Step 5: Ari's tablet, by the code it shows, after a wrong one.
  const tablet = await devices.blank();
  const { join } = await call(tablet.request, 'POST', '/devices/join', { deviceName: 'Ari tablet' });
  const pair = phone.getByRole('form', { name: 'Add the kids’ devices' }).getByRole('group', { name: 'Add a device' });
  await pair.getByLabel('Code on the device').fill(join.code === '000000' ? '111111' : '000000');
  await pair.getByRole('button', { name: 'Add this device' }).click();
  await expect(pair.getByRole('alert')).toHaveText('No device is showing that code. Check it, or ask for a new one.');
  await pair.getByLabel('Code on the device').fill(join.code);
  await pair.getByRole('button', { name: KID.name }).click();
  await pair.getByRole('button', { name: 'Add this device' }).click();
  await expect(phone.getByRole('list', { name: 'Devices added' })).toContainText('Ari tablet');
  await phone.getByRole('button', { name: 'Finish' }).click();

  const done = phone.getByRole('region', { name: 'You’re set' });
  await expect(done.getByRole('list', { name: 'Done' }).getByRole('listitem')).toHaveText([
    new RegExp(GUEST.family), /2 people/, /3 tasks in Routines.*Brush teeth/, /1 device\s*Ari tablet/,
  ]);
  await expect(done.getByRole('list', { name: 'When you’re ready' }).getByRole('listitem')).toHaveText([/Your town/]);
  await done.getByRole('button', { name: 'Go to Today' }).click();
  await expect(phone.getByRole('heading', { name: `Hi, ${GUEST.name}` })).toBeVisible();
  await expect(phone).toHaveURL(/#today$/);
  const session = await call(phone.request, 'GET', '/session');
  expect(session.household.name).toBe(GUEST.family);
  expect(session.member.color).toBe('#d7a6f5');
  expect((await call(phone.request, 'GET', '/me/email')).verified).toBe(true);
  // An invited admin runs their family, not the server.
  await phone.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: /^Settings/ }).click();
  await expect(phone.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: /^Devices/ })).toBeVisible();
  await expect(phone.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Families' })).toHaveCount(0);

  // The kid's tablet, paired in the wizard, opens on the kid's own view.
  await tablet.goto('/');
  await tablet.getByRole('button', { name: /Ari/ }).click();
  await enterPin(tablet, KID.pin);
  await expect(tablet.getByRole('heading', { name: /Ari/ })).toBeVisible();

  // The kid sees only the new family: no one from the owner's.
  const theirs = await call(tablet.request, 'GET', '/session');
  expect(theirs.household.name).toBe(GUEST.family);
  expect(theirs.members.map((m) => m.name).sort()).toEqual([KID.name, GUEST.name]);
  await expect(tablet.locator('body')).not.toContainText(ADMIN.name);
  await expect(tablet.locator('body')).not.toContainText(FAMILY);
  const owners = await call(admin, 'GET', '/members');
  expect(owners.members.some((m) => m.name === KID.name || m.name === GUEST.name)).toBe(false);
  const sent = (await call(admin, 'GET', '/invites')).invites.find((i) => i.email === GUEST.email);
  expect([sent.status, sent.family.name]).toEqual(['used', GUEST.family]);

  // The link is spent: opening it again says so.
  const late = await devices.blank();
  await late.goto(path);
  await expect(late.getByRole('heading', { name: 'This invite link doesn’t work any more' })).toBeVisible();
  await late.goto('/#/invite/made-up-token');
  await expect(late.getByRole('heading', { name: 'This invite link doesn’t work any more' })).toBeVisible();
});

test('a device that already has a family is told so, and goes back to its own', async ({ page, admin }) => {
  const { invite } = await call(admin, 'POST', '/invites', { email: 'lindqvist@example.net' });
  const [path] = await mailTo('lindqvist@example.net', LINK);
  await page.goto(path);
  await expect(page.getByRole('heading', { name: 'This device already has a family' })).toBeVisible();
  await page.getByRole('button', { name: 'Go to Family Flow' }).click();
  await expect(page.getByRole('heading', { name: `Hi, ${ADMIN.name}` })).toBeVisible();
  await call(admin, 'DELETE', `/invites/${invite.id}`);
});
