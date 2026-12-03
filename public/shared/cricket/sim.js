// Cricket batting: CPU bowler, the phone is the bat. Pure ES module (no DOM, no Three.js).
//
// Where the ball goes is never chosen from a shot list. At contact, the bat's measured
// orientation (face normal) and angular velocity (from the phone's gyro) give the bat's surface
// velocity at the contact point, and the ball bounces off that surface with restitution. Front
// face, back of the bat, edges, toe and handle all come from where on the bat the ball meets it.
//
// Contact is judged on *measured* poses: the authoritative ("committed") timeline runs `hold`
// seconds behind the displayed one, so phone samples covering the contact moment have arrived.
// The displayed ball is the committed one extrapolated forward; if a contact is found, it jumps
// (the renderer eases that out).
//
// Coordinates: x across (for a right-hander +x is the off side), y up, z along the pitch.
// Batter's stumps at z = +10.06, bowler's at z = -10.06. Bat-local frame = phone frame:
// +y toward the handle top, -y down the blade to the toe, face normal = -z (the phone's back).
import { mul, conj, rotate } from '../quat.js';

export const PITCH = {
  stumpsZ: 10.06, popZ: 8.84, bowlZ: -10.06, releaseZ: -8.6,
  stumpH: 0.711, stumpHalfW: 0.114,
  boundary: 62,
};
const DT = 1 / 120, SUB = 8, H = DT / SUB;
const G = 9.81;
const BALL = { r: 0.036, k: 0.0061 };
const PITCH_E = 0.55, PITCH_GRIP = 0.12;          // pitch: vertical restitution, pace lost
const FIELD_E = 0.35, ROLL_DECEL = 1.4;           // outfield
// Bat (metres, bat-local). Width is forgiven a little (phones report angle, not position).
export const BAT = {
  bladeTop: -0.16, toe: -0.72, halfW: 0.054, forgiveW: 1.6, thick: 0.05,
  handleTop: 0.14, handleR: 0.02,
  eFace: 0.55, eEdge: 0.3, eBack: 0.22, eToe: 0.3,
};
const HANDS_REST = [0, 0.88, 9.15];                // where the hands are in stance (world)
const SWEET_Y = -0.5;                              // middle of the blade, below the hands (bat-local)
const ASSIST_X = 0.75;                             // how much of the sideways gap footwork closes
const STEP = { ready: 1.4, runup: 1.1, dead: 2.0 };

// Field for a right-hander (x+ = off side); mirrored for left-handers.
const FIELD_RH = [
  { name: 'keeper', p: [0, 12.3], keeper: true },
  { name: 'slip', p: [1.4, 12.1], slip: true },
  { name: 'gully', p: [5.0, 10.8], slip: true },
  { name: 'point', p: [17, 8.5] },
  { name: 'cover', p: [19, -3] },
  { name: 'mid-off', p: [9, -16] },
  { name: 'mid-on', p: [-9, -16] },
  { name: 'midwicket', p: [-19, -3] },
  { name: 'square leg', p: [-18, 8.5] },
  { name: 'fine leg', p: [-30, 32] },
];

const LEVELS = {
  easy:   { pace: [22, 25], swing: 0, seam: 0.2, spin: 0, lengths: { full: 0.35, good: 0.55, short: 0.1 }, lines: [-0.05, 0.05, 0.15] },
  medium: { pace: [26, 31], swing: 1.2, seam: 0.35, spin: 0.18, lengths: { yorker: 0.08, full: 0.3, good: 0.45, short: 0.17 }, lines: [-0.08, 0.02, 0.12, 0.25] },
  hard:   { pace: [30, 36], swing: 2.0, seam: 0.5, spin: 0.22, lengths: { yorker: 0.14, full: 0.26, good: 0.38, short: 0.14, bouncer: 0.08 }, lines: [-0.1, 0.0, 0.1, 0.2, 0.3] },
  nets:   { pace: [24, 28], swing: 0.6, seam: 0.25, spin: 0, lengths: { full: 0.35, good: 0.5, short: 0.15 }, lines: [-0.04, 0.04, 0.12] },
};
// Bounce distance in front of the batter's stumps, metres.
const LENGTH_M = { yorker: [0.6, 1.4], full: [2.2, 3.6], good: [4.5, 7], short: [8, 10], bouncer: [10.5, 12] };

