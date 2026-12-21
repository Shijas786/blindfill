// Interaction-only WebAudio feedback. Nothing is created until the user turns sound on.
const AC = () => globalThis.AudioContext || globalThis.webkitAudioContext;

let ctx = null;
let out = null;
let noiseBuf = null;
let enabled = false;

function ensure() {
  if (!ctx) {
    const C = AC();
    if (!C) return null;
    ctx = new C();
    out = ctx.createGain();
    out.gain.value = 0.2;
    const comp = ctx.createDynamicsCompressor();
    out.connect(comp);
    comp.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function noise() {
  if (noiseBuf) return noiseBuf;
  const len = Math.floor(ctx.sampleRate * 0.25);
  noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return noiseBuf;
}

function env(g, now, peak, attack, dur) {
  g.gain.setValueAtTime(0.0001, now);
  g.gain.exponentialRampToValueAtTime(peak, now + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
}

function tone(freq, { t = 0, dur = 0.12, type = 'sine', gain = 0.3, attack = 0.004, glideTo } = {}) {
  const now = ctx.currentTime + t;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, now);
  if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, now + dur);
  env(g, now, gain, attack, dur);
  o.connect(g).connect(out);
  o.start(now);
  o.stop(now + dur + 0.03);
}

function burst({ t = 0, dur = 0.03, freq = 3000, q = 1.2, gain = 0.3, type = 'bandpass' } = {}) {
  const now = ctx.currentTime + t;
  const src = ctx.createBufferSource();
  src.buffer = noise();
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = ctx.createGain();
  env(g, now, gain, 0.002, dur);
  src.connect(f).connect(g).connect(out);
  src.start(now);
  src.stop(now + dur + 0.03);
}

const SOUNDS = {
  tick: () => burst({ dur: 0.018, freq: 4200, q: 3, gain: 0.22 }),
  step: () => { burst({ dur: 0.014, freq: 5200, q: 4, gain: 0.18 }); tone(1320, { dur: 0.05, gain: 0.05, type: 'triangle' }); },
  toggle: () => { burst({ dur: 0.02, freq: 2400, q: 2, gain: 0.26 }); tone(660, { dur: 0.07, gain: 0.07 }); },
  press: () => { burst({ dur: 0.05, freq: 900, q: 0.9, gain: 0.32, type: 'lowpass' }); tone(220, { dur: 0.12, gain: 0.22, glideTo: 160 }); },
  seal: () => {
    for (let i = 0; i < 9; i++) burst({ t: i * 0.045, dur: 0.028, freq: 1700 + i * 150, q: 2.6, gain: 0.15 });
    tone(150, { t: 0.42, dur: 0.24, gain: 0.42, glideTo: 88 });
    burst({ t: 0.42, dur: 0.09, freq: 600, q: 0.8, gain: 0.28, type: 'lowpass' });
  },
  scan: () => tone(392, { dur: 0.95, gain: 0.045, glideTo: 784, attack: 0.08 }),
  reveal: () => { tone(659.25, { dur: 0.5, gain: 0.16, type: 'triangle' }); tone(987.77, { t: 0.06, dur: 0.6, gain: 0.08 }); },
  fill: () => {
    tone(523.25, { dur: 0.36, gain: 0.18, type: 'triangle' });
    tone(783.99, { t: 0.09, dur: 0.5, gain: 0.15, type: 'triangle' });
    tone(1046.5, { t: 0.18, dur: 0.75, gain: 0.07 });
  },
  nofill: () => tone(330, { dur: 0.32, gain: 0.13, type: 'triangle', glideTo: 247 }),
  error: () => { tone(185, { dur: 0.08, gain: 0.16, type: 'triangle' }); tone(185, { t: 0.11, dur: 0.08, gain: 0.16, type: 'triangle' }); },
};

export const sound = {
  get enabled() { return enabled; },
  supported: () => Boolean(AC()),
  setEnabled(on) {
    enabled = Boolean(on);
    if (enabled && ensure()) SOUNDS.toggle();
  },
  play(name) {
    if (!enabled || !ensure()) return;
    try { SOUNDS[name]?.(); } catch { /* audio is decorative */ }
  },
};
