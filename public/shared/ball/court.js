// Net-court sports with a floor bounce: tennis and pickleball. Both extend Match (swing judging,
// lag compensation, timing, replica, snapshots) and differ by config: court, ball, shots, rules.
import { Match, PHASE, side, rightX } from '../sim.js';
import { stepBallFull, predictBall, solveFloorShot } from './physics.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

class CourtMatch extends Match {
  // Subclasses provide: static CFG (court, env, styles, serve, reach...), TUNE, AI_LEVELS, SPORT.
  get C() { return this.constructor.CFG; }
  get baseZ() { return this.C.court.halfLen + this.C.standBack; }
  get pointPause() { return 1.8; }
  get humanSpeed() { return this.C.humanSpeed; }

  constructor(opts = {}) {
    super(opts);
    this.shuttle.w = [0, 0, 0];
    this.serving = false;
    this.serveNo = 1;
    this.resetBall();
  }

  resetBall() {
    const b = this.shuttle;
    b.bounces = 0;      // floor bounces since the last hit (on the receiver's side)
    b.netHit = false;
    b.netServe = false;
  }

  readyPos(slot) { return { x: 0, z: side(slot) * this.baseZ }; }

  // ---------- serve ----------
  // Which half of the court the serve goes from: +1 right (deuce) court, -1 left. Override per scoring.
  serveCourtSide() { return this.score[this.server] % 2 === 0 ? 1 : -1; }

  setupServe() {
    const C = this.C;
    this.phase = PHASE.SERVE;
    this.phaseT = 0;
    this.lastHitter = -1;
    this.rallyLen = 0;
    this.serving = false;
    const s = this.server, r = 1 - s, ct = this.serveCourtSide();
    this.serveCourt = ct;
    const sp = this.players[s], rp = this.players[r];
    sp.x = sp.tx = rightX(s) * ct * C.court.halfWidth * 0.35; sp.z = sp.tz = side(s) * (C.court.halfLen + 0.4);
    rp.x = rp.tx = rightX(r) * ct * C.court.halfWidth * 0.45; rp.z = rp.tz = side(r) * (C.court.halfLen + C.receiveBack);
    for (const p of this.players) { p.swing = null; p.swingAt = -9; p.ai = null; p.win = null; p.judged = false; p.plan = null; }
    const b = this.shuttle;
    b.held = true; b.v = [0, 0, 0]; b.w = [0, 0, 0];
    this.resetBall();
    this.placeHeldShuttle();
    this.emit({ type: 'serve', server: s, court: ct, serveNo: this.serveNo });
  }

  placeHeldShuttle() {
    const s = this.server, sp = this.players[s];
    this.shuttle.p = [sp.x + rightX(s) * 0.3, this.C.serve.height, sp.z - side(s) * 0.25];
  }

  // The diagonal service box the serve must land in (receiver's side).
  inServiceBox(x, z) {
    const C = this.C, r = 1 - this.server;
    if (Math.sign(z) !== side(r)) return false;
    const az = Math.abs(z), bx = x * rightX(r) * this.serveCourt;   // > 0 means in the correct half
    return az >= C.serve.boxNear && az <= C.serve.boxFar && bx >= -0.02 && Math.abs(x) <= C.court.halfWidth;
  }

  serveShot(slot, { power, aim }) {
    const C = this.C, r = 1 - slot;
    const long = power >= 0.45;
    const cx = rightX(r) * this.serveCourt;                  // world x sign of the target box
    const span = C.court.halfWidth;
    const tx = cx * clamp(span * 0.5 + aim * rightX(slot) * cx * span * 0.35, span * 0.15, span * 0.85);
    const near = C.serve.boxNear, far = C.serve.boxFar;
    const depth = long ? far - (far - near) * 0.15 : near + (far - near) * 0.35;
    const shot = solveFloorShot(C.env, C.styles.serve, this.shuttle.p.slice(), { x: tx, z: side(r) * depth });
    this.launch(slot, shot, long ? 'serve-long' : 'serve-short', power);
  }

