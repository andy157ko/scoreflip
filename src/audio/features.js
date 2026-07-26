/**
 * LSE features — the fingerprint the follower matches on.
 *
 * "Log-spectral energy, half-wave-rectified first difference, L2 normalized."
 * Each frame is 84 numbers describing how much energy just *appeared* at each
 * semitone, which is another way of saying: which notes started.
 *
 * The choice is not arbitrary. On the 2025 score-following benchmark this beat
 * chroma and CQT on both accuracy and cost (241ms mean error at 0.91ms/frame,
 * versus CQT's 341ms at 42.58ms/frame). It also survives a change of room
 * better than a plain spectrum would: taking the difference discards steady
 * state, so reverb tails and instrument body colour mostly fall out, and the
 * L2 normalize discards loudness.
 *
 * Runs identically in a browser and in Node — no DOM, no Web Audio types — so
 * it can be tested offline against synthesized audio.
 */

/**
 * In-place iterative radix-2 FFT. `re`/`im` must be power-of-two length.
 *
 * Hand-rolled rather than pulled from npm: it is forty lines, it has to run in
 * the audio path, and a dependency here would need auditing for licence anyway.
 */
function fft(re, im) {
  const n = re.length;

  // Bit-reversal permutation.
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }

  // Butterflies.
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    const wRe = Math.cos(angle);
    const wIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let k = 0; k < len / 2; k++) {
        const aRe = re[i + k];
        const aIm = im[i + k];
        const bRe = re[i + k + len / 2] * curRe - im[i + k + len / 2] * curIm;
        const bIm = re[i + k + len / 2] * curIm + im[i + k + len / 2] * curRe;
        re[i + k] = aRe + bRe;
        im[i + k] = aIm + bIm;
        re[i + k + len / 2] = aRe - bRe;
        im[i + k + len / 2] = aIm - bIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
}

/**
 * Maps FFT bins onto semitone bands.
 *
 * Returned as flat start/end index pairs rather than a matrix — the bands are
 * contiguous in frequency, so a range is all that needs storing, and this keeps
 * the hot loop free of allocation.
 */
function semitoneBands(sampleRate, frameSize, binCount, minFrequency) {
  const spectrumSize = frameSize / 2 + 1;
  const binHz = sampleRate / frameSize;
  const starts = new Int32Array(binCount);
  const ends = new Int32Array(binCount);

  for (let b = 0; b < binCount; b++) {
    const center = minFrequency * Math.pow(2, b / 12);
    const lo = center * Math.pow(2, -0.5 / 12);
    const hi = center * Math.pow(2, 0.5 / 12);
    let start = Math.ceil(lo / binHz);
    let end = Math.floor(hi / binHz);
    // Below roughly 200Hz a semitone is narrower than one FFT bin, so the band
    // collapses; fall back to the single nearest bin.
    if (end < start) {
      start = end = Math.round(center / binHz);
    }
    starts[b] = Math.max(0, Math.min(spectrumSize - 1, start));
    ends[b] = Math.max(0, Math.min(spectrumSize - 1, end));
  }
  return { starts, ends };
}

export class FeatureExtractor {
  /**
   * @param {object} [options]
   * @param {number} [options.sampleRate=24000] 48k halved — an integer decimation,
   *   which is why 24k is preferable to the more traditional 22.05k.
   * @param {number} [options.frameSize=1024] ~43ms at 24kHz.
   * @param {number} [options.hopSize=480] 20ms, i.e. 50 frames per second.
   * @param {number} [options.binCount=84] Seven octaves of semitones.
   * @param {number} [options.minFrequency=55] A1.
   */
  constructor({
    sampleRate = 24000,
    frameSize = 1024,
    hopSize = 480,
    binCount = 84,
    minFrequency = 55,
    contextFrames = 5,
  } = {}) {
    this.sampleRate = sampleRate;
    this.frameSize = frameSize;
    this.hopSize = hopSize;
    this.binCount = binCount;
    this.contextFrames = contextFrames;

    this.window = new Float32Array(frameSize);
    for (let i = 0; i < frameSize; i++) {
      this.window[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (frameSize - 1));
    }

    this.bands = semitoneBands(sampleRate, frameSize, binCount, minFrequency);

    // Scratch buffers, reused every frame.
    this.re = new Float32Array(frameSize);
    this.im = new Float32Array(frameSize);
    this.spectrum = new Float32Array(binCount);
    this.onset = new Float32Array(binCount);

    // Rolling window of recent onset vectors — see #analyze.
    this.context = Array.from({ length: contextFrames }, () => new Float32Array(binCount));
    this.contextIndex = 0;

    this.reset();
  }

