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
    delete: (url) => call('DELETE', url),
  };
}

/** Runs setup and returns the signed-in admin's client and member id. */
export async function setUpFamily(app) {
  const admin = client(app);
  const res = await admin.post('/api/v1/setup', validSetup);
  return { admin, adminId: res.json().admin.id };
}
