// Squash checks: front-wall solver, serves, each rule, AI games, timing, replica, reach.
import { solveWallShot, predictBall } from '../public/shared/ball/physics.js';
import { SquashMatch, SQUASH } from '../public/shared/ball/squash.js';
import { PHASE } from '../public/shared/sim.js';

let fail = 0;
const check = (c, m) => { if (!c) { fail++; console.error('FAIL', m); } };
let seed = 17; const r = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const ENV = SquashMatch.ENV, ST = SquashMatch.STYLES;

// 1. Wall solver: the ball's first contact is the front wall at the requested spot.
{
  let clean = 0, n = 1500;
  const types = ['drive', 'kill', 'drop', 'lob'];
  for (let i = 0; i < n; i++) {
    const type = types[i % 4], st = ST[type];
    const from = [(r() - 0.5) * 5.4, 0.35 + r() * 1.6, SQUASH.FW + 1.5 + r() * 7.5];
    const tgt = { x: (r() - 0.5) * 5, y: Math.min(st.y[0], st.y[1]) + r() * Math.abs(st.y[0] - st.y[1]) };
    const s = solveWallShot(ENV, st, from, tgt);
    const c = predictBall({ p: from.slice(), v: s.v.slice(), w: s.w.slice() }, ENV, 3, 1).flatMap((q) => q.contacts)[0];
    if (s.ok && c && c.type === 'wall' && c.which === 'front' && Math.hypot(c.x - tgt.x, c.y - tgt.y) < 0.08) clean++;
  }
  console.log(`squash wall solver: ${clean}/${n} clean`);
  check(clean / n > 0.97, 'wall shots miss their front-wall target');
}

// 2. Serves are legal (front wall above the service line, then the receiver's back quarter).
{
  let ok = 0, n = 200;
  for (let i = 0; i < n; i++) {
    const m = new SquashMatch({ seed: i + 1 });
    m.setPlayer(0, { kind: 'phone' }); m.setPlayer(1, { kind: 'phone' }); m.start();
    m.phaseT = 1; m.swing(m.server, r(), (r() - 0.5) * 2);
    let res = null;
    for (let k = 0; k < 600 && !res; k++) for (const e of m.update(1 / 120)) if (e.type === 'point' || e.type === 'bounce') res = e;
    if (res && res.type === 'bounce' && res.in) ok++;
  }
  console.log(`squash serves: ${ok}/${n} legal`);
  check(ok / n > 0.97, 'serves not reliably legal');
}

// 3. Rules, by injecting contacts.
{
  const make = () => { const m = new SquashMatch({ seed: 1 }); m.setPlayer(0, { kind: 'phone' }); m.setPlayer(1, { kind: 'phone' }); m.start(); m.phase = PHASE.RALLY; m.lastHitter = 0; m.serving = false; m.resetBall(); return m; };
  const last = (m) => m.events.filter((e) => e.type === 'point').at(-1);
  let m = make(); m.onContact({ type: 'wall', which: 'front', x: 0, y: 0.3, z: SQUASH.FW });
  check(last(m)?.winner === 1 && last(m)?.reason === 'tin', 'below the tin loses the rally');
  m = make(); m.onContact({ type: 'floor', x: 0, z: -2 });
  check(last(m)?.winner === 1 && last(m)?.reason === 'down', 'floor before the front wall is down');
  m = make(); m.onContact({ type: 'wall', which: 'front', x: 0, y: 1.5, z: SQUASH.FW }); m.onContact({ type: 'wall', which: 'back', x: 0, y: 2.5, z: SQUASH.BW });
  check(last(m)?.reason === 'out', 'back wall above its out line is out');
  m = make(); m.onContact({ type: 'wall', which: 'left', x: -3.2, y: 1, z: 0 }); m.onContact({ type: 'wall', which: 'front', x: 0, y: 1.5, z: SQUASH.FW });
  check(!last(m) && m.shuttle.front, 'side wall before the front wall is fine (a boast)');
  m.onContact({ type: 'floor', x: 0, z: 1 }); m.onContact({ type: 'floor', x: 0, z: 3 });
  check(last(m)?.winner === 0 && last(m)?.reason === 'winner', 'second bounce wins it for the hitter');
  m = make(); m.shuttle.front = false; m.shuttle.p = [m.players[1].x, 0.8, m.players[1].z - 0.3]; m.lastHitter = 0;
  check(!m.inReach(m.players[1]), 'not hittable before it has hit the front wall');
  m.score = [11, 10]; check(!m.gameWon(), '11-10 is not a win'); m.score = [13, 11]; check(m.gameWon(), '13-11 is a win');
}