function rand(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const v3 = { sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], len: (a) => Math.hypot(a[0], a[1], a[2]) };

// ---------------- ball flight ----------------
// One substep. Returns 'pitch' | 'ground' | null. Swing: lateral accel before the bounce.
function stepBall(b, h = H) {
  if (b.held) return null;                                      // in a fielder's hands
  const { p, v } = b, s = Math.hypot(v[0], v[1], v[2]), k = BALL.k * s;
  v[0] += (-k * v[0] + (b.bounced ? 0 : b.swing || 0)) * h;
  v[1] += (-G - k * v[1]) * h;
  v[2] += -k * v[2] * h;
  p[0] += v[0] * h; p[1] += v[1] * h; p[2] += v[2] * h;
  if (p[1] - BALL.r <= 0 && v[1] < 0) {
    p[1] = BALL.r;
    if (!b.hit && !b.bounced && Math.abs(p[2]) < 11) {          // on the pitch, before the bat
      v[1] = -v[1] * PITCH_E;
      v[0] = v[0] * (1 - PITCH_GRIP) + (b.turn || 0);           // spin turns it, seam nips it
      v[2] *= 1 - PITCH_GRIP;
      b.bounced = true;
      return 'pitch';
    }
    if (Math.abs(v[1]) > 1.2) { v[1] = -v[1] * FIELD_E; v[0] *= 0.9; v[2] *= 0.9; b.bounced = true; return 'ground'; }
    v[1] = 0; b.rolling = true; b.bounced = true;
  }
  if (b.rolling) {
    const hs = Math.hypot(v[0], v[2]);
    if (hs > 0) { const f = Math.max(0, hs - ROLL_DECEL * h) / hs; v[0] *= f; v[2] *= f; }
  }
  return null;
}

// Find the release velocity so the ball pitches at (xb, zb). Bisection on the launch angle.
export function solveDelivery(from, bounce, speed, swing) {
  const dx = bounce[0] - from[0], dz = bounce[1] - from[2];
  const d = Math.hypot(dx, dz), dir = [dx / d, dz / d];
  const landAt = (ang) => {
    const b = { p: from.slice(), v: [dir[0] * speed * Math.cos(ang), speed * Math.sin(ang), dir[1] * speed * Math.cos(ang)], swing: 0 };
    let t = 0;
    while (t < 2) { stepBall(b); t += H; if (b.bounced) return Math.hypot(b.p[0] - from[0], b.p[2] - from[2]); }
    return 99;
  };
  let lo = -0.5, hi = 0.25;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (landAt(m) < d) lo = m; else hi = m; }
  const a = (lo + hi) / 2;
  // Pre-aim against swing: drift x = 0.5 a t^2 over the flight to the bounce.
  const t = d / (speed * Math.cos(a));
  const aimX = -0.5 * (swing || 0) * t * t;
  const dx2 = bounce[0] + aimX - from[0], d2 = Math.hypot(dx2, dz), dir2 = [dx2 / d2, dz / d2];
  return [dir2[0] * speed * Math.cos(a), speed * Math.sin(a), dir2[1] * speed * Math.cos(a)];
}

// ---------------- the match ----------------
export class CricketMatch {
  static SPORT = 'cricket';
  static TARGETS = [1, 2, 5];       // overs
  static DEFAULT_TARGET = 2;
  static TUNE = { lag: 0.04 };       // screen settings panel: display lag (s) between the sim and your eyes

