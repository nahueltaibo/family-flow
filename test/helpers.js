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

/** A browser stand-in: keeps cookies between calls to one app. */
export function client(app) {
  const jar = {};
  const call = async (method, url, payload) => {
    const res = await app.inject({ method, url, payload, cookies: jar });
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

/** Adds a member, approves a fresh device for them, and returns that device's signed-in client. */
export async function addMemberWithDevice(app, admin, member) {
  const { member: created } = (await admin.post('/api/v1/members', member)).json();
  const device = client(app);
  await device.post('/api/v1/devices/request', { memberId: created.id, deviceName: `${member.name} device` });
  const { devices } = (await admin.get('/api/v1/devices')).json();
  const id = devices.find((d) => d.name === `${member.name} device`).id;
  await admin.post(`/api/v1/devices/${id}/members/${created.id}`, { decision: 'approve' });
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