  reset() {
    this.pending = new Float32Array(0);
    this.previousSpectrum = null;
    this.contextIndex = 0;
    for (const frame of this.context) frame.fill(0);
  }

  /**
   * Feeds raw mono samples in and gets whole feature frames out.
   *
   * Callers hand over whatever the audio callback gave them; buffering to the
   * hop boundary happens here.
   *
   * @param {Float32Array} samples
   * @returns {Float32Array[]} zero or more frames, each `binCount` long
   */
  push(samples) {
    const merged = new Float32Array(this.pending.length + samples.length);
    merged.set(this.pending);
    merged.set(samples, this.pending.length);

    const frames = [];
    let offset = 0;
    while (offset + this.frameSize <= merged.length) {
      frames.push(this.#analyze(merged, offset));
      offset += this.hopSize;
    }
    this.pending = merged.slice(offset);
    return frames;
  }

  #analyze(buffer, offset) {
    const { re, im, spectrum, binCount } = this;
    const { starts, ends } = this.bands;

    re.fill(0);
    im.fill(0);
    for (let i = 0; i < this.frameSize; i++) {
      re[i] = buffer[offset + i] * this.window[i];
    }
    fft(re, im);

    for (let b = 0; b < binCount; b++) {
      let sum = 0;
      const start = starts[b];
      const end = ends[b];
      for (let k = start; k <= end; k++) {
        sum += Math.hypot(re[k], im[k]);
      }
      // Compress the dynamic range so a fortissimo chord and a quiet one land
      // in comparable territory.
      spectrum[b] = Math.log1p((sum / (end - start + 1)) * 100);
    }

    const onset = this.onset;
    onset.fill(0);
    if (this.previousSpectrum) {
      // Half-wave rectified difference: keep only energy that just arrived.
      for (let b = 0; b < binCount; b++) {
        const delta = spectrum[b] - this.previousSpectrum[b];
        onset[b] = delta > 0 ? delta : 0;
      }
    }
    this.previousSpectrum = Float32Array.from(spectrum);

    // Sum the last few onset vectors instead of using this instant alone.
    //
    // A single 20ms difference is extremely sparse: one frame catches an attack
    // and the next catches nothing, so consecutive frames come out nearly
    // orthogonal even when they are the same music. Measured on a real piano
    // recording, frames 40ms apart were as different from each other as frames
    // minutes apart — leaving the tracker nothing to localise with. Synthetic
    // tests never showed it, because synthesized attacks line up perfectly.
    //
    // Spreading each onset across ~100ms gives neighbouring frames something in
    // common while keeping distant ones distinct.
    this.context[this.contextIndex].set(onset);
    this.contextIndex = (this.contextIndex + 1) % this.contextFrames;

    const feature = new Float32Array(binCount);
    for (const past of this.context) {
      for (let b = 0; b < binCount; b++) feature[b] += past[b];
    }

    // L2 normalize so cosine distance is a dot product, and so loudness and
    // microphone gain drop out of the comparison entirely.
    let norm = 0;
    for (let b = 0; b < binCount; b++) norm += feature[b] * feature[b];
    norm = Math.sqrt(norm);
    if (norm > 1e-8) {
      for (let b = 0; b < binCount; b++) feature[b] /= norm;
    }
    return feature;
  }
}

/** Convenience: extract every frame from a complete recording at once. */
export function extractAll(samples, options) {
  const extractor = new FeatureExtractor(options);
  return extractor.push(samples);
}