  constructor(opts = {}) {
    this.sport = 'cricket';
    this.mode = opts.mode || 'overs';                       // overs | chase | nets | turns
    this.overs = CricketMatch.TARGETS.includes(opts.target) ? opts.target : CricketMatch.DEFAULT_TARGET;
    this.target = this.overs;
    this.wicketsMax = opts.wickets || 3;
    this.level = opts.level || 'medium';
    this.rng = rand(opts.seed || Date.now());
    this.hands = opts.hands || ['R', 'R'];
    this.names = opts.names || ['P1', 'P2'];
    this.chaseTarget = opts.chaseTarget || null;
    this.t = 0;              // displayed time
    this.c = 0;              // committed time (behind by `hold`)
    this.hold = 0;           // seconds; set by the host from measured phone delay
    this.poseAt = opts.poseAt || (() => null); // (simTime) -> { q, w } in bat-local/game frame
    this.events = [];
    this.innings = [];
    this.phase = 'lobby';
    this.result = null;
    this.ball = null;        // committed ball state
    this.view = null;        // displayed ball state
    this.acc = 0;
    this.tune = {};          // shared settings panel writes here; cricket ignores it
    // Rally-sport compatibility for the shared screen code (players/score are read for the HUD).
    this.players = [{ kind: 'phone', name: this.names[0] }, { kind: 'ai', name: 'Bowler' }];
    this.score = [0, 0];
  }

  // ---------- public ----------
  start() {
    const first = { batter: 0, runs: 0, wkts: 0, balls: 0, log: [] };
    this.innings = [first];
    if (this.mode === 'chase' && !this.chaseTarget) {
      const rpb = { easy: 1.05, medium: 1.3, hard: 1.55 }[this.level] || 1.3;
      this.chaseTarget = Math.max(4, Math.round(this.overs * 6 * rpb));
    }
    this.result = null;
    this.toPhase('ready');
  }
  get inn() { return this.innings[this.innings.length - 1]; }
  get batter() { return this.inn ? this.inn.batter : 0; }
  get hand() { return this.hands[this.batter] || 'R'; }
  get side() { return this.hand === 'L' ? -1 : 1; }        // +1: off side is +x
  get ballsMax() { return this.mode === 'nets' ? Infinity : this.overs * 6; }
  get target2() { return this.mode === 'chase' ? this.chaseTarget : this.mode === 'turns' && this.innings.length === 2 ? this.innings[0].runs + 1 : null; }

  update(dt) {
    this.acc += Math.min(dt, 0.1);
    while (this.acc >= DT) { this.acc -= DT; this.step(); }
    const ev = this.events; this.events = []; return ev;
  }

  emit(e) { this.events.push({ ...e, t: this.t }); }

  toPhase(ph) {
    this.phase = ph; this.phaseT = 0;
    if (ph === 'ready') { this.ball = null; this.view = null; this.plan = null; }
    if (ph === 'runup') this.planDelivery();
    this.emit({ type: 'phase', phase: ph });
  }

  // ---------- bowling ----------
  pick(weights) {
    const r = this.rng(); let acc = 0;
    for (const [k, w] of Object.entries(weights)) { acc += w; if (r <= acc) return k; }
    return Object.keys(weights)[0];
  }

  planDelivery() {
    const L = LEVELS[this.mode === 'nets' ? 'nets' : this.level] || LEVELS.medium;
    const spinner = this.rng() < L.spin;
    const speed = spinner ? 18 + this.rng() * 3 : L.pace[0] + this.rng() * (L.pace[1] - L.pace[0]);
    const length = this.pick(L.lengths);
    const [l0, l1] = LENGTH_M[length];
    const fromStumps = l0 + this.rng() * (l1 - l0);
    const line = L.lines[Math.floor(this.rng() * L.lines.length)] * this.side;
    const swing = spinner ? 0 : (this.rng() - 0.5) * 2 * L.swing;
    const turn = spinner ? (this.rng() < 0.5 ? -1 : 1) * (0.5 + this.rng() * 0.6) : (this.rng() - 0.5) * 2 * L.seam;
    const relX = -0.55 * this.side;                           // over the wicket
    const from = [relX, 2.15, PITCH.releaseZ];
    // Aim at the line *at the stumps*: the bounce point sits on the straight path from the hand
    // to that line, minus the sideways drift the turn adds after the bounce.
    const zb = PITCH.stumpsZ - fromStumps;
    const tAfter = fromStumps / (speed * 0.85);
    const xb = from[0] + (line - from[0]) * (zb - from[2]) / (PITCH.stumpsZ - from[2]) - turn * tAfter;
    const v = solveDelivery(from, [xb, zb], speed, swing);
    this.plan = { from, v, swing, turn, speed, length, spinner, line };
    // Predict where it crosses the batting plane, for footwork (hands assist).
    const b = { p: from.slice(), v: v.slice(), swing, turn };
    let t = 0, cross = null;
    while (t < 2.5) {
      const z0 = b.p[2]; stepBall(b); t += H;
      if (z0 < HANDS_REST[2] - 0.35 && b.p[2] >= HANDS_REST[2] - 0.35) { cross = { t, p: b.p.slice() }; break; }
    }
    this.plan.cross = cross;
  }

