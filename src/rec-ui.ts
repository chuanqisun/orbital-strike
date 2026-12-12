import type { Engine } from "./engine";
import type { Recorder } from "./recorder";

const DONE_LINGER_MS = 15_000;
const CANCEL_LINGER_MS = 1_500;

// Status strip under the header: count-in to the downbeat, live progress while capturing, then the saved file.
export function createRecIndicator(el: HTMLElement, recBtn: HTMLButtonElement, recorder: Recorder, engine: Engine) {
  el.innerHTML = `<span class="dot"></span><span class="msg"></span><b class="count"></b><a class="dl">DOWNLOAD AGAIN</a><i class="bar"><i></i></i>`;
  const msg = el.querySelector(".msg") as HTMLElement;
  const count = el.querySelector(".count") as HTMLElement;
  const link = el.querySelector(".dl") as HTMLAnchorElement;
  const fill = el.querySelector(".bar i") as HTMLElement;

  let lastKey = "";

  const show = (mode: string, text: string, big: string, progress: number, btn: string) => {
    const key = `${mode}|${text}|${big}|${btn}`;
    if (key !== lastKey) {
      lastKey = key;
      el.hidden = mode === "idle";
      el.dataset.mode = mode;
      msg.textContent = text;
      count.textContent = big;
      recBtn.textContent = btn;
      recBtn.classList.toggle("on", mode === "armed" || mode === "recording" || mode === "wait");
    }
    fill.style.width = `${Math.round(Math.max(0, Math.min(1, progress)) * 1000) / 10}%`;
  };

  const update = () => {
    const s = recorder.state;
    const pos = engine.state.pos;
    const now = performance.now();

    if (s.phase === "armed") {
      const stepsLeft = Math.max(0, s.startStep - pos);
      const beats = Math.max(1, Math.ceil(stepsLeft / 4));
      const bars = (s.endStep - s.startStep) / 16;
      const span = Math.max(1, s.startStep - s.armedPos);
      // Pulse the number on every beat so the count-in can be felt, not just read
      count.style.transform = `scale(${1 + 0.35 * ((stepsLeft / 4) % 1)})`;
      return show("armed", `RECORDING ${bars} BARS IN`, String(beats), 1 - stepsLeft / span, "CANCEL");
    }
    count.style.transform = "";

    if (s.phase === "recording") {
      const total = s.endStep - s.startStep;
      const done = Math.max(0, Math.min(total, pos - s.startStep));
      const bars = total / 16;
      const bar = Math.min(bars, Math.floor(done / 16) + 1);
      const beat = (Math.floor(done / 4) % 4) + 1;
      return show("recording", "RECORDING", `BAR ${bar}/${bars} · ${beat}`, done / total, "CANCEL");
    }

    if (s.phase === "saving") return show("saving", "SAVING…", "", 1, "REC");
    if (s.pendingSince) return show("wait", "STARTING…", "", 0, "CANCEL");

    if (s.result && now - s.result.at < DONE_LINGER_MS) {
      if (link.href !== s.result.url) {
        link.href = s.result.url;
        link.download = s.result.filename;
      }
      return show("done", `LOOP SAVED · ${s.result.filename}`, "", 1, "REC");
    }

    if (s.cancelledAt && now - s.cancelledAt < CANCEL_LINGER_MS) return show("cancelled", "RECORDING CANCELLED", "", 0, "REC");

    show("idle", "", "", 0, "REC");
  };

  return { update };
}
