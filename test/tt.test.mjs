// Table tennis checks: solver + serve fuzz, each rule, AI games, timing windows, replica sync.
import { solveTTShot, solveTTServe, predictBall, TABLE, NET_TOP } from '../public/shared/tt/physics.js';
import { TTMatch } from '../public/shared/tt/sim.js';
import { PHASE } from '../public/shared/sim.js';

let fail = 0;
const check = (c, m) => { if (!c) { fail++; console.error('FAIL', m); } };
let seed = 11; const r = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const contactsOf = (from, s) => predictBall({ p: from.slice(), v: s.v.slice(), w: s.w.slice() }, 3).flatMap((q) => q.contacts);

// 1. Rally shot solver: first contact is the table at the target, net cleared.
{
  const types = ['drive', 'smash', 'block', 'push'];
  let clean = 0, fb = 0, bad = 0, n = 3000;
  for (let i = 0; i < n; i++) {
    const from = [(r() - 0.5) * 1.8, TABLE.height + 0.08 + r() * 0.9, TABLE.halfLen - 0.1 + r() * 1.0];
    const tgt = { x: (r() - 0.5) * 2 * 0.65, z: -(0.25 + r() * 1.05) };
    const type = types[i % 4];
    const s = solveTTShot(type, from, tgt);
    if (!s.ok) { fb++; continue; }
    const c = contactsOf(from, s)[0];
    if (c && c.type === 'table' && Math.hypot(c.x - tgt.x, c.z - tgt.z) < 0.05) clean++;
    else { bad++; if (bad < 4) console.error('bad', type, from.map((v) => v.toFixed(2)), tgt, c); }
  }
  console.log(`tt solver: ${clean}/${n} clean, ${fb} fallback, ${bad} bad`);
  check(bad === 0, 'shots that hit the net or miss their target');
  check(fb / n < 0.03, 'too many solver fallbacks');
}

// 2. Serve: own half first, then the opponent's half, never the net.
{
  let legal = 0, n = 600;
  for (let i = 0; i < n; i++) {
    const sv = i % 2 === 0 ? 1 : -1;
    const from = [(r() - 0.5) * 1.0, TABLE.height + 0.32, sv * (TABLE.halfLen + 0.12)];
    const long = r() < 0.5;
    const tgt = { x: (r() - 0.5) * 1.1, z: -sv * (long ? 1.15 : 0.45) };
    const s = solveTTServe(from, tgt, long);
    const [c1, c2] = contactsOf(from, s);
    if (s.ok && c1?.type === 'table' && Math.sign(c1.z) === sv && c2?.type === 'table' && Math.sign(c2.z) === -sv) legal++;
  }
  console.log(`tt serves: ${legal}/${n} legal`);
  check(legal / n > 0.98, 'serves not reliably legal');
}

