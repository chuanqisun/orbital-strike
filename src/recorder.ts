import type { AudioEngine, LoopCapture } from "./audio";
import type { Clock } from "./clock";
import type { Engine } from "./engine";
import { PROG, type Harmony } from "./theory";

export type RecorderPhase = "idle" | "armed" | "recording" | "saving";

const BAR = 16;
const MAX_LOOP_STEPS = BAR * 16;

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
const lcm = (a: number, b: number) => (a / gcd(a, b)) * b;

// Records one full cycle of everything that repeats (chord progression + every sounding group), starting on the 1
// of the progression, and downloads it as a loop-ready WAV.
export function createRecorder(audio: AudioEngine, clock: Clock, engine: Engine, harmony: Harmony) {
  const state = {
    phase: "idle" as RecorderPhase,
    startStep: 0,
    endStep: 0,
    bpm: 0,
    // Set when REC is pressed before the audio graph / recorder worklet is up; resolved in update()
    pendingSince: 0,
    // Transport position when REC was armed, for count-in progress
    armedPos: 0,
    // Last finished take; kept so the indicator can offer the file again if the browser blocked the auto-download
    result: null as { url: string; filename: string; bars: number; at: number } | null,
    cancelledAt: 0,
  };

  // Shortest span after which the progression and all un-muted groups line up again
  const loopSteps = () => {
    let steps = PROG.length * BAR;
    for (const lock of engine.state.locks) {
      if (!lock.alive || lock.muted || !lock.notes.length) continue;
      const next = lcm(steps, lock.period);
      if (next > MAX_LOOP_STEPS) break;
      steps = next;
    }
    return steps;
  };

  const cancel = () => {
    if (state.pendingSince || state.phase === "armed" || state.phase === "recording") state.cancelledAt = performance.now();
    state.pendingSince = 0;
    if (state.phase === "recording") audio.recordCancel();
    if (state.phase !== "saving") state.phase = "idle";
  };

  // Call while the clock is running. Returns false when capture isn't available (no AudioWorklet / not loaded yet).
  // `beforeStart` arms on a stopped transport that the caller starts right after, so a take can begin on its first bar.
  const arm = (beforeStart = false) => {
    if (state.phase !== "idle" || (!clock.playing && !beforeStart) || !audio.canRecord()) return false;
    let bar = Math.ceil(engine.state.nextStep / BAR);
    while (harmony.progressionIndex(bar) !== 0) bar++;
    state.startStep = bar * BAR;
    state.endStep = state.startStep + loopSteps();
    state.bpm = clock.bpm;
    state.armedPos = clock.pos();
    state.cancelledAt = 0;
    if (state.result) URL.revokeObjectURL(state.result.url);
    state.result = null;
    state.phase = "armed";
    return true;
  };

  const toggle = (beforeStart = false) => {
    if (state.phase !== "idle" || state.pendingSince) return cancel();
    if (!arm(beforeStart)) state.pendingSince = performance.now();
  };

  clock.onStep((step, when) => {
    if (state.phase === "armed" && step === state.startStep) {
      state.phase = audio.recordStart(when) ? "recording" : "idle";
    } else if (state.phase === "recording" && step === state.endStep) {
      state.phase = "saving";
      const bars = (state.endStep - state.startStep) / BAR;
      const bpm = state.bpm;
      // One 16th of post-roll: long enough to carry ringing tails across the seam, short enough to end before the next hit
      audio.recordStop(when, Math.min(clock.stepDur(), 0.25)).then((capture) => {
        if (capture) {
          const filename = `orbital-strike-${bpm}bpm-${bars}bars-${timestamp()}.wav`;
          const url = URL.createObjectURL(encodeWav(capture, bars * 4, bpm));
          download(url, filename);
          state.result = { url, filename, bars, at: performance.now() };
        }
        state.phase = "idle";
      });
    }
  });

  // Polled every frame: a stopped transport or a tempo change would make the capture length meaningless
  const update = () => {
    if (state.pendingSince) {
      if (arm() || performance.now() - state.pendingSince > 3000) state.pendingSince = 0;
      return;
    }
    if (state.phase !== "armed" && state.phase !== "recording") return;
    if (!clock.playing || clock.bpm !== state.bpm) cancel();
  };

  const active = () => state.phase !== "idle" || state.pendingSince > 0;

  return { state, active, cancel, toggle, update, loopSteps };
}

export type Recorder = ReturnType<typeof createRecorder>;

// 24-bit PCM WAV with a `smpl` chunk (whole-file forward loop) and an `acid` chunk (beat count + tempo),
// so samplers and DAWs treat the file as a tempo-synced loop without manual trimming.
export function encodeWav({ channels, sampleRate }: LoopCapture, beats: number, bpm: number) {
  const frames = channels[0].length;
  const blockAlign = channels.length * 3;
  const dataBytes = frames * blockAlign;
  const pad = dataBytes % 2;
  const smplBytes = 36 + 24;
  const acidBytes = 24;
  const total = 12 + (8 + 16) + (8 + dataBytes + pad) + (8 + smplBytes) + (8 + acidBytes);
  const view = new DataView(new ArrayBuffer(total));
  let p = 0;

  const tag = (text: string) => {
    for (let i = 0; i < 4; i++) view.setUint8(p++, text.charCodeAt(i));
  };
  const u16 = (value: number) => {
    view.setUint16(p, value, true);
    p += 2;
  };
  const u32 = (value: number) => {
    view.setUint32(p, value, true);
    p += 4;
  };
  const f32 = (value: number) => {
    view.setFloat32(p, value, true);
    p += 4;
  };

  tag("RIFF");
  u32(total - 8);
  tag("WAVE");

  tag("fmt ");
  u32(16);
  u16(1);
  u16(channels.length);
  u32(sampleRate);
  u32(sampleRate * blockAlign);
  u16(blockAlign);
  u16(24);

  tag("data");
  u32(dataBytes);
  for (let i = 0; i < frames; i++) {
    for (const channel of channels) {
      const s = Math.max(-1, Math.min(1, channel[i]));
      const v = Math.round(s < 0 ? s * 0x800000 : s * 0x7fffff);
      view.setUint8(p++, v & 0xff);
      view.setUint8(p++, (v >> 8) & 0xff);
      view.setUint8(p++, (v >> 16) & 0xff);
    }
  }
  p += pad;

  tag("smpl");
  u32(smplBytes);
  u32(0); // manufacturer
  u32(0); // product
  u32(Math.round(1e9 / sampleRate)); // sample period (ns)
  u32(60); // MIDI unity note
  u32(0); // pitch fraction
  u32(0); // SMPTE format
  u32(0); // SMPTE offset
  u32(1); // loop count
  u32(0); // sampler data
  u32(0); // cue point id
  u32(0); // type: forward
  u32(0); // loop start
  u32(Math.max(0, frames - 1)); // loop end (inclusive)
  u32(0); // fraction
  u32(0); // play count: infinite

  tag("acid");
  u32(acidBytes);
  u32(0); // flags: loop (not one-shot), no root note
  u16(60);
  u16(0x8000);
  f32(0);
  u32(beats);
  u16(4);
  u16(4);
  f32(bpm);

  return new Blob([view.buffer], { type: "audio/wav" });
}

// Local YYYYMMDD-HHMMSS, so repeated takes get distinct, sortable names instead of "(1)" suffixes
function timestamp() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function download(url: string, filename: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
