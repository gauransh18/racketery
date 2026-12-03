// Tennis + pickleball checks: shot/serve fuzz, rules, scoring, AI games, timing, replica, reach.
import { solveFloorShot, predictBall } from '../public/shared/ball/physics.js';
import { TennisMatch, PickleMatch } from '../public/shared/ball/court.js';
import { PHASE } from '../public/shared/sim.js';

let fail = 0;
const check = (c, m) => { if (!c) { fail++; console.error('FAIL', m); } };
let seed = 5; const r = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const firstContact = (env, from, s) => predictBall({ p: from.slice(), v: s.v.slice(), w: s.w.slice() }, env, 5, 1).flatMap((q) => q.contacts)[0];

for (const [name, M] of [['tennis', TennisMatch], ['pickleball', PickleMatch]]) {
  const C = M.CFG;
  // 1. Shot solver: first contact is the floor at the target (net cleared).
  {
    const types = Object.keys(C.depth);
    let clean = 0, bad = 0, n = 1500;
    for (let i = 0; i < n; i++) {
      const from = [(r() - 0.5) * 2 * C.court.halfWidth, C.hitMin + 0.1 + r() * (C.hitMax - C.hitMin - 0.2), C.court.halfLen * (0.3 + r() * 1.1)];
      const type = types[i % types.length];
      const [dMin, dMax] = C.depth[type];
      const tgt = { x: (r() - 0.5) * 2 * C.court.halfWidth * 0.85, z: -(dMin + r() * (dMax - dMin)) };
      const s = solveFloorShot(C.env, C.styles[type], from, tgt, 0.05, C.vMax);
      const c = firstContact(C.env, from, s);
      if (s.ok && c && c.type === 'floor' && Math.hypot(c.x - tgt.x, c.z - tgt.z) < 0.1) clean++;
      else { bad++; if (bad < 4) console.error(name, 'bad', type, from.map((v) => v.toFixed(2)), tgt, c, s.ok); }
    }
    console.log(`${name} solver: ${clean}/${n} clean`);
    check(bad / n < 0.01, `${name}: shots missing target or hitting the net`);
  }
  // 2. Serves land in the diagonal box.
  {
    let ok = 0, n = 300;
    for (let i = 0; i < n; i++) {
      const m = new M({ seed: i + 1 });
      m.setPlayer(0, { kind: 'phone' }); m.setPlayer(1, { kind: 'phone' });
      m.start();
      const sv = m.server;
      m.phaseT = 1; m.swing(sv, r(), (r() - 0.5) * 2);
      let res = null;
      for (let k = 0; k < 600 && !res; k++) for (const e of m.update(1 / 120)) if (e.type === 'bounce' || e.type === 'fault' || e.type === 'let') { res = e; }
      if (res && res.type === 'bounce' && m.serving === true) ok++;
    }
    console.log(`${name} serves: ${ok}/${n} in the box`);
    check(ok / n > 0.97, `${name}: serves not reliably legal`);
  }
  // 3. AI games finish with real rallies.
  for (const level of ['easy', 'medium', 'hard']) {
    const m = new M({ seed: 7 });
    m.setPlayer(0, { kind: 'ai', level }); m.setPlayer(1, { kind: 'ai', level });
    m.start();
    const hits = [0, 0], reasons = {}; let pts = 0, rl = 0, t = 0;
    while (m.phase !== PHASE.OVER && t < 3600) {
      for (const e of m.update(1 / 60)) {
        if (e.type === 'hit') hits[e.who]++;
        if (e.type === 'point') { pts++; rl += e.rally; reasons[e.reason] = (reasons[e.reason] || 0) + 1; }
      }
      t += 1 / 60;
    }
    console.log(`${name} AI ${level}: ${m.score.join('-')} in ${(t / 60).toFixed(1)} min, ${pts} points, avg rally ${(rl / pts).toFixed(1)}`, reasons);
    check(m.phase === PHASE.OVER, `${name} ${level}: game did not finish`);
    check(rl / pts > 2.5, `${name} ${level}: rallies too short`);
    check((reasons['into the net'] || 0) < pts * 0.25, `${name} ${level}: too many net errors`);
  }
  // 4. Timing windows with the feeder.
  for (const [label, offset, expectHit] of [['on time', 0, true], ['70 ms late', 0.07, true], ['400 ms late', 0.4, false]]) {
    const m = new M({ seed: 3, practice: true });
    m.setPlayer(0, { kind: 'phone' }); m.setPlayer(1, { kind: 'ai', level: 'feeder' });
    m.start();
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
    console.log(`${name} timing ${label}:`, res);
    check(shots >= 8, `${name} ${label}: bot barely swung`);
    if (expectHit) check(hit >= shots * 0.8, `${name} ${label}: should connect`); else check(hit <= shots * 0.2, `${name} ${label}: should miss`);
    if (label === 'on time') check((res.perfect || 0) >= shots * 0.7, `${name}: on-time swings should be perfect`);
  }
  // 5. Replica tracks the authoritative ball.
  {
    const m = new M({ seed: 9 });
    m.setPlayer(0, { kind: 'ai', level: 'hard' }); m.setPlayer(1, { kind: 'ai', level: 'hard' });
    m.start();
    const rep = new M({ replica: true });
    let maxErr = 0, since = 0;
    for (let i = 0; i < 120 * 60; i++) {
      let hit = false;
      for (const e of m.update(1 / 120)) if (e.type === 'hit') { hit = true; rep.applyHit(e); }
      if (++since >= 4) { rep.applySnapshot(JSON.parse(JSON.stringify(m.snapshot()))); since = 0; } else if (!hit) rep.update(1 / 120);
      if (m.phase === PHASE.RALLY) maxErr = Math.max(maxErr, Math.hypot(...m.shuttle.p.map((v, k) => v - rep.shuttle.p[k])));
    }
    console.log(`${name} replica: max divergence ${(maxErr * 100).toFixed(2)} cm`);
    check(maxErr < 0.05, `${name}: replica drifts`);
  }
  // 6. Reachability: a human-speed player can get to the CPU's shots.
  for (const level of ['medium', 'hard']) {
    const m = new M({ seed: 21 });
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
    console.log(`${name} reachability vs ${level}: ${reached}/${incoming}`);
    check(reached / incoming > 0.85, `${name} ${level}: can't reach enough shots`);
  }
}

