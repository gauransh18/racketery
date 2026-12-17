// Online matches: the server runs the authoritative Match; screens render a synced replica.
// Each side is one local room (a screen plus its phones). Phones' swings come straight here
// (not via the screen) and are back-dated by the phone's measured network delay.
//
// Screen -> server:  online:create {name, target} | online:join {code, name, token?} | online:leave
//                    online:ready {on} | online:input {slot} | online:hold {on} | online:swing {power, aim, at}
//                    online:ping {c} | online:cfg {name} | online:rtc {d}
// Server -> screen:  online:joined {code, side, token, target} | online:error {reason}
//                    online:lobby {names, connected, ready} | online:pong {c}
//                    online:snap {s, paused} | online:ev {ev} | online:ori {side, q, w} | online:start {target}
//                    online:rtc {side, d}  (webcam signalling from the other screen)
import { createMatch, sportOf, targetsOf, defaultTarget, onlineOk } from '../public/shared/sports.js';
import { aimFromQuat } from '../public/shared/input.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const SNAP_MS = 33;
const ORI_MS = 25;           // relay opponent racket orientation at ~40 Hz
const MAX_ONE_WAY = 0.25;    // s: cap on swing back-dating
const LAGCOMP = globalThis.process?.env?.ONLINE_NO_LAGCOMP !== '1';
const clock = () => (globalThis.performance ? performance.now() : Date.now()); // ms; works in Node and Workers