  release() {
    const P = this.plan;
    this.ball = { p: P.from.slice(), v: P.v.slice(), swing: P.swing, turn: P.turn, bounced: false, hit: false, rolling: false };
    this.releaseT = this.c;
    this.contact = null; this.outcome = null; this.timingDone = false;
    this.emit({ type: 'delivery', speed: Math.round(P.speed * 3.6), kind: P.spinner ? 'spin' : 'pace', length: P.length });
  }

  // Footwork + hands: before the ball arrives, the hands move so that the middle of the blade
  // (along the bat's *measured* angle) meets the ball's height, and most of the way to its line.
  // A vertical bat brings the hands up; a horizontal pull keeps them at ball height. Sideways is
  // only partly assisted, so a badly angled bat can still edge or miss. Deterministic in time.
  // poseT: which moment's bat angle to use (defaults to t). The bat's own speed at contact must
  // come from the phone alone, so the hands' velocity is taken with the angle held fixed.
  handsAt(t, poseT = t) {
    const P = this.plan;
    if (!P || !P.cross || this.releaseT == null || this.phase === 'ready' || this.phase === 'runup') return HANDS_REST.slice();
    const k = clamp((t - this.releaseT) / Math.max(0.2, P.cross.t * 0.75), 0, 1);
    const e = k * k * (3 - 2 * k);
    const c = P.cross.p;
    const fwd = P.length === 'yorker' || P.length === 'full' ? -0.3 : P.length === 'short' || P.length === 'bouncer' ? 0.3 : 0;
    const pose = this.poseAt(poseT);
    const sweet = pose ? rotate(pose.q, [0, SWEET_Y, 0]) : [0, SWEET_Y, 0];
    const goal = [
      clamp(HANDS_REST[0] + (c[0] - sweet[0] - HANDS_REST[0]) * ASSIST_X, -0.6, 0.6),
      clamp(c[1] - sweet[1], 0.55, 1.75),
      HANDS_REST[2] + fwd,
    ];
    return HANDS_REST.map((v, i) => v + (goal[i] - v) * e);
  }

  // ---------- main step ----------
  step() {
    this.t += DT; this.phaseT += DT;
    const target = this.t - this.hold;
    if (this.phase === 'ready' && this.phaseT > STEP.ready) this.toPhase('runup');
    else if (this.phase === 'runup' && this.phaseT > STEP.runup) { this.c = this.t - this.hold; this.release(); this.toPhase('flight'); }
    else if (this.phase === 'dead' && this.phaseT > STEP.dead) this.nextBall();
    // Advance the committed timeline (with contact checks) up to t - hold.
    if (this.ball) {
      while (this.c + DT <= target + 1e-9) this.commitStep();
      // Display = committed extrapolated forward without contacts.
      this.view = { ...this.ball, p: this.ball.p.slice(), v: this.ball.v.slice() };
      for (let tt = this.c; tt + H <= this.t; tt += H) stepBall(this.view);
    }
    if (!this.ball) this.c = target;
  }

  commitStep() {
    const b = this.ball, c0 = this.c;
    for (let i = 0; i < SUB; i++) {
      const t0 = c0 + i * H, t1 = t0 + H;
      const p0 = b.p.slice();
      const bounce = stepBall(b);
      if (bounce === 'pitch') this.emit({ type: 'bounce', x: b.p[0], z: b.p[2] });
      if (this.phase === 'flight' && !b.hit) {
        if (this.checkContact(p0, b, t0, t1)) continue;
        this.checkPastBat(p0, b, t1);
      }
    }
    this.c = c0 + DT;
    if (this.phase === 'live') this.runOutcome();
  }

