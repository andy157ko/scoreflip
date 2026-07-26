/**
 * Is it actually following, or just replaying the timing it was taught?
 *
 * This is the question that matters, and it has a clean experimental answer.
 * A follower that ignores the audio and advances on a clock will report the
 * same position rate no matter how fast you play. A follower that is genuinely
 * listening will advance in proportion to your tempo.
 *
 * So: teach once at 100bpm, then play the same music at 70, 85, 100 and 130,
 * and measure how fast the reported position moves. If the slope tracks the
 * tempo ratio, it is following. If it sits near 1.0 regardless, it is a clock.
 *
 * Run: node test/tracking.test.js
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractAll } from '../src/audio/features.js';
import { ReferenceRecorder } from '../src/audio/reference.js';
import { Follower } from '../src/audio/follower.js';
import { rubatoTimes, steadyTimes, synthesize } from './synth.js';

const here = dirname(fileURLToPath(import.meta.url));
const notes = JSON.parse(readFileSync(join(here, 'fixtures', 'notes.json'), 'utf8')).truth;
const beats = notes.map((e) => e.beat);
const pitches = notes.map((e) => e.pitches);

// ---------------------------------------------------------------- teach once

const TAUGHT_BPM = 100;
const recorder = new ReferenceRecorder(0);
for (const frame of extractAll(synthesize(steadyTimes(beats, { bpm: TAUGHT_BPM }), pitches))) {
  recorder.addFrame(frame);
}
const reference = recorder.finish();
console.log(`taught at ${TAUGHT_BPM}bpm: ${reference.frameCount} frames\n`);

/** Least-squares slope of position against live frame index. */
function positionSlope(liveFrames) {
  const follower = new Follower(reference);
  const xs = [];
  const ys = [];
  liveFrames.forEach((frame, i) => {
    const { position, confidence } = follower.step(frame);
    // Ignore the lead-in while the tracker is still finding its feet.
    if (i > 100) { xs.push(i); ys.push(position); }
  });
  const n = xs.length;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - meanX) * (ys[i] - meanY);
    den += (xs[i] - meanX) ** 2;
  }
  return num / den;
}

// ------------------------------------------------------- does tempo register?

console.log('=== TEMPO RESPONSE ===');
console.log('A clock would report ~1.00 everywhere. A follower tracks the ratio.');
console.log('played    expected slope    measured    error');

const results = [];
for (const bpm of [70, 85, 100, 130]) {
  const audio = synthesize(rubatoTimes(beats, { bpm, seed: 11, depth: 0.15 }), pitches);
  const slope = positionSlope(extractAll(audio));
  const expected = bpm / TAUGHT_BPM;
  const error = Math.abs(slope - expected) / expected;
  results.push({ bpm, expected, slope, error });
  console.log(
    `${String(bpm).padStart(4)}bpm` +
    `${expected.toFixed(2).padStart(17)}` +
    `${slope.toFixed(3).padStart(12)}` +
    `${(error * 100).toFixed(1).padStart(9)}%`,
  );
}

// ------------------------------------------------ does the wrong music register?

// Same rhythm, unrelated pitches. If confidence stays high on this, the tracker
// is not really matching anything.
const rng = (() => { let s = 99; return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648; })();
const nonsense = pitches.map(() => [40 + Math.floor(rng() * 40)]);
const nonsenseAudio = synthesize(steadyTimes(beats, { bpm: 100 }), nonsense);

function meanConfidence(frames) {
  const follower = new Follower(reference);
  let total = 0;
  let count = 0;
  frames.forEach((frame, i) => {
    follower.step(frame);
    if (i > 100) { total += follower.smoothed; count++; }
  });
  return total / count;
}

const rightConfidence = meanConfidence(extractAll(synthesize(steadyTimes(beats, { bpm: 100 }), pitches)));
const wrongConfidence = meanConfidence(extractAll(nonsenseAudio));

console.log('\n=== DOES IT NOTICE THE WRONG NOTES? ===');
console.log(`  confidence on the taught music: ${rightConfidence.toFixed(3)}`);
console.log(`  confidence on unrelated pitches: ${wrongConfidence.toFixed(3)}`);

// ------------------------------------------------------------------- verdict

let failed = false;
const check = (label, ok) => {
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${label}`);
  if (!ok) failed = true;
};

console.log('\n=== CHECKS ===');
for (const r of results) {
  check(`${r.bpm}bpm tracked within 15% of expected rate (off by ${(r.error * 100).toFixed(1)}%)`,
    r.error < 0.15);
}
const slow = results.find((r) => r.bpm === 70).slope;
const fast = results.find((r) => r.bpm === 130).slope;
check(`slow and fast are clearly distinguished (${slow.toFixed(2)} vs ${fast.toFixed(2)})`,
  fast > slow * 1.5);
check(`confidence is lower on unrelated music (${wrongConfidence.toFixed(2)} < ${rightConfidence.toFixed(2)})`,
  wrongConfidence < rightConfidence * 0.8);

process.exit(failed ? 1 : 0);
