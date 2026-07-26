/**
 * Online time warping — works out where in the reference the player currently is.
 *
 * The reference is a stream of LSE frames captured earlier (from a practice
 * pass, or synthesized from a score). Live frames arrive one at a time and the
 * tracker reports a position, without ever seeing the future.
 *
 * This is a banded online DTW: a sliding window over the reference, dynamic
 * programming within it, and the window follows the estimate forward. That
 * handles the thing a page turner needs handling — a player who speeds up,
 * slows down, and stretches phrase endings — because time warping is exactly
 * the problem DTW solves.
 *
 * What it deliberately does NOT do is trust itself. Every step reports a
 * confidence, because the cardinal sin for a page turner is not turning late,
 * it is turning to the wrong page. Callers are expected to gate on it.
 */

/** Cosine distance between L2-normalized vectors, so 0 = identical, 2 = opposite. */
function distance(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return 1 - dot;
}

/** A frame with no onset energy carries no positional information. */
function isSilent(frame) {
  for (let i = 0; i < frame.length; i++) {
    if (frame[i] !== 0) return false;
  }
  return true;
}

export class Tracker {
  /**
   * @param {Float32Array[]} reference Feature frames of the reference.
   * @param {object} [options]
   * @param {number} [options.windowSize=500] Reference frames searched at once.
   *   At a 20ms hop this is a 10-second band, matching the published spec.
   * @param {number} [options.lookBehind=0.25] Where in the window the current
   *   estimate is held. A quarter in leaves three times as much room ahead as
   *   behind, since players move forward far more often than back.
   * @param {boolean} [options.monotonic=true] Forbid the reported position from
   *   moving backwards. Safer for turning pages; wrong for repeats, which want
   *   the structure model instead.
   */
  constructor(reference, {
    windowSize = 500,
    lookBehind = 0.25,
    monotonic = true,
  } = {}) {
    if (!reference || reference.length === 0) {
      throw new Error('Tracker needs a non-empty reference.');
    }
    this.reference = reference;
    this.windowSize = Math.min(windowSize, reference.length);
    this.lookBehind = lookBehind;
    this.monotonic = monotonic;

    // Float64 because accumulated cost is never renormalized away — see step().
    this.costs = new Float64Array(this.windowSize);
    this.next = new Float64Array(this.windowSize);
    this.local = new Float32Array(this.windowSize);
    // Path length per cell, so cost can be compared per-step rather than in total.
    this.lengths = new Float64Array(this.windowSize);
    this.nextLengths = new Float64Array(this.windowSize);

    this.reset();
  }

  reset() {
    this.windowStart = 0;
    this.position = 0;
    this.frameCount = 0;
    this.lastConfidence = 0;
    // Zeros rather than "must start at frame 0": this makes it a subsequence
    // alignment, so the player can begin anywhere in the window. That is what
    // makes relocalization possible at all.
    this.costs.fill(0);
    this.lengths.fill(0);
  }

