// Client side of an online match: keeps a replica Match in step with the server's clock.
// Pure ES module so the browser and Node tests share it.
//
// Clock: each snapshot says "server sim time was s.t when sent". Estimated server-now is
// s.t + time since it arrived + one-way delay. The replica is stepped up to that, so the
// shuttle is drawn where the server has it right now. Between hits the shuttle's flight is
// deterministic, so this is exact; only an opponent's hit causes a jump, blended out visually.
import { createMatch } from './sports.js';
import { DT } from './physics.js';

const BLEND = 0.09;      // s: time constant for easing out snapshot corrections
const MAX_CATCHUP = 0.5; // s: never fast-forward more than this in one frame

export class OnlineClient {
  constructor(sport = 'badminton') {
    this.sport = sport;
    this.match = createMatch(sport, { replica: true });
    this.anchor = null;      // { st: server time, at: local ms when received }
    this.rtts = [];
    this.paused = true;
    this.off = { sh: [0, 0, 0], pl: [[0, 0], [0, 0]] }; // visual-only correction offsets
  }

  reset(sport = this.sport) {
    this.sport = sport;
    this.match = createMatch(sport, { replica: true });
    this.anchor = null;
    this.paused = true;
    this.off = { sh: [0, 0, 0], pl: [[0, 0], [0, 0]] };
  }

  pingMsg(nowMs) { return { t: 'online:ping', c: nowMs }; }
  onPong(c, nowMs) {
    const rtt = nowMs - c;
    if (rtt < 0 || rtt > 5000) return;
    this.rtts = [...this.rtts.slice(-7), rtt];
  }
  // Lowest recent round trip is the least queue-delayed estimate.
  get rtt() { return this.rtts.length ? Math.min(...this.rtts) : 120; }
  oneWay() { return this.rtt / 2000; }

  serverNow(nowMs) {
    if (!this.anchor) return this.match.t;
    return this.anchor.st + (nowMs - this.anchor.at) / 1000 + this.oneWay();
  }

  onSnap(s, paused, nowMs) {
    const m = this.match;
    const before = { sh: m.shuttle.p.slice(), pl: m.players.map((p) => [p.x, p.z]) };
    const hadState = !!this.anchor;
    m.applySnapshot(s);
    this.anchor = { st: s.t, at: nowMs };
    this.paused = paused;
    this.catchUp(nowMs);
    if (hadState) this.blendFrom(before);
  }

  // Apply an authoritative event to the replica. Hits are applied at their own time and
  // then fast-forwarded, so the new trajectory is right without waiting for a snapshot.
  onEvent(e, nowMs) {
    const m = this.match;
    if (e.type === 'hit') {
      const before = { sh: m.shuttle.p.slice(), pl: m.players.map((p) => [p.x, p.z]) };
      m.applyHit(e);
      m.t = e.t;
      this.catchUp(nowMs);
      this.blendFrom(before);
    } else if (e.type === 'point') {
      m.score = e.score.slice();
    } else if (e.type === 'over') {
      m.winner = e.winner;
    }
  }

  blendFrom(before) {
    const m = this.match;
    const d = before.sh.map((v, k) => v - m.shuttle.p[k]);
    // Large jumps (new rally, opponent hit far away) snap; small ones ease out.
    if (Math.hypot(...d) < 1.5) this.off.sh = this.off.sh.map((v, k) => v + d[k]); else this.off.sh = [0, 0, 0];
    m.players.forEach((p, i) => {
      const dx = before.pl[i][0] - p.x, dz = before.pl[i][1] - p.z;
      if (Math.hypot(dx, dz) < 2) { this.off.pl[i][0] += dx; this.off.pl[i][1] += dz; } else this.off.pl[i] = [0, 0];
    });
  }

  catchUp(nowMs) {
    if (this.paused || !this.anchor) return;
    const m = this.match;
    const target = this.serverNow(nowMs);
    let steps = Math.floor((target - m.t) / DT);
    steps = Math.min(steps, Math.round(MAX_CATCHUP / DT));
    while (steps-- > 0) m.step();
  }

  // Per frame: advance to server-now and decay visual corrections.
  frame(nowMs, dt) {
    this.catchUp(nowMs);
    const k = Math.exp(-dt / BLEND);
    this.off.sh = this.off.sh.map((v) => v * k);
    this.off.pl = this.off.pl.map(([x, z]) => [x * k, z * k]);
  }

  // Positions to draw (authoritative replica + easing offset).
  shuttleDraw() { return this.match.shuttle.p.map((v, k) => v + this.off.sh[k]); }
  playerDraw(i) { const p = this.match.players[i]; return [p.x + this.off.pl[i][0], p.z + this.off.pl[i][1]]; }
}
