// Headless checks: solver fuzz + AI-vs-AI matches. Run: npm test
import { solveShot, predictPath, COURT } from '../public/shared/physics.js';
import { Match, PHASE } from '../public/shared/sim.js';

let fail = 0;
const check = (cond, msg) => { if (!cond) { fail++; console.error('FAIL', msg); } };

// 1. Solver fuzz: random contacts on +z side, random in-bounds targets on -z side.
let seed = 7; const r = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const types = ['smash', 'drive', 'clear', 'lift', 'drop', 'net'];
let ok = 0, fallback = 0, bad = 0, total = 4000;
for (let i = 0; i < total; i++) {
  const from = [(r() - 0.5) * 5.4, 0.3 + r() * 2.7, 0.3 + r() * 6.3];
  const tgt = { x: (r() - 0.5) * 2 * 2.4, z: -(0.4 + r() * 6.1) };
  const type = types[i % types.length];
  const s = solveShot(type, from, tgt);
  if (!s.ok) { fallback++; continue; }
  const path = predictPath(from, s.v, 8, 1);
  const end = path.at(-1).p;
  // Net clearance: height where z crosses 0.
  let netOk = true;
  for (let j = 1; j < path.length; j++) {
    if (path[j - 1].p[2] > 0 && path[j].p[2] <= 0) { netOk = path[j].p[1] > COURT.netHeight; break; }
  }
  const landErr = Math.hypot(end[0] - tgt.x, end[2] - tgt.z);
  if (netOk && landErr < 0.15) ok++; else { bad++; if (bad < 5) console.error('bad shot', type, from, tgt, 'land', end, 'netOk', netOk); }
}
console.log(`solver: ${ok}/${total} clean, ${fallback} fallback, ${bad} bad`);
check(bad === 0, 'solver produced shots that hit the net or missed target');
check(fallback / total < 0.03, 'too many solver fallbacks');

// 2. AI vs AI full games at each level.
for (const level of ['easy', 'medium', 'hard']) {
  const m = new Match({ seed: 42, target: 11 });
  m.setPlayer(0, { kind: 'ai', level });
  m.setPlayer(1, { kind: 'ai', level });
  m.start();
  const hits = [0, 0]; const reasons = {}; let rallies = 0, rallyTotal = 0, simT = 0;
  while (m.phase !== PHASE.OVER && simT < 3600) {
    for (const e of m.update(1 / 60)) {
      if (e.type === 'hit') hits[e.who]++;
      if (e.type === 'point') { reasons[e.reason] = (reasons[e.reason] || 0) + 1; rallies++; rallyTotal += e.rally; }
    }
    simT += 1 / 60;
  }
  console.log(`AI ${level}: score ${m.score.join('-')} winner P${m.winner + 1} rallies ${rallies} avg len ${(rallyTotal / rallies).toFixed(1)} hits ${hits} reasons`, reasons, `game time ${(simT / 60).toFixed(1)} min`);
  check(m.phase === PHASE.OVER, `${level} game did not finish`);
  check(hits[0] > 10 && hits[1] > 10, `${level}: one side barely hits`);
  check(rallyTotal / rallies > 2.5, `${level}: rallies too short`);
}

// 3. Human-timed swing: a "phone" player swinging when shuttle is in reach must return it.
{
  const m = new Match({ seed: 3 });
  m.setPlayer(0, { kind: 'phone' });
  m.setPlayer(1, { kind: 'ai', level: 'easy' });
  m.start();
  let returned = 0, chances = 0, simT = 0, armed = false;
  while (m.phase !== PHASE.OVER && simT < 1200) {
    const p = m.players[0], sh = m.shuttle;
    if (m.phase === PHASE.SERVE && m.server === 0 && m.phaseT > 0.6) m.swing(0, 0.6, 0);
    if (m.phase === PHASE.RALLY && m.lastHitter === 1) {
      const d = Math.hypot(sh.p[0] - p.x, sh.p[2] - p.z);
      if (!armed && sh.p[2] > 0) { armed = true; chances++; }
      if (armed && d < 0.9 && sh.p[1] < 2.4 && sh.p[1] > 0.3) m.swing(0, 0.6, 0.3);
    }
    for (const e of m.update(1 / 60)) if (e.type === 'hit' && e.who === 0 && e.shot !== 'serve-long' && e.shot !== 'serve-short') { returned++; armed = false; }
    if (m.phase !== PHASE.RALLY) armed = false;
    simT += 1 / 60;
  }
  console.log(`human timing bot: returned ${returned}/${chances} incoming shots, final ${m.score.join('-')}`);
  check(returned / chances > 0.8, 'well-timed human swings miss too often (auto-move or reach broken)');
}