  // ---------- contact ----------
  batPose(t) {
    const s = this.poseAt(t);
    if (!s) return null;
    return { q: s.q, w: s.w, hands: this.handsAt(t) };
  }
  toLocal(pose, p) { return rotate(conj(pose.q), v3.sub(p, pose.hands)); }

  // Swept test of the ball segment against the blade and handle, in bat-local coordinates at
  // both ends of the substep (so a fast-rotating bat is handled too).
  checkContact(p0, b, t0, t1) {
    const A = this.batPose(t0), B = this.batPose(t1);
    if (!A || !B) return false;
    const a = this.toLocal(A, p0), c = this.toLocal(B, b.p);
    const halfT = BAT.thick / 2 + BALL.r, hw = BAT.halfW * BAT.forgiveW + BALL.r;
    // Did the ball's local z cross into the bat slab this substep?
    const crossed = (a[2] > halfT && c[2] <= halfT) || (a[2] < -halfT && c[2] >= -halfT) || (Math.abs(a[2]) <= halfT && Math.abs(c[2]) <= halfT && Math.abs(a[2] - c[2]) > 1e-6);
    if (!crossed) return false;
    const f = Math.abs(a[2] - c[2]) > 1e-9 ? clamp((Math.sign(a[2]) * halfT - a[2]) / (c[2] - a[2]), 0, 1) : 0.5;
    const x = a[0] + (c[0] - a[0]) * f, y = a[1] + (c[1] - a[1]) * f;
    let region = null;
    if (y <= BAT.bladeTop && y >= BAT.toe - BALL.r && Math.abs(x) <= hw) region = y < BAT.toe + 0.05 ? 'toe' : Math.abs(x) > 0.72 * hw ? 'edge' : 'middle';
    else if (y > BAT.bladeTop && y <= BAT.handleTop && Math.abs(x) <= BAT.handleR + BALL.r + 0.02) region = 'handle';
    if (!region) return false;
    // Front or back: the ball's velocity relative to the bat surface along the face normal
    // (face normal is local -z). Approaching the face means relative velocity has +z component.
    const tc = t0 + (t1 - t0) * f;
    const P = this.batPose(tc);
    const R = (u) => rotate(P.q, u);
    const contact = v3.add(P.hands, R([x, y, 0]));
    const wWorld = R(P.w);
    const handsV = v3.scale(v3.sub(this.handsAt(tc + 0.005, tc), this.handsAt(tc - 0.005, tc)), 100);
    const vBat = v3.add(v3.cross(wWorld, v3.sub(contact, P.hands)), handsV);
    const vRel = v3.sub(b.v, vBat);
    const nFace = R([0, 0, -1]);                                  // outward from the face
    const front = v3.dot(vRel, nFace) < 0;                       // moving into the face
    const zone = front ? region : region === 'middle' || region === 'edge' ? 'back' : region;
    let n = front ? nFace : v3.scale(nFace, -1);
    let e = zone === 'middle' ? BAT.eFace : zone === 'edge' ? BAT.eEdge : zone === 'back' ? BAT.eBack : BAT.eToe;
    // Soft hands: a still bat (a block) gives with the ball; a swung bat is firm.
    e *= 0.45 + 0.55 * Math.min(1, v3.len(vBat) / 10);
    if (zone === 'edge') {
      // A rounded edge turns the effective normal toward that side of the bat.
      const sideAxis = R([Math.sign(x), 0, 0]);
      n = v3.scale(v3.add(n, v3.scale(sideAxis, 1.3)), 1 / Math.hypot(1, 1.3));
    }
    const vn = v3.dot(vRel, n);
    if (vn >= 0) return false;                                    // already separating
    const vt = v3.sub(vRel, v3.scale(n, vn));
    const out = v3.add(v3.add(v3.scale(n, -e * vn), v3.scale(vt, 0.8)), vBat);
    b.v = out; b.hit = true; b.bounced = false; b.rolling = false; b.swing = 0;
    // Nudge it off the surface.
    b.p = v3.add(contact, v3.scale(n, BAT.thick / 2 + BALL.r + 0.005));
    this.contact = { t: tc, zone, front, speed: v3.len(out), batSpeed: v3.len(vBat), x, y, v: out.slice() };
    this.onHit();
    return true;
  }

