/**
 * Decides when to turn the page.
 *
 * The tracker says where in the reference the player is. Turning that into a
 * page turn is a separate question, and mostly a question of restraint: the
 * cardinal sin here is not turning late, it is turning to the wrong page. A
 * late turn is a moment of annoyance. A wrong turn in performance is a
 * disaster, and one of them will cost more trust than fifty good turns earn.
 *
 * So three guards sit between an estimate and an actual turn — confidence,
 * stability, and forward-only — and every one of them fails closed.
 */

import { Tracker } from './tracker.js';
import { pageAt, frameForPage, referenceFrames } from './reference.js';

const FRAMES_PER_SECOND = 50;

export class Follower extends EventTarget {
  /**
   * @param {object} reference As produced by ReferenceRecorder.
   * @param {object} [options]
   * @param {number} [options.lookaheadSeconds=2] How far ahead to aim. Turning
   *   as the player reaches the last bar is already too late — they need to
   *   read the next system before they get to it.
   * @param {number} [options.minConfidence=0.3] Below this the tracker does not
   *   really know where it is, so nothing happens.
   * @param {number} [options.holdFrames=8] Consecutive frames a new page must
   *   be wanted before acting, so a single noisy frame cannot flip the page.
   */
  constructor(reference, {
    lookaheadSeconds = 2,
    minConfidence = 0.3,
    holdFrames = 8,
  } = {}) {
    super();
    this.reference = reference;
    this.lookaheadFrames = Math.round(lookaheadSeconds * FRAMES_PER_SECOND);
    this.minConfidence = minConfidence;
    this.holdFrames = holdFrames;

    this.tracker = new Tracker(referenceFrames(reference));
    this.currentPage = reference.turnPoints[0]?.page ?? 0;
    this.candidatePage = this.currentPage;
    this.candidateHeld = 0;
    this.position = 0;
    this.confidence = 0;
    this.smoothed = 0;

    // Recent positions, for working out how fast the player is moving through
    // the reference. Two seconds is long enough to be steady and short enough
    // to notice a change of tempo.
    this.history = new Float64Array(100);
    this.historyIndex = 0;
    this.historyFilled = 0;
  }

  /**
   * Advances by one live feature frame.
   * @returns {{position: number, confidence: number, page: number, wanted: number}}
   */
  step(frame) {
    const { position, confidence } = this.tracker.step(frame);
    this.position = position;
    this.confidence = confidence;

    // Confidence is bursty by nature: it spikes at note onsets and collapses
    // between them, because a frame with no onset carries no positional
    // information. Judging the gate on the instantaneous value means it is shut
    // most of the time and opens at random, so smooth it into a running sense
    // of "are we locked on" instead.
    this.smoothed += (confidence - this.smoothed) * 0.08;

    this.history[this.historyIndex] = position;
    this.historyIndex = (this.historyIndex + 1) % this.history.length;
    this.historyFilled = Math.min(this.historyFilled + 1, this.history.length);

    const wanted = pageAt(this.reference, position + this.lookaheadFrames);

    // A quiet frame is not evidence that we are lost — it is simply not
    // evidence. Hold the candidate rather than resetting it.
    if (this.smoothed < this.minConfidence) return this.#state(wanted);

    if (wanted === this.candidatePage) {
      this.candidateHeld++;
    } else {
      this.candidatePage = wanted;
      this.candidateHeld = 1;
    }

    // Forward only. If the estimate slips backwards, that is far more likely to
    // be the tracker losing its place than the player repeating — and if they
    // really did repeat, the tap zones are right there.
    const isForward = this.candidatePage > this.currentPage;
    if (isForward && this.candidateHeld >= this.holdFrames) {
      const from = this.currentPage;
      this.currentPage = this.candidatePage;
      this.candidateHeld = 0;
      this.dispatchEvent(new CustomEvent('turn', {
        detail: { from, to: this.currentPage, confidence, position },
      }));
    }

    return this.#state(wanted);
  }

  /**
   * "I'm here" — the performer has told us where they are by turning manually.
   *
   * Worth having as an explicit gesture rather than trusting automatic
   * recovery: published median time for online DTW to re-find its place after a
   * stop is 7-13 seconds, with a worst case near two minutes. Nobody is waiting
   * that long mid-rehearsal.
   */
  relocateTo(page) {
    this.currentPage = page;
    this.candidatePage = page;
    this.candidateHeld = 0;
    const frame = frameForPage(this.reference, page);
    if (frame !== null) this.tracker.seek(frame);
  }

  #state(wanted) {
    return {
      position: this.position,
      confidence: this.confidence,
      page: this.currentPage,
      wanted,
    };
  }

  /** Seconds into the reference, for display. */
  get seconds() {
    return (this.position * 480) / 24000;
  }

  /**
   * How fast the player is moving through the reference, relative to the take
   * it was taught from. 1.0 means the same speed, 0.8 means slower, 1.2 faster.
   *
   * Worth surfacing rather than hiding: it is the one number that shows, at a
   * glance, whether the follower is genuinely listening. A follower that had
   * degenerated into replaying the recorded timing would sit at exactly 1.0
   * however you played.
   */
  get tempoRatio() {
    if (this.historyFilled < this.history.length) return null;
    const newest = this.history[(this.historyIndex - 1 + this.history.length) % this.history.length];
    const oldest = this.history[this.historyIndex];
    return (newest - oldest) / this.history.length;
  }
}
