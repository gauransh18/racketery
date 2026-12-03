// Tiny synthesized sound kit (no audio files).
let ctx = null, master = null, noiseBuf = null;

export function unlockAudio() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain();
    master.gain.value = 0.7;
    master.connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === 'suspended') ctx.resume();
}

function noise(dur, freq, q, gain, type = 'bandpass') {
  if (!ctx) return;
  const t = ctx.currentTime;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = type; f.frequency.value = freq; f.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(f).connect(g).connect(master);
  src.start(t, Math.random() * 0.3);
  src.stop(t + dur + 0.02);
}

function tone(freq, dur, gain, type = 'sine', slideTo = null, delay = 0) {
  if (!ctx) return;
  const t = ctx.currentTime + delay;
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + dur + 0.02);
}

export const sfx = {
  hit(power = 0.5) {
    // String "thwock": short bright noise + pitched ping.
    noise(0.06 + power * 0.05, 2400 + power * 1600, 1.2, 0.5 + power * 0.5);
    tone(900 + power * 500, 0.07, 0.25 + power * 0.2, 'triangle', 500);
  },
  // Table tennis: hard little "tok" off the paddle, lighter "pock" off the table.
  paddle(power = 0.5) {
    tone(1500 + power * 700, 0.035, 0.35 + power * 0.25, 'triangle', 900);
    noise(0.025, 4200, 1.5, 0.35 + power * 0.3);
  },
  pock() {
    tone(2300, 0.025, 0.22, 'sine', 1600);
    noise(0.015, 5200, 2, 0.18);
  },
  smash() {
    noise(0.14, 3200, 0.8, 1.0);
    noise(0.25, 400, 0.7, 0.5, 'lowpass');
    tone(1300, 0.09, 0.4, 'square', 400);
  },
  whoosh() { noise(0.18, 1200, 0.6, 0.25); },
  land(isIn) { noise(0.08, 300, 1, 0.5, 'lowpass'); tone(isIn ? 180 : 120, 0.12, 0.25, 'sine', 90); },
  net() { noise(0.2, 700, 0.5, 0.35); },
  point(good) {
    const notes = good ? [523, 659, 784] : [392, 330];
    notes.forEach((f, i) => tone(f, 0.22, 0.22, 'triangle', null, i * 0.09));
  },
  serveReady() { tone(660, 0.1, 0.12, 'sine'); },
  win() { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.35, 0.25, 'triangle', null, i * 0.12)); },
  click() { tone(1100, 0.04, 0.08, 'square'); },
  // Cricket: willow "tock" (deep and round off the middle, thin click off an edge).
  bat(power = 0.5, zone = 'middle') {
    if (zone === 'middle') {
      tone(620 + power * 220, 0.09, 0.45 + power * 0.3, 'triangle', 380);
      noise(0.05, 1800, 1.4, 0.45 + power * 0.4);
      noise(0.12, 260, 0.8, 0.35, 'lowpass');
    } else {
      tone(1700, 0.04, 0.3, 'square', 1100);
      noise(0.03, 5200, 2.5, 0.35);
    }
  },
  stumps() {
    noise(0.3, 1600, 0.7, 0.7);
    [0, 0.05, 0.11].forEach((d) => tone(420 + d * 900, 0.08, 0.25, 'triangle', 260, d));
  },
  cheer(big = false) {
    noise(big ? 1.4 : 0.9, 1100, 0.35, big ? 0.55 : 0.4);
    noise(big ? 1.2 : 0.7, 2400, 0.5, 0.25);
  },
};
