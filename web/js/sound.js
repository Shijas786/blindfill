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

function rustle(delay, duration, from, to) {
  const buffer = ctx.createBuffer(1, Math.ceil(duration * ctx.sampleRate), ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    data[i] = (Math.random() - .5) * Math.sin(Math.PI * i / data.length) ** 2 * .16;
  }
  const paper = ctx.createBufferSource();
  paper.buffer = buffer;
  const band = ctx.createBiquadFilter();
  band.type = 'bandpass';
  const t = ctx.currentTime + delay;
  band.frequency.setValueAtTime(from, t);
  band.frequency.exponentialRampToValueAtTime(to, t + duration);
  paper.connect(band).connect(ctx.destination);
  paper.start(t);
}

function press(at) {
  rustle(at, .04, 3200, 550);
  tone(166, at, .14, { to: 60, type: 'triangle', gain: .14 });
  tone(322, at + .018, .085, { to: 108, gain: .045 });
}

const CUES = {
  turn: () => { rustle(0, .29, 800, 4200); press(.37); },
  seal: () => { rustle(0, .24, 3400, 400); tone(440, .18, .1, { to: 230, gain: .035 }); },
  unseal: () => { rustle(0, .31, 550, 3500); tone(660, .12, .21, { gain: .025 }); },
  tick: () => tone(1250, 0, 0.05, { type: 'triangle', gain: 0.03 }),
  funded: () => [523, 659, 784].forEach((f, i) => tone(f, i * 0.09, 0.4)),
  refused: () => { press(0); press(.14); },
  released: () => [784, 1046].forEach((f, i) => tone(f, i * 0.11, 0.5, { gain: 0.05 })),
};

export function cue(name) {
  if (soundOn && ctx) CUES[name]?.();
}
