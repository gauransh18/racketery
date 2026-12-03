// Squash: both players share one court and face the front wall. Extends Match for swing judging,
// lag compensation, timing, replica and snapshots; overrides positions, rules, shots and AI.
import { Match, PHASE } from '../sim.js';
import { stepBallFull, predictBall, solveWallShot } from './physics.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const FW = -4.875, BW = 4.875, SW = 3.2;      // front wall z, back wall z, side walls |x|
const TIN = 0.48, FRONT_OUT = 4.57, BACK_OUT = 2.13, SERVICE_LINE = 1.78;
const SHORT_Z = FW + 5.49;                     // short line on the floor
const T_Z = SHORT_Z + 0.5;                     // "the T": where players return to

// Side-wall out line slopes from the front out line down to the back out line.
export const sideOutAt = (z) => FRONT_OUT + (BACK_OUT - FRONT_OUT) * (z - FW) / (BW - FW);
export const SQUASH = { FW, BW, SW, TIN, FRONT_OUT, BACK_OUT, SERVICE_LINE, SHORT_Z, T_Z };

export class SquashMatch extends Match {
  static SPORT = 'squash';
  static TUNE = { early: 0.18, late: 0.11, reach: 1.25, perfect: 0.06 };
  static TARGETS = [7, 11, 15];
  static DEFAULT_TARGET = 11;
  static AI_LEVELS = {
    easy:   { speed: 4.6, react: 0.22, aimErr: 0.7, miss: 0.16, power: 0.55 },
    medium: { speed: 5.3, react: 0.16, aimErr: 0.45, miss: 0.12, power: 0.75 },
    hard:   { speed: 6.0, react: 0.11, aimErr: 0.25, miss: 0.09, power: 0.9 },
    feeder: { speed: 6.5, react: 0.08, aimErr: 0.5, miss: 0, power: 0.55 },
  };
  static ENV = {
    ball: { r: 0.02, k: 0.016, kM: 0.0008, decay: 0.3 },
    floor: { e: 0.5, grip: 0.3 },
    net: null,
    walls: { front: { z: FW, e: 0.62 }, back: { z: BW, e: 0.5 }, side: { x: SW, e: 0.55 } },
  };
  // Shot styles (front-wall target heights in metres) and solver hints.
  static STYLES = {
    drive: { angles: [2, 6, 10, 14, -2], spin: 0, v: [12, 28], y: [1.6, 1.1], wide: 2.0 },
    kill:  { angles: [-6, -2, 2, 6], spin: 0, v: [18, 32], y: [0.8, 0.6], wide: 2.2 },
    drop:  { angles: [10, 18, 26, 34, 4], spin: -20, v: [3, 11], y: [0.8, 0.6], wide: 2.4 },
    lob:   { angles: [30, 40, 50, 20], spin: 0, v: [8, 22], y: [3.9, 3.3], wide: 0.25 }, // straight: a cross lob clips the side out line
    serve: { angles: [20, 30, 40, 50], spin: 0, v: [8, 20], y: [3.6, 2.7] },
  };
  get baseZ() { return T_Z; }
  get pointPause() { return 1.8; }
  get humanSpeed() { return 6.3; }

  facing() { return 1; }                        // both players face the front wall (-z)
  readyPos(slot) { return { x: slot === 0 ? -0.45 : 0.45, z: T_Z }; }
  incomingFor(slot) { return this.phase === PHASE.RALLY && this.lastHitter === 1 - slot && this.shuttle.front; }

  constructor(opts = {}) {
    super({ ...opts, target: SquashMatch.TARGETS.includes(opts.target) ? opts.target : SquashMatch.DEFAULT_TARGET });
    this.shuttle.w = [0, 0, 0];
    this.serving = false;
    this.serveX = 1;
    this.prevServer = -1;
    this.resetBall();
  }
  resetBall() { const b = this.shuttle; b.front = false; b.bounces = 0; }

