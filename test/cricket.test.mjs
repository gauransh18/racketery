// Cricket batting: bat-ball contact from measured pose, deliveries, fielding, scoring, and the
// latency/jitter test (outcomes must not depend on how the phone's samples arrive).
import { CricketMatch, PITCH, solveDelivery } from '../public/shared/cricket/sim.js';
import { PoseHistory } from '../public/shared/cricket/pose.js';
import { mul, normalize } from '../public/shared/quat.js';

let fail = 0;
const check = (c, m) => { if (!c) { fail++; console.error('FAIL', m); } };
const qAxis = (ax, a) => { const s = Math.sin(a / 2); return [ax[0] * s, ax[1] * s, ax[2] * s, Math.cos(a / 2)]; };
const X = [1, 0, 0], Y = [0, 1, 0];

// Drive one delivery with a bat-pose function poseFn(tSinceRelease, crossT) -> {q, w}.
// Returns the 'ball' event (outcome) plus the contact.
function oneBall({ seed = 1, level = 'medium', hand = 'R', poseFn, plan, hold = 0, history = null, sampleHz = 120, delayMs = 0, jitterMs = 0 }) {
  const m = new CricketMatch({ seed, level, mode: 'overs', target: 5, hands: [hand, hand] });
  let ph = history ? new PoseHistory() : null;
  let rel = null, nextSample = 0, rng = 12345;
  const jr = () => ((rng = (rng * 1664525 + 1013904223) >>> 0) / 4294967296);
  const pending = [];
  m.poseAt = (t) => {
    if (rel == null) return null;
    if (!ph) return poseFn(t - rel, m.plan.cross.t);
    return ph.at(t * 1000);
  };
  m.start();
  if (plan) { m.planDelivery = function () { CricketMatch.prototype.planDelivery.call(this); Object.assign(this.plan, plan(this)); }; }
  m.hold = hold;
  let out = null, contactEv = null;
  for (let i = 0; i < 120 * 8 && !out; i++) {
    // Sample the "phone" at sampleHz and deliver with delay + jitter into the history.
    if (rel == null && m.phase === 'flight') rel = m.releaseT;
    if (ph && rel != null) {
      while (nextSample <= m.t) {
        const s = poseFn(nextSample - rel, m.plan.cross.t);
        pending.push({ at: (nextSample * 1000) + delayMs + (jr() - 0.5) * 2 * jitterMs, ts: nextSample * 1000 + 7777, s });
        nextSample += 1 / sampleHz;
      }
      pending.sort((a, b) => a.at - b.at);
      while (pending.length && pending[0].at <= m.t * 1000) { const p = pending.shift(); ph.add(p.s.q, p.s.w, p.ts, p.at); }
      if (history) m.hold = ph.holdMs() / 1000;
    }
    for (const e of m.update(1 / 120)) { if (e.type === 'ball') out = e; if (e.type === 'hit') contactEv = e; }
  }
  return { out, contact: m.contact, hit: contactEv, m };
}

// A straight-bat swing in the vertical plane: rotation about x, passing vertical at the crossing
// moment (plus `offsetS`), at `rate` rad/s, with an extra fixed yaw/roll for aiming.
const straightSwing = ({ rate = 18, offsetS = 0, yaw = 0, roll = 0 } = {}) => (t, crossT) => {
  const ang = clamp((t - crossT - offsetS) * rate, -1.8, 1.6);
  let q = qAxis(X, ang);
  if (yaw) q = mul(qAxis(Y, yaw), q);
  if (roll) q = mul(qAxis([0, 0, 1], roll), q);
  const moving = ang > -1.8 && ang < 1.6;
  return { q: normalize(q), w: moving ? [rate, 0, 0] : [0, 0, 0] };
};
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const still = (q) => () => ({ q, w: [0, 0, 0] });
const onStumps = (m) => ({}); // default deliveries vary; force a few cases below
const fullStraight = (m) => {
  const from = [-0.55, 2.15, PITCH.releaseZ];
  return { from, v: solveDelivery(from, [0.02, PITCH.stumpsZ - 3], 25, 0), swing: 0, turn: 0, length: 'full' };
};
function fixCross(m) {
  // Recompute the crossing for the forced plan (footwork).
  CricketMatch.prototype.planDelivery.call(m);
}

