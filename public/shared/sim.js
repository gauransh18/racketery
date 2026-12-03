// Match simulation: rally state machine, scoring, auto-movement, hit detection, AI.
// Pure ES module (no DOM, no Three.js) so a Node server can run it authoritatively later.
import { COURT, DT, stepShuttle, predictPath, solveShot, isIn } from './physics.js';

export const PHASE = { LOBBY: 'lobby', SERVE: 'serve', RALLY: 'rally', POINT: 'point', OVER: 'over' };

const BASE_Z = 3.9;          // ready position depth
const MIN_H = 0.12, MAX_H = 3.05;
const POINT_PAUSE = 2.2;
const MAX_REWIND = 0.25;     // s: furthest back a timestamped (online) swing may be judged
// Hit-window feel. Tunable per match (host tuning panel).
export const DEFAULT_TUNE = {
  early: 0.22,    // s an early swing stays live waiting for the shuttle to reach you
  late: 0.12,     // s after the shuttle leaves reach that a late swing still connects (absorbs phone latency)
  reach: 1.15,    // m horizontal reach from body centre
  perfect: 0.07,  // s either side of the ideal contact moment that counts as "perfect"
};
export const AI_LEVELS = {
  easy:   { speed: 4.6, react: 0.32, aimErr: 0.75, miss: 0.16, smash: 0.25, power: 0.55 },
  medium: { speed: 5.4, react: 0.22, aimErr: 0.45, miss: 0.07, smash: 0.5, power: 0.75 },
  hard:   { speed: 6.3, react: 0.14, aimErr: 0.25, miss: 0.025, smash: 0.75, power: 0.92 },
  // Practice partner: never misses, never smashes, keeps it in the middle of your court.
  feeder: { speed: 7.5, react: 0.1, aimErr: 0.55, miss: 0, smash: 0, power: 0.6 },
};

export const side = (slot) => (slot === 0 ? 1 : -1);    // sign of z for this player's half
export const rightX = (slot) => (slot === 0 ? 1 : -1);  // world x of this player's right hand side