  // The ball went past the bat without contact: did it hit the stumps?
  checkPastBat(p0, b, t1) {
    const sz = PITCH.stumpsZ;
    if (!(p0[2] < sz && b.p[2] >= sz)) return;
    const f = (sz - p0[2]) / (b.p[2] - p0[2]);
    const x = p0[0] + (b.p[0] - p0[0]) * f, y = p0[1] + (b.p[1] - p0[1]) * f;
    this.timingFeedback(null);
    if (Math.abs(x) <= PITCH.stumpHalfW + BALL.r && y <= PITCH.stumpH + BALL.r) {
      this.emit({ type: 'stumps' });
      return this.finishBall({ kind: 'out', how: 'bowled', runs: 0 });
    }
    this.finishBall({ kind: 'dot', how: 'missed', runs: 0, beaten: true });
  }

  // Early/late feedback: compare the bat's fastest moment near the ball's arrival with the
  // arrival itself (from the measured poses), plus where on the bat it hit.
  timingFeedback(contact) {
    if (this.timingDone) return;
    this.timingDone = true;
    const ta = contact ? contact.t : this.plan.cross ? this.releaseT + this.plan.cross.t : this.c;
    let peakT = null, peak = 0;
    for (let t = ta - 0.35; t <= ta + 0.2; t += 0.005) {
      const s = this.poseAt(t);
      if (!s) continue;
      const w = Math.hypot(s.w[0], s.w[1], s.w[2]);
      if (w > peak) { peak = w; peakT = t; }
    }
    const swung = peak > 4;                                       // rad/s: a real swing, not a block
    this.emit({ type: 'timing', who: 0, result: contact ? contact.zone : swung ? 'missed-swing' : 'left',
      ms: swung && peakT != null ? Math.round((peakT - ta) * 1000) : null, front: contact ? contact.front : null });
  }

  onHit() {
    this.timingFeedback(this.contact);
    this.phase = 'live'; this.phaseT = 0;
    this.outcome = this.resolveHit();
    this.emit({ type: 'hit', who: 0, zone: this.contact.zone, front: this.contact.front, speed: Math.round(this.contact.speed * 3.6), shot: this.outcome.shot });
  }

  // ---------- fielding ----------
  fielders() { return FIELD_RH.map((f) => ({ ...f, p: [f.p[0] * this.side, f.p[1]] })); }

