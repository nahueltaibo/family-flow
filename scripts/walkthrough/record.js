// Records the app walkthrough as one video: a throwaway server, a made-up family, one clip per step.
// Captions are spoken by Kokoro when WALKTHROUGH_PYTHON has it, over the instrumental in media/, or a chiptune loop made by music.js.
// Run with `npm run walkthrough`. Output goes to the temp dir, never the repo.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { narrator } from './stage.js';
import { STEPS } from './steps.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const PORT = Number(process.env.WALKTHROUGH_PORT ?? 18095);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = path.join(tmpdir(), `ff-walkthrough-${PORT}`);
const OUT = path.resolve(process.env.WALKTHROUGH_OUT ?? path.join(tmpdir(), 'ff-walkthrough-video'));
// Pagecast's venv, beside the main checkout even from a worktree, has Kokoro. WALKTHROUGH_PYTHON=none is silent.
const CHECKOUT = path.resolve(ROOT, spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: ROOT }).stdout.toString().trim(), '..');
const PYTHON = process.env.WALKTHROUGH_PYTHON
  ?? ['Scripts/python.exe', 'bin/python'].map((p) => path.resolve(CHECKOUT, '../pagecast/.venv', p)).find(existsSync) ?? 'none';
const VOICE = process.env.WALKTHROUGH_VOICE ?? 'af_heart';
// The song lives untracked in the main checkout's media/, since audio stays out of the repo.
const MUSIC_FILE = process.env.WALKTHROUGH_MUSIC_FILE
  ?? [path.join(CHECKOUT, 'media', 'Family Flow (Instrumental Take).mp3')].find(existsSync);
const MUSIC_VOLUME = Number(process.env.WALKTHROUGH_MUSIC ?? (MUSIC_FILE ? 0.3 : 0.2));

// Another server on the port would get recorded instead of this one's empty family.
await new Promise((resolve, reject) => {
  const probe = createServer().once('error', () => reject(new Error(`Port ${PORT} is busy. Set WALKTHROUGH_PORT to a free one.`)));
  probe.listen(PORT, '127.0.0.1', () => probe.close(resolve));
});

rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
rmSync(OUT, { recursive: true, force: true });
mkdirSync(path.join(OUT, 'raw'), { recursive: true });
mkdirSync(path.join(OUT, 'voice'), { recursive: true });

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

/** Starts voice.py and resolves to its `speak`, or to null when there's no Python with Kokoro. */
async function startVoice() {
  if (!existsSync(PYTHON)) {
    console.log('No voice: set WALKTHROUGH_PYTHON to a Python with kokoro.');
    return null;
  }
  const log = path.join(OUT, 'voice.log');
  const tts = spawn(PYTHON, [path.join(HERE, 'voice.py'), VOICE], { stdio: ['pipe', 'pipe', openSync(log, 'w')] });
  const lines = createInterface({ input: tts.stdout })[Symbol.asyncIterator]();
  const next = async () => {
    const { value, done } = await lines.next();
    if (done) throw new Error(`voice.py stopped. See ${log}.`);
    return JSON.parse(value);
  };
  console.log('Loading the voice…');
  await next();
  let count = 0;
  const speak = async (caption) => {
    // Step numbers are for the eye; "›" reads as a pause.
    const text = caption.replace(/^\d+ · /, '').replaceAll(' › ', ', ');
    const file = path.join(OUT, 'voice', `${String(++count).padStart(3, '0')}.wav`);
    tts.stdin.write(`${JSON.stringify({ text, out: file })}\n`);
    return { file, seconds: (await next()).seconds };
  };
  return { speak, stop: () => tts.kill() };
}

const voice = await startVoice();
narrator.speak = voice?.speak ?? null;
const browser = await chromium.launch({ slowMo: Number(process.env.WALKTHROUGH_SLOWMO ?? 80) });
const clips = [];
try {
  await waitForServer();
  const shared = { base: BASE, state: {} };
  for (const [i, step] of STEPS.entries()) {
    const n = String(i + 1).padStart(2, '0');
    console.log(`${n} ${step.title}`);
    narrator.cues = [];
    const panes = await step.run({ browser, ...shared });
    const files = [];
    for (const [j, pane] of panes.entries()) {
      const file = path.join(OUT, 'raw', `${n}-${step.id}-${j}.webm`);
      await pane.page.video().saveAs(file);
      files.push({ file, ...pane.size });
    }
    const origin = Math.min(...panes.map((p) => p.page.bornAt));
    clips.push({ n, id: step.id, files, cues: narrator.cues.map((c) => ({ file: c.file, ms: Math.max(0, c.at - origin) })) });
  }
} finally {
  await browser.close();
  server.kill();
  voice?.stop();
}

