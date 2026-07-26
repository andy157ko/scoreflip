/**
 * A reference is what the follower follows: a stream of LSE frames, plus the
 * frame at which each page turn happened.
 *
 * It comes from a practice pass — the performer plays the piece once, turning
 * pages by hand — which is what makes this work on a PDF the app cannot read.
 * The reference records what the music *sounds like* in order, and where the
 * page turns fall in that order, so no note ever has to be recognized.
 *
 * Stored flattened into a single Float32Array rather than an array of arrays:
 * IndexedDB structured-clones it in one go, and a five-minute piece is about
 * 5MB either way.
 */

/** Accumulates a reference while the performer plays through. */
export class ReferenceRecorder {
  /**
   * @param {number} startPage The page showing when recording began.
   * @param {number} [binCount=84]
   */
  constructor(startPage = 0, binCount = 84) {
    this.binCount = binCount;
    this.chunks = [];
    this.frameCount = 0;
    this.voicedFrames = 0;
    // Seed with the starting page, so there is always a mapping for frame zero
    // even if the performer never turns at all.
    this.turnPoints = [{ frame: 0, page: startPage }];
  }

  addFrame(frame) {
    this.chunks.push(frame);
    this.frameCount++;
    // A frame with no onset energy normalizes to all zeros. Counting them is
    // how we tell "played quietly" from "microphone was never actually live".
    for (let i = 0; i < frame.length; i++) {
      if (frame[i] !== 0) {
        this.voicedFrames++;
        break;
      }
    }
  }

  /** Call when the performer turns to a page. */
  markTurn(page) {
    const last = this.turnPoints[this.turnPoints.length - 1];
    // Turning twice on the same frame, or back to where we already are, is not
    // a new landmark — keep the latest intent.
    if (last && last.frame === this.frameCount) {
      last.page = page;
      return;
    }
    this.turnPoints.push({ frame: this.frameCount, page });
  }

  get seconds() {
    return (this.frameCount * 480) / 24000;
  }

  /**
   * Why this take cannot be used, or null if it can.
   *
   * Worth checking explicitly: a reference recorded from a muted or unplugged
   * microphone is all zeros, and without this the app would happily save it,
   * offer to follow, and then sit there doing nothing with no explanation.
   *
   * @returns {'tooShort'|'silent'|null}
   */
  get problem() {
    if (this.frameCount < 50) return 'tooShort';
    if (this.voicedFrames < 25) return 'silent';
    return null;
  }

  /** @returns {object|null} null if the take is unusable — see `problem`. */
  finish() {
    if (this.problem) return null;

    const frames = new Float32Array(this.frameCount * this.binCount);
    this.chunks.forEach((chunk, i) => frames.set(chunk, i * this.binCount));

    const reference = {
      frames,
      frameCount: this.frameCount,
      binCount: this.binCount,
      turnPoints: this.turnPoints,
      recordedAt: Date.now(),
    };
    reference.contrast = measureContrast(reference);
    return reference;
  }
}

/**
 * How localisable a reference is, roughly 0 to 1.
 *
 * A moment in a usable reference looks like itself and unlike everywhere else.
 * This measures exactly that: how far apart two distant moments are, minus how
 * far apart neighbouring ones are. Near zero means every moment resembles every
 * other and the tracker is guessing, however confident it sounds — which is
 * precisely how a recording can be loud, clean, and still useless.
 *
 * Cheap enough to run on save, and worth knowing then rather than on stage.
 */
export function measureContrast(reference, samples = 3000) {
  const { frames, frameCount, binCount } = reference;
  if (frameCount < 300) return 0;

  const at = (i) => frames.subarray(i * binCount, (i + 1) * binCount);
  const distance = (a, b) => {
    let dot = 0;
    for (let k = 0; k < binCount; k++) dot += a[k] * b[k];
    return 1 - dot;
  };

  // Deterministic sampling, so the same take always scores the same.
  let seed = 12345;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;

  let far = 0;
  let near = 0;
  let count = 0;
  for (let t = 0; t < samples; t++) {
    const i = Math.floor(random() * (frameCount - 10));
    const j = Math.floor(random() * (frameCount - 10));
    if (Math.abs(i - j) < 150) continue;
    far += distance(at(i), at(j));
    near += distance(at(i), at(i + 2));
    count++;
  }
  return count ? Math.max(0, far / count - near / count) : 0;
}

/** Below this a reference is unlikely to follow reliably. */
export const MIN_USEFUL_CONTRAST = 0.12;

/** Unpacks a stored reference back into the frame array the tracker wants. */
export function referenceFrames(reference) {
  const { frames, frameCount, binCount } = reference;
  const out = new Array(frameCount);
  for (let i = 0; i < frameCount; i++) {
    out[i] = frames.subarray(i * binCount, (i + 1) * binCount);
  }
  return out;
}

/** Which page should be showing at this point in the reference. */
export function pageAt(reference, frame) {
  let page = reference.turnPoints[0]?.page ?? 0;
  for (const point of reference.turnPoints) {
    if (point.frame > frame) break;
    page = point.page;
  }
  return page;
}

/** The reference frame at which a given page first appeared. */
export function frameForPage(reference, page) {
  const point = reference.turnPoints.find((p) => p.page === page);
  return point ? point.frame : null;
}