  // ---------- flight + rules ----------
  flyShuttle() {
    const contacts = stepBallFull(this.shuttle, this.C.env);
    for (const c of contacts) {
      if (this.replica) { if (c.type === 'floor') this.shuttle.bounces++; continue; }
      if (this.phase !== PHASE.RALLY) break;
      this.onContact(c);
    }
  }

  onContact(c) {
    const b = this.shuttle, H = this.lastHitter, R = 1 - H, C = this.C;
    if (H < 0) return;
    if (c.type === 'net') {
      if (this.serving && b.bounces === 0) b.netServe = true; else b.netHit = true;
      this.emit({ type: 'net' });
      return;
    }
    if (c.type !== 'floor') return;
    const cSide = c.z >= 0 ? 0 : 1;
    const inCourt = Math.abs(c.x) <= C.court.halfWidth && Math.abs(c.z) <= C.court.halfLen;
    this.emit({ type: 'bounce', x: c.x, z: c.z, side: cSide, in: inCourt && cSide === R });
    if (b.bounces === 0) {
      if (this.serving) {
        if (!this.inServiceBox(c.x, c.z)) return this.serveFault();
        if (b.netServe) return this.letServe();
        b.bounces = 1;
        return;
      }
      if (cSide === R && inCourt) { b.bounces = 1; return; }
      return this.endPoint(R, cSide === H || b.netHit ? 'into the net' : 'out');
    }
    return this.endPoint(H, this.lastShot === 'smash' ? 'smash winner' : 'winner'); // second bounce
  }

  // Tennis: first fault gives a second serve. Pickleball: a fault loses the rally.
  serveFault() {
    if (this.C.secondServe && this.serveNo === 1) {
      this.serveNo = 2;
      this.phase = PHASE.POINT;
      this.phaseT = 0;
      this.emit({ type: 'fault', second: true });
      for (const p of this.players) { const r = this.readyPos(p.slot); p.tx = r.x; p.tz = r.z; }
      return;
    }
    this.endPoint(1 - this.server, this.C.secondServe ? 'double fault' : 'fault');
  }

  letServe() {
    this.phase = PHASE.POINT;
    this.phaseT = 0;
    this.emit({ type: 'let' });
  }

  endPoint(winner, reason) {
    const [x, , z] = this.shuttle.p, H = this.lastHitter;
    this.emit({ type: 'land', x, z, in: winner === H });
    const r = this.players[1 - H];
    if (r && r.win && !r.judged) this.timing(r.slot, 'missed', 0);
    this.serveNo = 1;
    this.awardPoint(winner, reason);
  }

  // ---------- hitting ----------
  // Is a volley (hitting before the bounce) allowed for this player on this shot?
  volleyAllowed() { return !this.serving; }

  inReach(p) {
    const b = this.shuttle, C = this.C;
    if (this.lastHitter !== 1 - p.slot) return false;
    if (Math.sign(b.p[2]) !== side(p.slot)) return false;
    if (b.bounces === 0) {                       // a volley: only if planned and allowed
      if (!p.plan || p.plan.kind !== 'volley' || !this.volleyAllowed(p)) return false;
    }
    if (b.bounces >= 2) return false;
    const horiz = Math.hypot(b.p[0] - p.x, b.p[2] - p.z);
    return horiz <= this.reachOf(p) && b.p[1] >= C.hitMin && b.p[1] <= C.hitMax;
  }

