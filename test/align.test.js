/**
 * Does the follower actually follow?
 *
 * Reproduces the Python spike that settled the OMR question, but through the
 * code that will ship, and with an ONLINE tracker rather than offline DTW — so
 * these numbers should be somewhat worse than the spike's, and that is expected.
 * Offline DTW can see the future; a page turner cannot.
 *
 *   performance = ground-truth notes, played with rubato
 *   reference   = OMR-read notes at steady tempo, durations as OMR misread them
 *
 * Run: node test/align.test.js
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractAll } from '../src/audio/features.js';
import { Tracker } from '../src/audio/tracker.js';
import { SAMPLE_RATE, rubatoTimes, steadyTimes, synthesize } from './synth.js';

const HOP = 480;
const here = dirname(fileURLToPath(import.meta.url));
const notes = JSON.parse(readFileSync(join(here, 'fixtures', 'notes.json'), 'utf8'));

const truth = notes.truth;
const omr = notes.omr;
console.log(`performance events: ${truth.length}   reference events: ${omr.length}`);

const performanceTimes = rubatoTimes(truth.map((e) => e.beat));
const referenceTimes = steadyTimes(omr.map((e) => e.beat));

const performanceAudio = synthesize(performanceTimes, truth.map((e) => e.pitches));
const referenceAudio = synthesize(referenceTimes, omr.map((e) => e.pitches));
console.log(
  `performance: ${(performanceAudio.length / SAMPLE_RATE).toFixed(1)}s (rubato)   ` +
  `reference: ${(referenceAudio.length / SAMPLE_RATE).toFixed(1)}s (steady)`,
);

const performanceFrames = extractAll(performanceAudio);
const referenceFrames = extractAll(referenceAudio);
console.log(`frames: ${performanceFrames.length} live vs ${referenceFrames.length} reference`);

const started = performance.now();
const tracker = new Tracker(referenceFrames);
const positions = new Int32Array(performanceFrames.length);
const confidences = new Float32Array(performanceFrames.length);
for (let i = 0; i < performanceFrames.length; i++) {
  const { position, confidence } = tracker.step(performanceFrames[i]);
  positions[i] = position;
  confidences[i] = confidence;
}
const elapsed = performance.now() - started;
console.log(
  `tracked ${performanceFrames.length} frames in ${elapsed.toFixed(0)}ms ` +
  `(${((elapsed / performanceFrames.length) * 1000).toFixed(0)}µs/frame, ` +
  `${(performanceFrames.length * 0.02 * 1000 / elapsed).toFixed(0)}x realtime)`,
);

// Note k of the performance IS note k of the reference — sequence accuracy was
// measured at 100%, so index correspondence is meaningful.
const errors = [];
for (let k = 0; k < Math.min(truth.length, omr.length); k++) {
  const frame = Math.round((performanceTimes[k] * SAMPLE_RATE) / HOP);
  if (frame < 0 || frame >= positions.length) continue;
  const predicted = (positions[frame] * HOP) / SAMPLE_RATE;
  errors.push(Math.abs(predicted - referenceTimes[k]));
}
errors.sort((a, b) => a - b);

const at = (q) => errors[Math.min(errors.length - 1, Math.floor(errors.length * q))];
const within = (t) => (100 * errors.filter((e) => e <= t).length) / errors.length;
const mean = errors.reduce((a, b) => a + b, 0) / errors.length;

console.log(`\n=== ALIGNMENT ERROR over ${errors.length} note onsets ===`);
console.log(`  median: ${(at(0.5) * 1000).toFixed(1)} ms`);
console.log(`  mean:   ${(mean * 1000).toFixed(1)} ms`);
console.log(`  p90:    ${(at(0.9) * 1000).toFixed(1)} ms`);
console.log(`  max:    ${(errors[errors.length - 1] * 1000).toFixed(1)} ms`);
for (const tol of [0.05, 0.1, 0.25, 0.5, 1.0, 2.0]) {
  console.log(`  within ${(tol * 1000).toString().padStart(4)} ms: ${within(tol).toFixed(1)}%`);
}

const voiced = [...confidences].filter((c) => c > 0);
const meanConfidence = voiced.reduce((a, b) => a + b, 0) / Math.max(1, voiced.length);
console.log(`\nmean confidence on voiced frames: ${meanConfidence.toFixed(3)}`);

// Thresholds are deliberately loose. A page turner fires a bar or two early, so
// what matters is staying locked on, not millisecond precision.
let failed = false;
function check(label, actual, limit, compare) {
  const ok = compare(actual, limit);
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${label}`);
  if (!ok) failed = true;
}
console.log('\n=== CHECKS ===');
check(`median error under 250ms (got ${(at(0.5) * 1000).toFixed(0)}ms)`,
  at(0.5), 0.25, (a, b) => a < b);
check(`90% of onsets within 500ms (got ${within(0.5).toFixed(1)}%)`,
  within(0.5), 90, (a, b) => a >= b);
check(`never more than 2s adrift (got ${(errors[errors.length - 1] * 1000).toFixed(0)}ms)`,
  errors[errors.length - 1], 2.0, (a, b) => a < b);
check(`runs faster than realtime (${(performanceFrames.length * 0.02 * 1000 / elapsed).toFixed(0)}x)`,
  (performanceFrames.length * 0.02 * 1000) / elapsed, 1, (a, b) => a > b);

process.exit(failed ? 1 : 0);
