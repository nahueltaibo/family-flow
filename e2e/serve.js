// Starts Family Flow on an empty data folder in the temp dir. Never point this at real data.
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = path.join(tmpdir(), `ff-e2e-${process.env.PORT ?? 18090}`);
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
process.env.FF_DATA_DIR = dir;
await import('../src/server.js');