  // Simulate the hit ball and decide what happens: caught, boundary, or runs when it's fielded.
  resolveHit() {
    const b = { ...this.ball, p: this.ball.p.slice(), v: this.ball.v.slice() };
    const F = this.fielders();
    const shot = this.shotName(b.v);
    let t = 0, firstBounceT = null, dropped = null;
    const tried = new Set();                                        // one chance per fielder
    // Catches (before the first bounce).
    for (; t < 8; t += H) {
      const p = b.p;
      if (!b.bounced) {
        for (const f of F) {
          if (tried.has(f.name)) continue;
          const dx = p[0] - f.p[0], dz = p[2] - f.p[1], d = Math.hypot(dx, dz);
          const react = f.keeper ? 0.1 : f.slip ? 0.15 : 0.35, speed = f.keeper ? 2.5 : f.slip ? 3 : 6.5;
          const maxH = f.keeper || f.slip ? 2.1 : 3.1;
          const reach = 1.1 + Math.max(0, t - react) * speed;
          if (p[1] <= maxH && p[1] >= 0.15 && d <= reach && t > 0.05) {
            tried.add(f.name);
            const run = Math.max(0, d - 1.1);
            const sp = Math.hypot(b.v[0], b.v[1], b.v[2]);
            // Harder when they have to run or dive, and when it's flying at them fast.
            const chance = (run < 0.6 ? 0.93 : clamp(0.9 - run * 0.06, 0.35, 0.9)) * clamp(1.25 - sp / 45, 0.45, 1);
            if (this.rng() < chance) return { kind: 'out', how: 'caught', by: f.name, at: t, stopAt: t, runs: 0, shot, p: p.slice() };
            dropped = dropped || f.name;
          }
        }
      }
      if (Math.hypot(p[0], p[2]) >= PITCH.boundary) return { kind: 'runs', runs: b.bounced ? 4 : 6, boundary: true, at: t, shot, dropped };
      const r = stepBall(b);
      if (r && firstBounceT == null) firstBounceT = t;
      if (b.rolling && Math.hypot(b.v[0], b.v[2]) < 0.3) break;
    }
    // Ground fielding: the earliest point a fielder can reach the ball once it's low.
    const path = [];
    const b2 = { ...this.ball, p: this.ball.p.slice(), v: this.ball.v.slice() };
    for (let tt = 0; tt < 8; tt += DT) { for (let i = 0; i < SUB; i++) stepBall(b2); path.push({ t: tt + DT, p: b2.p.slice(), v: b2.v.slice() }); if (Math.hypot(b2.p[0], b2.p[2]) >= PITCH.boundary) break; }
    let best = null;
    for (const s of path) {
      if (s.p[1] > 1.0) continue;
      for (const f of F) {
        if (f.keeper && s.p[2] < PITCH.stumpsZ - 1) continue;
        const d = Math.hypot(s.p[0] - f.p[0], s.p[2] - f.p[1]);
        // A dive stops anything within reach; running across, a fielder only cuts off a ball that
        // has slowed down (a hard-hit ball in the gap beats them to the rope).
        const sp = Math.hypot(s.v[0], s.v[2]);
        const reach = d <= 1.2 + Math.min(1.3, Math.max(0, s.t - 0.3) * 4);
        const run = sp < 13 && d <= 1.2 + Math.max(0, s.t - 0.5) * 5.5;
        // Having to run or dive costs time to gather and turn before the throw.
        if (reach || run) { best = { t: s.t + (d > 2.5 ? 0.6 : d > 1.2 ? 0.3 : 0), stop: s.t, p: s.p, f }; break; }
      }
      if (best) break;
    }
    if (!best) {
      const last = path[path.length - 1];
      if (Math.hypot(last.p[0], last.p[2]) >= PITCH.boundary) return { kind: 'runs', runs: 4, boundary: true, at: last.t, shot, dropped };
      best = { t: last.t + 1.5, stop: last.t, p: last.p, f: F[0] };
    }
    const toEnd = Math.min(Math.hypot(best.p[0], best.p[2] - PITCH.stumpsZ), Math.hypot(best.p[0], best.p[2] - PITCH.bowlZ));
    const total = best.t + toEnd / 28 + 0.4;
    const runs = clamp(Math.floor(total / 3.0), 0, 3);
    return { kind: runs ? 'runs' : 'dot', runs, at: best.t, stopAt: best.stop, by: best.f.name, shot, p: best.p.slice(), dropped };
  }

  shotName(v) {
    const s = this.side, speed = Math.hypot(v[0], v[1], v[2]);
    if (this.contact.zone === 'back') return 'Back of the bat';
    if (this.contact.zone === 'handle') return 'Off the handle';
    if (this.contact.zone === 'edge') return v[2] > 0 ? (this.contact.front ? 'Thick edge' : 'Edge') : 'Outside edge';
    if (speed < 7) return 'Defended';
    // Angle from straight back down the pitch (toward -z) toward the off side (+x for RH).
    const ang = Math.atan2(v[0] * s, -v[2]) * 180 / Math.PI;
    const lofted = v[1] > 4 ? 'Lofted ' : '';
    const a = Math.abs(ang), off = ang > 0;
    let name;
    if (a < 15) name = 'straight drive';
    else if (a < 45) name = off ? 'off drive' : 'on drive';
    else if (a < 75) name = off ? 'cover drive' : 'midwicket';
    else if (a < 110) name = off ? 'cut' : 'pull';
    else if (a < 150) name = off ? 'late cut' : 'glance';
    else name = off ? 'edge to third man' : 'fine glance';
    return lofted + name;
  }