// 3. Rules, one at a time, by injecting contacts.
function rally(server = 0) {
  const m = new TTMatch({ seed: 1 });
  m.setPlayer(0, { kind: 'phone' }); m.setPlayer(1, { kind: 'phone' });
  m.start(); m.server = server; m.firstServer = server; m.setupServe();
  return m;
}
const lastPoint = (m) => m.events.filter((e) => e.type === 'point').at(-1);
const T = (z) => ({ type: 'table', x: 0, z }), F = { type: 'floor', x: 0, z: 0 }, N = { type: 'net', x: 0, z: 0 };
function served(m) { m.phase = PHASE.RALLY; m.lastHitter = m.server; m.serving = true; m.shuttle.stage = 0; m.shuttle.bounces = 0; }
{
  let m = rally(0); served(m); m.onContact(T(-0.5));
  check(lastPoint(m)?.winner === 1 && lastPoint(m)?.reason === 'fault', 'serve landing on receiver half first is a fault');
  m = rally(0); served(m); m.onContact(T(0.5)); m.onContact(T(0.6));
  check(lastPoint(m)?.winner === 1, 'serve bouncing twice on own half is a fault');
  m = rally(0); served(m); m.onContact(T(0.5)); m.onContact(N); m.onContact(T(-0.5));
  check(m.events.some((e) => e.type === 'let') && !lastPoint(m), 'net serve that lands legally is a let');
  m = rally(0); served(m); m.onContact(T(0.5)); m.onContact(T(-0.5)); m.onContact(T(-0.9));
  check(lastPoint(m)?.winner === 0, 'receiver letting it bounce twice loses the point');
  m = rally(0); served(m); m.onContact(T(0.5)); m.onContact(T(-0.5)); m.onContact(F);
  check(lastPoint(m)?.winner === 0, 'ball bouncing then hitting the floor is the hitter\'s point');
  m = rally(0); m.phase = PHASE.RALLY; m.lastHitter = 1; m.serving = false; m.onContact(F);
  check(lastPoint(m)?.winner === 0 && lastPoint(m)?.reason === 'out', 'no table contact is out');
  m = rally(0); m.phase = PHASE.RALLY; m.lastHitter = 1; m.serving = false; m.onContact(N); m.onContact(T(-0.3));
  check(lastPoint(m)?.winner === 0 && lastPoint(m)?.reason === 'into the net', 'into the net, dropping on own half');
  // No volleys: not hittable before it bounces on your half.
  m = rally(0); m.phase = PHASE.RALLY; m.lastHitter = 1; m.serving = false; m.shuttle.bounces = 0;
  m.shuttle.p = [m.players[0].x, TABLE.height + 0.3, m.players[0].z - 0.3];
  check(!m.inReach(m.players[0]), 'ball must bounce before it can be hit');
  m.shuttle.bounces = 1;
  check(m.inReach(m.players[0]), 'ball is hittable after its bounce');
  // Serve rotation: every 2 points, every point from 10-10; win by 2 with no cap.
  m = rally(0); const servers = [];
  for (const sc of [[0, 0], [1, 0], [1, 1], [2, 1], [10, 9], [10, 10], [11, 10], [11, 11]]) { m.score = sc; servers.push(m.nextServer()); }
  check(servers.join('') === '00111010', `serve rotation wrong: ${servers.join('')}`);
  m.score = [11, 10]; check(!m.gameWon(), '11-10 is not a win');
  m.score = [25, 23]; check(m.gameWon(), '25-23 is a win (no cap)');
}

// 4. AI vs AI games finish with real rallies.
for (const level of ['easy', 'medium', 'hard']) {
  const m = new TTMatch({ seed: 7, target: 11 });
  m.setPlayer(0, { kind: 'ai', level }); m.setPlayer(1, { kind: 'ai', level });
  m.start();
  const hits = [0, 0], reasons = {}; let pts = 0, rl = 0, simT = 0, lets = 0;
  while (m.phase !== PHASE.OVER && simT < 3600) {
    for (const e of m.update(1 / 60)) {
      if (e.type === 'hit') hits[e.who]++;
      if (e.type === 'let') lets++;
      if (e.type === 'point') { pts++; rl += e.rally; reasons[e.reason] = (reasons[e.reason] || 0) + 1; }
    }
    simT += 1 / 60;
  }
  console.log(`tt AI ${level}: ${m.score.join('-')} in ${(simT / 60).toFixed(1)} min, avg rally ${(rl / pts).toFixed(1)}, hits ${hits}, lets ${lets}`, reasons);
  check(m.phase === PHASE.OVER, `${level}: game did not finish`);
  check(rl / pts > 2.5, `${level}: rallies too short`);
  check(hits[0] > 10 && hits[1] > 10, `${level}: one side barely hits`);
}

