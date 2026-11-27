// Starts Family Flow on an empty data folder in the temp dir. Never point this at real data.
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = path.join(tmpdir(), `ff-e2e-${process.env.PORT ?? 18090}`);
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
process.env.FF_DATA_DIR = dir;
// Mail isn't sent: it goes to a file the specs read for invite links and codes (see fixtures.js).
process.env.FF_DEV_MAIL = '1';
process.env.FF_DEV_MAIL_FILE = path.join(dir, 'mail.jsonl');
process.env.FF_MAIL_ADDRESS = 'family@taibo.ca';
// App push is on, so the app's settings show; the key is fake, so nothing reaches Google.
process.env.FF_FCM_SERVICE_ACCOUNT = JSON.stringify({ project_id: 'e2e', client_email: 'e2e@example.com', private_key: 'not a key' });
// Every spec's devices come from 127.0.0.1, so the per-address limits are raised, not off.
process.env.FF_RATE_LIMIT_FACTOR ??= '20';
await import('../src/server.js');
