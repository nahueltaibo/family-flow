// Writes a bright chiptune loop as a WAV: square-wave lead and arpeggio, triangle bass, noise drums.
// The tune is written here note by note, so the video carries no music anyone else owns.
// Usage: node music.js <seconds> <out.wav>
import { writeFileSync } from 'node:fs';

const SR = 44100;
const BPM = 150;
const EIGHTH = 60 / BPM / 2;
const BAR = 8 * EIGHTH;

const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const midi = (name) => 12 * (Number(name.at(-1)) + 1) + NOTE[name[0]] + (name[1] === '#' ? 1 : 0);
const hz = (n) => 440 * 2 ** ((n - 69) / 12);

// Each bar: a chord, and the lead in eighths. "-" holds the note before, "." rests.
const A = [
  ['C', 'G5 G5 E5 C5 D5 E5 G5 -'],
  ['Am', 'A5 G5 E5 - C5 D5 E5 -'],
  ['F', 'F5 F5 A5 F5 E5 F5 G5 -'],
  ['G', 'D5 - B4 D5 G5 - . .'],
  ['C', 'G5 G5 E5 C5 D5 E5 G5 C6'],
  ['Am', 'A5 G5 E5 C5 E5 - D5 C5'],
  ['F', 'F5 A5 C6 A5 G5 E5 D5 B4'],
  ['C', 'C5 E5 G5 C6 - . . .'],
];
const B = [
  ['F', 'A5 . A5 C6 A5 G5 F5 -'],
  ['G', 'G5 . G5 B5 G5 F5 D5 -'],
  ['Em', 'E5 G5 B5 G5 E5 - G5 -'],
  ['Am', 'A5 - C6 - B5 A5 G5 -'],
  ['F', 'F5 A5 C6 - A5 C6 F5 -'],
  ['G', 'G5 B5 D6 - B5 G5 D5 -'],
  ['Dm', 'A5 G5 F5 E5 D5 E5 F5 G5'],
  ['C', 'C6 - G5 E5 C5 . . .'],
];
const CHORDS = { C: [48, 52, 55], Am: [45, 48, 52], F: [41, 45, 48], G: [43, 47, 50], Em: [40, 43, 47], Dm: [38, 41, 45] };

const square = (phase, duty) => (phase % 1 < duty ? 1 : -1);
const triangle = (phase) => 4 * Math.abs((phase % 1) - 0.5) - 1;

/** Adds one note to `out`: a voice at `freq` from `start` for `length` seconds, with a short pluck envelope. */
function note(out, start, length, freq, gain, wave) {
  const from = Math.round(start * SR);
  const count = Math.round(length * SR);
  for (let i = 0; i < count && from + i < out.length; i++) {
    const t = i / SR;
    const env = Math.min(1, t / 0.004) * (0.65 + 0.35 * Math.exp(-t * 12)) * Math.min(1, (length - t) / 0.012);
    out[from + i] += gain * env * wave(freq * t);
  }
}

let seed = 7;
const noise = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x3fffffff - 1;
};

function drum(out, start, kind) {
  const from = Math.round(start * SR);
  const length = { kick: 0.12, snare: 0.1, hat: 0.03 }[kind];
  let phase = 0;
  for (let i = 0; i < length * SR && from + i < out.length; i++) {
    const t = i / SR;
    if (kind === 'kick') {
      phase += (150 * Math.exp(-t * 30) + 45) / SR;
      out[from + i] += 0.5 * triangle(phase) * Math.exp(-t * 22);
    } else {
      out[from + i] += (kind === 'snare' ? 0.22 : 0.07) * noise() * Math.exp(-t * (kind === 'snare' ? 30 : 120));
    }
  }
}

/** Renders the bars from `at` seconds. `lift` puts the lead an octave up on the repeat. */
function render(out, bars, at, lift = 0) {
  for (const [b, [chord, line]] of bars.entries()) {
    const bar = at + b * BAR;
    const steps = line.split(' ');
    for (let s = 0; s < 8; s++) {
      if (steps[s] === '-' || steps[s] === '.') continue;
      let held = 1;
      while (steps[s + held] === '-') held++;
      note(out, bar + s * EIGHTH, held * EIGHTH * 0.88, hz(midi(steps[s]) + lift), 0.2, (p) => square(p, 0.25));
    }
    const [root, ...rest] = CHORDS[chord];
    for (let s = 0; s < 8; s++) {
      note(out, bar + s * EIGHTH, EIGHTH * 0.7, hz(root - 12 + (s % 2 ? 12 : 0)), 0.32, triangle);
      drum(out, bar + s * EIGHTH + EIGHTH / 2, 'hat');
    }
    const arp = [root + 12, rest[0] + 12, rest[1] + 12, root + 24];
    for (let s = 0; s < 16; s++) note(out, bar + s * EIGHTH / 2, EIGHTH / 2 * 0.8, hz(arp[s % 4]), 0.06, (p) => square(p, 0.125));
    for (const beat of [0, 2]) drum(out, bar + beat * 2 * EIGHTH, 'kick');
    for (const beat of [1, 3]) drum(out, bar + beat * 2 * EIGHTH, 'snare');
  }
}

function main(seconds, file) {
  // A A' B A: the second A lifts the lead an octave so the loop doesn't drone.
  const song = [[A, 0], [A, 12], [B, 0], [A, 0]];
  const loopLength = song.length * 8 * BAR;
  const loop = new Float32Array(Math.ceil(loopLength * SR));
  song.forEach(([bars, lift], i) => render(loop, bars, i * 8 * BAR, lift));

  const total = Math.round(seconds * SR);
  const pcm = Buffer.alloc(44 + total * 2);
  let smooth = 0;
  let peak = 1e-9;
  for (let i = 0; i < loop.length; i++) peak = Math.max(peak, Math.abs(loop[i]));
  for (let i = 0; i < total; i++) {
    // A gentle low-pass takes the fizz off the square waves.
    smooth += 0.45 * (loop[i % loop.length] / peak - smooth);
    const t = i / SR;
    const fade = Math.min(1, t / 1, (seconds - t) / 3);
    pcm.writeInt16LE(Math.round(0.7 * smooth * fade * 32767), 44 + i * 2);
  }
  pcm.write('RIFF', 0);
  pcm.writeUInt32LE(36 + total * 2, 4);
  pcm.write('WAVEfmt ', 8);
  pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20);
  pcm.writeUInt16LE(1, 22);
  pcm.writeUInt32LE(SR, 24);
  pcm.writeUInt32LE(SR * 2, 28);
  pcm.writeUInt16LE(2, 32);
  pcm.writeUInt16LE(16, 34);
  pcm.write('data', 36);
  pcm.writeUInt32LE(total * 2, 40);
  writeFileSync(file, pcm);
}

main(Number(process.argv[2]), process.argv[3]);
