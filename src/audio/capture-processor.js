/**
 * Audio-thread half of capture.
 *
 * Runs on the real-time audio thread, so it does as close to nothing as
 * possible: accumulate the 128-sample render quanta into a larger block and
 * hand it to the main thread. All analysis happens over there.
 *
 * Loaded by URL via `audioWorklet.addModule`, so this file cannot import
 * anything from the rest of the app.
 */

const BLOCK_SIZE = 1024;

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(BLOCK_SIZE);
    this.filled = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    // No input connected yet, or the graph is warming up. Staying alive is
    // important — returning false would tear the processor down permanently.
    if (!channel) return true;

    for (let i = 0; i < channel.length; i++) {
      this.buffer[this.filled++] = channel[i];
      if (this.filled === BLOCK_SIZE) {
        // Transfer rather than copy: at ~47 blocks a second the garbage adds up.
        const out = this.buffer.slice();
        this.port.postMessage(out, [out.buffer]);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('capture-processor', CaptureProcessor);
