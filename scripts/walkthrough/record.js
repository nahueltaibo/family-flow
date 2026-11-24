// Records the app walkthrough as one video: a throwaway server, a made-up family, one clip per step.
// Run with `npm run walkthrough`. Output goes to the temp dir, never the repo.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { STEPS } from './steps.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.WALKTHROUGH_PORT ?? 18075);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = path.join(tmpdir(), `ff-walkthrough-${PORT}`);
const OUT = path.resolve(process.env.WALKTHROUGH_OUT ?? path.join(tmpdir(), 'ff-walkthrough-video'));

rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
rmSync(OUT, { recursive: true, force: true });
mkdirSync(path.join(OUT, 'raw'), { recursive: true });

const server = spawn(process.execPath, ['src/server.js'], {
  cwd: ROOT,
  stdio: ['ignore', 'ignore', 'inherit'],
  env: {
    ...process.env, PORT: String(PORT), HOST: '127.0.0.1', FF_DATA_DIR: DATA,
    FF_DEV_MAIL: '1', FF_DEV_MAIL_FILE: path.join(DATA, 'mail.jsonl'), FF_RATE_LIMIT_FACTOR: '20',
  },
});

async function waitForServer() {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`the server never answered on ${BASE}`);
}

const browser = await chromium.launch({ slowMo: Number(process.env.WALKTHROUGH_SLOWMO ?? 120) });
const clips = [];
try {
  await waitForServer();
  const shared = { base: BASE, state: {} };
  for (const [i, step] of STEPS.entries()) {
    const n = String(i + 1).padStart(2, '0');
    console.log(`${n} ${step.title}`);
    const panes = await step.run({ browser, ...shared });
    const files = [];
    for (const [j, pane] of panes.entries()) {
      const file = path.join(OUT, 'raw', `${n}-${step.id}-${j}.webm`);
      await pane.page.video().saveAs(file);
      files.push({ file, ...pane.size });
    }
    clips.push({ n, id: step.id, files });
  }
} finally {
  await browser.close();
  server.kill();
}

join(clips);
rmSync(DATA, { recursive: true, force: true });

/** Puts each step's panes side by side on a 1920×1080 canvas, then joins the steps into walkthrough.mp4. */
function join(steps) {
  if (spawnSync('ffmpeg', ['-version']).status !== 0) {
    console.log(`ffmpeg isn't installed. The clips are in ${path.join(OUT, 'raw')}, in step order.`);
    return;
  }
  const H = 1000;
  const parts = [];
  for (const step of steps) {
    const out = path.join(OUT, `${step.n}-${step.id}.mp4`);
    const inputs = step.files.flatMap((f) => ['-i', f.file]);
    const scaled = step.files.map((_, k) => `[${k}:v]scale=-2:${H},setsar=1,fps=30[p${k}]`);
    const stack = step.files.length > 1
      ? `${step.files.map((_, k) => `[p${k}]`).join('')}hstack=inputs=${step.files.length}:shortest=1[s]`
      : '[p0]copy[s]';
    const fit = '[s]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=0xeef0f3,setsar=1[v]';
    run(['-y', ...inputs, '-filter_complex', [...scaled, stack, fit].join(';'), '-map', '[v]', '-an',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '23', '-pix_fmt', 'yuv420p', out]);
    parts.push(out);
  }
  const list = path.join(OUT, 'parts.txt');
  writeFileSync(list, parts.map((p) => `file '${p.replaceAll('\\', '/')}'`).join('\n'));
  const final = path.join(OUT, 'walkthrough.mp4');
  run(['-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', final]);
  console.log(`Video: ${final}`);
}

function run(args) {
  const res = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], { stdio: 'inherit' });
  if (res.status !== 0) throw new Error(`ffmpeg failed: ${args.join(' ')}`);
}