// 1. Deliveries: bounce where aimed, arrive at the crease in a sane height band, one bounce.
{
  let good = 0, n = 0;
  for (const level of ['easy', 'medium', 'hard']) for (let s = 1; s <= 60; s++) {
    const m = new CricketMatch({ seed: s * 7 + level.length, level, mode: 'overs' });
    m.start(); m.planDelivery();
    const P = m.plan;
    const b = { p: P.from.slice(), v: P.v.slice(), swing: P.swing, turn: P.turn, bounced: false };
    let bounces = 0, cross = null, t = 0, hit = null;
    // replicate stepping
    const step = (b) => { /* uses module internals via a fresh match */ };
    const mm = new CricketMatch({ seed: 1, mode: 'nets' }); mm.ball = b; mm.phase = 'x';
    // Run on to the stumps: a yorker pitches at the batter's feet, just past the popping crease.
    while (t < 2.5 && b.p[2] < PITCH.stumpsZ - 0.2) {
      const z0 = b.p[2]; const was = b.bounced;
      mm.c = t; mm.commitStep(); t += 1 / 120;
      if (!was && b.bounced && !hit) { hit = b.p.slice(); bounces++; }
      if (z0 < PITCH.popZ && b.p[2] >= PITCH.popZ) cross = b.p.slice();
    }
    n++;
    if (hit && cross && cross[1] > 0.05 && cross[1] < 2.2) good++;
  }
  console.log(`deliveries: ${good}/${n} pitch before the stumps and pass the crease between 0.05 and 2.2 m`);
  check(good / n > 0.97, 'deliveries not reliable');
}

// 2. A still, vertical bat in line (a block): contact on the face, ball dies.
{
  const r = oneBall({ seed: 3, poseFn: still([0, 0, 0, 1]) });
  console.log('block:', r.hit && r.hit.zone, r.contact && r.contact.speed.toFixed(1) + ' m/s', r.out && r.out.shot);
  check(r.contact && r.contact.zone === 'middle' && r.contact.front, 'a still straight bat should meet the ball on the face');
  check(r.contact && r.contact.speed < 9, 'a block should die (soft hands)');
}

// 3. Straight swing timed right: firm hit straight back down the ground.
{
  const r = oneBall({ seed: 3, poseFn: straightSwing({ rate: 18 }) });
  const v = r.contact && r.contact.v;
  const ang = v ? Math.atan2(v[0], -v[2]) * 180 / Math.PI : NaN;
  console.log('straight drive:', r.hit && r.hit.shot, r.contact && r.contact.speed.toFixed(1), 'm/s, angle', ang.toFixed(1));
  check(r.contact && r.contact.front && r.contact.speed > 20, 'a timed straight drive should be struck hard');
  check(Math.abs(ang) < 25, 'straight bat should send it back down the ground');
}

// 4. Face turned to the off side sends it to the off side (and mirrored for a left-hander).
for (const hand of ['R', 'L']) {
  const off = hand === 'R' ? 1 : -1;
  const r = oneBall({ seed: 3, hand, poseFn: straightSwing({ rate: 18, yaw: -off * 0.45 }) });
  const v = r.contact && r.contact.v;
  console.log(`face to off (${hand}):`, r.hit && r.hit.shot, v && v.map((x) => x.toFixed(1)));
  check(v && Math.sign(v[0]) === off && Math.abs(v[0]) > 3, `${hand}: off-side face should go to the off side`);
}

// 5. Back of the bat: bat turned round (face toward the batter).
{
  const r = oneBall({ seed: 3, poseFn: still(qAxis(Y, Math.PI)) });
  console.log('back of bat:', r.hit && r.hit.zone, r.contact && r.contact.speed.toFixed(1));
  check(r.contact && r.contact.zone === 'back', 'reversed bat should be a back-of-the-bat contact');
}

// 6. Leave (bat lifted out of the way) on a ball hitting the stumps: bowled.
{
  const m0 = new CricketMatch({ seed: 5, mode: 'nets' });
  let r = null;
  for (let s = 1; s < 200 && !r; s++) {
    const res = oneBall({ seed: s, level: 'easy', poseFn: still(qAxis(X, -1.6)) });
    if (res.out && res.out.how === 'bowled') r = res;
  }
  console.log('leave on the stumps:', r && r.out.how);
  check(r, 'leaving a straight ball should get you bowled at some point');
}