join(clips);
rmSync(DATA, { recursive: true, force: true });

/** Puts each step's panes side by side on a 1920×1080 canvas with its voice, then joins the steps and adds music. */
function join(steps) {
  if (spawnSync('ffmpeg', ['-version']).status !== 0) {
    console.log(`ffmpeg isn't installed. The clips are in ${path.join(OUT, 'raw')}, in step order.`);
    return;
  }
  const H = 1000;
  const AUDIO = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';
  const parts = [];
  for (const step of steps) {
    const out = path.join(OUT, `${step.n}-${step.id}.mp4`);
    const videos = step.files.length;
    const inputs = [...step.files.flatMap((f) => ['-i', f.file]), ...step.cues.flatMap((c) => ['-i', c.file])];
    const scaled = step.files.map((_, k) => `[${k}:v]scale=-2:${H},setsar=1,fps=30[p${k}]`);
    const stack = videos > 1 ? `${step.files.map((_, k) => `[p${k}]`).join('')}hstack=inputs=${videos}:shortest=1[s]` : '[p0]copy[s]';
    const fit = '[s]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=0xeef0f3,setsar=1[v]';
    const delayed = step.cues.map((c, k) => `[${videos + k}:a]adelay=${c.ms}:all=1,${AUDIO}[c${k}]`);
    const voiceMix = step.cues.length
      ? `${step.cues.map((_, k) => `[c${k}]`).join('')}amix=inputs=${step.cues.length}:normalize=0,apad[a]`
      : `anullsrc=r=48000:cl=stereo,${AUDIO}[a]`;
    run(['-y', ...inputs, '-filter_complex', [...scaled, stack, fit, ...delayed, voiceMix].join(';'),
      '-map', '[v]', '-map', '[a]', '-shortest',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', out]);
    parts.push(out);
  }
  const list = path.join(OUT, 'parts.txt');
  writeFileSync(list, parts.map((p) => `file '${p.replaceAll('\\', '/')}'`).join('\n'));
  const joined = path.join(OUT, 'joined.mp4');
  run(['-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', joined]);
  const final = path.join(OUT, 'walkthrough.mp4');
  const music = addMusic(joined, final);
  console.log(`Video${music ? ' with music' : ''}: ${final}`);
}

/** Mixes the music under the voice, ducking it hard while someone speaks. A music file loops to fill the video. */
function addMusic(joined, final) {
  const seconds = Number(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', joined]).stdout.toString());
  let input;
  if (MUSIC_FILE) {
    input = ['-stream_loop', '-1', '-i', path.resolve(MUSIC_FILE)];
  } else {
    const track = path.join(OUT, 'music.wav');
    if (spawnSync(process.execPath, [path.join(HERE, 'music.js'), String(seconds), track], { stdio: 'inherit' }).status !== 0) {
      run(['-y', '-i', joined, '-c', 'copy', '-movflags', '+faststart', final]);
      return false;
    }
    input = ['-i', track];
  }
  const fade = Math.max(0, seconds - 3).toFixed(2);
  const mix = [
    `[1:a]atrim=0:${seconds},afade=t=out:st=${fade}:d=3,volume=${MUSIC_VOLUME},aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[m]`,
    '[0:a]asplit[v1][v2]',
    '[m][v1]sidechaincompress=threshold=0.01:ratio=14:attack=20:release=450[md]',
    '[v2][md]amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.95[a]',
  ].join(';');
  run(['-y', '-i', joined, ...input, '-filter_complex', mix, '-map', '0:v', '-map', '[a]',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', final]);
  return true;
}

function run(args) {
  const res = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], { stdio: 'inherit' });
  if (res.status !== 0) throw new Error(`ffmpeg failed: ${args.join(' ')}`);
}
