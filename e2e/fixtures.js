import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test as base, expect } from '@playwright/test';

export { expect };

// Made-up family. Never use real names or PINs here.
export const FAMILY = 'The Rivers';
export const ADMIN = { name: 'Dana', pin: '2468' };
export const ADMIN_STATE = 'e2e/.auth/admin.json';

const COLORS = ['#f2a65a', '#7fd1ae', '#d7a6f5', '#f4e3a1', '#f28b82'];

/** A zone where it's about noon now, so a task open 00:00–23:59 stays open for the whole run. */
export function noonZone(now = new Date()) {
  const offset = 12 - now.getUTCHours();
  if (offset === 0) return 'Etc/GMT';
  // Etc/GMT signs are inverted: Etc/GMT-5 is UTC+5.
  return offset > 0 ? `Etc/GMT-${offset}` : `Etc/GMT+${-offset}`;
}

// serve.js writes each mail here instead of sending it.
const MAIL_FILE = path.join(tmpdir(), `ff-e2e-${process.env.E2E_PORT ?? 18090}`, 'mail.jsonl');

/** The latest mail to an address whose text matches `pattern`, waiting for it to arrive. Returns the match. */
export async function mailTo(to, pattern) {
  let found = null;
  await expect.poll(() => {
    let lines = [];
    try {
      lines = readFileSync(MAIL_FILE, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    } catch {
      return false;
    }
    found = lines.reverse().find((m) => m.to === to && pattern.test(m.text))?.text.match(pattern) ?? null;
    return Boolean(found);
  }, { message: `a mail to ${to} matching ${pattern}` }).toBe(true);
  return found;
}

/** Calls the API with a context's cookies, and throws on a refusal. */
export async function call(request, method, url, data) {
  const res = await request.fetch(`/api/v1${url}`, { method, data });
  if (!res.ok()) throw new Error(`${method} ${url}: ${res.status()} ${await res.text()}`);
  return res.status() === 204 ? {} : res.json();
}

/** The member with this name, created first if the family doesn't have them yet. */
export async function ensureMember(request, { name, role = 'kid', pin }) {
  const { members } = await call(request, 'GET', '/members');
  const found = members.find((m) => m.name === name);
  if (found) return { ...found, pin };
  const color = COLORS[members.length % COLORS.length];
  const { member } = await call(request, 'POST', '/members', { name, role, pin, color });
  return { ...member, pin };
}

export async function today(request) {
  return (await call(request, 'GET', '/tasks')).today;
}

/** A one-off task for today that's open all day. */
export async function addTask(request, member, title, { needsApproval = false, stars = 5 } = {}) {
  const { task } = await call(request, 'POST', '/tasks', {
    memberId: member.id, date: await today(request), title, icon: '⭐',
    showAt: '00:00', expiresAt: '23:59', reward: { amount: stars }, needsApproval,
  });
  return task;
}

/**
 * A task for yesterday that a parent marks done, so yesterday's all-done bonus is paid now.
 * Returns a cleanup that deletes it, since the parent's Today folds yesterday's tasks for everyone.
 */
export async function doneYesterday(request, member, title) {
  const date = new Date(Date.parse(`${await today(request)}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const { task } = await call(request, 'POST', '/tasks', {
    memberId: member.id, date, title, icon: '⭐', showAt: '00:00', expiresAt: '23:59', reward: { amount: 5 }, needsApproval: false,
  });
  await call(request, 'POST', `/tasks/${task.id}/complete`);
  return () => call(request, 'DELETE', `/tasks/${task.id}`);
}

/** A one-off task that opens at 22:00, later today where the run's family lives. */
export async function addLaterTask(request, member, title) {
  const { task } = await call(request, 'POST', '/tasks', {
    memberId: member.id, date: await today(request), title, icon: '⏰',
    showAt: '22:00', expiresAt: '23:59', reward: { amount: 2 }, needsApproval: false,
  });
  return task;
}

/** In the task form's Who, picks only this person: "Any kid" first clears the others, then the name replaces it. */
export async function pickOnly(form, name) {
  const who = form.getByRole('group', { name: 'Who' });
  if ((await who.getByRole('button', { name: 'Any kid' }).getAttribute('aria-pressed')) !== 'true') await who.getByRole('button', { name: 'Any kid' }).click();
  await who.getByRole('button', { name, exact: true }).click();
  await expect(who.getByRole('button', { name: 'Any kid' })).toHaveAttribute('aria-pressed', 'false');
}

/** An optional task on the job board for these kids, open all day. */
export async function addJob(request, members, title, { claim = 'one', stars = 20, requiredFirst = true, needsApproval = false } = {}) {
  const { routine } = await call(request, 'POST', '/routines', {
    title, icon: '🧰', kind: 'optional', claim, memberIds: members.map((m) => m.id), date: await today(request),
    showAt: '00:00', expiresAt: '23:59', reward: { amount: stars }, requiredFirst, needsApproval,
  });
  return routine;
}

/**
 * Keeps a shared screen's dashboard to these kids and jobs, since the run's family has many.
 * Call before the screen loads its data.
 */
export async function onlyOnWall(wallPage, kids, jobTitles = []) {
  await wallPage.route('**/api/v1/display', async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    if (json.kids) {
      const ids = new Set(kids.map((k) => k.id));
      json.kids = json.kids.filter((k) => ids.has(k.memberId));
      json.jobs = json.jobs.filter((j) => jobTitles.includes(j.title));
    }
    await route.fulfill({ response: res, json });
  });
}

/** Types a PIN on the keypad in `scope`, a page or a dialog. */
export async function enterPin(scope, pin) {
  for (const digit of pin) await scope.getByRole('button', { name: digit, exact: true }).click();
}

/** Opens a section from the laptop side menu. */
export async function openSection(page, label) {
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: label, exact: true }).click();
}

/** Opens a tab of Settings from the laptop side menu. Either may carry a waiting count in its name. */
export async function openSettings(page, tab) {
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: /^Settings/ }).click();
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: new RegExp(`^${tab}`) }).click();
}

export const test = base.extend({
  // A dialog from confirm() is always accepted; a test that needs a refusal handles it itself.
  page: async ({ page }, use) => {
    page.on('dialog', (d) => d.accept());
    await use(page);
  },

  /** The admin's API client, sharing the admin page's cookies. */
  admin: async ({ page }, use) => {
    await use(page.request);
  },

  /**
   * Other devices, each its own browser context with no cookies.
   * `as(member)` asks for access, has the admin approve it and signs in.
   */
  devices: async ({ browser, page }, use) => {
    const opened = [];
    const blank = async (options = {}) => {
      const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, ...options });
      opened.push(context);
      const devicePage = await context.newPage();
      devicePage.on('dialog', (d) => d.accept());
      return devicePage;
    };
    // The new device asks to join, and the admin types in the code it shows.
    const pair = async (devicePage, deviceName, approval) => {
      const { join } = await call(devicePage.request, 'POST', '/devices/join', { deviceName });
      await call(page.request, 'POST', '/devices/pair', { code: join.code, ...approval });
    };
    const as = async (member, { signIn = true, ...options } = {}) => {
      const devicePage = await blank(options);
      await pair(devicePage, `${member.name} tablet`, { memberIds: [member.id] });
      if (signIn) await call(devicePage.request, 'POST', '/session', { memberId: member.id, pin: member.pin });
      await devicePage.goto('/');
      return devicePage;
    };
    /** A shared screen the admin approved, touch unless `readOnly`, showing its dashboard. */
    const wall = async ({ readOnly = false, kids, jobs, clock = false, ...options } = {}) => {
      const devicePage = await blank(options);
      // The page's own clock, so a test moves time instead of waiting for it.
      if (clock) await devicePage.clock.install();
      if (kids) await onlyOnWall(devicePage, kids, jobs);
      await devicePage.goto('/display');
      const code = (await devicePage.locator('.code').textContent()).replace(/\s/g, '');
      await call(page.request, 'POST', '/devices/pair', { code, display: true, readOnly });
      await expect(devicePage.getByRole('region', { name: 'Tasks' })).toBeVisible();
      return devicePage;
    };
    await use({ blank, as, wall });
    for (const context of opened) await context.close();
  },
});