// 6b. Horizontal bat (pull/cut plane): rotating about the vertical at the same rate as a straight
// drive must send the ball off just as hard (footwork must not soak up the bat's speed).
{
  const Z = [0, 0, 1];
  const flat = ({ rate = 18 } = {}) => (t, crossT) => {
    const ang = clamp((t - crossT) * rate, -1.6, 1.6);
    const moving = ang > -1.6 && ang < 1.6;
    return { q: normalize(mul(qAxis(Y, ang), qAxis(Z, Math.PI / 2))), w: moving ? [rate, 0, 0].map((_, i) => [0, 0, 0][i]) : [0, 0, 0], wv: moving ? rate : 0 };
  };
  // Body-frame angular velocity of q = Ry(a) * Rz(pi/2) is Rz(-pi/2) * (0, rate, 0) = (rate, 0, 0)... computed below.
  const pose = (rate) => (t, crossT) => {
    const s = flat({ rate })(t, crossT);
    const wb = [Math.sin(Math.PI / 2) * s.wv, Math.cos(Math.PI / 2) * s.wv, 0]; // conj(Rz(pi/2)) * (0, w, 0)
    return { q: s.q, w: wb };
  };
  let flatHits = 0, flatSpeed = 0, driveSpeed = 0, driveHits = 0, both = 0;
  for (let seed = 1; seed <= 24; seed++) {
    const a = oneBall({ seed, poseFn: pose(18) });
    const b = oneBall({ seed, poseFn: straightSwing({ rate: 18 }) });
    const am = a.contact && a.contact.zone === 'middle', bm = b.contact && b.contact.zone === 'middle';
    if (am) flatHits++;
    if (bm) driveHits++;
    if (am && bm) { both++; flatSpeed += a.contact.speed; driveSpeed += b.contact.speed; }
  }
  flatSpeed /= both || 1; driveSpeed /= both || 1;
  console.log(`horizontal bat: middled ${flatHits}/24 (straight ${driveHits}/24); exit speed ${flatSpeed.toFixed(1)} vs ${driveSpeed.toFixed(1)} m/s`);
  check(flatHits >= 14, 'a horizontal bat timed right should middle most balls');
  check(both >= 8 && flatSpeed > driveSpeed * 0.7, 'horizontal swing should hit about as hard as a straight one');
}

// 7. Fielding outcomes from a given hit.
{
  const m = new CricketMatch({ seed: 2, mode: 'overs' }); m.start();
  m.contact = { zone: 'middle', front: true, t: 0 };
  const go = (v) => { m.ball = { p: [0, 1, 9], v, bounced: false, hit: true, rolling: false }; return m.resolveHit(); };
  const six = go([0, 19, -31]);
  const four = go([17, 1.5, -25]);
  const skied = go([1.5, 14, -9]);
  console.log('six:', six.runs, six.kind, '| four:', four.runs, four.kind, '| skier:', skied.how || skied.kind, skied.by || '');
  check(six.runs === 6, 'a big lofted hit should be a six');
  check(four.runs === 4 || four.runs === 6, 'a hard drive along the ground should reach the boundary');
  check(skied.how === 'caught', 'a skier should be caught');
}

// 8. Latency/jitter: the same bat motion sampled at 120 Hz on time, and at 60 Hz arriving
//    30 ms late with +/-15 ms jitter, must give the same outcome.
{
  let same = 0, n = 0;
  for (const [i, sw] of [straightSwing({ rate: 16 }), straightSwing({ rate: 20, yaw: -0.3 }), straightSwing({ rate: 14, yaw: 0.35 }), straightSwing({ rate: 22, offsetS: 0.01 })].entries()) {
    const clean = oneBall({ seed: 3, poseFn: sw, history: true, sampleHz: 120 });
    const laggy = oneBall({ seed: 3, poseFn: sw, history: true, sampleHz: 60, delayMs: 30, jitterMs: 15 });
    const a = clean.contact, b = laggy.contact;
    n++;
    if (a && b) {
      const ang = (c) => Math.atan2(c.v[0], -c.v[2]) * 180 / Math.PI;
      const dAng = Math.abs(ang(a) - ang(b)), dSp = Math.abs(a.speed - b.speed) / a.speed;
      console.log(`jitter case ${i}: ${a.zone}/${b.zone}, direction ${ang(a).toFixed(1)} vs ${ang(b).toFixed(1)}, speed ${a.speed.toFixed(1)} vs ${b.speed.toFixed(1)}`);
      if (a.zone === b.zone && a.front === b.front && dAng < 4 && dSp < 0.06) same++;
    } else console.log(`jitter case ${i}: contact ${!!a} vs ${!!b}`);
  }
  check(same === n, 'outcomes changed with sample rate / delay / jitter');
}

