/**
 * Synthesizes audio from note events, for testing the follower without a
 * microphone. Also models a human's tempo rather than a metronome's.
 */

export const SAMPLE_RATE = 24000;

/** Deterministic PRNG, so a failing test fails the same way twice. */
export function makeRandom(seed) {
  let state = seed >>> 0;
  return function random() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(random) {
  const u = Math.max(random(), 1e-9);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

/**
 * Turns beat positions into wall-clock seconds, with rubato.
 *
 * Slows into the end of each four-bar phrase and pushes slightly through the
 * middle. Phrase boundaries are specifically where the literature says trackers
 * lose the plot, so a constant tempo would be testing the easy case.
 */
export function rubatoTimes(beats, { bpm = 100, seed = 3, depth = 0.28 } = {}) {
  const random = makeRandom(seed);
  const beatSeconds = 60 / bpm;
  const times = [0];
  for (let i = 1; i < beats.length; i++) {
    const span = beats[i] - beats[i - 1];
    const phrase = (beats[i] % 8) / 8;
    let factor = 1 + depth * phrase ** 3 - 0.06 * Math.sin(phrase * Math.PI);
    factor *= 1 + gaussian(random) * 0.015;
    times.push(times[times.length - 1] + span * beatSeconds * factor);
  }
  return times;
}

/** Steady tempo — what a synthesized reference would sound like. */
export function steadyTimes(beats, { bpm = 100 } = {}) {
  const beatSeconds = 60 / bpm;
  return beats.map((b) => b * beatSeconds);
}

/**
 * Additive tones with a percussive envelope.
 *
 * Not trying to sound like a piano — the feature keys on onsets, so a sharp
 * attack and a few harmonics is the relevant part.
 */
export function synthesize(onsets, pitchLists, { sampleRate = SAMPLE_RATE } = {}) {
  const last = onsets[onsets.length - 1] ?? 0;
  const audio = new Float32Array(Math.ceil((last + 1.5) * sampleRate));
  const noteSamples = Math.floor(0.45 * sampleRate);

  const envelope = new Float32Array(noteSamples);
  for (let i = 0; i < noteSamples; i++) {
    envelope[i] = Math.exp((-6 * i) / noteSamples);
  }
  for (let i = 0; i < 120 && i < noteSamples; i++) {
    envelope[i] *= i / 120;
  }

  for (let n = 0; n < onsets.length; n++) {
    const start = Math.floor(onsets[n] * sampleRate);
    for (const midi of pitchLists[n]) {
      const freq = 440 * Math.pow(2, (midi - 69) / 12);
      if (freq > sampleRate / 2.5) continue;
      const step = (2 * Math.PI * freq) / sampleRate;
      for (let i = 0; i < noteSamples; i++) {
        const index = start + i;
        if (index >= audio.length) break;
        const phase = step * i;
        const tone =
          Math.sin(phase) + 0.4 * Math.sin(2 * phase) + 0.2 * Math.sin(3 * phase);
        audio[index] += tone * envelope[i] * 0.12;
      }
    }
  }
  return audio;
}
