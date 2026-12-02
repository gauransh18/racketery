// Table tennis physics: ball flight with drag + Magnus (topspin/backspin), table / net / floor
// contacts with sub-stepping, and shot + serve solvers. Pure ES module (no DOM, no Three.js).
// Axes match badminton: x across, y up, z along the table; net at z = 0.
import { DT } from '../physics.js';

export const TABLE = {
  halfLen: 1.37,      // end lines at |z| = 1.37
  halfWidth: 0.7625,  // side lines at |x| = 0.7625
  height: 0.76,       // playing surface
  netH: 0.1525,       // net top above the surface
  netOver: 0.1525,    // net posts stick out this far past the side lines
};
export const BALL_R = 0.02;
export const NET_TOP = TABLE.height + TABLE.netH;
const G = 9.81;
const K_DRAG = 0.13;        // per metre: terminal speed ~8.7 m/s, like a 40 mm 2.7 g ball
const K_MAG = 0.0042;       // Magnus strength: a = K_MAG * (spin x v)
const SPIN_DECAY = 0.15;    // per second
const E_TABLE = 0.88;       // vertical restitution on the table
const GRIP = 0.35;          // fraction of contact-point slip removed per table bounce
export const SUB = 4;       // substeps per sim step: a 25 m/s smash moves ~5 cm per substep
const H = DT / SUB;

// One substep. b: { p, v, w } (w = spin vector, rad/s). Returns a contact or null:
// { type: 'table' | 'net' | 'floor', x, z }.
export function stepBall(b) {
  const { p, v, w } = b;
  const s = Math.hypot(v[0], v[1], v[2]);
  // Magnus: w x v
  const mx = w[1] * v[2] - w[2] * v[1], my = w[2] * v[0] - w[0] * v[2], mz = w[0] * v[1] - w[1] * v[0];
  v[0] += (-K_DRAG * s * v[0] + K_MAG * mx) * H;
  v[1] += (-G - K_DRAG * s * v[1] + K_MAG * my) * H;
  v[2] += (-K_DRAG * s * v[2] + K_MAG * mz) * H;
  const decay = 1 - SPIN_DECAY * H;
  w[0] *= decay; w[1] *= decay; w[2] *= decay;
  const z0 = p[2], y0 = p[1];
  p[0] += v[0] * H; p[1] += v[1] * H; p[2] += v[2] * H;

  // Net: crossing z = 0 below the tape (interpolated at the crossing).
  if (z0 !== 0 && Math.sign(z0) !== Math.sign(p[2])) {
    const f = z0 / (z0 - p[2]);
    const yc = y0 + (p[1] - y0) * f, xc = p[0];
    if (Math.abs(xc) <= TABLE.halfWidth + TABLE.netOver && yc - BALL_R < NET_TOP && yc > TABLE.height) {
      if (yc > NET_TOP - BALL_R * 0.4) {
        // Clips the tape: keeps going over, much slower ("net cord").
        v[0] *= 0.4; v[2] *= 0.35; v[1] = Math.abs(v[1]) * 0.3 + 0.6;
      } else {
        // Into the net: drops back on this side.
        p[2] = Math.sign(z0) * 0.01;
        v[0] *= 0.2; v[1] = Math.min(v[1], 0) * 0.2; v[2] = -v[2] * 0.1;
      }
      return { type: 'net', x: xc, z: 0 };
    }
  }

  // Table surface (only within its edges, only when coming down onto it).
  if (v[1] < 0 && p[1] - BALL_R <= TABLE.height && y0 - BALL_R >= TABLE.height - 0.02
      && Math.abs(p[0]) <= TABLE.halfWidth && Math.abs(p[2]) <= TABLE.halfLen) {
    p[1] = TABLE.height + BALL_R;
    v[1] = -v[1] * E_TABLE;
    // Friction at the contact point: topspin kicks forward, backspin checks the ball.
    // Contact point velocity u = v + w x r, r = (0, -R, 0) => (vx + wz R, vz - wx R).
    const ux = v[0] + w[2] * BALL_R, uz = v[2] - w[0] * BALL_R;
    v[0] -= GRIP * ux; v[2] -= GRIP * uz;
    w[0] *= 0.6; w[1] *= 0.6; w[2] *= 0.6;
    return { type: 'table', x: p[0], z: p[2] };
  }

  if (p[1] - BALL_R <= 0) {
    p[1] = BALL_R;
    v[0] *= 0.6; v[2] *= 0.6; v[1] = Math.abs(v[1]) * 0.6;
    return { type: 'floor', x: p[0], z: p[2] };
  }
  return null;
}