export function rand(seed) {
  // Small deterministic PRNG so a server and clients can share outcomes if needed.
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

// Badminton match. Other sports extend this class: the swing judging, timestamped
// (lag-compensated) swings, timing verdicts, replica mode and snapshots live here and are
// shared. Subclasses override the sport-specific hooks (flight, rules, shots, AI, reach).
export class Match {
  static SPORT = 'badminton';
  static TUNE = DEFAULT_TUNE;
  static AI_LEVELS = AI_LEVELS;
  get baseZ() { return BASE_Z; }          // ready position depth
  get pointPause() { return POINT_PAUSE; }
  get humanSpeed() { return 6.2; }        // humans get generous auto-movement; timing is the skill
  // Which way along z this player faces / which half they defend (+1 or -1). Sports where both
  // players share one side (squash) return +1 for both.
  facing(slot) { return side(slot); }
  readyPos(slot) { return { x: 0, z: side(slot) * this.baseZ }; }
  // Is the shuttle/ball on its way to this player (for hit cues)?
  incomingFor(slot) {
    return this.phase === PHASE.RALLY && this.lastHitter === 1 - slot && Math.sign(this.shuttle.p[2]) === this.facing(slot);
  }
  // Middle of the scoreboard (sports with game/point scoring override this).
  scoreLabel() { return `to ${this.target}`; }
  aiLevel(p) { const L = this.constructor.AI_LEVELS; return L[p.level] || L.medium; }

  constructor(opts = {}) {
    this.sport = this.constructor.SPORT;
    this.target = opts.target || 11;
    this.practice = !!opts.practice;
    // Replica: a client-side copy that only moves things (physics, running) between
    // authoritative snapshots. No AI, no hit decisions, no scoring.
    this.replica = !!opts.replica;
    this.tune = { ...this.constructor.TUNE, ...(opts.tune || {}) };
    this.rng = rand(opts.seed || Date.now());
    this.players = [0, 1].map((slot) => ({
      slot,
      kind: 'ai',          // 'phone' | 'keyboard' | 'ai'
      name: slot === 0 ? 'P1' : 'P2',
      hand: 'R',
      level: 'medium',
      x: 0, z: 0, tx: 0, tz: 0,
      speed: 6.2,
      swingAt: -9,         // sim time of the latest live swing
      swing: null,         // {power, aim}
      lastSwingAnim: -9,   // for renderer
      ai: null,
      win: null,           // contact window for the incoming shot: {enter, last, idealT}
    }));
    for (const p of this.players) { const r = this.readyPos(p.slot); p.x = p.tx = r.x; p.z = p.tz = r.z; }
    if (opts.players) opts.players.forEach((p, i) => Object.assign(this.players[i], p));
    this.score = [0, 0];
    this.server = 0;
    this.phase = PHASE.LOBBY;
    this.phaseT = 0;
    this.t = 0;
    this.shuttle = { p: [0, 1, this.baseZ], v: [0, 0, 0], held: true }; // the shuttle, or the ball
    this.lastHitter = -1;
    this.lastShot = null;
    this.rallyLen = 0;
    this.winner = -1;
    this.events = [];
    this.acc = 0;
  }

  // ---------- public API ----------
  setPlayer(slot, props) {
    Object.assign(this.players[slot], props);
    const p = this.players[slot];
    p.speed = p.kind === 'ai' ? this.aiLevel(p).speed : this.humanSpeed;
  }

  start() {
    this.score = [0, 0];
    this.winner = -1;
    this.server = this.practice ? 1 : this.rng() < 0.5 ? 0 : 1;
    this.firstServer = this.server;
    this.players.forEach((p) => this.setPlayer(p.slot, {}));
    this.setupServe();
  }

  // Human (or AI) swing. power 0..1, aim -1 (player's left) .. 1 (player's right).
  // `at` is when the swing really happened, in sim time. Online play passes a past moment
  // (arrival minus the player's network delay) so lag doesn't turn good swings into late ones.
  swing(slot, power, aim = 0, at = this.t) {
    if (this.replica) return;
    const p = this.players[slot];
    p.swingAt = clamp(at, this.t - MAX_REWIND, this.t);
    p.swing = { power: clamp(power, 0, 1), aim: clamp(aim, -1, 1) };
    p.lastSwingAnim = this.t;
    if (this.phase === PHASE.SERVE) { this.tryServe(slot); return; }
    if (this.phase !== PHASE.RALLY) {
      // Swinging just after the shuttle hit the floor still deserves a "too late".
      if (this.phase === PHASE.POINT && p.win && p.swingAt - p.win.last < 0.8) { this.timing(slot, 'late', p.swingAt - p.win.idealT, 'missed'); p.win = null; }
      p.swing = null;
      return;
    }
    if (this.lastHitter === slot) { p.swing = null; return; }   // already hit this one
    this.trackWindow(p);
    this.resolveSwing(p);
  }

  tryServe(slot) {
    const p = this.players[slot];
    if (slot === this.server && this.phaseT >= 0.4) this.serveShot(slot, p.swing);
    p.swing = null;
  }

  // Judge a pending swing against this shot's contact window. Returns true once settled.
  resolveSwing(p) {
    const at = p.swingAt, w = p.win;
    if (!w) {
      // Shuttle not in reach yet: an early swing waits a little in case it arrives.
      if (this.t - at <= this.tune.early) return false;
      this.timing(p.slot, 'early', -this.tune.early);
      p.swing = null;
      return true;
    }
    if (at > w.last + this.tune.late) {          // shuttle had already gone past
      this.timing(p.slot, 'late', at - w.idealT);
      p.swing = null;
      return true;
    }
    if (at < w.enter - this.tune.early) {        // swung long before it arrived
      this.timing(p.slot, 'early', at - w.idealT);
      p.swing = null;
      return true;
    }
    this.contact(p.slot, Math.max(at, w.enter));
    return true;
  }

  // Advance by real dt; runs fixed steps. Returns events since last call.
  update(dt) {
    this.acc += Math.min(dt, 0.1);
    while (this.acc >= DT) {
      this.acc -= DT;
      this.step();
    }
    const ev = this.events;
    this.events = [];
    return ev;
  }

  // ---------- internals ----------
  emit(e) { this.events.push({ ...e, t: this.t }); }

  setupServe() {
    this.phase = PHASE.SERVE;
    this.phaseT = 0;
    this.lastHitter = -1;
    this.rallyLen = 0;
    const s = this.server, r = 1 - s;
    const even = this.score[s] % 2 === 0;
    const court = even ? 1 : -1; // +1 right court, -1 left court (from the server's view)
    const sp = this.players[s], rp = this.players[r];
    sp.x = sp.tx = rightX(s) * court * 1.1;
    sp.z = sp.tz = side(s) * 2.6;
    // Diagonal: receiver's same-named court is on the opposite world x.
    rp.x = rp.tx = rightX(r) * court * 1.1;
    rp.z = rp.tz = side(r) * 3.4;
    for (const p of this.players) { p.swing = null; p.swingAt = -9; p.ai = null; p.win = null; p.judged = false; }
    this.shuttle.held = true;
    this.shuttle.v = [0, 0, 0];
    this.placeHeldShuttle();
    this.serveCourt = court;
    this.emit({ type: 'serve', server: s, court });
  }

  placeHeldShuttle() {
    const sp = this.players[this.server];
    this.shuttle.p = [sp.x + rightX(this.server) * 0.35, 1.0, sp.z - side(this.server) * 0.45];
  }

  step() {
    this.t += DT;
    this.phaseT += DT;
    const sh = this.shuttle;

    if (this.replica) {
      if (this.phase === PHASE.SERVE) this.placeHeldShuttle();
      else if (!sh.held && sh.p[1] > 0) this.flyShuttle();
      this.movePlayers();
      return;
    }

    if (this.phase === PHASE.SERVE) {
      this.placeHeldShuttle();
      for (const p of this.players) this.aiThink(p);
      this.movePlayers();
      return;
    }

    if (this.phase === PHASE.POINT) {
      if (!sh.held && sh.p[1] > 0) this.flyShuttle();
      this.movePlayers();
      if (this.phaseT > this.pointPause) {
        if (this.winner >= 0) { this.phase = PHASE.OVER; this.phaseT = 0; this.emit({ type: 'over', winner: this.winner }); }
        else this.setupServe();
      }
      return;
    }

    if (this.phase !== PHASE.RALLY) { this.movePlayers(); return; }

    this.flyShuttle();
    if (this.phase !== PHASE.RALLY) { this.movePlayers(); return; } // the point just ended: no more hits
    for (const p of this.players) {
      this.trackWindow(p);
      this.aiThink(p);
      if (p.swing) this.resolveSwing(p);
    }
    this.movePlayers();
  }

  flyShuttle() {
    const sh = this.shuttle;
    const zPrev = sh.p[2];
    stepShuttle(sh.p, sh.v);
    // Net collision: crossing z = 0 below the tape.
    if (this.phase === PHASE.RALLY && Math.sign(zPrev) !== Math.sign(sh.p[2]) && zPrev !== 0
        && sh.p[1] < COURT.netHeight && Math.abs(sh.p[0]) < COURT.halfWidthDoubles + 0.1) {
      sh.p[2] = zPrev > 0 ? 0.02 : -0.02;
      sh.v = [sh.v[0] * 0.2, Math.min(sh.v[1], 0) * 0.3, -sh.v[2] * 0.08];
      if (!this.replica) this.emit({ type: 'net' });
    }
    if (sh.p[1] <= 0) {
      sh.p[1] = 0;
      if (this.phase === PHASE.RALLY && !this.replica) this.onLand();
      sh.v = [0, 0, 0];
    }
  }

  onLand() {
    const [x, , z] = this.shuttle.p;
    const inBounds = isIn(x, z);
    const hitter = this.lastHitter;
    const landedSide = z >= 0 ? 0 : 1;
    let winner, reason;
    if (hitter < 0) { winner = 1 - landedSide; reason = 'fault'; }
    else if (inBounds && landedSide !== hitter) { winner = hitter; reason = this.lastShot === 'smash' ? 'smash winner' : 'winner'; }
    else if (landedSide === hitter) { winner = 1 - hitter; reason = 'into the net'; }
    else { winner = 1 - hitter; reason = 'out'; }
    this.emit({ type: 'land', x, z, in: inBounds });
    if (hitter >= 0) {
      const r = this.players[1 - hitter];
      // Receiver could have hit it and no swing registered at all: surface that.
      if (r.win && !r.judged) this.timing(r.slot, 'missed', 0);
    }
    this.awardPoint(winner, reason);
  }

  awardPoint(winner, reason) {
    if (this.practice) this.server = 1;     // the feeder always restarts; no score
    else { this.score[winner]++; this.server = this.nextServer(winner); }
    this.phase = PHASE.POINT;
    this.phaseT = 0;
    if (!this.practice && this.gameWon()) this.winner = this.score[0] > this.score[1] ? 0 : 1;
    this.emit({ type: 'point', winner, reason, score: [...this.score], rally: this.rallyLen });
    for (const p of this.players) { const r = this.readyPos(p.slot); p.tx = r.x; p.tz = r.z; }
  }

  // Badminton: rally winner serves; first to target, win by 2, capped at target + 9.
  nextServer(winner) { return winner; }
  gameWon() {
    const [a, b] = this.score, cap = this.target + 9;
    return (a >= this.target || b >= this.target) && (Math.abs(a - b) >= 2 || a === cap || b === cap);
  }

  inReach(p) {
    const sh = this.shuttle;
    if (Math.sign(sh.p[2]) !== side(p.slot)) return false;
    const horiz = Math.hypot(sh.p[0] - p.x, sh.p[2] - p.z);
    return horiz <= this.reachOf(p) && sh.p[1] >= MIN_H && sh.p[1] <= MAX_H;
  }

  // Tuning helps humans only; the CPU keeps the default reach.
  reachOf(p) { return p.kind === 'ai' ? this.constructor.TUNE.reach : this.tune.reach; }

  // Track when the incoming shuttle is hittable and predict the ideal contact moment.
  trackWindow(p) {
    if (this.lastHitter < 0 || this.lastHitter === p.slot) return;
    if (!this.inReach(p)) return;
    if (p.win) { p.win.last = this.t; return; }
    const sh = this.shuttle;
    const hPref = sh.p[1] > 2.0 ? 2.5 : 1.25;
    let bestT = 0, bestD = Infinity;
    for (const s of predictPath(sh.p, sh.v, 1.2, 1)) {
      const horiz = Math.hypot(s.p[0] - p.x, s.p[2] - p.z);
      if (horiz > this.reachOf(p) || s.p[1] < MIN_H || s.p[1] > MAX_H) break;
      const d = horiz * 0.5 + Math.abs(s.p[1] - hPref);
      if (d < bestD) { bestD = d; bestT = s.t; }
    }
    p.win = { enter: this.t, last: this.t, idealT: this.t + bestT };
  }

  // `replaces`: this result supersedes an earlier one for the same shot (a "missed" that turns out to be "late").
  timing(slot, result, offset, replaces = null) {
    if (this.players[slot].kind === 'ai') return;
    this.players[slot].judged = true;   // one verdict per incoming shot
    this.emit({ type: 'timing', who: slot, result, ms: Math.round(offset * 1000), replaces });
  }

  // Shot creation. `at`: the moment of contact used for timing quality.
  contact(slot, at = this.t) {
    const p = this.players[slot];
    const sh = this.shuttle;
    let quality;
    if (p.kind === 'ai' || !p.win) {
      // Geometry: how close to the sweet spot (in front, chest-to-head height).
      const horiz = Math.hypot(sh.p[0] - p.x, sh.p[2] - p.z);
      const sweetH = sh.p[1] > 2.0 ? 2.5 : 1.3;
      quality = clamp(1 - horiz / this.reachOf(p) * 0.6 - Math.abs(sh.p[1] - sweetH) * 0.25, 0, 1);
    } else {
      // Humans: timing against the ideal contact moment.
      const off = at - p.win.idealT;
      const a = Math.abs(off);
      quality = a <= this.tune.perfect ? 1 : clamp(1 - (a - this.tune.perfect) / 0.3, 0.2, 0.95);
      this.timing(slot, a <= this.tune.perfect ? 'perfect' : off < 0 ? 'early-hit' : 'late-hit', off);
    }
    const { power, aim } = p.swing;
    p.swing = null;
    this.rallyShot(slot, power, aim, quality);
  }

  serveShot(slot, { power, aim }) {
    const r = 1 - slot;
    const long = power >= 0.45;
    // Receiver's service court sits diagonally across: world x sign = rightX(r) * serveCourt.
    const cx = rightX(r) * this.serveCourt;
    const rawX = cx * 1.3 + aim * rightX(slot) * 0.7;       // aim is in the server's own left/right
    const tx = cx * clamp(rawX * cx, 0.35, 2.3);            // stay inside that service court
    const tz = side(r) * (long ? 6.1 : COURT.shortService + 0.45);
    const from = this.shuttle.p.slice();
    const shot = solveShot(long ? 'serveLong' : 'serveShort', from, { x: tx, z: tz });
    this.launch(slot, shot, long ? 'serve-long' : 'serve-short', power);
  }

  rallyShot(slot, power, aim, quality) {
    const sh = this.shuttle;
    const h = sh.p[1];
    const distNet = Math.abs(sh.p[2]);
    let type;
    if (h > 2.15 && power > 0.72) type = 'smash';
    else if (power > 0.38) type = h > 1.9 ? 'clear' : h > 0.95 ? 'drive' : 'lift';
    else type = distNet < 2.6 ? 'net' : 'drop';

    const opp = 1 - slot;
    let depth;
    switch (type) {
      case 'smash': depth = 3.0 + power * 2.2; break;
      case 'clear': depth = 5.2 + power * 1.1; break;
      case 'lift':  depth = 5.0 + power * 1.3; break;
      case 'drive': depth = 3.6 + power * 2.0; break;
      case 'drop':  depth = 1.1 + power * 1.6; break;
      default:      depth = 0.45 + power * 1.5;
    }
    // Aim is in the hitter's frame (their right = +1); convert to world x.
    let tx = aim * rightX(slot) * COURT.halfWidth * 0.82;
    // Sloppy contact spreads the shot; overhit clears/lifts can sail long.
    const err = (1 - quality) * 0.9;
    tx += (this.rng() - 0.5) * 2 * err;
    depth += (this.rng() - 0.5) * 2 * err * 0.8;
    if ((type === 'clear' || type === 'lift') && power > 0.96) depth += 0.6 * this.rng();
    const tz = side(opp) * depth;
    const shot = solveShot(type, sh.p.slice(), { x: tx, z: tz });
    this.launch(slot, shot, type, power);
  }

  launch(slot, shot, type, power) {
    const sh = this.shuttle;
    sh.held = false;
    sh.v = shot.v.slice();
    this.lastHitter = slot;
    this.lastShot = type;
    this.rallyLen++;
    if (this.phase === PHASE.SERVE) { this.phase = PHASE.RALLY; this.phaseT = 0; }
    this.emit({ type: 'hit', who: slot, shot: type, power, speed: Math.hypot(...shot.v), p: sh.p.slice(), v: sh.v.slice(), ...this.hitExtra() });
    // Hitter recovers to base; receiver runs to intercept.
    const me = this.players[slot];
    const r = this.readyPos(slot); me.tx = r.x; me.tz = r.z;
    for (const q of this.players) { q.win = null; q.judged = false; }
    this.planIntercept(1 - slot);
  }

  // Choose where the receiver should meet the shuttle along its predicted path.
  planIntercept(slot) {
    const p = this.players[slot];
    const path = predictPath(this.shuttle.p, this.shuttle.v, 5, 2);
    const react = p.kind === 'ai' ? this.aiLevel(p).react : 0.08;
    let best = null, bestSlack = -Infinity;
    for (const s of path) {
      if (Math.sign(s.p[2]) !== side(slot)) continue;
      if (s.p[1] > 2.75 || s.p[1] < 0.35) continue;
      const need = Math.hypot(s.p[0] - p.x, s.p[2] - p.z) / p.speed + react;
      const slack = s.t - need;
      if (slack >= 0) { best = s; break; }       // earliest comfortably reachable contact
      if (slack > bestSlack) { bestSlack = slack; best = s; }
    }
    if (!best) return;
    // Stand slightly to the side so the shuttle meets the racket hand.
    const hs = p.hand === 'L' ? -1 : 1;
    p.tx = clamp(best.p[0] - rightX(slot) * hs * 0.35, -COURT.halfWidthDoubles, COURT.halfWidthDoubles);
    p.tz = best.p[2] + side(slot) * 0.25;
    p.intercept = { t: this.t + best.t, p: best.p };
  }

  movePlayers() {
    for (const p of this.players) {
      const dx = p.tx - p.x, dz = p.tz - p.z;
      const d = Math.hypot(dx, dz);
      const maxStep = p.speed * DT;
      if (d <= maxStep) { p.x = p.tx; p.z = p.tz; p.moving = false; }
      else { p.x += dx / d * maxStep; p.z += dz / d * maxStep; p.moving = true; }
    }
  }

  // ---------- AI ----------
  aiThink(p) {
    if (p.kind !== 'ai') return;
    const L = this.aiLevel(p);
    if (this.phase === PHASE.SERVE) {
      if (p.slot === this.server && this.phaseT > 1.1) {
        const long = this.rng() < 0.45;
        this.swing(p.slot, long ? 0.6 : 0.25, (this.rng() - 0.5) * 1.2);
      }
      return;
    }
    if (this.phase !== PHASE.RALLY || this.lastHitter === p.slot) { p.ai = null; return; }
    const sh = this.shuttle;
    if (Math.sign(sh.p[2]) !== side(p.slot)) return;
    if (!p.ai) {
      // Decide once per incoming shot: whether to miss, and at what height to swing.
      p.ai = { miss: this.rng() < L.miss, swingH: 0.8 + this.rng() * 1.6 };
    }
    if (p.ai.done) return;
    const dx = sh.p[0] - p.x, dz = sh.p[2] - p.z;
    const inReach = Math.hypot(dx, dz) < this.reachOf(p) * 0.9 && sh.p[1] < MAX_H - 0.1 && sh.p[1] > MIN_H + 0.05;
    const falling = sh.v[1] < 0;
    // Swing when in reach and the shuttle is around the chosen height, or about to drop too low.
    if (inReach && ((falling && sh.p[1] <= Math.max(p.ai.swingH, 0.5)) || sh.p[1] < 0.45 || (sh.p[1] > 2.2 && falling && this.rng() < 0.08))) {
      p.ai.done = true;
      if (p.ai.miss) { p.lastSwingAnim = this.t; this.emit({ type: 'whiff', who: p.slot }); return; }
      const h = sh.p[1];
      let power;
      if (h > 2.15 && this.rng() < L.smash) power = 0.8 + this.rng() * 0.2 * L.power;
      else if (this.rng() < 0.3) power = 0.15 + this.rng() * 0.2; // touch shot
      else power = 0.45 + this.rng() * 0.5 * L.power;
      // Aim away from the opponent (in this AI's own left/right frame).
      const opp = this.players[1 - p.slot];
      const oppRight = opp.x * rightX(p.slot);
      let aim = oppRight > 0 ? -0.8 : 0.8;
      aim += (this.rng() - 0.5) * 2 * L.aimErr;
      this.swing(p.slot, power, aim);
    }
  }

  // Compact authoritative state for network sync.
  snapshot() {
    const r = (v) => Math.round(v * 1e4) / 1e4;
    const sh = this.shuttle;
    return {
      t: r(this.t), ph: this.phase, pt: r(this.phaseT), sc: [...this.score], sv: this.server, w: this.winner,
      lh: this.lastHitter, rl: this.rallyLen, ct: this.serveCourt || 1,
      sh: [...sh.p.map(r), ...sh.v.map(r), sh.held ? 1 : 0],
      pl: this.players.map((p) => [r(p.x), r(p.z), r(p.tx), r(p.tz), p.speed, p.moving ? 1 : 0, r(p.lastSwingAnim)]),
      x: this.extraSnap(),
    };
  }
  hitExtra() { return {}; }      // sport-specific fields on hit events (e.g. spin)
  extraSnap() { return null; }   // sport-specific state (e.g. ball spin, bounce rules)
  applyExtra() {}

  // Replica: a hit event carries the new trajectory; apply it now rather than waiting for a snapshot.
  applyHit(e) {
    const sh = this.shuttle;
    sh.p = e.p.slice(); sh.v = e.v.slice(); sh.held = false;
    this.lastHitter = e.who;
    this.players[e.who].lastSwingAnim = e.t;
    if (this.phase === PHASE.SERVE) { this.phase = PHASE.RALLY; this.phaseT = 0; }
  }

  applySnapshot(s) {
    this.t = s.t; this.phase = s.ph; this.phaseT = s.pt; this.score = s.sc; this.server = s.sv; this.winner = s.w;
    this.lastHitter = s.lh; this.rallyLen = s.rl; this.serveCourt = s.ct;
    const sh = this.shuttle;
    sh.p = s.sh.slice(0, 3); sh.v = s.sh.slice(3, 6); sh.held = !!s.sh[6];
    s.pl.forEach((a, i) => {
      const p = this.players[i];
      [p.x, p.z, p.tx, p.tz, p.speed] = a;
      p.moving = !!a[5];
      p.lastSwingAnim = a[6];
    });
    if (s.x) this.applyExtra(s.x);
    this.acc = 0;
  }
}

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
