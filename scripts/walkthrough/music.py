"""Writes a soft background loop as a WAV: warm chord pads under a slow plucked arpeggio.
Made here from sine waves, so the video carries no music anyone else owns. Usage: music.py <seconds> <out.wav>"""
import sys

import numpy as np
import soundfile as sf

SR = 44100
BPM = 84
BEAT = 60 / BPM
# I – vi – IV – V in C, as MIDI notes, one chord per bar of four beats.
CHORDS = [[48, 60, 64, 67, 71], [45, 57, 60, 64, 67], [41, 57, 60, 65, 69], [43, 55, 59, 62, 67]]


def hz(note):
    return 440.0 * 2 ** ((note - 69) / 12)


def pad(notes, seconds):
    t = np.arange(int(seconds * SR)) / SR
    out = np.zeros_like(t)
    for n in notes:
        for detune in (-0.12, 0.12):
            f = hz(n) * 2 ** (detune / 12)
            out += np.sin(2 * np.pi * f * t) + 0.25 * np.sin(4 * np.pi * f * t)
    fade = np.minimum(1, np.minimum(t / 0.6, (seconds - t) / 0.6))
    return out * fade / (len(notes) * 2)


def pluck(note, seconds):
    t = np.arange(int(seconds * SR)) / SR
    f = hz(note)
    tone = np.sin(2 * np.pi * f * t) + 0.4 * np.sin(4 * np.pi * f * t) + 0.15 * np.sin(6 * np.pi * f * t)
    return tone * np.exp(-t * 3.5) * np.minimum(1, t * 300)


def bar(chord):
    length = 4 * BEAT
    out = 0.55 * pad(chord, length)
    pattern = [chord[1], chord[2], chord[3], chord[4], chord[3] + 12, chord[4], chord[2], chord[3]]
    for i, n in enumerate(pattern):
        start = int(i * BEAT / 2 * SR)
        note = 0.22 * pluck(n + 12, min(1.6, length - i * BEAT / 2))
        out[start:start + len(note)] += note
    return out


def main(seconds, path):
    loop = np.concatenate([bar(c) for c in CHORDS])
    reps = int(np.ceil(seconds * SR / len(loop)))
    music = np.tile(loop, reps)[: int(seconds * SR)]
    t = np.arange(len(music)) / SR
    music *= np.minimum(1, np.minimum(t / 2, (seconds - t) / 3))
    music /= np.max(np.abs(music)) + 1e-9
    sf.write(path, (0.5 * music).astype(np.float32), SR)


if __name__ == "__main__":
    main(float(sys.argv[1]), sys.argv[2])