// 5. Timing windows with the practice feeder.
for (const [label, offset, expectHit] of [['on time', 0, true], ['60 ms late', 0.06, true], ['300 ms late', 0.3, false]]) {
  const m = new TTMatch({ seed: 5, practice: true });
  m.setPlayer(0, { kind: 'phone' }); m.setPlayer(1, { kind: 'ai', level: 'feeder' });
  m.start();
  const res = {}; let incoming = 0, swungFor = -1, shots = 0, simT = 0;
  while (shots < 20 && simT < 600) {
    const p = m.players[0];
    if ((m.phase === PHASE.RALLY && m.lastHitter === 1) || (m.phase === PHASE.POINT && offset > 0)) {
      if (p.win && swungFor !== incoming && m.t >= p.win.idealT + offset) { m.swing(0, 0.6, 0); swungFor = incoming; shots++; }
    }
    for (const e of m.update(1 / 120)) {
      if (e.type === 'timing') { res[e.result] = (res[e.result] || 0) + 1; if (e.replaces) res[e.replaces]--; }
      if (e.type === 'hit' && e.who === 1) incoming++;
    }
    simT += 1 / 120;
  }
  const hit = (res.perfect || 0) + (res['early-hit'] || 0) + (res['late-hit'] || 0);
  console.log(`tt timing ${label}:`, res);
  check(shots >= 10, `${label}: bot barely swung`);
  if (expectHit) check(hit >= shots * 0.8, `${label}: should connect`); else check(hit <= shots * 0.2, `${label}: should miss`);
  if (label === 'on time') check((res.perfect || 0) >= shots * 0.7, 'on-time swings should be perfect');
}

// 6. Replica tracks the authoritative ball (bounces, spin) closely.
{
  const m = new TTMatch({ seed: 3 });
  m.setPlayer(0, { kind: 'ai', level: 'hard' }); m.setPlayer(1, { kind: 'ai', level: 'hard' });
  m.start();
  const rep = new TTMatch({ replica: true });
  let maxErr = 0, since = 0, hits = 0;
  for (let i = 0; i < 120 * 60; i++) {
    let hit = false;
    for (const e of m.update(1 / 120)) if (e.type === 'hit') { hits++; hit = true; rep.applyHit(e); }
    if (++since >= 4) { rep.applySnapshot(JSON.parse(JSON.stringify(m.snapshot()))); since = 0; } else if (!hit) rep.update(1 / 120);
    if (m.phase === PHASE.RALLY) maxErr = Math.max(maxErr, Math.hypot(...m.shuttle.p.map((v, k) => v - rep.shuttle.p[k])));
  }
  console.log(`tt replica: ${hits} hits, max divergence ${(maxErr * 100).toFixed(2)} cm`);
  check(maxErr < 0.02, 'replica drifts from the authoritative ball');
}

// 7. A human at auto-move speed must be able to reach the CPU's shots (else no window ever opens).
for (const level of ['medium', 'hard']) {
  const m = new TTMatch({ seed: 21, target: 11 });
  m.setPlayer(0, { kind: 'phone' }); m.setPlayer(1, { kind: 'ai', level }); m.start();
  let incoming = 0, reached = 0, sawWin = false, swungFor = -1, served = null, t = 0;
  while (m.phase !== PHASE.OVER && t < 1800) {
    const p = m.players[0];
    if (m.phase === PHASE.SERVE && m.server === 0 && m.phaseT > 0.6 && served !== m.t - m.phaseT) { served = m.t - m.phaseT; m.swing(0, 0.6, 0.3); }
    if (m.phase === PHASE.RALLY && m.lastHitter === 1) {
      if (p.win) sawWin = true;
      if (p.win && swungFor !== m.rallyLen && m.t >= p.win.idealT) { swungFor = m.rallyLen; m.swing(0, 0.6, 0.3); }
    }
    for (const e of m.update(1 / 120)) {
      if (e.type === 'hit' && e.who === 1) incoming++;
      if ((e.type === 'hit' && e.who === 0) || e.type === 'point') { if (sawWin) reached++; sawWin = false; }
    }
    t += 1 / 120;
  }
  console.log(`tt reachability vs ${level}: ${reached}/${incoming}`);
  check(reached / incoming > 0.85, `${level}: human-speed player can't reach enough shots`);
}

if (fail) { console.error(`\n${fail} check(s) failed`); process.exit(1); }
console.log('\ntable tennis checks passed');
