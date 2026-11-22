import { buildApp } from '../src/app.js';
import { openDatabase } from '../src/db/index.js';

export function testApp() {
  const db = openDatabase(':memory:');
  const app = buildApp({ db });
  return { app, db };
}

export const validSetup = {
  household: { name: 'The Taibos', timezone: 'America/Toronto' },
  admin: { name: 'Nahuel', pin: '1234' },
};