// 4. AI games finish with real rallies.
for (const level of ['easy', 'medium', 'hard']) {
  const m = new SquashMatch({ seed: 7 });
  m.setPlayer(0, { kind: 'ai', level }); m.setPlayer(1, { kind: 'ai', level }); m.start();
  let pts = 0, rl = 0, t = 0; const reasons = {};
  while (m.phase !== PHASE.OVER && t < 3600) { for (const e of m.update(1 / 60)) if (e.type === 'point') { pts++; rl += e.rally; reasons[e.reason] = (reasons[e.reason] || 0) + 1; } t += 1 / 60; }
  console.log(`squash AI ${level}: ${m.score.join('-')} in ${(t / 60).toFixed(1)} min, avg rally ${(rl / pts).toFixed(1)}`, reasons);
  check(m.phase === PHASE.OVER, `${level}: game did not finish`);
  check(rl / pts > 2.5, `${level}: rallies too short`);
}

// 5. Timing windows with the feeder.
for (const [label, offset, expectHit] of [['on time', 0, true], ['70 ms late', 0.07, true], ['400 ms late', 0.4, false]]) {
  const m = new SquashMatch({ seed: 3, practice: true });
  m.setPlayer(0, { kind: 'phone' }); m.setPlayer(1, { kind: 'ai', level: 'feeder' }); m.start();
  const res = {}; let incoming = 0, swungFor = -1, shots = 0, t = 0;
  while (shots < 15 && t < 900) {
    const p = m.players[0];
    if ((m.phase === PHASE.RALLY && m.lastHitter === 1) || (m.phase === PHASE.POINT && offset > 0)) {
      if (p.win && swungFor !== incoming && m.t >= p.win.idealT + offset) { m.swing(0, 0.6, 0); swungFor = incoming; shots++; }
    }
    for (const e of m.update(1 / 120)) {
      if (e.type === 'timing') { res[e.result] = (res[e.result] || 0) + 1; if (e.replaces) res[e.replaces]--; }
      if (e.type === 'hit' && e.who === 1) incoming++;
    }
    t += 1 / 120;
  }
  const hit = (res.perfect || 0) + (res['early-hit'] || 0) + (res['late-hit'] || 0);
  console.log(`squash timing ${label}:`, res);
  check(shots >= 8, `${label}: bot barely swung`);
  // The ball can stay in reach a while in squash (it slows near the back), so a very late swing may
  // still connect: it must just never be graded on time.
  if (expectHit) check(hit >= shots * 0.8, `${label}: should connect`);
  else check(!res.perfect && !res['early-hit'] && (res.late || 0) + (res['late-hit'] || 0) >= shots * 0.8, `${label}: should be graded late`);
}

// 6. Replica and 7. reachability.
{
  const m = new SquashMatch({ seed: 9 });
  m.setPlayer(0, { kind: 'ai', level: 'hard' }); m.setPlayer(1, { kind: 'ai', level: 'hard' }); m.start();
  const rep = new SquashMatch({ replica: true });
  let maxErr = 0, since = 0;
  for (let i = 0; i < 120 * 60; i++) {
    let hit = false;
    for (const e of m.update(1 / 120)) if (e.type === 'hit') { hit = true; rep.applyHit(e); }
    if (++since >= 4) { rep.applySnapshot(JSON.parse(JSON.stringify(m.snapshot()))); since = 0; } else if (!hit) rep.update(1 / 120);
    if (m.phase === PHASE.RALLY) maxErr = Math.max(maxErr, Math.hypot(...m.shuttle.p.map((v, k) => v - rep.shuttle.p[k])));
  }
  console.log(`squash replica: max divergence ${(maxErr * 100).toFixed(2)} cm`);
  check(maxErr < 0.05, 'replica drifts');
}
for (const level of ['medium', 'hard']) {
  const m = new SquashMatch({ seed: 21 });
  m.setPlayer(0, { kind: 'phone' }); m.setPlayer(1, { kind: 'ai', level }); m.start();
  let incoming = 0, reached = 0, sawWin = false, swungFor = -1, served = null, t = 0;
  while (m.phase !== PHASE.OVER && t < 1500) {
    const p = m.players[0];
    if (m.phase === PHASE.SERVE && m.server === 0 && m.phaseT > 0.6 && served !== m.t - m.phaseT) { served = m.t - m.phaseT; m.swing(0, 0.6, 0.3); }
    if (m.phase === PHASE.RALLY && m.lastHitter === 1) {
      if (p.win) sawWin = true;
      if (p.win && swungFor !== m.rallyLen && m.t >= p.win.idealT) { swungFor = m.rallyLen; m.swing(0, 0.6, 0.3); }
    }
    for (const e of m.update(1 / 120)) {
      if (e.type === 'hit' && e.who === 1) incoming++;
      if ((e.type === 'hit' && e.who === 0 && !String(e.shot).startsWith('serve')) || (e.type === 'point' && m.lastHitter === 1)) { if (sawWin) reached++; sawWin = false; }
    }
    t += 1 / 120;
  }
  console.log(`squash reachability vs ${level}: ${reached}/${incoming}`);
  check(reached / incoming > 0.85, `${level}: can't reach enough shots`);
}

if (fail) { console.error(`\n${fail} check(s) failed`); process.exit(1); }
console.log('\nsquash checks passed');