  // The ideal moment is the contact the auto-movement planned for (so verdicts match the run-in).
  trackWindow(p) {
    if (this.lastHitter < 0 || this.lastHitter === p.slot) return;
    if (!this.inReach(p)) return;
    if (p.win) { p.win.last = this.t; return; }
    const planned = p.plan && p.plan.t >= this.t - 0.05 && p.plan.t <= this.t + 1 ? p.plan.t : null;
    let idealT = planned;
    if (idealT == null) {
      // Fallback: closest approach to the preferred contact height while in reach.
      let best = 0, bestD = Infinity;
      for (const s of predictBall(this.shuttle, this.C.env, 1, 1)) {
        if (s.contacts.some((c) => c.type === 'floor')) break;
        const horiz = Math.hypot(s.p[0] - p.x, s.p[2] - p.z);
        if (horiz > this.reachOf(p)) continue;
        const dd = Math.abs(s.p[1] - this.C.idealH);
        if (dd < bestD) { bestD = dd; best = s.t; }
      }
      idealT = this.t + best;
    }
    p.win = { enter: this.t, last: this.t, idealT };
  }

  // Pick the contact: a groundstroke after one bounce (preferred) or a volley when allowed.
  planIntercept(slot) {
    const p = this.players[slot], C = this.C;
    const react = p.kind === 'ai' ? this.aiLevel(p).react : 0.06;
    const hs = p.hand === 'L' ? -1 : 1;
    let bounces = 0, ground = null, groundOk = false, groundBest = null, bestSlack = -Infinity, volley = null;
    for (const s of predictBall(this.shuttle, C.env, 4, 2)) {
      bounces += s.contacts.filter((c) => c.type === 'floor').length;
      if (bounces >= 2) break;
      if (Math.sign(s.p[2]) !== side(slot) || s.p[1] < C.hitMin || s.p[1] > C.hitMax) continue;
      const tx = s.p[0] - rightX(slot) * hs * 0.45;
      const tz = s.p[2] + side(slot) * 0.3;
      const slack = s.t - (Math.hypot(tx - p.x, tz - p.z) / p.speed + react);
      if (bounces === 1) {
        // Groundstroke: the first reachable moment the ball is at a comfortable height (rising or falling).
        if (slack >= 0 && Math.abs(s.p[1] - C.idealH) <= 0.55) { ground = { s, tx, tz, kind: 'bounce' }; groundOk = true; break; }
        if (slack > bestSlack) { bestSlack = slack; groundBest = { s, tx, tz, kind: 'bounce' }; }
      } else if (!volley && slack >= 0.05 && this.volleyAllowedAt(slot, tz) && Math.abs(s.p[2]) > C.volleyMinZ) {
        volley = { s, tx, tz, kind: 'volley' };
      }
    }
    // Prefer a comfortable groundstroke; volley when the bounce can't be reached (e.g. a drop).
    const chosen = groundOk ? ground : volley || groundBest;
    if (!chosen) return;
    p.tx = clamp(chosen.tx, -C.court.halfWidth - 2, C.court.halfWidth + 2);
    p.tz = chosen.tz;
    p.plan = { kind: chosen.kind, t: this.t + chosen.s.t };
  }
  volleyAllowedAt() { return true; }

  rallyShot(slot, power, aim, quality) {
    const b = this.shuttle, C = this.C, h = b.p[1];
    const type = this.pickShot(power, h, b.bounces === 0, slot);
    const [dMin, dMax] = C.depth[type] || C.depth.drive;
    let depth = dMin + (dMax - dMin) * clamp(power, 0, 1);
    let tx = aim * rightX(slot) * C.court.halfWidth * 0.85;
    const err = (1 - quality) * C.errScale;
    tx += (this.rng() - 0.5) * 2 * err;
    depth += (this.rng() - 0.5) * 2 * err * 0.8;
    if (power > 0.97 && (type === 'drive' || type === 'smash')) depth += C.overhit * this.rng();
    const shot = solveFloorShot(C.env, C.styles[type] || C.styles.drive, b.p.slice(), { x: tx, z: side(1 - slot) * depth }, 0.05, C.vMax);
    this.launch(slot, shot, type, power);
  }

