// Short synthesized cues for the demo. Off until the visitor turns them on.
let ctx = null;
export let soundOn = false;

export function setSound(on) {
  soundOn = on;
  if (on) {
    ctx ??= new AudioContext();
    ctx.resume();
  }
}

function tone(freq, at, length, { type = 'sine', gain = 0.08, to = freq } = {}) {
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  const t = ctx.currentTime + at;
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  osc.frequency.exponentialRampToValueAtTime(to, t + length);
  amp.gain.setValueAtTime(0.0001, t);
  amp.gain.exponentialRampToValueAtTime(gain, t + 0.008);
  amp.gain.exponentialRampToValueAtTime(0.0001, t + length);
  osc.connect(amp).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + length + 0.02);
}

const CUES = {
  tick: () => tone(1250, 0, 0.05, { type: 'triangle', gain: 0.03 }),
  funded: () => [523, 659, 784].forEach((f, i) => tone(f, i * 0.09, 0.4)),
  refused: () => { tone(150, 0, 0.22, { type: 'square', gain: 0.05, to: 70 }); tone(110, 0.13, 0.26, { type: 'square', gain: 0.05, to: 55 }); },
  released: () => [784, 1046].forEach((f, i) => tone(f, i * 0.11, 0.5, { gain: 0.05 })),
};

export function cue(name) {
  if (soundOn && ctx) CUES[name]?.();
}
