// Runs in the audio thread. The context is 16 kHz and the node is mono, so the browser has already
// resampled and downmixed: all that is left is to cut PCM16 chunks and measure their level.
class PcmCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.size = options.processorOptions.chunkSamples;
    this.reset();
  }
  reset() {
    this.chunk = new Int16Array(this.size);
    this.filled = 0;
    this.sum = 0;
  }
  process(inputs) {
    const input = inputs[0][0];
    const length = input ? input.length : 128;
    for (let i = 0; i < length; i++) {
      const v = input ? Math.max(-1, Math.min(1, input[i])) : 0;
      this.sum += v * v;
      this.chunk[this.filled++] = v * 32767;
      if (this.filled === this.size) {
        const level = Math.sqrt(this.sum / this.size);
        this.port.postMessage({ pcm: this.chunk.buffer, level }, [this.chunk.buffer]);
        this.reset();
      }
    }
    return true;
  }
}
registerProcessor('pcm-capture', PcmCapture);