// One sim step (SUB substeps). Returns contacts in order.
export function stepBallFull(b) {
  const out = [];
  for (let i = 0; i < SUB; i++) { const c = stepBall(b); if (c) out.push(c); }
  return out;
}

// Predict a trajectory (copies state). Samples every sim step: { t, p, v, contacts }.
export function predictBall(b0, maxT = 2) {
  const b = { p: b0.p.slice(), v: b0.v.slice(), w: b0.w.slice() };
  const out = [];
  let t = 0;
  while (t < maxT) {
    const contacts = stepBallFull(b);
    t += DT;
    out.push({ t, p: b.p.slice(), v: b.v.slice(), contacts });
    if (contacts.some((c) => c.type === 'floor')) break;
  }
  return out;
}

// Topspin axis for horizontal travel direction d: up x d = (dz, 0, -dx). Spin s > 0 is topspin
// (Magnus pushes it down); s < 0 is backspin (floats). Keeps the flight in one vertical plane.
function spinAxis(dx, dz) { return [dz, 0, -dx]; }

// 2D flight in the shot's vertical plane with spin s along the topspin axis.
// Returns distance s where the ball first comes down to the table-contact height, and the
// height when passing sNet (the net's distance along the line), if it does.
function fly2D(h0, speed, angle, spin, sNet) {
  let x = 0, y = h0, u = speed * Math.cos(angle), w = speed * Math.sin(angle), t = 0, netY = null;
  let sp = spin;
  const hContact = TABLE.height + BALL_R;
  while (t < 3) {
    const v = Math.hypot(u, w);
    // Magnus in the plane: (up x d) x (u d + w up) = w d - u up, so a_u = K s w, a_y = -K s u.
    u += (-K_DRAG * v * u + K_MAG * sp * w) * H;
    w += (-G - K_DRAG * v * w - K_MAG * sp * u) * H;
    sp *= 1 - SPIN_DECAY * H;
    const xPrev = x;
    x += u * H; y += w * H; t += H;
    if (netY === null && sNet != null && xPrev < sNet && x >= sNet) netY = y;
    if (w < 0 && y <= hContact) return { s: x, t, netY };
    if (u <= 0.01) break;
  }
  return { s: -1, t, netY };
}

function solveSpeed(h0, d, angle, spin, sNet, vMin, vMax) {
  let lo = vMin, hi = vMax;
  if (fly2D(h0, hi, angle, spin, sNet).s < d) return null;
  if (fly2D(h0, lo, angle, spin, sNet).s > d) return null;
  for (let i = 0; i < 26; i++) {
    const mid = (lo + hi) / 2;
    if (fly2D(h0, mid, angle, spin, sNet).s < d) lo = mid; else hi = mid;
  }
  const speed = (lo + hi) / 2;
  return { speed, ...fly2D(h0, speed, angle, spin, sNet) };
}

// Shot styles: launch angles to try (degrees, in order), spin (rad/s), speed range.
export const TT_SHOTS = {
  smash: { angles: [-6, -2, 2, 6, 10], spin: 30, v: [9, 26] },
  drive: { angles: [4, 8, 12, 16, 20, 0], spin: 110, v: [5, 17] },
  block: { angles: [6, 10, 14, 18, 2], spin: 10, v: [3, 11] },
  push:  { angles: [18, 26, 34, 12, 42], spin: -60, v: [2, 7] },
  lob:   { angles: [50, 58, 42, 66], spin: 40, v: [3, 12] },
};
const NET_MARGIN = 0.03;

