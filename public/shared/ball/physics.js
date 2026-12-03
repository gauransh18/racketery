// Ball physics for court sports (tennis, pickleball, squash): drag + Magnus spin, floor bounces
// with spin-aware friction, a net, and walls; all contacts sub-stepped with plane-crossing checks.
// Parameterised by an `env`, so each sport is a config. Pure ES module (no DOM, no Three.js).
//
// env = {
//   ball:  { r, k (drag per m), kM (Magnus), decay (spin /s) },
//   floor: { e (vertical restitution), grip (slip removed per bounce) },
//   net:   { hc (centre height), hp (post height), halfW } | null,
//   walls: { front: {z, e}, back: {z, e}, side: {x, e} } | null,     // squash box
// }
import { DT } from '../physics.js';

const G = 9.81;
export const SUB = 6;            // substeps per sim step: a 40 m/s ball moves ~5.5 cm per substep
const H = DT / SUB;

export function netHeightAt(net, x) {
  const f = Math.min(1, Math.abs(x) / net.halfW);
  return net.hc + (net.hp - net.hc) * f;
}

// One substep. b: { p, v, w }. Returns an array of contacts (often empty).
export function stepBall(b, env) {
  const { p, v, w } = b, { r, k, kM, decay } = env.ball;
  const out = [];
  const s = Math.hypot(v[0], v[1], v[2]);
  const mx = w[1] * v[2] - w[2] * v[1], my = w[2] * v[0] - w[0] * v[2], mz = w[0] * v[1] - w[1] * v[0];
  v[0] += (-k * s * v[0] + kM * mx) * H;
  v[1] += (-G - k * s * v[1] + kM * my) * H;
  v[2] += (-k * s * v[2] + kM * mz) * H;
  const d = 1 - decay * H;
  w[0] *= d; w[1] *= d; w[2] *= d;
  const x0 = p[0], y0 = p[1], z0 = p[2];
  p[0] += v[0] * H; p[1] += v[1] * H; p[2] += v[2] * H;

  // Net at z = 0: interpolate the crossing point.
  if (env.net && z0 !== 0 && Math.sign(z0) !== Math.sign(p[2])) {
    const f = z0 / (z0 - p[2]);
    const yc = y0 + (p[1] - y0) * f, xc = x0 + (p[0] - x0) * f;
    const top = netHeightAt(env.net, xc);
    if (Math.abs(xc) <= env.net.halfW && yc - r < top && yc > 0) {
      if (yc > top - r * 0.4) { v[0] *= 0.5; v[2] *= 0.4; v[1] = Math.abs(v[1]) * 0.3 + 0.8; } // net cord: dribbles over
      else { p[2] = Math.sign(z0) * 0.02; v[0] *= 0.2; v[1] = Math.min(v[1], 0) * 0.2; v[2] = -v[2] * 0.1; }
      out.push({ type: 'net', x: xc, y: yc, z: 0 });
    }
  }

  // Walls (squash): resolve each plane the ball has crossed, one at a time (corners hit two).
  if (env.walls) {
    const W = env.walls;
    const wall = (axis, limit, sign, e, which) => {
      // sign: +1 means the wall is at +limit (ball must stay below limit - r), -1 at -limit.
      const pos = p[axis] * sign;
      if (pos + r > limit && v[axis] * sign > 0) {
        p[axis] = sign * (limit - r);
        v[axis] = -v[axis] * e;
        // Wall friction on the other two axes, and the spin mostly dies.
        for (const a of [0, 1, 2]) if (a !== axis) v[a] *= 0.8;
        w[0] *= 0.5; w[1] *= 0.5; w[2] *= 0.5;
        out.push({ type: 'wall', which, x: p[0], y: p[1], z: p[2] });
      }
    };
    if (W.front) wall(2, -W.front.z, -1, W.front.e, 'front');
    if (W.back) wall(2, W.back.z, 1, W.back.e, 'back');
    if (W.side) { wall(0, W.side.x, 1, W.side.e, 'right'); wall(0, W.side.x, -1, W.side.e, 'left'); }
  }

  // Floor
  if (p[1] - r <= 0 && v[1] < 0) {
    p[1] = r;
    v[1] = -v[1] * env.floor.e;
    // Contact-point slip u = v + w x (0, -r, 0) = (vx + wz r, vz - wx r); friction removes part of it.
    const g = env.floor.grip;
    const ux = v[0] + w[2] * r, uz = v[2] - w[0] * r;
    v[0] -= g * ux; v[2] -= g * uz;
    w[0] *= 0.55; w[1] *= 0.55; w[2] *= 0.55;
    out.push({ type: 'floor', x: p[0], y: 0, z: p[2] });
  }
  return out;
}

export function stepBallFull(b, env) {
  const out = [];
  for (let i = 0; i < SUB; i++) out.push(...stepBall(b, env));
  return out;
}

// Predict (copies state). One sample per sim step: { t, p, v, contacts }.
export function predictBall(b0, env, maxT = 3, stopAfterFloors = 2) {
  const b = { p: b0.p.slice(), v: b0.v.slice(), w: b0.w.slice() };
  const out = [];
  let t = 0, floors = 0;
  while (t < maxT) {
    const contacts = stepBallFull(b, env);
    t += DT;
    out.push({ t, p: b.p.slice(), v: b.v.slice(), contacts });
    floors += contacts.filter((c) => c.type === 'floor').length;
    if (floors >= stopAfterFloors) break;
  }
  return out;
}