  launch(slot, shot, type, power) {
    const b = this.shuttle;
    const isServe = this.phase === PHASE.SERVE;
    b.w = shot.w.slice();
    b.bounces = 0; b.netHit = false;
    if (isServe) { this.serving = true; b.netServe = false; } else this.serving = false;
    for (const q of this.players) q.plan = null;
    super.launch(slot, shot, type, power);
  }
  hitExtra() { return { w: this.shuttle.w.slice() }; }

  // ---------- AI ----------
  aiThink(p) {
    if (p.kind !== 'ai') return;
    const L = this.aiLevel(p);
    if (this.phase === PHASE.SERVE) {
      if (p.slot === this.server && this.phaseT > 1.1) this.swing(p.slot, this.rng() < 0.6 ? 0.65 : 0.3, (this.rng() - 0.5) * 1.2);
      return;
    }
    if (this.phase !== PHASE.RALLY || this.lastHitter === p.slot) { p.ai = null; return; }
    if (!this.inReach(p)) return;
    if (!p.ai) p.ai = { miss: this.rng() < L.miss };
    if (p.ai.done || !p.win || this.t < p.win.idealT - 0.02) return;
    p.ai.done = true;
    if (p.ai.miss) { p.lastSwingAnim = this.t; this.emit({ type: 'whiff', who: p.slot }); return; }
    const h = this.shuttle.p[1];
    let power;
    if (h > this.C.smashH && this.rng() < L.smash) power = 0.85 + this.rng() * 0.1;
    else if (this.rng() < 0.22) power = 0.1 + this.rng() * 0.12;
    else power = 0.45 + this.rng() * 0.45 * L.power;
    const opp = this.players[1 - p.slot];
    let aim = opp.x * rightX(p.slot) > 0 ? -0.7 : 0.7;
    aim += (this.rng() - 0.5) * 2 * L.aimErr;
    this.swing(p.slot, power, aim);
  }

  // ---------- network sync ----------
  extraSnap() {
    const b = this.shuttle, r = (v) => Math.round(v * 100) / 100;
    return {
      w: b.w.map(r), bo: b.bounces, sv: this.serving ? 1 : 0, nh: b.netHit ? 1 : 0, ns: b.netServe ? 1 : 0,
      sn: this.serveNo, fs: this.firstServer, pl: this.players.map((p) => (p.plan ? [p.plan.kind === 'volley' ? 1 : 0, r(p.plan.t)] : null)),
    };
  }
  applyExtra(x) {
    const b = this.shuttle;
    b.w = x.w.slice(); b.bounces = x.bo; this.serving = !!x.sv; b.netHit = !!x.nh; b.netServe = !!x.ns;
    this.serveNo = x.sn; this.firstServer = x.fs;
    (x.pl || []).forEach((pl, i) => { this.players[i].plan = pl ? { kind: pl[0] ? 'volley' : 'bounce', t: pl[1] } : null; });
  }
  applyHit(e) {
    super.applyHit(e);
    const b = this.shuttle;
    b.w = (e.w || [0, 0, 0]).slice(); b.bounces = 0; b.netHit = false;
    this.serving = String(e.shot).startsWith('serve');
    for (const q of this.players) q.plan = null;
  }
}

