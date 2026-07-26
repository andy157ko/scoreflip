/**
 * Main-thread half of capture: takes any Web Audio source and emits mono
 * samples at the rate the follower wants.
 *
 * Deliberately not microphone-specific. The same path can be driven by a decoded
 * audio file, which is what makes the pipeline testable without an instrument
 * in front of the browser.
 */

const PROCESSOR_URL = new URL('./capture-processor.js', import.meta.url);

/**
 * Decimates by an integer factor, with a short averaging filter first.
 *
 * The top semitone bin sits near 6.6kHz, so folding above 12kHz is mostly
 * harmless, but averaging adjacent samples is free and keeps whatever does fold
 * down out of the bins that matter.
 */
function decimate(samples, factor, carry) {
  const source = carry.length ? concat(carry, samples) : samples;
  const count = Math.floor(source.length / factor);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    let sum = 0;
    for (let k = 0; k < factor; k++) sum += source[i * factor + k];
    out[i] = sum / factor;
  }
  return { out, carry: source.slice(count * factor) };
}

function concat(a, b) {
  const merged = new Float32Array(a.length + b.length);
  merged.set(a);
  merged.set(b, a.length);
  return merged;
}

/** Resamples by linear interpolation, for when the ratio is not an integer. */
function resample(samples, ratio, state) {
  const out = [];
  let position = state.position;
  while (position < samples.length - 1) {
    const index = Math.floor(position);
    const frac = position - index;
    out.push(samples[index] * (1 - frac) + samples[index + 1] * frac);
    position += ratio;
  }
  state.position = position - samples.length;
  return Float32Array.from(out);
}

export class AudioCapture {
  /**
   * @param {AudioContext} context
   * @param {object} [options]
   * @param {number} [options.targetSampleRate=24000]
   */
  constructor(context, { targetSampleRate = 24000 } = {}) {
    this.context = context;
    this.targetSampleRate = targetSampleRate;
    this.node = null;
    this.source = null;
    this.listeners = new Set();

    this.carry = new Float32Array(0);
    this.resampleState = { position: 0 };

    const ratio = context.sampleRate / targetSampleRate;
    this.integerFactor = Number.isInteger(ratio) && ratio >= 1 ? ratio : null;
    this.ratio = ratio;
  }

  /** @param {(samples: Float32Array) => void} listener */
  onSamples(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Attaches to a source node and starts delivering samples.
   * @param {AudioNode} source
   */
  async connect(source) {
    if (!this.node) {
      await this.context.audioWorklet.addModule(PROCESSOR_URL);
      this.node = new AudioWorkletNode(this.context, 'capture-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 0,
        channelCount: 1,
        channelCountMode: 'explicit',
      });
      this.node.port.onmessage = (event) => this.#handle(event.data);
    }
    this.source = source;
    source.connect(this.node);
  }

  disconnect() {
    this.source?.disconnect(this.node);
    this.source = null;
  }

  #handle(samples) {
    let out;
    if (this.integerFactor === 1) {
      out = samples;
    } else if (this.integerFactor) {
      const result = decimate(samples, this.integerFactor, this.carry);
      out = result.out;
      this.carry = result.carry;
    } else {
      out = resample(samples, this.ratio, this.resampleState);
    }
    if (out.length === 0) return;
    for (const listener of this.listeners) listener(out);
  }
}

/**
 * Opens the microphone with every "helpful" browser process turned off.
 *
 * Echo cancellation, noise suppression and automatic gain control are all tuned
 * for speech on a video call. Pointed at music they are actively destructive:
 * noise suppression treats sustained tones as background and attenuates them,
 * and AGC pumps the level, which smears exactly the onsets this follower reads.
 */
export async function openMicrophone(context) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
    },
  });
  return { stream, source: context.createMediaStreamSource(stream) };
}