// Topspin axis for horizontal travel direction d: up x d = (dz, 0, -dx). s > 0 = topspin.
const spinAxis = (dx, dz) => [dz, 0, -dx];

// Flight in the shot's vertical plane (drag + in-plane Magnus: a_u = kM s w, a_y = -kM s u).
// mode 'floor': returns distance where it comes down to ball-radius height; also height at sNet.
// mode 'wall':  returns height when the horizontal distance reaches `until`.
function fly2D(env, h0, speed, angle, spin, opt) {
  const { r, k, kM, decay } = env.ball;
  let x = 0, y = h0, u = speed * Math.cos(angle), w = speed * Math.sin(angle), t = 0, netY = null, sp = spin;
  while (t < 4) {
    const v = Math.hypot(u, w);
    u += (-k * v * u + kM * sp * w) * H;
    w += (-G - k * v * w - kM * sp * u) * H;
    sp *= 1 - decay * H;
    const xp = x;
    x += u * H; y += w * H; t += H;
    if (opt.sNet != null && netY === null && xp < opt.sNet && x >= opt.sNet) netY = y;
    if (opt.until != null && x >= opt.until) return { y, t };
    if (w < 0 && y <= r) return opt.until != null ? { y: -1, t } : { s: x, t, netY, y };
    if (u <= 0.01) break;
  }
  return { s: -1, t, netY, y: -1 };
}

function bisect(f, lo, hi, want) {
  // f increasing in its argument; find arg with f(arg) = want.
  const flo = f(lo), fhi = f(hi);
  if (!(flo <= want && fhi >= want)) return null;
  for (let i = 0; i < 26; i++) { const m = (lo + hi) / 2; if (f(m) < want) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

// Land the first bounce at target {x, z}, clearing the net (if any) by a margin.
// style: { angles: [deg...], spin, v: [min, max] }. Returns { v, w, ok }.
export function solveFloorShot(env, style, from, target, margin = 0.05, vMax = style.v[1] * 1.3) {
  const dx = target.x - from[0], dz = target.z - from[2];
  const d = Math.hypot(dx, dz), dir = [dx / d, dz / d];
  const sNet = env.net && from[2] * dz < 0 ? Math.abs(from[2] / dir[1]) : null;
  const netTop = sNet != null ? netHeightAt(env.net, from[0] + dir[0] * sNet) : 0;
  const tryAll = (angles, spin, vr) => {
    for (const deg of angles) {
      const a = deg * Math.PI / 180;
      const speed = bisect((v) => fly2D(env, from[1], v, a, spin, { sNet }).s, vr[0], vr[1], d);
      if (speed == null) continue;
      const res = fly2D(env, from[1], speed, a, spin, { sNet });
      if (sNet != null && (res.netY == null || res.netY - env.ball.r < netTop + margin)) continue;
      return { speed, angle: a, spin };
    }
    return null;
  };
  let sol = tryAll(style.angles, style.spin, style.v);
  // Fallback: any angle, up to the sport's top speed (a soft shot taken from deep needs more pace).
  if (!sol) { const all = []; for (let a = -10; a <= 70; a += 4) all.push(a); sol = tryAll(all, style.spin * 0.5, [1.5, Math.max(vMax, style.v[1] * 1.3)]); }
  const ax = spinAxis(dir[0], dir[1]);
  if (!sol) { const a = 0.6, sp = 6; return { v: [dir[0] * sp * Math.cos(a), sp * Math.sin(a), dir[1] * sp * Math.cos(a)], w: [0, 0, 0], ok: false }; }
  const hs = sol.speed * Math.cos(sol.angle);
  return { v: [dir[0] * hs, sol.speed * Math.sin(sol.angle), dir[1] * hs], w: ax.map((c) => c * sol.spin), ok: true };
}

// Squash: hit the front wall (z = env.walls.front.z) at target {x, y}. Returns { v, w, ok }.
export function solveWallShot(env, style, from, target) {
  const zWall = env.walls.front.z + env.ball.r;
  const dx = target.x - from[0], dz = zWall - from[2];
  const d = Math.hypot(dx, dz), dir = [dx / d, dz / d];
  const tryAll = (angles, spin, vr) => {
    for (const deg of angles) {
      const a = deg * Math.PI / 180;
      const speed = bisect((v) => fly2D(env, from[1], v, a, spin, { until: d }).y ?? -1, vr[0], vr[1], target.y);
      if (speed != null) return { speed, angle: a, spin };
    }
    return null;
  };
  let sol = tryAll(style.angles, style.spin, style.v);
  if (!sol) { const all = []; for (let a = -10; a <= 70; a += 4) all.push(a); sol = tryAll(all, 0, [2, style.v[1] * 1.3]); }
  const ax = spinAxis(dir[0], dir[1]);
  if (!sol) return { v: [dir[0] * 10, 3, dir[1] * 10], w: [0, 0, 0], ok: false };
  const hs = sol.speed * Math.cos(sol.angle);
  return { v: [dir[0] * hs, sol.speed * Math.sin(sol.angle), dir[1] * hs], w: ax.map((c) => c * sol.spin), ok: true };
}