// ---------------- Tennis ----------------
const TENNIS_LABELS = ['0', '15', '30', '40'];
export class TennisMatch extends CourtMatch {
  static SPORT = 'tennis';
  static TUNE = { early: 0.2, late: 0.12, reach: 1.45, perfect: 0.07 };
  static TARGETS = [1, 3, 6];          // games in the set
  static DEFAULT_TARGET = 3;
  static AI_LEVELS = {
    easy:   { speed: 6.0, react: 0.24, aimErr: 0.7, miss: 0.18, smash: 0.3, power: 0.55 },
    medium: { speed: 7.0, react: 0.17, aimErr: 0.45, miss: 0.12, smash: 0.55, power: 0.75 },
    hard:   { speed: 8.0, react: 0.11, aimErr: 0.25, miss: 0.08, smash: 0.8, power: 0.9 },
    feeder: { speed: 8.5, react: 0.08, aimErr: 0.5, miss: 0, smash: 0, power: 0.55 },
  };
  static CFG = {
    court: { halfLen: 11.885, halfWidth: 4.115 },
    env: { ball: { r: 0.033, k: 0.02, kM: 0.0012, decay: 0.1 }, floor: { e: 0.75, grip: 0.25 }, net: { hc: 0.914, hp: 1.07, halfW: 6.4 }, walls: null },
    serve: { height: 2.6, boxNear: 0.3, boxFar: 6.4 },
    secondServe: true,
    standBack: 0.8, receiveBack: 0.6,
    vMax: 34, humanSpeed: 8.0, hitMin: 0.15, hitMax: 2.9, idealH: 1.0, smashH: 2.1, volleyMinZ: 1.5,
    errScale: 1.3, overhit: 1.5,
    styles: {
      serve: { angles: [-6, -3, 0, 3, 6, 9], spin: 40, v: [12, 32] },
      drive: { angles: [6, 10, 14, 18, 3, 22], spin: 120, v: [10, 28] },
      volley: { angles: [0, 4, 8, 12, -4], spin: 0, v: [6, 22] },
      smash: { angles: [-12, -8, -4, 0, 4], spin: 20, v: [14, 32] },
      slice: { angles: [4, 8, 12, 16], spin: -80, v: [8, 22] },
      drop: { angles: [12, 20, 28, 36], spin: -100, v: [3, 12] },
      lob: { angles: [35, 45, 55], spin: 60, v: [8, 24] },
    },
    depth: { drive: [6, 10.8], smash: [5, 10], volley: [4.5, 9], slice: [6, 10.5], drop: [1.2, 3], lob: [9, 11] },
  };

  constructor(opts = {}) {
    super({ ...opts, target: TennisMatch.TARGETS.includes(opts.target) ? opts.target : TennisMatch.DEFAULT_TARGET });
    this.pts = [0, 0];   // points in the current game; this.score holds games
  }
  start() { this.pts = [0, 0]; this.serveNo = 1; super.start(); }

  pickShot(power, h, volley) {
    if (h > this.C.smashH && power > 0.75) return 'smash';
    if (volley) return power < 0.25 ? 'drop' : 'volley';
    if (power > 0.42) return 'drive';
    if (power > 0.22) return 'slice';
    return 'drop';
  }

  // Deuce court (right) when the points played in this game are even.
  serveCourtSide() { return (this.pts[0] + this.pts[1]) % 2 === 0 ? 1 : -1; }

  awardPoint(winner, reason) {
    if (this.practice) { this.server = 1; return this.finishPoint(winner, reason); }
    const p = this.pts;
    p[winner]++;
    const a = p[winner], b = p[1 - winner];
    if (a >= 4 && a - b >= 2) {                       // game
      this.score[winner]++;
      this.pts = [0, 0];
      this.server = 1 - this.server;                  // serve changes every game
      const g = this.score[winner], og = this.score[1 - winner];
      if (g >= this.target && (g - og >= 2 || g > this.target)) this.winner = winner; // N-N: next game decides
      this.emit({ type: 'game', winner, games: [...this.score] });
    }
    this.finishPoint(winner, reason);
  }
  finishPoint(winner, reason) {
    this.phase = PHASE.POINT;
    this.phaseT = 0;
    this.emit({ type: 'point', winner, reason, score: [...this.score], pts: [...this.pts], rally: this.rallyLen, label: this.scoreLabel() });
    for (const p of this.players) { const r = this.readyPos(p.slot); p.tx = r.x; p.tz = r.z; }
  }
  gameWon() { return this.winner >= 0; }

  scoreLabel() {
    const [a, b] = this.pts;
    if (a >= 3 && b >= 3) return a === b ? 'Deuce' : `Adv ${this.players[a > b ? 0 : 1].name}`;
    return `${TENNIS_LABELS[Math.min(a, 3)]} – ${TENNIS_LABELS[Math.min(b, 3)]}`;
  }