const num = (v, lo, hi, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const quat = (q) => (Array.isArray(q) && q.length === 4 && q.every((v) => typeof v === 'number' && Number.isFinite(v)) ? q : null);
const vec3 = (w) => (Array.isArray(w) && w.length === 3 && w.every((v) => typeof v === 'number' && Number.isFinite(v)) ? w : [0, 0, 0]);

function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

export class Online {
  constructor() {
    this.matches = new Map(); // code -> record
    this.timer = null; // runs only while a match is being played (lets a Durable Object sleep otherwise)
    this.last = 0;
  }

  // ---------- helpers ----------
  code() {
    for (;;) {
      let c = '';
      for (let i = 0; i < 5; i++) c += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
      if (!this.matches.has(c)) return c;
    }
  }
  sideOf(room) {
    const rec = room.online && this.matches.get(room.online.code);
    return rec ? { rec, side: room.online.side, s: rec.sides[room.online.side] } : null;
  }
  connected(s) { return !!(s && s.room.host && s.room.host.readyState === 1); }
  toSide(rec, i, msg) { const s = rec.sides[i]; if (s) send(s.room.host, msg); }
  toBoth(rec, msg) { this.toSide(rec, 0, msg); this.toSide(rec, 1, msg); }

  lobby(rec) {
    this.toBoth(rec, {
      t: 'online:lobby',
      names: rec.sides.map((s) => (s ? s.name : null)),
      connected: rec.sides.map((s) => this.connected(s)),
      ready: rec.sides.map((s) => !!(s && s.ready)),
      playing: !!rec.running,
    });
  }

  // ---------- screen messages ----------
  handle(room, ws, msg) {
    switch (msg.t) {
      case 'online:ping': return send(ws, { t: 'online:pong', c: msg.c });
      case 'online:create': return this.create(room, msg);
      case 'online:join': return this.join(room, msg);
      case 'online:leave': return this.leave(room);
      case 'online:input': // which local phone slot is this screen's player (-1: keyboard). Kept on the room.
        room.inputSlot = Number.isInteger(msg.slot) ? msg.slot : -1;
        return;
    }
    const me = this.sideOf(room);
    if (!me) return;
    const { rec, side, s } = me;
    switch (msg.t) {
      case 'online:cfg':
        if (typeof msg.name === 'string') s.name = msg.name.slice(0, 16);
        this.lobby(rec);
        break;
      case 'online:ready':
        s.ready = !!msg.on;
        this.lobby(rec);
        this.maybeStart(rec);
        break;
      case 'online:hold':
        s.hold = !!msg.on;
        break;
      case 'online:rtc': // webcam signalling (offer/answer/ICE): pass through to the other screen
        if (msg.d && typeof msg.d === 'object') this.toSide(rec, 1 - side, { t: 'online:rtc', side, d: msg.d });
        break;
      case 'online:swing': // keyboard player on that screen; `at` is the screen's estimate of server time
        if (rec.match && rec.running) {
          const m = rec.match;
          const at = LAGCOMP ? num(msg.at, m.t - MAX_ONE_WAY, m.t, m.t) : m.t;
          m.swing(side, num(msg.power, 0, 1, 0.6), num(msg.aim, -1, 1), at);
        }
        break;
    }
  }

  create(room, msg) {
    if (room.online) this.leave(room);
    const code = this.code();
    const sport = sportOf(msg.sport);
    if (!onlineOk(sport)) return send(room.host, { t: 'online:error', reason: 'Cricket is local only for now: play it with 1 Player, Nets or 2 Players.' });
    const target = targetsOf(sport).includes(msg.target) ? msg.target : defaultTarget(sport); // per-sport choices
    const rec = { code, sport, target, sides: [null, null], match: null, running: false, lastSnap: 0 };
    this.matches.set(code, rec);
    this.seat(rec, 0, room, msg.name);
  }

  join(room, msg) {
    const code = String(msg.code || '').toUpperCase().trim();
    const rec = this.matches.get(code);
    if (!rec) return send(room.host, { t: 'online:error', reason: `No online match with code ${code || '—'}.` });
    // Reclaim a side by token (screen refreshed or reconnected).
    let side = rec.sides.findIndex((s) => s && msg.token && s.token === msg.token);
    if (side === -1) side = rec.sides.findIndex((s) => !s);
    if (side === -1) return send(room.host, { t: 'online:error', reason: 'That match already has two players.' });
    if (room.online && (room.online.code !== code || room.online.side !== side)) this.leave(room);
    this.seat(rec, side, room, msg.name, rec.sides[side]);
  }

  seat(rec, side, room, name, prev = null) {
    const token = prev ? prev.token : Math.random().toString(36).slice(2) + Date.now().toString(36);
    rec.sides[side] = { room, token, name: String(name || `P${side + 1}`).slice(0, 16), ready: prev ? prev.ready : false, hold: false, oriAt: 0 };
    room.online = { code: rec.code, side };
    send(room.host, { t: 'online:joined', code: rec.code, side, token, target: rec.target, sport: rec.sport, playing: rec.running });
    this.lobby(rec);
  }

  leave(room) {
    const me = this.sideOf(room);
    room.online = null;
    if (!me) return;
    const { rec, side } = me;
    rec.sides[side] = null;
    rec.running = false;
    rec.match = null;
    for (const s of rec.sides) if (s) s.ready = false;
    if (!rec.sides[0] && !rec.sides[1]) this.matches.delete(rec.code);
    else { this.toBoth(rec, { t: 'online:peer-left' }); this.lobby(rec); }
  }

  // A screen's websocket closed. The room survives ~60 s so a refreshed page can reclaim it.
  screenGone(room) {
    const me = this.sideOf(room);
    if (me) this.lobby(me.rec);
  }
  screenBack(room) {
    const me = this.sideOf(room);
    if (!me) return;
    const { rec, side, s } = me;
    send(room.host, { t: 'online:joined', code: rec.code, side, token: s.token, target: rec.target, sport: rec.sport, playing: rec.running });
    this.lobby(rec);
  }

  maybeStart(rec) {
    if (rec.running || !rec.sides.every((s) => s && s.ready && this.connected(s))) return;
    const m = createMatch(rec.sport, { target: rec.target }); // server uses the sport's own tune defaults
    rec.sides.forEach((s, i) => m.setPlayer(i, { kind: 'phone', name: s.name }));
    m.start();
    rec.match = m;
    rec.running = true;
    this.ensureLoop();
    for (const s of rec.sides) s.ready = false;
    this.toBoth(rec, { t: 'online:start', target: rec.target, sport: rec.sport, names: rec.sides.map((s) => s.name) });
    this.lobby(rec);
  }

  // ---------- phone messages (from rooms.js) ----------
  // Returns true if the message was consumed by the online match.
  phone(room, ctrlWs, msg) {
    const me = this.sideOf(room);
    if (!me || room.inputSlot !== ctrlWs.slot) return false;
    const { rec, side, s } = me;
    if (msg.t === 'swing') {
      if (!rec.match || !rec.running) return false;
      const m = rec.match;
      const oneWay = LAGCOMP ? Math.min(MAX_ONE_WAY, (ctrlWs.rtt || 0) / 2000) : 0;
      m.swing(side, num(msg.power, 0, 1, 0.6), aimFromQuat(quat(msg.q)), m.t - oneWay);
      return false; // still relay to the screen for sound / readout
    }
    if (msg.t === 'ori') {
      const now = Date.now();
      const q = quat(msg.q);
      if (q && now - s.oriAt >= ORI_MS) {
        s.oriAt = now;
        this.toSide(rec, 1 - side, { t: 'online:ori', side, q, w: vec3(msg.w) });
      }
      return false;
    }
    if (msg.t === 'btn' && msg.id === 'start') {
      if (!rec.running) { s.ready = true; this.lobby(rec); this.maybeStart(rec); }
      return false;
    }
    return false;
  }

  // ---------- loop ----------
  ensureLoop() {
    if (this.timer) return;
    this.last = clock();
    this.timer = setInterval(() => this.tick(), 1000 / 60);
    this.timer.unref?.();
  }

  tick() {
    const now = clock();
    const dt = (now - this.last) / 1000;
    this.last = now;
    if (![...this.matches.values()].some((r) => r.match && r.running)) { clearInterval(this.timer); this.timer = null; return; }
    const ms = Date.now();
    for (const rec of this.matches.values()) {
      if (!rec.match || !rec.running) continue;
      const paused = !rec.sides.every((s) => s && this.connected(s) && !s.hold);
      if (!paused) {
        const ev = rec.match.update(dt);
        if (ev.length) this.toBoth(rec, { t: 'online:ev', ev });
        if (ev.some((e) => e.type === 'over')) { rec.running = false; this.lobby(rec); }
      }
      if (ms - rec.lastSnap >= (paused ? 200 : SNAP_MS)) {
        rec.lastSnap = ms;
        this.toBoth(rec, { t: 'online:snap', s: rec.match.snapshot(), paused });
      }
    }
  }
}
