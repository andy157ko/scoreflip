/**
 * Teach once, then follow a different performance of the same piece.
 *
 * The reference is recorded from one rendition; the follower then hears a
 * *different* one — slower, with different rubato — which is the actual use
 * case. Nobody plays a piece the same way twice, and a follower that only works
 * against the take it learned from is worthless.
 *
 * What is measured is the thing a musician cares about: how long before they
 * arrive at the new page does it turn? Early is the point. Late is a failure.
 * Wrong is a disaster.
 *
 * Run: node test/follow.test.js
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractAll } from '../src/audio/features.js';
import { ReferenceRecorder } from '../src/audio/reference.js';
import { Follower } from '../src/audio/follower.js';
import { SAMPLE_RATE, rubatoTimes, steadyTimes, synthesize } from './synth.js';

const HOP = 480;
const PAGES = 5;
const here = dirname(fileURLToPath(import.meta.url));
const notes = JSON.parse(readFileSync(join(here, 'fixtures', 'notes.json'), 'utf8')).truth;

// Pretend the piece is laid out over five pages.
const pageStartNote = Array.from({ length: PAGES }, (_, p) =>
  Math.floor((p * notes.length) / PAGES));

// ---------------------------------------------------------------- teach pass

const referenceTimes = steadyTimes(notes.map((e) => e.beat), { bpm: 100 });
const referenceAudio = synthesize(referenceTimes, notes.map((e) => e.pitches));
const referenceFrames = extractAll(referenceAudio);

const recorder = new ReferenceRecorder(0);
let nextPage = 1;
referenceFrames.forEach((frame, index) => {
  recorder.addFrame(frame);
  // The performer turns as they reach the top of each new page.
  if (nextPage < PAGES && index * HOP / SAMPLE_RATE >= referenceTimes[pageStartNote[nextPage]]) {
    recorder.markTurn(nextPage);
    nextPage++;
  }
});
const reference = recorder.finish();
console.log(`taught: ${reference.frameCount} frames, ` +
  `${reference.turnPoints.length} page marks (${(recorder.seconds).toFixed(1)}s)`);

// -------------------------------------------------------------- follow pass

// A different performance: slower, different rubato, different noise.
const liveTimes = rubatoTimes(notes.map((e) => e.beat), { bpm: 88, seed: 41, depth: 0.34 });
const liveAudio = synthesize(liveTimes, notes.map((e) => e.pitches));
const liveFrames = extractAll(liveAudio);
console.log(`following a different rendition: ${(liveAudio.length / SAMPLE_RATE).toFixed(1)}s ` +
  `at 88bpm vs the taught 100bpm`);

const follower = new Follower(reference);
const turns = [];
follower.addEventListener('turn', (event) => {
  turns.push({ ...event.detail, frame: liveIndex });
});

let liveIndex = 0;
const started = performance.now();
for (; liveIndex < liveFrames.length; liveIndex++) {
  follower.step(liveFrames[liveIndex]);
}
const elapsed = performance.now() - started;

console.log(`tracked ${liveFrames.length} frames in ${elapsed.toFixed(0)}ms ` +
  `(${((liveFrames.length * 0.02 * 1000) / elapsed).toFixed(0)}x realtime)\n`);

// ------------------------------------------------------------------ verdict

console.log('=== PAGE TURNS ===');
console.log('page   turned at   player arrives   lead time');
const leads = [];
let outOfOrder = false;
let previous = 0;
for (const turn of turns) {
  const turnedAt = (turn.frame * HOP) / SAMPLE_RATE;
  const arrival = liveTimes[pageStartNote[turn.to]];
  const lead = arrival - turnedAt;
  leads.push({ page: turn.to, lead });
  if (turn.to <= previous) outOfOrder = true;
  previous = turn.to;
  console.log(
    `  ${turn.to}    ${turnedAt.toFixed(2)}s`.padEnd(20) +
    `${arrival.toFixed(2)}s`.padStart(9) +
    `${lead >= 0 ? '+' : ''}${lead.toFixed(2)}s`.padStart(14) +
    (lead < 0 ? '   ← LATE' : ''),
  );
}

let failed = false;
const check = (label, ok) => {
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${label}`);
  if (!ok) failed = true;
};

console.log('\n=== CHECKS ===');
check(`turned to all ${PAGES - 1} later pages (got ${turns.length})`, turns.length === PAGES - 1);
check('pages turned in order, none skipped',
  !outOfOrder && turns.every((t, i) => t.to === i + 1));
check('no turn happened after the player got there',
  leads.every((l) => l.lead > 0));
check(`every turn led by at least 0.5s (min ${Math.min(...leads.map((l) => l.lead)).toFixed(2)}s)`,
  leads.every((l) => l.lead >= 0.5));
check('runs faster than realtime',
  (liveFrames.length * 0.02 * 1000) / elapsed > 1);

process.exit(failed ? 1 : 0);
