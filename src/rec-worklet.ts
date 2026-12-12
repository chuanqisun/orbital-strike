// Self-contained AudioWorkletProcessor that captures an exact, sample-aligned stereo window of its input.
// Loaded via a Blob URL like the pan synth. Start/stop are absolute context frames, so a loop starts on the
// scheduled downbeat regardless of main-thread jitter.

export const REC_WORKLET_NAME = "loop-recorder";

export const REC_WORKLET_CODE = `
class LoopRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.reset();
    this.port.onmessage = (e) => {
      const msg = e.data;
      if (msg.type === "start") {
        this.reset();
        this.start = msg.frame;
      } else if (msg.type === "stop") {
        this.end = msg.frame;
      } else if (msg.type === "cancel") {
        this.reset();
      }
    };
  }

  reset() {
    this.start = -1;
    this.end = -1;
    this.left = [];
    this.right = [];
    this.fill = 0;
    this.chunk = Math.max(128, Math.round(sampleRate));
  }

  process(inputs) {
    if (this.start < 0) return true;
    const input = inputs[0];
    const inL = input && input[0];
    const inR = (input && input[1]) || inL;
    const n = inL ? inL.length : 128;
    const from = Math.max(0, this.start - currentFrame);
    const to = this.end < 0 ? n : Math.min(n, this.end - currentFrame);

    for (let i = from; i < to; i++) {
      if (this.fill === 0) {
        this.left.push(new Float32Array(this.chunk));
        this.right.push(new Float32Array(this.chunk));
      }
      const k = this.left.length - 1;
      // A disconnected/silent input arrives with no channels: record silence to keep the timeline exact
      this.left[k][this.fill] = inL ? inL[i] : 0;
      this.right[k][this.fill] = inR ? inR[i] : 0;
      if (++this.fill === this.chunk) this.fill = 0;
    }

    if (this.end >= 0 && currentFrame + n >= this.end) {
      const total = Math.max(0, this.end - this.start);
      const left = new Float32Array(total);
      const right = new Float32Array(total);
      for (let k = 0, at = 0; k < this.left.length && at < total; k++, at += this.chunk) {
        const len = Math.min(this.chunk, total - at);
        left.set(this.left[k].subarray(0, len), at);
        right.set(this.right[k].subarray(0, len), at);
      }
      this.reset();
      this.port.postMessage({ type: "done", left, right }, [left.buffer, right.buffer]);
    }
    return true;
  }
}

registerProcessor("${REC_WORKLET_NAME}", LoopRecorder);
`;