  extraSnap() { return { ...super.extraSnap(), pt: [...this.pts] }; }
  applyExtra(x) { super.applyExtra(x); if (x.pt) this.pts = x.pt.slice(); }
}

// ---------------- Pickleball ----------------
export class PickleMatch extends CourtMatch {
  static SPORT = 'pickleball';
  static TUNE = { early: 0.2, late: 0.12, reach: 1.1, perfect: 0.06 };
  static TARGETS = [11, 15, 21];
  static DEFAULT_TARGET = 11;
  static AI_LEVELS = {
    easy:   { speed: 4.2, react: 0.24, aimErr: 0.7, miss: 0.16, smash: 0.25, power: 0.55 },
    medium: { speed: 4.9, react: 0.17, aimErr: 0.45, miss: 0.1, smash: 0.5, power: 0.75 },
    hard:   { speed: 5.6, react: 0.11, aimErr: 0.25, miss: 0.06, smash: 0.75, power: 0.9 },
    feeder: { speed: 6.0, react: 0.08, aimErr: 0.5, miss: 0, smash: 0, power: 0.55 },
  };
  static CFG = {
    court: { halfLen: 6.705, halfWidth: 3.05 },
    kitchen: 2.13,
    env: { ball: { r: 0.037, k: 0.045, kM: 0.002, decay: 0.2 }, floor: { e: 0.62, grip: 0.2 }, net: { hc: 0.864, hp: 0.914, halfW: 3.35 }, walls: null },
    serve: { height: 0.75, boxNear: 2.13, boxFar: 6.705 },   // past the kitchen line
    secondServe: false,
    standBack: 0.5, receiveBack: 0.4,
    vMax: 20, humanSpeed: 5.8, hitMin: 0.12, hitMax: 2.3, idealH: 0.8, smashH: 1.5, volleyMinZ: 2.13,
    errScale: 0.9, overhit: 0.8,
    styles: {
      serve: { angles: [8, 14, 20, 26, 32], spin: 10, v: [5, 16] },
      drive: { angles: [3, 7, 11, 15, 19], spin: 30, v: [6, 16] },
      dink: { angles: [20, 30, 40, 50, 12], spin: 0, v: [2, 8] },
      smash: { angles: [-10, -5, 0, 5], spin: 10, v: [8, 18] },
      volley: { angles: [0, 5, 10, 15], spin: 0, v: [4, 14] },
      lob: { angles: [35, 45, 55], spin: 20, v: [5, 14] },
    },
    depth: { drive: [3.5, 6.2], smash: [2.8, 6], volley: [3, 6], dink: [0.5, 1.9], lob: [5.2, 6.4] },
  };

  constructor(opts = {}) {
    super({ ...opts, target: PickleMatch.TARGETS.includes(opts.target) ? opts.target : PickleMatch.DEFAULT_TARGET });
  }

  pickShot(power, h, volley) {
    if (h > this.C.smashH && power > 0.75) return 'smash';
    if (volley) return power < 0.25 ? 'dink' : 'volley';
    if (power > 0.42) return 'drive';
    if (power > 0.25) return 'lob';
    return 'dink';
  }

  // Two-bounce rule: the serve (hit 1) and the return (hit 2) must both bounce, so volleys start
  // from hit 3 (rallyLen counts hits so far, including the one in flight). Kitchen: no volleys inside it.
  volleyAllowed(p) { return !this.serving && this.rallyLen >= 3 && (!p || Math.abs(p.z) >= this.C.kitchen); }
  volleyAllowedAt(slot, tz) { return !this.serving && this.rallyLen >= 3 && Math.abs(tz) >= this.C.kitchen; }

  gameWon() {
    const [a, b] = this.score;
    return (a >= this.target || b >= this.target) && Math.abs(a - b) >= 2; // no cap
  }
}