  runOutcome() {
    const o = this.outcome;
    if (!o) return;
    const el = this.c - this.contact.t;
    // Caught or fielded: the ball stops in the fielder's hands (it doesn't fly on past them).
    if (o.stopAt != null && el >= o.stopAt && !this.ball.held) {
      this.ball.p = o.p.slice(); this.ball.p[1] = Math.max(this.ball.p[1], 0.6);
      this.ball.v = [0, 0, 0]; this.ball.held = true;
      if (o.how !== 'caught') this.emit({ type: 'fielded', by: o.by });
    }
    if (el < o.at) return;
    if (o.how === 'caught') this.emit({ type: 'caught', by: o.by });
    this.finishBall(o);
  }

  // ---------- scoring ----------
  finishBall(o) {
    if (this.phase === 'dead') return;
    const inn = this.inn;
    inn.balls++;
    if (o.kind === 'out') { if (this.mode !== 'nets') inn.wkts++; }
    else inn.runs += o.runs;
    inn.log.push(o.kind === 'out' ? 'W' : String(o.runs));
    this.emit({ type: 'ball', ...o, runsTotal: inn.runs, wkts: inn.wkts, balls: inn.balls });
    if (o.boundary) this.emit({ type: o.runs === 6 ? 'six' : 'four' });
    this.phase = 'dead'; this.phaseT = 0;
    this.emit({ type: 'phase', phase: 'dead' });
    this.score = [inn.runs, inn.wkts];
  }

  nextBall() {
    const inn = this.inn, tgt = this.target2;
    const allOut = this.mode !== 'nets' && inn.wkts >= this.wicketsMax;
    const done = allOut || inn.balls >= this.ballsMax || (tgt != null && inn.runs >= tgt);
    if (inn.balls % 6 === 0 && inn.balls > 0 && !done) this.emit({ type: 'over', overs: inn.balls / 6 });
    if (!done) return this.toPhase('ready');
    // Innings over.
    if (this.mode === 'turns' && this.innings.length === 1) {
      this.emit({ type: 'innings', runs: inn.runs, wkts: inn.wkts, next: 1 });
      this.innings.push({ batter: 1, runs: 0, wkts: 0, balls: 0, log: [] });
      this.score = [0, 0];
      return this.toPhase('ready');
    }
    this.finishMatch();
  }

  finishMatch() {
    const inn = this.inn, tgt = this.target2;
    let winner = -1, text;
    if (this.mode === 'chase') { winner = inn.runs >= tgt ? 0 : 1; text = winner === 0 ? `Chased down ${tgt}!` : `Fell short by ${tgt - 1 - inn.runs + 1} run${tgt - inn.runs === 1 ? '' : 's'}`; }
    else if (this.mode === 'turns') {
      const [a, b] = [this.innings[0].runs, this.innings[1].runs];
      winner = a > b ? 0 : b > a ? 1 : -1;
      text = winner < 0 ? `Tie on ${a}` : `${this.names[winner]} wins by ${Math.abs(a - b)} run${Math.abs(a - b) === 1 ? '' : 's'}`;
    } else { winner = 0; text = `${inn.runs}/${inn.wkts} off ${Math.floor(inn.balls / 6)}.${inn.balls % 6} overs`; }
    this.result = { winner, text };
    this.phase = 'over'; this.phaseT = 0;
    this.emit({ type: 'over-match', winner, text });
  }

  // HUD lines for the screen.
  hud() {
    const inn = this.inn || { runs: 0, wkts: 0, balls: 0 };
    const ov = `${Math.floor(inn.balls / 6)}.${inn.balls % 6}`;
    const tgt = this.target2;
    return {
      batter: this.names[this.batter],
      score: this.mode === 'nets' ? `${inn.runs}` : `${inn.runs}/${inn.wkts}`,
      overs: this.mode === 'nets' ? `${inn.balls} balls` : `Ov ${ov} / ${this.overs}`,
      need: tgt != null ? `Need ${Math.max(0, tgt - inn.runs)} off ${Math.max(0, this.ballsMax - inn.balls)}` : null,
      log: inn.log ? inn.log.slice(-6) : [],
    };
  }
}