// Rules specific to each sport.
{
  // Tennis scoring: 0-15-30-40, deuce, advantage, game; serve changes every game.
  const m = new TennisMatch({ seed: 1, target: 3 });
  m.setPlayer(0, { kind: 'phone' }); m.setPlayer(1, { kind: 'phone' }); m.start();
  const s0 = m.server;
  const labels = [];
  for (const w of [0, 0, 1, 0, 1, 1, 0, 1, 0, 0]) { m.phase = PHASE.RALLY; m.awardPoint(w, 'test'); labels.push(m.scoreLabel()); }
  check(labels.slice(0, 6).join('|') === '15 – 0|30 – 0|30 – 15|40 – 15|40 – 30|Deuce', `tennis labels: ${labels.join('|')}`);
  check(m.score[0] === 1 && m.server !== s0, 'tennis: game won after advantage, serve changes');
  // Pickleball: two-bounce rule and kitchen.
  const p = new PickleMatch({ seed: 1 });
  p.rallyLen = 2; p.serving = false;
  check(!p.volleyAllowedAt(0, 4), 'pickleball: the return must bounce (no volley on the third shot\'s incoming ball)');
  p.rallyLen = 3;
  check(p.volleyAllowedAt(0, 4) && !p.volleyAllowedAt(0, 1.5), 'pickleball: volleys allowed after two bounces, never from the kitchen');
}

if (fail) { console.error(`\n${fail} check(s) failed`); process.exit(1); }
console.log('\ncourt sports checks passed');