  // ---------- serve ----------
  setupServe() {
    this.phase = PHASE.SERVE;
    this.phaseT = 0;
    this.lastHitter = -1;
    this.rallyLen = 0;
    this.serving = false;
    // Serve alternates boxes while the same player keeps serving; a new server starts on the right.
    this.serveX = this.server === this.prevServer ? -this.serveX : 1;
    this.prevServer = this.server;
    const s = this.server, r = 1 - s, sp = this.players[s], rp = this.players[r];
    sp.x = sp.tx = this.serveX * 2.2; sp.z = sp.tz = SHORT_Z + 0.9;
    rp.x = rp.tx = -this.serveX * 1.6; rp.z = rp.tz = SHORT_Z + 2.6;
    for (const p of this.players) { p.swing = null; p.swingAt = -9; p.ai = null; p.win = null; p.judged = false; p.plan = null; }
    const b = this.shuttle;
    b.held = true; b.v = [0, 0, 0]; b.w = [0, 0, 0];
    this.resetBall();
    this.placeHeldShuttle();
    this.serveCourt = this.serveX;
    this.emit({ type: 'serve', server: s, court: this.serveX });
  }
  placeHeldShuttle() { const sp = this.players[this.server]; this.shuttle.p = [sp.x + 0.3, 1.0, sp.z - 0.3]; }

  // A legal serve: front wall above the service line (below out), first floor bounce in the
  // receiver's back quarter (behind the short line, opposite half). Deterministic search.
  serveShot(slot, { power, aim }) {
    const from = this.shuttle.p.slice(), st = SquashMatch.STYLES.serve;
    const long = power >= 0.45;
    let pick = null;
    for (const y of long ? [3.6, 3.2, 2.8, 3.9] : [2.7, 2.4, 3.0, 3.3]) {
      for (const dx of [0.6, 0.2, 1.0, -0.2]) {
        const tx = clamp(-this.serveX * dx + aim * 0.3, -2.8, 2.8);
        const shot = solveWallShot(SquashMatch.ENV, st, from, { x: tx, y });
        if (!shot.ok) continue;
        const land = this.firstFloorAfterFront({ p: from.slice(), v: shot.v.slice(), w: shot.w.slice() });
        if (land && land.z > SHORT_Z && Math.sign(land.x) === -this.serveX) { pick = shot; break; }
        if (!pick) pick = { ...shot, fallback: true };
      }
      if (pick && !pick.fallback) break;
    }
    this.launch(slot, pick, long ? 'serve-long' : 'serve-short', power);
  }
  firstFloorAfterFront(b) {
    let front = false;
    for (const s of predictBall(b, SquashMatch.ENV, 4, 2)) {
      for (const c of s.contacts) {
        if (c.type === 'wall' && c.which === 'front') front = true;
        if (c.type === 'floor') return front ? c : null;
      }
    }
    return null;
  }

  // ---------- flight + rules ----------
  flyShuttle() {
    const contacts = stepBallFull(this.shuttle, SquashMatch.ENV);
    for (const c of contacts) {
      if (this.replica) { this.countContact(c); continue; }
      if (this.phase !== PHASE.RALLY) break;
      this.onContact(c);
    }
  }
  countContact(c) {
    const b = this.shuttle;
    if (c.type === 'wall' && c.which === 'front') b.front = true;
    if (c.type === 'floor' && b.front) b.bounces++;
  }

  onContact(c) {
    const b = this.shuttle, H = this.lastHitter, R = 1 - H;
    if (H < 0) return;
    if (c.type === 'wall') {
      this.emit({ type: 'wall', which: c.which, x: c.x, y: c.y, z: c.z });
      if (c.which === 'front') {
        if (b.front) return;                                   // already valid this shot
        if (c.y < TIN) return this.endPoint(R, 'tin');
        if (c.y > FRONT_OUT) return this.endPoint(R, 'out');
        if (this.serving && c.y < SERVICE_LINE) return this.endPoint(R, 'fault');
        b.front = true;
        return;
      }
      const outH = c.which === 'back' ? BACK_OUT : sideOutAt(c.z);
      if (c.y > outH) return this.endPoint(b.front ? R : R, 'out');
      return;
    }
    if (c.type !== 'floor') return;
    this.emit({ type: 'bounce', x: c.x, z: c.z, side: 0, in: b.front });
    if (!b.front) return this.endPoint(R, 'down');             // floor before the front wall
    if (this.serving && b.bounces === 0 && !(c.z > SHORT_Z && Math.sign(c.x) === -this.serveX)) return this.endPoint(R, 'fault');
    if (++b.bounces >= 2) return this.endPoint(H, 'winner');
  }

