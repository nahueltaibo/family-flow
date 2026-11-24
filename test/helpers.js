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
    delete: (url) => call('DELETE', url),
  };
}

/** Runs setup and returns the signed-in admin's client and member id. */
export async function setUpFamily(app) {
  const admin = client(app);
  const res = await admin.post('/api/v1/setup', validSetup);
  return { admin, adminId: res.json().admin.id };
}

/** A fresh device asks to join, and the admin types its code in for these people, as the family screen or as a wall display. */
export async function joinDevice(app, admin, name, { memberIds, shared, display } = {}) {
  const device = client(app);
  const { join } = (await device.post('/api/v1/devices/join', { deviceName: name })).json();
  const res = await admin.post('/api/v1/devices/pair', { code: join.code, ...(shared ? { shared } : display ? { display } : { memberIds }) });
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