// 4. Timing windows: swing at a fixed offset from the predicted ideal contact.
for (const [label, offset, expectHit] of [['on time', 0, true], ['80ms late (latency)', 0.08, true], ['350ms early', -0.35, false], ['400ms late', 0.4, false]]) {
  const m = new Match({ seed: 9, practice: true });
  m.setPlayer(0, { kind: 'phone' });
  m.setPlayer(1, { kind: 'ai', level: 'feeder' });
  m.start();
  const results = {}; let swungFor = -1, incoming = 0, shots = 0, simT = 0;
  while (shots < 20 && simT < 600) {
    const p = m.players[0];
    if ((m.phase === PHASE.RALLY && m.lastHitter === 1) || (m.phase === PHASE.POINT && offset > 0)) {
      // Predict the ideal moment once per incoming shot using a throwaway clone of the window logic.
      if (p.win && swungFor !== incoming && m.t >= p.win.idealT + offset) { m.swing(0, 0.6, 0); swungFor = incoming; shots++; }
      if (!p.win && offset < 0 && swungFor !== incoming) {
        // Early case: swing |offset| s before the shuttle is predicted to enter reach.
        const path = predictPath(m.shuttle.p, m.shuttle.v, 2, 1);
        const entry = path.find((q) => q.p[2] > 0 && Math.hypot(q.p[0] - p.tx, q.p[2] - p.tz) <= m.tune.reach && q.p[1] <= 3.05);
        if (entry && entry.t <= -offset) { m.swing(0, 0.6, 0); swungFor = incoming; shots++; }
      }
    }
    for (const e of m.update(1 / 120)) {
      if (e.type === 'timing') { results[e.result] = (results[e.result] || 0) + 1; if (e.replaces) results[e.replaces]--; }
      if (e.type === 'hit' && e.who === 1) incoming++;
    }
    simT += 1 / 120;
  }
  const hits = (results.perfect || 0) + (results['early-hit'] || 0) + (results['late-hit'] || 0);
  console.log(`timing ${label}:`, results);
  check(shots >= 10, `${label}: test bot barely swung (${shots})`);
  if (expectHit) check(hits >= shots * 0.8, `${label}: should connect`);
  else check(hits <= shots * 0.2 && (results.early || 0) + (results.late || 0) >= shots * 0.8, `${label}: should whiff with early/late feedback`);
  if (label === 'on time') check((results.perfect || 0) >= shots * 0.7, 'on-time swings should be perfect');
  check(m.score[0] === 0 && m.score[1] === 0, 'practice mode must not score');
}

// 5. A phone that never fires (bad threshold) must show up as "missed", not vanish.
{
  const m = new Match({ seed: 4, practice: true });
  m.setPlayer(0, { kind: 'phone' });
  m.setPlayer(1, { kind: 'ai', level: 'feeder' });
  m.start();
  const res = {};
  for (let i = 0; i < 120 * 60; i++) for (const e of m.update(1 / 120)) if (e.type === 'timing') res[e.result] = (res[e.result] || 0) + 1;
  console.log('never swings:', res);
  check((res.missed || 0) >= 10 && Object.keys(res).length === 1, 'silent phone should produce "missed" results');
}
// 6. Reach tuning must not boost the CPU.
{
  const m = new Match({ seed: 1, tune: { reach: 1.7 } });
  m.setPlayer(1, { kind: 'ai' });
  check(m.reachOf(m.players[1]) === 1.15 && m.reachOf({ kind: 'phone' }) === 1.7, 'reach tuning leaks to AI');
}

// 7. Timestamped swings: a swing that reaches the sim 150 ms late but carries its true time
//    must be judged on time; without the timestamp it is late.
for (const stamped of [true, false]) {
  const m = new Match({ seed: 9, practice: true });
  m.setPlayer(0, { kind: 'phone' });
  m.setPlayer(1, { kind: 'ai', level: 'feeder' });
  m.start();
  const res = {}; let pending = null, incoming = 0, swungFor = -1, simT = 0;
  while (incoming < 20 && simT < 600) {
    const p = m.players[0];
    if (m.phase === PHASE.RALLY && m.lastHitter === 1 && p.win && swungFor !== incoming && m.t >= p.win.idealT) {
      pending = { realAt: m.t, deliverAt: m.t + 0.15 }; swungFor = incoming;
    }
    if (pending && m.t >= pending.deliverAt) {
      m.swing(0, 0.6, 0, stamped ? pending.realAt : m.t); pending = null;
    }
    for (const e of m.update(1 / 120)) {
      if (e.type === 'timing') res[e.result] = (res[e.result] || 0) + 1;
      if (e.type === 'hit' && e.who === 1) incoming++;
    }
    simT += 1 / 120;
  }
  console.log(`150 ms delivery delay, ${stamped ? 'timestamped' : 'no timestamp'}:`, res);
  if (stamped) check((res.perfect || 0) >= 15, 'timestamped late-arriving swings should be perfect');
  else check((res.perfect || 0) <= 3, 'unstamped late-arriving swings should not be perfect');
}

// 8. Replica: snapshots at 30 Hz + local stepping must track the authoritative shuttle closely.
{
  const m = new Match({ seed: 2 });
  m.setPlayer(0, { kind: 'ai', level: 'hard' });
  m.setPlayer(1, { kind: 'ai', level: 'hard' });
  m.start();
  const rep = new Match({ replica: true });
  let maxErr = 0, sinceSnap = 0, hits = 0;
  for (let i = 0; i < 120 * 60; i++) {
    let hit = false;
    for (const e of m.update(1 / 120)) if (e.type === 'hit') { hits++; hit = true; rep.applyHit(e); }
    if (++sinceSnap >= 4) { rep.applySnapshot(JSON.parse(JSON.stringify(m.snapshot()))); sinceSnap = 0; }
    else if (!hit) rep.update(1 / 120); // a hit event is already the state at this tick
    if (m.phase === PHASE.RALLY) maxErr = Math.max(maxErr, Math.hypot(...m.shuttle.p.map((v, k) => v - rep.shuttle.p[k])));
  }
  console.log(`replica: ${hits} hits, max shuttle divergence ${(maxErr * 100).toFixed(2)} cm`);
  check(maxErr < 0.03, 'replica drifts from authoritative shuttle');
}

if (fail) { console.error(`\n${fail} check(s) failed`); process.exit(1); }
console.log('\nall checks passed');
