// Room relay. Transport-agnostic: a connection ("conn") is anything with send(string),
// readyState (1 = open) and close(). Node's `ws` sockets qualify as-is; the Cloudflare
// Durable Object wraps its WebSockets. The host runtime calls connect / raw / closed.
// Message shape: { t: type, ...payload }.
// Host  -> server: host:create {code?}, to {slot, msg}, broadcast {msg}
// Ctrl  -> server: join {code, pid, name}; everything else is relayed to host with {slot}.
// Server -> host:  room {code}, player:join {slot,name}, player:leave {slot}, from {slot, msg}
// Server -> ctrl:  joined {slot, code}, error {reason}, host:gone, plus relayed host msgs.

import { Online } from './online.js';
import { PROTOCOL } from '../public/shared/sports.js';

const MAX_SLOTS = 2;
const MSG_PER_SEC = 400; // phones stream ~120 msg/s; anything far beyond that is abuse
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

function makeCode(taken) {
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
    if (!taken.has(c)) return c;
  }
}

function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

export class Rooms {
  constructor() {
    this.rooms = new Map(); // code -> { host, players: [{pid, name, ws} | null], gcTimer, online }
    this.online = new Online();
  }

  connect(ws) {
    ws.role = null;
    ws.rate = { start: Date.now(), count: 0 };
  }

  raw(ws, data) {
    if (typeof data !== 'string') data = String(data);
    if (data.length > 16 * 1024) return; // oversized: drop
    const now = Date.now(), r = ws.rate;
    if (now - r.start > 1000) { r.start = now; r.count = 0; }
    if (++r.count > MSG_PER_SEC) return; // rate limit: drop
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (!msg || typeof msg.t !== 'string') return;
    this.onMessage(ws, msg);
  }

  closed(ws) {
    clearInterval(ws.rttTimer);
    this.onClose(ws);
  }

  onMessage(ws, msg) {
    if (msg.t === 'host:create') return this.hostCreate(ws, msg);
    if (msg.t === 'join') return this.join(ws, msg);

    const room = this.rooms.get(ws.code);
    if (!room) return;
    if (ws.role === 'host') {
      if (msg.t.startsWith('online:')) return this.online.handle(room, ws, msg);
      if (msg.t === 'to') {
        const p = room.players[msg.slot];
        if (p) send(p.ws, msg.msg);
      } else if (msg.t === 'broadcast') {
        for (const p of room.players) if (p) send(p.ws, msg.msg);
      }
    } else if (ws.role === 'ctrl') {
      if (msg.t === 'pong' && msg.srv) { // server-measured phone round trip, used to back-date online swings
        const rtt = Date.now() - Number(msg.ts);
        if (rtt >= 0 && rtt < 5000) { ws.rtts = [...(ws.rtts || []).slice(-4), rtt]; ws.rtt = Math.min(...ws.rtts); }
        return;
      }
      if (room.online) this.online.phone(room, ws, msg);
      send(room.host, { t: 'from', slot: ws.slot, msg });
    }
  }

  hostCreate(ws, msg) {
    let code = typeof msg.code === 'string' ? msg.code.toUpperCase() : null;
    let room = code && this.rooms.get(code);
    if (room && room.host && room.host !== ws && room.host.readyState === 1) room = null; // already hosted
    if (!room) {
      // Reuse the requested code after a server restart so phones' saved links keep working.
      if (!code || !/^[A-Z]{4}$/.test(code) || this.rooms.has(code)) code = makeCode(this.rooms);
      room = { host: null, players: new Array(MAX_SLOTS).fill(null), gcTimer: null };
      this.rooms.set(code, room);
    }
    clearTimeout(room.gcTimer);
    room.host = ws;
    ws.role = 'host';
    ws.code = code;
    send(ws, { t: 'room', code, proto: PROTOCOL });
    room.players.forEach((p, slot) => {
      if (p && p.ws) send(ws, { t: 'player:join', slot, name: p.name });
    });
    if (room.online) this.online.screenBack(room);
  }

  join(ws, msg) {
    const code = String(msg.code || '').toUpperCase();
    const room = this.rooms.get(code);
    if (!room || !room.host) return send(ws, { t: 'error', reason: 'Room not found. Check the code on the game screen.' });
    const pid = String(msg.pid || '');
    const name = String(msg.name || 'Player').slice(0, 16);
    // Reclaim a slot by pid (reconnect), else first free slot.
    let slot = room.players.findIndex((p) => p && p.pid === pid);
    if (slot === -1) slot = room.players.findIndex((p) => !p || !p.ws);
    if (slot === -1) return send(ws, { t: 'error', reason: 'Room is full.' });
    const prev = room.players[slot];
    if (prev && prev.ws && prev.ws !== ws) { prev.ws.replaced = true; prev.ws.close(); }
    room.players[slot] = { pid, name, ws };
    ws.role = 'ctrl';
    ws.code = code;
    ws.slot = slot;
    send(ws, { t: 'joined', slot, code });
    send(room.host, { t: 'player:join', slot, name });
    clearInterval(ws.rttTimer);
    ws.rttTimer = setInterval(() => send(ws, { t: 'ping', ts: Date.now(), srv: 1 }), 1000);
  }

  onClose(ws) {
    const room = this.rooms.get(ws.code);
    if (!room) return;
    if (ws.role === 'host' && room.host === ws) {
      room.host = null;
      for (const p of room.players) if (p) send(p.ws, { t: 'host:gone' });
      if (room.online) this.online.screenGone(room);
      // Keep room briefly so a refreshed host page can reclaim it.
      room.gcTimer = setTimeout(() => {
        if (!room.host) {
          if (room.online) this.online.leave(room);
          for (const p of room.players) if (p && p.ws) p.ws.close();
          this.rooms.delete(ws.code);
        }
      }, 60000);
    } else if (ws.role === 'ctrl' && !ws.replaced) {
      const p = room.players[ws.slot];
      if (p && p.ws === ws) {
        p.ws = null; // keep pid so the phone can reclaim its slot
        send(room.host, { t: 'player:leave', slot: ws.slot });
      }
    }
  }
}