  endPoint(winner, reason) {
    const [x, , z] = this.shuttle.p, H = this.lastHitter;
    this.emit({ type: 'land', x, z, in: winner === H });
    const r = this.players[1 - H];
    if (r && r.win && !r.judged) this.timing(r.slot, 'missed', 0);
    this.awardPoint(winner, reason);
  }
  gameWon() {
    const [a, b] = this.score;
    return (a >= this.target || b >= this.target) && Math.abs(a - b) >= 2;
  }

  // ---------- hitting ----------
  inReach(p) {
    const b = this.shuttle;
    if (this.lastHitter !== 1 - p.slot || !b.front || b.bounces >= 2) return false;
    if (b.bounces === 0 && (!p.plan || p.plan.kind !== 'volley')) return false;
    if (b.v[2] < -1 && b.bounces === 0) return false;          // still heading to the front wall
    const horiz = Math.hypot(b.p[0] - p.x, b.p[2] - p.z);
    return horiz <= this.reachOf(p) && b.p[1] >= 0.08 && b.p[1] <= 2.4;
  }

  trackWindow(p) {
    if (this.lastHitter < 0 || this.lastHitter === p.slot) return;
    if (!this.inReach(p)) return;
    if (p.win) { p.win.last = this.t; return; }
    const planned = p.plan && p.plan.t >= this.t - 0.05 && p.plan.t <= this.t + 1 ? p.plan.t : this.t + 0.05;
    p.win = { enter: this.t, last: this.t, idealT: planned };
  }

  // After the front wall: prefer the ball after one bounce at a comfortable height; volley if needed.
  planIntercept(slot) {
    const p = this.players[slot];
    const react = p.kind === 'ai' ? this.aiLevel(p).react : 0.06;
    const hs = p.hand === 'L' ? -1 : 1;
    let front = false, bounces = 0, ground = null, groundBest = null, bestSlack = -Infinity, volley = null;
    for (const s of predictBall(this.shuttle, SquashMatch.ENV, 4, 3)) {
      for (const c of s.contacts) {
        if (c.type === 'wall' && c.which === 'front') front = true;
        if (c.type === 'floor' && front) bounces++;
      }
      if (!front) continue;
      if (bounces >= 2) break;
      if (s.p[1] < 0.15 || s.p[1] > 2.3 || s.v[2] < -1) continue;
      const tx = clamp(s.p[0] - hs * 0.4, -SW + 0.3, SW - 0.3);
      const tz = clamp(s.p[2] + 0.35, FW + 0.6, BW - 0.3);
      const slack = s.t - (Math.hypot(tx - p.x, tz - p.z) / p.speed + react);
      if (bounces === 1) {
        if (slack >= 0 && s.p[1] >= 0.35 && s.p[1] <= 1.3) { ground = { s, tx, tz, kind: 'bounce' }; break; } // not off the floor
        if (slack > bestSlack) { bestSlack = slack; groundBest = { s, tx, tz, kind: 'bounce' }; }
      } else if (!volley && slack >= 0.05) volley = { s, tx, tz, kind: 'volley' };
    }
    const chosen = ground || volley || groundBest;
    if (!chosen) return;
    p.tx = chosen.tx; p.tz = chosen.tz;
    p.plan = { kind: chosen.kind, t: this.t + chosen.s.t };
  }

  rallyShot(slot, power, aim, quality) {
    const b = this.shuttle;
    let type;
    if (power > 0.85 && b.p[1] > 0.7) type = 'kill';
    else if (power > 0.42) type = 'drive';
    else if (power > 0.22) type = 'lob';
    else type = 'drop';
    const st = SquashMatch.STYLES[type];
    let y = st.y[0] + (st.y[1] - st.y[0]) * clamp(power, 0, 1);
    // Both face the front wall, so +aim is +x. Lobs go mostly straight (a cross-court lob rebounds
    // into the side wall high, above its out line); drives and drops can go wide.
    let x = type === 'lob' ? clamp(b.p[0] + aim * 0.25, -2.2, 2.2) : aim * st.wide;
    const err = (1 - quality) * 0.7;
    x += (this.rng() - 0.5) * 2 * err;
    y += (this.rng() - 0.5) * 2 * err * 0.5;              // sloppy timing can find the tin
    const shot = this.safeShot(st, b.p.slice(), clamp(x, -2.9, 2.9), y);
    this.launch(slot, shot, type, power);
  }

