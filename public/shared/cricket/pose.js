// Bat pose history: timestamped (q, ω) samples from the phone, mapped onto the host clock, with
// interpolation that respects angular velocity (a bat at 20 rad/s turns ~19° between 60 Hz samples,
// so plain slerp between samples would cut the corner). Pure ES module.
import { mul, normalize } from '../quat.js';
import { slerp } from '../motion.js';

function integrate(q, w, dt) {
  const wm = Math.hypot(w[0], w[1], w[2]);
  const a = wm * dt;
  if (Math.abs(a) < 1e-9) return q.slice();
  const s = Math.sin(a / 2) / wm;
  return normalize(mul(q, [w[0] * s, w[1] * s, w[2] * s, Math.cos(a / 2)]));
}

export class PoseHistory {
  constructor({ keepMs = 600, maxExtrapMs = 60, maxHoldMs = 100 } = {}) {
    this.samples = [];        // { t (host ms), q, w }
    this.offsets = [];        // recent (arrival host ms - phone ts) for clock estimation
    this.delays = [];         // recent (arrival - estimated sample time): network + queueing
    this.keepMs = keepMs;
    this.maxExtrapMs = maxExtrapMs;
    this.maxHoldMs = maxHoldMs;
  }

  // Phone clock -> host clock: the minimum of (arrival - ts) over recent samples is the least
  // delayed path (NTP-style), so jitter doesn't shift the timeline.
  offset() { return this.offsets.length ? Math.min(...this.offsets) : 0; }

  // latencyMs: the link's one-way delay (half the measured round trip). The min-offset only finds
  // the *fastest* path, so without it every pose would be placed that much later than it happened.
  add(q, w, phoneTs, arrivalHostMs, latencyMs = 0) {
    let t = arrivalHostMs;
    if (phoneTs != null) {
      this.offsets.push(arrivalHostMs - phoneTs);
      if (this.offsets.length > 120) this.offsets.shift();
      t = phoneTs + this.offset() - latencyMs;
      this.delays.push(arrivalHostMs - t);
      if (this.delays.length > 120) this.delays.shift();
    }
    const s = this.samples;
    // Keep time order (samples can arrive slightly out of order on unordered channels).
    let i = s.length;
    while (i > 0 && s[i - 1].t > t) i--;
    s.splice(i, 0, { t, q: q.slice(), w: w.slice() });
    while (s.length && s[0].t < t - this.keepMs) s.shift();
  }

  // How long to wait before trusting the history at a given time: recent typical delay (p90).
  holdMs() {
    if (!this.delays.length) return 0;
    const d = this.delays.slice().sort((a, b) => a - b);
    return Math.min(this.maxHoldMs, d[Math.floor(d.length * 0.9)] + 4);
  }

  latest() { return this.samples[this.samples.length - 1] || null; }

  // Pose at host time t: integrate the neighbours by their own ω toward t and blend.
  at(t) {
    const s = this.samples;
    if (!s.length) return null;
    if (t >= s[s.length - 1].t) {
      const L = s[s.length - 1], dt = Math.min(t - L.t, this.maxExtrapMs) / 1000;
      return { q: integrate(L.q, L.w, dt), w: L.w.slice(), extrapolated: t - L.t };
    }
    if (t <= s[0].t) return { q: s[0].q.slice(), w: s[0].w.slice(), extrapolated: 0 };
    let i = s.length - 1;
    while (i > 0 && s[i - 1].t > t) i--;
    const a = s[i - 1], b = s[i];
    const span = b.t - a.t || 1, f = (t - a.t) / span;
    const qa = integrate(a.q, a.w, (t - a.t) / 1000);
    const qb = integrate(b.q, b.w, -(b.t - t) / 1000);
    const w = a.w.map((v, k) => v + (b.w[k] - v) * f);
    return { q: normalize(slerp(qa, qb, f)), w, extrapolated: 0 };
  }
}
