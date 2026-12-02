// Fusion + axis-mapping checks with a synthetic phone. Run: node test/motion.test.mjs
import { AxisMapper, Fusion, integrate, bodyRate, angleBetween } from '../public/shared/motion.js';
import { normalize } from '../public/shared/quat.js';

let fail = 0;
const check = (c, m) => { if (!c) { fail++; console.error('FAIL', m); } };

// Synthetic swing: body rate varies over time.
// Like play: a 0.35 s swing every 1.2 s, gentle wobble in between.
const rate = (t) => {
  const ph = t % 1.2;
  const k = ph < 0.35 ? Math.sin((ph / 0.35) * Math.PI) * 14 : 0.4;
  return [Math.sin(t * 3) * k, Math.cos(t * 2.1) * k * 0.5, Math.sin(t * 5 + 1) * k * 0.8];
};

// Two browser conventions for rotationRate: spec (alpha=z, beta=x, gamma=y) and a swapped/sign-flipped one.
const conventions = {
  spec: (w) => [w[2], w[0], w[1]],
  swapped: (w) => [w[0], -w[1], w[2]],
};

for (const lagSteps of [4, 0]) for (const [name, toRaw] of Object.entries(conventions)) {
  const mapper = new AxisMapper();
  const fusion = new Fusion();
  let truth = normalize([0.1, 0.2, 0.05, 1]);
  let lastOri = null, lastOriT = 0, oriLagged = [];
  let maxErrFused = 0, maxErrOri = 0;
  const dt = 1 / 100; // devicemotion at 100 Hz
  for (let i = 0; i < 1200; i++) {
    const t = i * dt;
    const w = rate(t);
    truth = integrate(truth, w, dt);
    const raw = toRaw(w).map((v) => v + (Math.random() - 0.5) * 0.05); // gyro noise
    oriLagged.push(truth);
    // Orientation events at ~50 Hz and 40 ms behind (simulates a smoothed, laggy fused attitude).
    if (i % 2 === 0 && oriLagged.length > lagSteps) {
      const qOri = oriLagged[oriLagged.length - 1 - lagSteps];
      if (lastOri) mapper.add(raw, bodyRate(lastOri, qOri, t - lastOriT));
      fusion.orientation(qOri);
      lastOri = qOri; lastOriT = t;
    }
    if (mapper.map) fusion.gyro(mapper.apply(raw), dt);
    else fusion.q = lastOri; // the app uses plain orientation until the gyro mapping is known
    if (i > 600 && mapper.map) {
      maxErrFused = Math.max(maxErrFused, angleBetween(fusion.q, truth));
      maxErrOri = Math.max(maxErrOri, angleBetween(lastOri, truth));
    }
  }
  const deg = (r) => (r * 180 / Math.PI).toFixed(1);
  console.log(`${name}, orientation lag ${lagSteps * 10} ms: mapping ${JSON.stringify(mapper.map)} · max error fused ${deg(maxErrFused)}° vs orientation-only ${deg(maxErrOri)}°`);
  check(mapper.map, `${name}: mapping not learned`);
  if (mapper.map) {
    const probe = [0.3, -0.7, 1.1];
    const back = mapper.apply(toRaw(probe));
    check(back.every((v, k) => Math.abs(v - probe[k]) < 1e-9), `${name}: mapping inverts wrong`);
  }
  if (lagSteps) check(maxErrFused < maxErrOri * 0.6, `${name}: fusion should beat laggy orientation`);
  else check(maxErrFused < 3 * Math.PI / 180, `${name}: fusion must stay accurate when orientation is not laggy`);
}

// Drift: biased gyro on a still phone must be pulled back by orientation events.
{
  const f = new Fusion();
  const still = normalize([0.2, -0.1, 0.3, 1]);
  f.orientation(still);
  for (let i = 0; i < 1000; i++) { f.gyro([0.02, -0.03, 0.015], 0.01); if (i % 2 === 0) f.orientation(still); }
  const err = angleBetween(f.q, still) * 180 / Math.PI;
  console.log(`drift after 10 s of biased gyro: ${err.toFixed(2)}°`);
  check(err < 2, 'fusion does not correct gyro drift');
}

if (fail) { console.error(`${fail} check(s) failed`); process.exit(1); }
console.log('motion checks passed');
