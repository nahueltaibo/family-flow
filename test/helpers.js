import { buildApp } from '../src/app.js';
import { openDatabase } from '../src/db/index.js';

export function testApp(options = {}) {
  const db = openDatabase(':memory:');
  const app = buildApp({ db, ...options });
  return { app, db };
}

export const validSetup = {
  household: { name: 'The Taibos', timezone: 'America/Toronto' },
  admin: { name: 'Nahuel', pin: '1234' },
};

/** A browser stand-in: keeps cookies between calls to one app. Calls come from the home network unless told otherwise. */
export function client(app, { remoteAddress = '127.0.0.1', headers = {} } = {}) {
  const jar = {};
  const call = async (method, url, payload) => {
    const res = await app.inject({ method, url, payload, cookies: jar, remoteAddress, headers });
    for (const c of res.cookies) {
      if (c.value) jar[c.name] = c.value;
      else delete jar[c.name];
    }
    return res;
  };
  return {
    jar,
    get: (url) => call('GET', url),
    post: (url, payload) => call('POST', url, payload),
    patch: (url, payload) => call('PATCH', url, payload),
    put: (url, payload) => call('PUT', url, payload),
    delete: (url, payload) => call('DELETE', url, payload),
  };
}

/** Runs setup and returns the signed-in admin's client and member id. */
export async function setUpFamily(app) {
  const admin = client(app);
  const res = await admin.post('/api/v1/setup', validSetup);
  return { admin, adminId: res.json().admin.id };
}

/** A fresh device asks to join, and the admin types its code in for these people, or as a shared screen. */
export async function joinDevice(app, admin, name, { memberIds, display, readOnly } = {}) {
  const device = client(app);
  const { join } = (await device.post('/api/v1/devices/join', { deviceName: name })).json();
  const res = await admin.post('/api/v1/devices/pair', { code: join.code, ...(display ? { display, ...(readOnly !== undefined ? { readOnly } : {}) } : { memberIds }) });
  if (res.statusCode !== 201) throw new Error(`pair: ${res.statusCode} ${res.body}`);
  return { device, deviceId: res.json().device.id };
}

/** Adds a member, approves a fresh device for them, and returns that device's signed-in client. */
export async function addMemberWithDevice(app, admin, member) {
  const { member: created } = (await admin.post('/api/v1/members', member)).json();
  const { device } = await joinDevice(app, admin, `${member.name} device`, { memberIds: [created.id] });
  await device.post('/api/v1/session', { memberId: created.id, pin: member.pin });
  return { device, id: created.id };
}

/** A clock the test moves by hand. Starts Monday 2026-11-23 at 07:00 in Toronto. */
export function fakeClock(iso = '2026-11-23T12:00:00Z') {
  const clock = { ms: Date.parse(iso) };
  clock.now = () => clock.ms;
  clock.set = (when) => { clock.ms = Date.parse(when); };
  clock.add = (minutes) => { clock.ms += minutes * 60_000; };
  return clock;
}

/** An app that sends mail into `outbox` instead of a real mailbox. */
export function mailingApp(options = {}) {
  const outbox = [];
  const { app, db } = testApp({ mailAddress: 'flow@example.org', mailer: async (m) => { outbox.push(m); }, ...options });
  return { app, db, outbox };
}

/** The last mail to an address, or throws. */
export function lastMail(outbox, to) {
  const mail = outbox.findLast((m) => m.to === to);
  if (!mail) throw new Error(`no mail to ${to}`);
  return mail;
}

/** The super admin invites an address; returns the token from the emailed link. */
export async function invite(admin, outbox, email) {
  const res = await admin.post('/api/v1/invites', { email });
  if (res.statusCode !== 201) throw new Error(`invite: ${res.statusCode} ${res.body}`);
  return lastMail(outbox, email).text.match(/#\/invite\/([\w-]+)/)[1];
}

/** The invited device asks for a code and returns it, read from the inbox. */
export async function inviteCode(guest, outbox, token, email) {
  const res = await guest.post(`/api/v1/invites/${token}/code`);
  if (res.statusCode !== 202) throw new Error(`code: ${res.statusCode} ${res.body}`);
  return lastMail(outbox, email).text.match(/\b\d{6}\b/)[0];
}
