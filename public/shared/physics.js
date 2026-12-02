// Shuttle physics and shot solver. Pure ES module: no DOM, no Three.js.
// Axes: x across the court, y up, z along the court. Net at z = 0.
// Player 0 owns +z, player 1 owns -z.

export const COURT = {
  halfLen: 6.7,          // baseline at |z| = 6.7
  halfWidth: 2.59,       // singles sideline at |x| = 2.59
  halfWidthDoubles: 3.05,
  shortService: 1.98,    // short service line from net
  netHeight: 1.53,
  netPostHeight: 1.55,
};

export const G = 9.81;
// Terminal velocity ~6.8 m/s for a real feather shuttle. Slightly higher keeps rallies snappy.
export const TERMINAL_V = 7.4;
export const DRAG_K = G / (TERMINAL_V * TERMINAL_V);
export const DT = 1 / 120;

// One semi-implicit Euler step, mutates p and v ([x,y,z]).
export function stepShuttle(p, v, dt = DT) {
  const s = Math.hypot(v[0], v[1], v[2]);
  const k = DRAG_K * s;
  v[0] += -k * v[0] * dt;
  v[1] += (-G - k * v[1]) * dt;
  v[2] += -k * v[2] * dt;
  p[0] += v[0] * dt;
  p[1] += v[1] * dt;
  p[2] += v[2] * dt;
}

// Sample a trajectory until it hits the floor or maxT. Returns [{t, p:[x,y,z]}].
export function predictPath(p0, v0, maxT = 4, every = 2) {
  const p = p0.slice(), v = v0.slice();
  const out = [];
  let t = 0, i = 0;
  while (t < maxT && p[1] > 0) {
    stepShuttle(p, v);
    t += DT;
    if (++i % every === 0) out.push({ t, p: p.slice(), vy: v[1] });
  }
  out.push({ t, p: p.slice(), vy: v[1] });
  return out;
}

// 2D flight in the vertical plane: horizontal speed u, vertical w.
// Returns where it lands (s) and height when it passes sNet (if any).
function fly2D(h0, speed, angle, sNet) {
  let s = 0, y = h0;
  let u = speed * Math.cos(angle), w = speed * Math.sin(angle);
  let netY = null, t = 0, apex = h0;
  while (y > 0 && t < 8) {
    const sp = Math.hypot(u, w);
    const k = DRAG_K * sp;
    u += -k * u * DT;
    w += (-G - k * w) * DT;
    const sPrev = s;
    s += u * DT;
    y += w * DT;
    t += DT;
    if (y > apex) apex = y;
    if (netY === null && sNet != null && sPrev < sNet && s >= sNet) netY = y;
    if (u < 1e-3 && s < (sNet ?? 0)) break; // stalled before the net
  }
  return { s, t, netY, apex };
}

// Solve launch speed so the shuttle lands at horizontal distance d for a fixed angle.
// Range saturates with drag, so this can fail; callers try several angles.
function solveSpeed(h0, d, angle, sNet) {
  let lo = 0.5, hi = 140;
  let r = fly2D(h0, hi, angle, sNet);
  if (r.s < d) return null; // unreachable at this angle
  for (let i = 0; i < 28; i++) {
    const mid = (lo + hi) / 2;
    r = fly2D(h0, mid, angle, sNet);
    if (r.s < d) lo = mid; else hi = mid;
  }
  const speed = (lo + hi) / 2;
  return { speed, ...fly2D(h0, speed, angle, sNet) };
}

export const SHOT_ANGLES = {
  smash: [-22, -16, -10, -5, 0, 5],
  drive: [-2, 3, 8, 13, 18],
  clear: [42, 50, 57, 64, 35],
  lift: [52, 60, 68, 45],
  drop: [18, 26, 34, 42, 50],
  net: [30, 45, 58, 70],
  serveShort: [12, 20, 30, 40],
  serveLong: [56, 63, 70, 50],
};

const NET_MARGIN = 0.12;

// Compute launch velocity from contact point `from` to land at target {x, z}.
// Guarantees net clearance when any listed (or fallback) angle allows it.
// Returns { v:[x,y,z], ok, angle, t }.
export function solveShot(type, from, target) {
  const dx = target.x - from[0], dz = target.z - from[2];
  const d = Math.hypot(dx, dz);
  const dir = [dx / d, dz / d];
  // Horizontal distance to the net along this line (if the line crosses it).
  const sNet = from[2] * dz < 0 ? Math.abs(from[2] / dir[1]) : null;
  const h0 = Math.max(0.05, from[1]);

  const tryAngles = (angles) => {
    for (const deg of angles) {
      const a = deg * Math.PI / 180;
      const r = solveSpeed(h0, d, a, sNet);
      if (!r) continue;
      if (sNet != null && (r.netY === null || r.netY < COURT.netHeight + NET_MARGIN)) continue;
      return { speed: r.speed, angle: a, t: r.t, apex: r.apex };
    }
    return null;
  };

  let sol = tryAngles(SHOT_ANGLES[type] || SHOT_ANGLES.drive);
  if (!sol) {
    const all = [];
    for (let deg = -20; deg <= 78; deg += 4) all.push(deg);
    sol = tryAngles(all);
  }
  if (!sol) {
    // No clean solution (e.g. shuttle almost on the floor right under the net):
    // send a weak pop-up that may well hit the net. That's a fair result.
    const a = 60 * Math.PI / 180, speed = 9;
    return { v: [dir[0] * speed * Math.cos(a), speed * Math.sin(a), dir[1] * speed * Math.cos(a)], ok: false, angle: a, t: 1 };
  }
  const hs = sol.speed * Math.cos(sol.angle);
  return {
    v: [dir[0] * hs, sol.speed * Math.sin(sol.angle), dir[1] * hs],
    ok: true,
    angle: sol.angle,
    t: sol.t,
    apex: sol.apex,
  };
}

export function isIn(x, z) {
  return Math.abs(x) <= COURT.halfWidth && Math.abs(z) <= COURT.halfLen;
}