  /**
   * Advances the tracker by one live frame.
   *
   * @param {Float32Array} frame
   * @returns {{position: number, confidence: number, silent: boolean}}
   *   `position` is an index into the reference frames.
   */
  step(frame) {
    if (isSilent(frame)) {
      // Hold. Drifting through a rest is how a tracker ends up confidently wrong.
      return { position: this.position, confidence: this.lastConfidence, silent: true };
    }

    const { reference, windowSize, costs, next, local, lengths, nextLengths } = this;
    const start = this.windowStart;

    for (let j = 0; j < windowSize; j++) {
      const refIndex = start + j;
      if (refIndex >= reference.length) {
        next[j] = Infinity;
        nextLengths[j] = 1;
        local[j] = Infinity;
        continue;
      }
      const d = distance(frame, reference[refIndex]);
      local[j] = d;

      // Three predecessors: stay, advance in reference, advance in both.
      let best = costs[j];
      let bestLength = lengths[j];
      if (j > 0) {
        if (costs[j - 1] < best) {
          best = costs[j - 1];
          bestLength = lengths[j - 1];
        }
        if (next[j - 1] < best) {
          best = next[j - 1];
          bestLength = nextLengths[j - 1];
        }
      }
      next[j] = d + best;
      nextLengths[j] = bestLength + 1;
    }

    // Score by cost PER STEP, not cost in total.
    //
    // Reaching reference frame j costs at least max(liveFrames, j) steps, so
    // when the reference runs longer than the performance — which it does
    // whenever the player is quicker than the reference tempo — the correct
    // position has necessarily traversed more cells than the positions behind
    // it. Comparing raw totals therefore punishes being right, and the tracker
    // lags every single time. Measured: 68 onsets behind, 0 ahead.
    let bestIndex = 0;
    let bestScore = Infinity;
    for (let j = 0; j < windowSize; j++) {
      if (next[j] === Infinity) continue;
      const score = next[j] / Math.max(1, nextLengths[j]);
      if (score < bestScore) {
        bestScore = score;
        bestIndex = j;
      }
    }

    costs.set(next);
    lengths.set(nextLengths);

    const estimate = start + bestIndex;
    this.position = this.monotonic ? Math.max(this.position, estimate) : estimate;
    this.lastConfidence = this.#confidence(bestIndex);
    this.frameCount++;
    this.#slideWindow();

    return { position: this.position, confidence: this.lastConfidence, silent: false };
  }

  /**
   * How much to believe the current position, in [0, 1].
   *
   * Two independent things have to hold. The frame must genuinely resemble the
   * reference there (low local distance), and that spot must stand out from its
   * neighbours — a flat cost surface means the tracker cannot actually tell
   * where it is, however good the match looks.
   */
  #confidence(bestIndex) {
    const { local, windowSize } = this;

    const match = 1 - Math.min(1, local[bestIndex]);

    let sum = 0;
    let counted = 0;
    for (let j = 0; j < windowSize; j++) {
      if (local[j] !== Infinity) {
        sum += local[j];
        counted++;
      }
    }
    if (counted === 0) return 0;
    const mean = sum / counted;
    const contrast = mean > 1e-6 ? Math.min(1, (mean - local[bestIndex]) / mean) : 0;

    return Math.max(0, match * contrast);
  }

  /** Keeps the estimate sitting `lookBehind` of the way into the window. */
  #slideWindow() {
    const target = Math.max(
      0,
      Math.min(
        this.reference.length - this.windowSize,
        Math.round(this.position - this.windowSize * this.lookBehind),
      ),
    );
    const shift = target - this.windowStart;
    if (shift <= 0) return;

    if (shift >= this.windowSize) {
      this.costs.fill(0);
      this.lengths.fill(0);
    } else {
      const keep = this.windowSize - shift;
      this.costs.copyWithin(0, shift);
      this.lengths.copyWithin(0, shift);
      // Cells newly in view inherit the frontier's cost and path length, so
      // they are neither a bargain nor a penalty relative to where we are.
      this.costs.fill(this.costs[keep - 1], keep);
      this.lengths.fill(this.lengths[keep - 1], keep);
    }
    this.windowStart = target;
  }

  /**
   * Jumps the estimate to a known point and re-centres the search there.
   *
   * Used when the performer corrects us by turning a page by hand. The cost
   * surface is cleared because the accumulated paths all describe getting to
   * the wrong place, and keeping them would drag the estimate straight back.
   */
  seek(position) {
    this.position = Math.max(0, Math.min(this.reference.length - 1, position));
    this.windowStart = Math.max(
      0,
      Math.min(
        this.reference.length - this.windowSize,
        Math.round(this.position - this.windowSize * this.lookBehind),
      ),
    );
    this.costs.fill(0);
    this.lengths.fill(0);
    this.lastConfidence = 0;
  }

  /** Fraction of the way through the reference, in [0, 1]. */
  get progress() {
    return this.position / Math.max(1, this.reference.length - 1);
  }
}