  // Like a player taking pace off: if the planned shot would fly out (above a side/back out line,
  // or over the front out line), try it a little lower / softer. Keeps the aim and the shot type.
  safeShot(st, from, x, y) {
    let first = null;
    for (const dy of [0, -0.25, -0.5, -0.8]) {
      const yy = Math.max(TIN + 0.12, y + dy);
      const shot = solveWallShot(SquashMatch.ENV, st, from, { x, y: yy });
      if (!first) first = shot;
      if (shot.ok && this.staysIn({ p: from.slice(), v: shot.v.slice(), w: shot.w.slice() })) return shot;
    }
    return first;
  }
  staysIn(b) {
    let front = false;
    for (const s of predictBall(b, SquashMatch.ENV, 3, 2)) {
      for (const c of s.contacts) {
        if (c.type === 'floor') return front;
        if (c.type !== 'wall') continue;
        if (c.which === 'front') { front = true; if (c.y > FRONT_OUT) return false; }
        else if (c.y > (c.which === 'back' ? BACK_OUT : sideOutAt(c.z))) return false;
      }
    }
    return front;
  }

  launch(slot, shot, type, power) {
    const b = this.shuttle;
    const isServe = this.phase === PHASE.SERVE;
    b.w = shot.w.slice();
    this.resetBall();
    this.serving = isServe;
    for (const q of this.players) q.plan = null;
    super.launch(slot, shot, type, power);
  }
  hitExtra() { return { w: this.shuttle.w.slice() }; }

  // ---------- AI ----------
  aiThink(p) {
    if (p.kind !== 'ai') return;
    const L = this.aiLevel(p);
    if (this.phase === PHASE.SERVE) {
      if (p.slot === this.server && this.phaseT > 1.1) this.swing(p.slot, this.rng() < 0.6 ? 0.65 : 0.3, (this.rng() - 0.5));
      return;
    }
    if (this.phase !== PHASE.RALLY || this.lastHitter === p.slot) { p.ai = null; return; }
    if (!this.inReach(p)) return;
    if (!p.ai) p.ai = { miss: this.rng() < L.miss };
    if (p.ai.done || !p.win || this.t < p.win.idealT - 0.02) return;
    p.ai.done = true;
    if (p.ai.miss) { p.lastSwingAnim = this.t; this.emit({ type: 'whiff', who: p.slot }); return; }
    const opp = this.players[1 - p.slot];
    let power;
    if (opp.z > T_Z + 1 && this.rng() < 0.35) power = 0.1 + this.rng() * 0.1;          // drop when they're deep
    else if (this.rng() < 0.15) power = 0.3 + this.rng() * 0.1;                        // lob
    else power = 0.5 + this.rng() * 0.45 * L.power;                                    // drive / kill
    let aim = opp.x > 0 ? -0.8 : 0.8;                                                   // away from them
    aim += (this.rng() - 0.5) * 2 * L.aimErr;
    this.swing(p.slot, power, aim);
  }

  // ---------- network sync ----------
  extraSnap() {
    const b = this.shuttle, r = (v) => Math.round(v * 100) / 100;
    return { w: b.w.map(r), fr: b.front ? 1 : 0, bo: b.bounces, sv: this.serving ? 1 : 0, sx: this.serveX, ps: this.prevServer,
      pl: this.players.map((p) => (p.plan ? [p.plan.kind === 'volley' ? 1 : 0, r(p.plan.t)] : null)) };
  }
  applyExtra(x) {
    const b = this.shuttle;
    b.w = x.w.slice(); b.front = !!x.fr; b.bounces = x.bo; this.serving = !!x.sv; this.serveX = x.sx; this.prevServer = x.ps;
    (x.pl || []).forEach((pl, i) => { this.players[i].plan = pl ? { kind: pl[0] ? 'volley' : 'bounce', t: pl[1] } : null; });
  }
  applyHit(e) {
    super.applyHit(e);
    this.shuttle.w = (e.w || [0, 0, 0]).slice();
    this.resetBall();
    this.serving = String(e.shot).startsWith('serve');
    for (const q of this.players) q.plan = null;
  }
}
