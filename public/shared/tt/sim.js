// Table tennis match. Reuses Match for swing judging (incl. lag-compensated timestamps),
// timing verdicts, replica mode and snapshots; overrides flight, rules, shots, reach and AI.
import { Match, PHASE, side, rightX } from '../sim.js';
import { TABLE, stepBallFull, predictBall, solveTTShot, solveTTServe } from './physics.js';

// Contact windows are much shorter than badminton's.
export const TT_TUNE = { early: 0.16, late: 0.1, reach: 0.85, perfect: 0.05 };
const TT_AI = {
  easy:   { speed: 2.8, react: 0.24, aimErr: 0.7, miss: 0.14, smash: 0.2, power: 0.55 },
  medium: { speed: 3.4, react: 0.17, aimErr: 0.45, miss: 0.06, smash: 0.45, power: 0.75 },
  hard:   { speed: 4.0, react: 0.11, aimErr: 0.25, miss: 0.025, smash: 0.7, power: 0.9 },
  feeder: { speed: 4.6, react: 0.08, aimErr: 0.5, miss: 0, smash: 0, power: 0.55 },
};
const STAND = TABLE.halfLen + 0.55;      // ready depth behind the end line
const MIN_STAND = TABLE.halfLen + 0.22;  // never stand over the table
const HIT_MIN = TABLE.height + 0.03, HIT_MAX = TABLE.height + 1.1;
const SERVE_H = TABLE.height + 0.32;     // serve contact height (lower can't clear the net after the bounce)

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class TTMatch extends Match {
  static SPORT = 'tabletennis';
  static TUNE = TT_TUNE;
  static AI_LEVELS = TT_AI;
  get baseZ() { return STAND; }
  get pointPause() { return 1.6; }
  get humanSpeed() { return 3.9; }

  constructor(opts = {}) {
    super(opts);
    this.shuttle.w = [0, 0, 0];
    this.serving = false;
    this.resetBall();
  }

  resetBall() {
    const b = this.shuttle;
    b.bounces = 0;      // bounces on the receiver's half since the last hit
    b.stage = 0;        // serve: 0 struck, 1 bounced on server's half, 2 bounced on receiver's half
    b.netServe = false; // serve touched the net (a let if it then lands legally)
    b.netHit = false;
  }

  // ---------- serve ----------
  setupServe() {
    this.phase = PHASE.SERVE;
    this.phaseT = 0;
    this.lastHitter = -1;
    this.rallyLen = 0;
    this.serving = false;
    const s = this.server, r = 1 - s;
    const sp = this.players[s], rp = this.players[r];
    sp.x = sp.tx = rightX(s) * 0.25; sp.z = sp.tz = side(s) * (TABLE.halfLen + 0.4);
    rp.x = rp.tx = 0; rp.z = rp.tz = side(r) * STAND;
    for (const p of this.players) { p.swing = null; p.swingAt = -9; p.ai = null; p.win = null; p.judged = false; }
    const b = this.shuttle;
    b.held = true; b.v = [0, 0, 0]; b.w = [0, 0, 0];
    this.resetBall();
    this.placeHeldShuttle();
    this.serveCourt = 1;
    this.emit({ type: 'serve', server: s, court: 1 });
  }

  placeHeldShuttle() {
    const s = this.server, sp = this.players[s];
    this.shuttle.p = [sp.x + rightX(s) * 0.2, SERVE_H, side(s) * (TABLE.halfLen + 0.12)]; // struck from behind the end line
  }

  serveShot(slot, { power, aim }) {
    const r = 1 - slot, long = power >= 0.45;
    const tx = clamp(aim * rightX(slot) * TABLE.halfWidth * 0.7, -0.55, 0.55);
    const tz = side(r) * (long ? 1.15 : 0.45);
    const shot = solveTTServe(this.shuttle.p.slice(), { x: tx, z: tz }, long);
    this.launch(slot, shot, long ? 'serve-long' : 'serve-short', power);
  }

  // ---------- flight + rules ----------
  flyShuttle() {
    const contacts = stepBallFull(this.shuttle);
    for (const c of contacts) {
      if (this.replica) { this.countBounce(c); continue; } // replica: track bounces for the hit cue, no rulings
      if (this.phase !== PHASE.RALLY) break;
      this.onContact(c);
    }
  }

  // Bounce bookkeeping without rulings (replica copy, so hit cues stay exact between snapshots).
  countBounce(c) {
    if (c.type !== 'table' || this.lastHitter < 0) return;
    const b = this.shuttle, H = this.lastHitter, cSide = c.z >= 0 ? 0 : 1;
    if (this.serving && b.stage === 0) { if (cSide === H) b.stage = 1; return; }
    if (this.serving && b.stage === 1) { if (cSide !== H) { b.stage = 2; b.bounces = 1; } return; }
    if (cSide !== H) b.bounces++;
  }

  onContact(c) {
    const b = this.shuttle, H = this.lastHitter, R = 1 - H;
    if (H < 0) return;
    const cSide = c.z >= 0 ? 0 : 1;
    if (c.type === 'net') {
      if (this.serving && b.stage < 2) b.netServe = true; else b.netHit = true;
      this.emit({ type: 'net' });
      return;
    }
    if (c.type === 'table') {
      this.emit({ type: 'bounce', x: c.x, z: c.z, side: cSide });
      if (this.serving && b.stage === 0) {            // serve must land on the server's half first
        if (cSide === H) { b.stage = 1; return; }
        return this.endPoint(R, 'fault');
      }
      if (this.serving && b.stage === 1) {            // ...then on the receiver's half
        if (cSide === H) return this.endPoint(R, 'fault');
        b.stage = 2; b.bounces = 1;
        if (b.netServe) return this.letServe();
        return;
      }
      if (cSide === H) return this.endPoint(R, b.netHit ? 'into the net' : 'fault');
      if (++b.bounces >= 2) return this.endPoint(H, 'winner');  // receiver let it bounce twice
      return;
    }
    if (c.type === 'floor') {
      const legal = b.bounces >= 1 && (!this.serving || b.stage === 2);
      if (legal) return this.endPoint(H, this.lastShot === 'smash' ? 'smash winner' : 'winner');
      return this.endPoint(R, this.serving ? 'fault' : b.netHit ? 'into the net' : 'out');
    }
  }

  endPoint(winner, reason) {
    const [x, , z] = this.shuttle.p, H = this.lastHitter;
    this.emit({ type: 'land', x, z, in: winner === H });
    const r = this.players[1 - H];
    if (r && r.win && !r.judged) this.timing(r.slot, 'missed', 0);
    this.awardPoint(winner, reason);
  }

  // Serve clipped the net then landed legally: replay it, no point.
  letServe() {
    this.phase = PHASE.POINT;
    this.phaseT = 0;
    this.emit({ type: 'let' });
    for (const p of this.players) { const r = this.readyPos(p.slot); p.tx = r.x; p.tz = r.z; }
  }

  // Serve changes every 2 points; every point once both reach target - 1 (deuce).
  nextServer() {
    const [a, b] = this.score, t = a + b, d = this.target - 1;
    const n = a >= d && b >= d ? d + (t - 2 * d) : Math.floor(t / 2);
    return (this.firstServer + n) % 2;
  }
  gameWon() {
    const [a, b] = this.score;
    return (a >= this.target || b >= this.target) && Math.abs(a - b) >= 2; // no cap in table tennis
  }

  // ---------- hitting ----------
  // Hittable only after it has bounced on your half (no volleys), within reach, above the table.
  inReach(p) {
    const b = this.shuttle;
    if (this.lastHitter !== 1 - p.slot) return false;
    if (b.bounces < 1 || (this.serving && b.stage < 2)) return false;
    if (Math.sign(b.p[2]) !== side(p.slot)) return false;
    const horiz = Math.hypot(b.p[0] - p.x, b.p[2] - p.z);
    return horiz <= this.reachOf(p) && b.p[1] >= HIT_MIN && b.p[1] <= HIT_MAX;
  }

  // Ideal moment: the top of the bounce while in reach.
  trackWindow(p) {
    if (this.lastHitter < 0 || this.lastHitter === p.slot) return;
    if (!this.inReach(p)) return;
    if (p.win) { p.win.last = this.t; return; }
    let apexT = 0, apexY = -1, lastIn = 0;
    for (const s of predictBall(this.shuttle, 1)) {
      if (s.contacts.length) break;
      const horiz = Math.hypot(s.p[0] - p.x, s.p[2] - p.z);
      if (horiz > this.reachOf(p) || s.p[1] < HIT_MIN || s.p[1] > HIT_MAX) break;
      lastIn = s.t;
      if (s.p[1] > apexY) { apexY = s.p[1]; apexT = s.t; }
    }
    p.win = { enter: this.t, last: this.t, idealT: this.t + (apexT || lastIn / 2) };
  }

  rallyShot(slot, power, aim, quality) {
    const b = this.shuttle, hAbove = b.p[1] - TABLE.height;
    let type;
    if (power > 0.78 && hAbove > 0.28) type = 'smash';
    else if (power > 0.42) type = 'drive';
    else if (power > 0.24) type = 'block';
    else type = 'push';
    const depthOf = { smash: 0.7 + power * 0.45, drive: 0.75 + power * 0.45, block: 0.55 + power * 0.6, push: 0.3 + power * 0.8 };
    let depth = depthOf[type];
    let tx = aim * rightX(slot) * TABLE.halfWidth * 0.8;
    const err = (1 - quality) * 0.38;  // sloppy timing spreads the shot; can miss the table
    tx += (this.rng() - 0.5) * 2 * err;
    depth += (this.rng() - 0.5) * 2 * err * 0.8;
    if (type === 'smash' && power > 0.97) depth += 0.25 * this.rng(); // overhit risk
    depth = clamp(depth, 0.15, 1.6);
    const shot = solveTTShot(type, b.p.slice(), { x: tx, z: side(1 - slot) * depth });
    this.launch(slot, shot, type, power);
  }

  launch(slot, shot, type, power) {
    const b = this.shuttle;
    const isServe = this.phase === PHASE.SERVE;
    b.w = shot.w.slice();
    b.bounces = 0; b.netHit = false;
    if (isServe) { this.serving = true; b.stage = 0; b.netServe = false; }
    else this.serving = false;
    super.launch(slot, shot, type, power);
  }
  hitExtra() { return { w: this.shuttle.w.slice() }; }

  // Where the receiver should stand: behind the ball, after it bounces on their half.
  planIntercept(slot) {
    const p = this.players[slot];
    const react = p.kind === 'ai' ? this.aiLevel(p).react : 0.06;
    const hs = p.hand === 'L' ? -1 : 1;
    let mine = false, best = null, bestSlack = -Infinity;
    for (const s of predictBall(this.shuttle, 2.2)) {
      if (s.contacts.some((c) => c.type === 'table' && Math.sign(c.z) === side(slot))) mine = true;
      if (s.contacts.some((c) => c.type === 'floor')) break;
      if (!mine || s.p[1] < HIT_MIN + 0.05 || s.p[1] > HIT_MAX - 0.15) continue;
      const tx = s.p[0] - rightX(slot) * hs * 0.28;
      const tz = side(slot) * Math.max(Math.abs(s.p[2]) + 0.35, MIN_STAND);
      const slack = s.t - (Math.hypot(tx - p.x, tz - p.z) / p.speed + react);
      if (slack >= 0 && s.v[1] <= 0.4) { best = { tx, tz }; break; }  // reachable, around the top of the bounce
      if (slack > bestSlack) { bestSlack = slack; best = { tx, tz }; }
    }
    if (!best) return;
    p.tx = clamp(best.tx, -1.6, 1.6);
    p.tz = best.tz;
  }

  // ---------- AI ----------
  aiThink(p) {
    if (p.kind !== 'ai') return;
    const L = this.aiLevel(p);
    if (this.phase === PHASE.SERVE) {
      if (p.slot === this.server && this.phaseT > 1.0) this.swing(p.slot, this.rng() < 0.55 ? 0.3 : 0.6, (this.rng() - 0.5) * 1.2);
      return;
    }
    if (this.phase !== PHASE.RALLY || this.lastHitter === p.slot) { p.ai = null; return; }
    if (!this.inReach(p)) return;
    if (!p.ai) p.ai = { miss: this.rng() < L.miss, early: this.rng() < 0.3 };
    if (p.ai.done) return;
    const b = this.shuttle;
    const atTop = b.v[1] <= 0.15, dropping = b.p[1] < TABLE.height + 0.15 && b.v[1] < 0;
    if (!(p.ai.early || atTop || dropping)) return;
    p.ai.done = true;
    if (p.ai.miss) { p.lastSwingAnim = this.t; this.emit({ type: 'whiff', who: p.slot }); return; }
    let power;
    if (b.p[1] - TABLE.height > 0.3 && this.rng() < L.smash) power = 0.82 + this.rng() * 0.15;
    else if (this.rng() < 0.25) power = 0.1 + this.rng() * 0.12;   // push
    else power = 0.45 + this.rng() * 0.35 * L.power;
    const opp = this.players[1 - p.slot];
    let aim = opp.x * rightX(p.slot) > 0 ? -0.75 : 0.75;
    aim += (this.rng() - 0.5) * 2 * L.aimErr;
    this.swing(p.slot, power, aim);
  }

  // ---------- network sync ----------
  extraSnap() {
    const b = this.shuttle, r = (v) => Math.round(v * 100) / 100;
    return { w: b.w.map(r), bo: b.bounces, st: b.stage, sv: this.serving ? 1 : 0, nh: b.netHit ? 1 : 0, ns: b.netServe ? 1 : 0, fs: this.firstServer };
  }
  applyExtra(x) {
    const b = this.shuttle;
    b.w = x.w.slice(); b.bounces = x.bo; b.stage = x.st; this.serving = !!x.sv; b.netHit = !!x.nh; b.netServe = !!x.ns; this.firstServer = x.fs;
  }
  applyHit(e) {
    super.applyHit(e);
    const b = this.shuttle;
    b.w = (e.w || [0, 0, 0]).slice();
    b.bounces = 0; b.netHit = false;
    if (String(e.shot).startsWith('serve')) { this.serving = true; b.stage = 0; b.netServe = false; } else this.serving = false;
  }
}