// Launch from `from` so the ball's first table contact is at target {x, z} (opponent half),
// clearing the net. Returns { v, w, ok }.
export function solveTTShot(type, from, target) {
  const st = TT_SHOTS[type] || TT_SHOTS.drive;
  const dx = target.x - from[0], dz = target.z - from[2];
  const d = Math.hypot(dx, dz);
  const dir = [dx / d, dz / d];
  const sNet = from[2] * dz < 0 ? Math.abs(from[2] / dir[1]) : null;
  const tryAll = (angles, spin, vr) => {
    for (const deg of angles) {
      const a = deg * Math.PI / 180;
      const r = solveSpeed(from[1], d, a, spin, sNet, vr[0], vr[1]);
      if (!r) continue;
      if (sNet != null && (r.netY == null || r.netY - BALL_R < NET_TOP + NET_MARGIN)) continue;
      return { speed: r.speed, angle: a, spin };
    }
    return null;
  };
  let sol = tryAll(st.angles, st.spin, st.v);
  if (!sol) { const all = []; for (let a = -8; a <= 70; a += 4) all.push(a); sol = tryAll(all, st.spin * 0.5, [1.5, 28]); }
  const ax = spinAxis(dir[0], dir[1]);
  if (!sol) {
    // No clean answer (e.g. ball taken very low behind the end): a weak pop that may miss.
    const a = 35 * Math.PI / 180, sp = 4;
    return { v: [dir[0] * sp * Math.cos(a), sp * Math.sin(a), dir[1] * sp * Math.cos(a)], w: [0, 0, 0], ok: false };
  }
  const hs = sol.speed * Math.cos(sol.angle);
  return {
    v: [dir[0] * hs, sol.speed * Math.sin(sol.angle), dir[1] * hs],
    w: ax.map((c) => c * sol.spin),
    ok: true,
  };
}

// Serve: the ball must bounce on the server's half first, then the receiver's. Struck ~30 cm
// above the table (lower and the second bounce can't clear the net).
// Deterministic search over first-bounce distance and launch angle; picks the legal serve
// whose second bounce lands closest to `target`. Returns { v, w, ok }.
export function solveTTServe(from, target, long) {
  const dx = target.x - from[0], dz = target.z - from[2];
  const dist = Math.hypot(dx, dz);
  const dir = [dx / dist, dz / dist];
  const sideS = Math.sign(from[2]);
  const spin = long ? 40 : -30;
  const ax = spinAxis(dir[0], dir[1]);
  let best = null;
  for (const z1 of [0.55, 0.7, 0.85, 1.0, 1.12]) {           // first bounce, metres from the net
    const d1 = Math.abs((from[2] - sideS * z1) / dir[1]);
    for (const deg of [-32, -26, -20, -15, -10, -5]) {
      const a = deg * Math.PI / 180;
      const r = solveSpeed(from[1], d1, a, spin, null, 1, 16);
      if (!r) continue;
      const hs = r.speed * Math.cos(a);
      const b = { p: from.slice(), v: [dir[0] * hs, r.speed * Math.sin(a), dir[1] * hs], w: ax.map((c) => c * spin) };
      const contacts = [];
      for (const s of predictBall(b, 2.5)) { contacts.push(...s.contacts); if (contacts.length >= 2) break; }
      const [c1, c2] = contacts;
      if (!c1 || !c2 || c1.type !== 'table' || c2.type !== 'table') continue;
      if (Math.sign(c1.z) !== sideS || Math.sign(c2.z) !== -sideS) continue;
      const err = Math.hypot(c2.x - target.x, c2.z - target.z);
      if (!best || err < best.err) best = { err, v: b.v, w: b.w };
    }
  }
  if (!best) return { v: [dir[0] * 2, 1, dir[1] * 2], w: [0, 0, 0], ok: false };
  return { v: best.v, w: best.w, ok: true };
}

export function onTable(x, z) { return Math.abs(x) <= TABLE.halfWidth && Math.abs(z) <= TABLE.halfLen; }
