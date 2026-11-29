// Spin & Win sound engine — every sound is synthesized live with the
// Web Audio API, so the page needs no audio files and works offline.
// Sounds can only start after a user gesture (the SPIN tap / lever pull),
// which is exactly when ensureCtx() creates and resumes the context.

let actx: AudioContext | null = null;

function ensureCtx(): AudioContext | null {
  try {
    if (!actx) {
      const AC =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AC) return null;
      actx = new AC();
    }
    if (actx.state === "suspended") void actx.resume();
    return actx;
  } catch {
    return null;
  }
}

interface ToneOpts {
  freq: number;
  end?: number;
  at?: number;
  dur?: number;
  type?: OscillatorType;
  vol?: number;
}

function tone({ freq, end, at = 0, dur = 0.15, type = "sine", vol = 0.15 }: ToneOpts) {
  const c = ensureCtx();
  if (!c) return;
  const t0 = c.currentTime + at;
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (end) osc.frequency.exponentialRampToValueAtTime(Math.max(end, 1), t0 + dur);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain);
  gain.connect(c.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

// Short mechanical click — the reel tick and the lever latch.
function click(vol = 0.12, freq = 2100) {
  tone({ freq, dur: 0.03, type: "square", vol: vol * 0.35 });
}

export const sfx = {
  /** Create/resume the context inside a user gesture. */
  unlock() {
    ensureCtx();
  },
  /** Lever pull: a metallic slide down plus the latch click. */
  lever() {
    tone({ freq: 320, end: 85, dur: 0.2, type: "sawtooth", vol: 0.05 });
    click(0.5, 850);
  },
  /** One reel tick while the reels are spinning. */
  tick() {
    click(0.3, 2300);
  },
  /** A reel thunking to a stop. */
  reelStop() {
    tone({ freq: 170, end: 55, dur: 0.13, vol: 0.22 });
    click(0.55, 640);
  },
  /** Product win fanfare — rising gold arpeggio with a sparkle tail. */
  win() {
    [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5, 1318.5, 1567.98].forEach(
      (f, i) => tone({ freq: f, at: i * 0.11, dur: 0.24, type: "triangle", vol: 0.16 }),
    );
  },
  /** Bonus (Diamond / Free Spin) chime. */
  bonus() {
    [783.99, 987.77, 1174.66, 1567.98].forEach((f, i) =>
      tone({ freq: f, at: i * 0.09, dur: 0.2, type: "triangle", vol: 0.14 }),
    );
  },
  /** So Close — hopeful two notes that just miss the top. */
  near() {
    tone({ freq: 659.25, dur: 0.13, type: "triangle", vol: 0.11 });
    tone({ freq: 523.25, at: 0.13, dur: 0.18, type: "triangle", vol: 0.11 });
  },
  /** Better Luck Next Time — soft descending pair. */
  miss() {
    tone({ freq: 392, dur: 0.15, vol: 0.09 });
    tone({ freq: 329.63, at: 0.15, dur: 0.22, vol: 0.09 });
  },
};
