/**
 * Is a reference actually localisable?
 *
 * A reference is only useful if a moment in it looks like itself and unlike
 * everywhere else. Measured as: distance between frames minutes apart, minus
 * distance between neighbouring frames. High contrast means the tracker can
 * tell where it is; near-zero means every moment looks like every other and the
 * tracker is guessing however confident it claims to be.
 *
 * This test exists because a real piano recording scored 0.043 here while every
 * synthetic test passed comfortably. Clean synthesized attacks line up frame to
 * frame; real playing does not. So this runs on deliberately degraded audio —
 * room noise and a reverb tail — which is what the microphone actually hears.
 *
 * Run: node test/contrast.test.js
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractAll } from '../src/audio/features.js';
import { makeRandom, rubatoTimes, synthesize, SAMPLE_RATE } from './synth.js';

const here = dirname(fileURLToPath(import.meta.url));
const notes = JSON.parse(readFileSync(join(here, 'fixtures', 'notes.json'), 'utf8')).truth;

/** Room tone and a reverb tail — roughly what a phone on a piano hears. */
function roomify(audio, { noise = 0.004, decay = 0.35, seed = 17 } = {}) {
  const random = makeRandom(seed);
  const out = Float32Array.from(audio);

  // Simple exponential reverb tail.
  const tail = Math.floor(0.18 * SAMPLE_RATE);
  const wet = new Float32Array(out.length);
  for (let d = 1; d < tail; d += 137) {
    const gain = decay * Math.exp(-3 * (d / tail));
    for (let i = d; i < out.length; i++) wet[i] += out[i - d] * gain;
  }
  for (let i = 0; i < out.length; i++) {
    // Low-frequency rumble plus broadband hiss.
    const rumble = Math.sin((i / SAMPLE_RATE) * 2 * Math.PI * 52) * noise * 2;
    out[i] += wet[i] + rumble + (random() - 0.5) * noise;
  }
  return out;
}

function contrast(frames) {
  const distance = (a, b) => {
    let dot = 0;
    for (let k = 0; k < a.length; k++) dot += a[k] * b[k];
    return 1 - dot;
  };
  const random = makeRandom(3);
  let far = 0;
  let near = 0;
  let n = 0;
  for (let t = 0; t < 3000; t++) {
    const i = Math.floor(random() * (frames.length - 60));
    const j = Math.floor(random() * (frames.length - 60));
    if (Math.abs(i - j) < 150) continue;
    far += distance(frames[i], frames[j]);
    near += distance(frames[i], frames[i + 2]);
    n++;
  }
  return { far: far / n, near: near / n, contrast: far / n - near / n };
}

const times = rubatoTimes(notes.map((e) => e.beat), { bpm: 96, seed: 23, depth: 0.2 });
const clean = synthesize(times, notes.map((e) => e.pitches));
const dirty = roomify(clean);

console.log('=== REFERENCE CONTRAST ===');
console.log('Higher is better. A real piano recording measured 0.043 with no context.\n');
console.log('audio      context   distant   neighbour   contrast');

const results = [];
for (const [label, audio] of [['clean', clean], ['roomy', dirty]]) {
  for (const contextFrames of [1, 3, 5, 9]) {
    const frames = extractAll(audio, { contextFrames });
    const m = contrast(frames);
    results.push({ label, contextFrames, ...m });
    console.log(
      label.padEnd(11) +
      String(contextFrames).padStart(4) +
      m.far.toFixed(3).padStart(11) +
      m.near.toFixed(3).padStart(12) +
      m.contrast.toFixed(3).padStart(11),
    );
  }
}

const roomyNone = results.find((r) => r.label === 'roomy' && r.contextFrames === 1);
const roomyFive = results.find((r) => r.label === 'roomy' && r.contextFrames === 5);

let failed = false;
const check = (label, ok) => {
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${label}`);
  if (!ok) failed = true;
};

console.log('\n=== CHECKS ===');
check(`context raises contrast on roomy audio ` +
  `(${roomyNone.contrast.toFixed(3)} -> ${roomyFive.contrast.toFixed(3)})`,
  roomyFive.contrast > roomyNone.contrast * 1.5);
check(`roomy contrast clears the 0.043 seen on the real recording ` +
  `(${roomyFive.contrast.toFixed(3)})`,
  roomyFive.contrast > 0.15);
check(`neighbouring frames actually resemble each other ` +
  `(${roomyFive.near.toFixed(3)} < 0.6)`,
  roomyFive.near < 0.6);

process.exit(failed ? 1 : 0);
