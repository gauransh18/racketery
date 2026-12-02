// Orientation tracking helpers: gyro integration, a complementary filter, and
// auto-detection of how a browser maps rotationRate fields onto device axes.
// Pure ES module (no DOM) so it can be unit-tested in Node.
import { mul, conj, normalize } from './quat.js';

export function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]; }

export function slerp(a, b, t) {
  let d = dot(a, b);
  let bb = b;
  if (d < 0) { d = -d; bb = [-b[0], -b[1], -b[2], -b[3]]; }
  if (d > 0.9995) return normalize(a.map((v, i) => v + (bb[i] - v) * t));
  const th = Math.acos(d), s = Math.sin(th);
  const wa = Math.sin((1 - t) * th) / s, wb = Math.sin(t * th) / s;
  return a.map((v, i) => v * wa + bb[i] * wb);
}

// Angle (radians) between two orientations.
export function angleBetween(a, b) {
  return 2 * Math.acos(Math.min(1, Math.abs(dot(a, b))));
}

// Rotate q by body-frame angular velocity w (rad/s) for dt seconds.
export function integrate(q, w, dt) {
  const wm = Math.hypot(w[0], w[1], w[2]);
  const ang = wm * dt;
  if (ang < 1e-9) return q;
  const s = Math.sin(ang / 2) / wm;
  return normalize(mul(q, [w[0] * s, w[1] * s, w[2] * s, Math.cos(ang / 2)]));
}

// Body-frame angular velocity (rad/s) that turns q0 into q1 over dt.
export function bodyRate(q0, q1, dt) {
  let d = mul(conj(q0), q1);
  if (d[3] < 0) d = d.map((v) => -v);
  const s = Math.hypot(d[0], d[1], d[2]);
  if (s < 1e-9 || dt <= 0) return [0, 0, 0];
  const ang = 2 * Math.atan2(s, d[3]);
  return [d[0] / s * ang / dt, d[1] / s * ang / dt, d[2] / s * ang / dt];
}

// Browsers disagree on which rotationRate field (alpha/beta/gamma) is which device axis.
// Learn it by correlating raw gyro readings with rotation measured from orientation events.
export class AxisMapper {
  constructor(saved = null) {
    this.R = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; // sum raw * raw^T
    this.C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; // sum ref * raw^T
    this.n = 0;
    this.map = saved && AxisMapper.valid(saved) ? saved : null;
  }

  static valid(m) {
    return Array.isArray(m) && m.length === 3 && new Set(m.map((a) => a.j)).size === 3 && m.every((a) => Math.abs(a.sign) === 1);
  }

  // raw: [alpha, beta, gamma] in rad/s. ref: device [x, y, z] rad/s from orientation.
  // Least-squares fit ref ≈ M · raw, then snap M to the nearest signed permutation.
  // A plain per-axis correlation fails because real swings move all axes together.
  add(raw, ref) {
    if (this.map) return true;
    if (Math.hypot(ref[0], ref[1], ref[2]) < 1.0) return false; // need real motion
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      this.R[i][j] += raw[i] * raw[j];
      this.C[i][j] += ref[i] * raw[j];
    }
    if (++this.n < 40 || this.n % 10) return false;
    const Ri = inv3(this.R);
    if (!Ri) return false;
    const M = matmul3(this.C, Ri);
    const map = [];
    for (let i = 0; i < 3; i++) {
      const row = M[i].map(Math.abs);
      const order = [0, 1, 2].sort((a, b) => row[b] - row[a]);
      const best = row[order[0]];
      if (best < 0.6 || best > 1.6 || best < 2.5 * row[order[1]]) return false; // not confident yet
      map.push({ j: order[0], sign: Math.sign(M[i][order[0]]) });
    }
    if (!AxisMapper.valid(map)) return false;
    this.map = map;
    return true;
  }

  reset() {
    this.R = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    this.C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    this.n = 0;
    this.map = null;
  }

  apply(raw) {
    const m = this.map;
    return [raw[m[0].j] * m[0].sign, raw[m[1].j] * m[1].sign, raw[m[2].j] * m[2].sign];
  }
}

function matmul3(a, b) {
  return a.map((row) => [0, 1, 2].map((j) => row[0] * b[0][j] + row[1] * b[1][j] + row[2] * b[2][j]));
}

function inv3(m) {
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-9) return null;
  return [
    [A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, -(a * f - c * d) / det],
    [C / det, -(a * h - b * g) / det, (a * e - b * d) / det],
  ];
}

// Complementary filter: the gyro drives fast motion with no smoothing lag,
// orientation events slowly pull it back to kill drift and bias.
export class Fusion {
  constructor({ gain = 0.06, snapAngle = 0.6, fastRate = 3 } = {}) {
    this.q = null;
    this.gain = gain;
    this.snapAngle = snapAngle;
    this.fastRate = fastRate; // rad/s above which orientation events are too laggy to trust
    this.rate = 0;
    this.snaps = 0;   // big corrections; many of them means the gyro mapping is wrong
  }
  gyro(w, dt) {
    this.rate = Math.hypot(w[0], w[1], w[2]);
    if (this.q && dt > 0 && dt < 0.1) this.q = integrate(this.q, w, dt);
  }
  orientation(qOri) {
    if (!this.q) { this.q = qOri.slice(); return; }
    // Orientation events trail fast motion, so only correct toward them while the phone is
    // fairly still. That still removes drift and bias, without dragging a swing backwards.
    const trust = Math.max(0, 1 - this.rate / this.fastRate);
    if (trust > 0.5 && angleBetween(this.q, qOri) > this.snapAngle) { this.q = qOri.slice(); this.snaps++; }
    else if (trust > 0) this.q = normalize(slerp(this.q, qOri, this.gain * trust));
  }
}