// 8b. Catching: a dropped chance is not retried every substep, and a catch stops the ball.
{
  const m = new CricketMatch({ seed: 4, mode: 'overs' }); m.start();
  m.contact = { zone: 'middle', front: true, t: 0 };
  const lob = [1.5, 14, -9];                                         // straight to mid-off: a sitter
  m.rng = () => 0.999;                                               // every chance goes down
  m.ball = { p: [0, 1, 9], v: lob.slice(), bounced: false, hit: true, rolling: false };
  const d = m.resolveHit();
  console.log('all chances dropped:', d.how || d.kind, 'dropped by', d.dropped);
  check(d.how !== 'caught' && d.dropped, 'a dropped catch must stay dropped');
  m.rng = () => 0.01;
  m.ball = { p: [0, 1, 9], v: lob.slice(), bounced: false, hit: true, rolling: false };
  const o = m.resolveHit();
  m.outcome = o; m.phase = 'live'; m.c = o.stopAt + 0.01;
  m.runOutcome();
  const near = Math.hypot(m.ball.p[0] - o.p[0], m.ball.p[2] - o.p[2]);
  console.log('caught ball held:', !!m.ball.held, 'at', near.toFixed(2), 'm from the catch');
  check(o.how === 'caught' && m.ball.held && near < 0.01, 'a caught ball stays in the fielder\'s hands');
  // Share of lofted hits caught stays sane (one chance per fielder).
  let r = 7, caught = 0; const rnd = () => ((r = (r * 1664525 + 1013904223) >>> 0) / 4294967296);
  const mm = new CricketMatch({ seed: 9, mode: 'overs' }); mm.start(); mm.contact = { zone: 'middle', front: true, t: 0 };
  for (let i = 0; i < 300; i++) {
    const a = (rnd() - 0.5) * Math.PI, sp = 15 + rnd() * 20, el = 0.15 + rnd() * 0.6;
    mm.ball = { p: [0, 0.8, 9.2], v: [Math.sin(a) * Math.cos(el) * sp, Math.sin(el) * sp, -Math.cos(a) * Math.cos(el) * sp], bounced: false, hit: true, rolling: false };
    if (mm.resolveHit().how === 'caught') caught++;
  }
  console.log(`lofted hits caught: ${caught}/300`);
  check(caught > 20 && caught < 120, 'lofted hits should be caught sometimes, not most of the time');
}

// 9. Reachability: a perfectly timed straight bat makes contact with most deliveries.
for (const level of ['easy', 'medium', 'hard']) {
  let hits = 0, n = 0;
  for (let s = 1; s <= 40; s++) { const r = oneBall({ seed: s * 3, level, poseFn: straightSwing({ rate: 16 }) }); n++; if (r.contact) hits++; }
  console.log(`timed straight bat vs ${level}: contact ${hits}/${n}`);
  check(hits / n > (level === 'hard' ? 0.6 : 0.75), `${level}: too hard to make contact with a good swing`);
}

// 10. Modes: overs, chase, turns.
{
  const m = new CricketMatch({ seed: 1, mode: 'turns', target: 1 }); m.start();
  m.poseAt = () => ({ q: [0, 0, 0, 1], w: [0, 0, 0] });
  let t = 0, innings = 0, result = null;
  while (!result && t < 600) { for (const e of m.update(1 / 60)) { if (e.type === 'innings') innings++; if (e.type === 'over-match') result = e; } t += 1 / 60; }
  console.log('2P turns:', innings, 'innings switch,', result && result.text);
  check(innings === 1 && result, '2P turns: second innings then a result');
  const c = new CricketMatch({ seed: 2, mode: 'chase', target: 1, level: 'easy' }); c.start();
  check(c.chaseTarget >= 4, 'chase gets a target');
}

if (fail) { console.error(`\n${fail} check(s) failed`); process.exit(1); }
console.log('\ncricket checks passed');
