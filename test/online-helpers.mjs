// Shared pieces for online tests: spawn a server, fake a site (screen + phone) with lag, bot player.
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import { OnlineClient } from '../public/shared/netclient.js';
import { PHASE } from '../public/shared/sim.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// TARGET=http://localhost:8787 runs the tests against an already-running server
// (e.g. `npm run cf:dev`, the Cloudflare Worker) instead of spawning Node.
export const TARGET = process.env.TARGET || null;
export const addr = (port) => TARGET || port;

export function startServer(port, env = {}) {
  if (TARGET) return Promise.resolve({ kill() {} });
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(port), HTTPS_PORT: String(port + 363), ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
    p.stdout.on('data', (d) => { if (String(d).includes('Racketery running')) resolve(p); });
    p.on('exit', (c) => reject(new Error('server exited ' + c)));
  });
}

// A websocket whose sends and receives are each delayed by `delay` ms.
export function laggy(url, delay, onMsg) {
  const ws = new WebSocket(url);
  const api = {
    send: (m) => setTimeout(() => ws.readyState === 1 && ws.send(JSON.stringify(m)), delay),
    open: new Promise((r) => ws.on('open', r)),
    close: () => ws.close(),
  };
  ws.on('message', (d) => { const m = JSON.parse(d); setTimeout(() => onMsg(m), delay); });
  return api;
}

export async function site(port, name, delay) {
  // `port` may also be a full address (e.g. a public tunnel) to test the real internet path.
  const url = /^https?:/.test(String(port)) ? String(port).replace(/^http/, 'ws').replace(/\/+$/, '') + '/ws' : `ws://localhost:${port}/ws`;
  const s = { name, client: new OnlineClient(), side: -1, points: [], timings: [], code: null, joinedCode: null, events: [] };
  let resolveRoom, resolveJoined;
  const roomP = new Promise((r) => (resolveRoom = r));
  s.joinedP = new Promise((r) => (resolveJoined = r));
  s.screen = laggy(url, delay, (m) => {
    const now = performance.now();
    if (m.t === 'room') resolveRoom(m.code);
    else if (m.t === 'online:joined') { s.side = m.side; s.joinedCode = m.code; resolveJoined(m); }
    else if (m.t === 'online:pong') s.client.onPong(m.c, now);
    else if (m.t === 'online:start') s.client.reset(m.sport);
    else if (m.t === 'online:snap') s.client.onSnap(m.s, m.paused, now);
    else if (m.t === 'online:ev') for (const e of m.ev) {
      s.client.onEvent(e, now);
      if (e.type === 'point') s.points.push(e.score.join('-'));
      if (e.type === 'timing' && e.who === s.side) s.timings.push(e);
    }
  });
  await s.screen.open;
  s.screen.send({ t: 'host:create' });
  const room = await roomP;
  s.phone = laggy(url, delay, (m) => { if (m.t === 'ping') s.phone.send({ t: 'pong', ts: m.ts, srv: m.srv }); });
  await s.phone.open;
  s.phone.send({ t: 'join', code: room, pid: 'p-' + name, name });
  await sleep(300 + delay * 2);
  s.screen.send({ t: 'online:input', slot: 0 });
  s.pinger = setInterval(() => s.screen.send(s.client.pingMsg(performance.now())), 400);
  return s;
}

// Bot: serve when it's our serve; otherwise swing at the replica's ideal contact moment.
export function bot(s) {
  let lastFrame = performance.now(), swungFor = null, served = -1;
  return setInterval(() => {
    const now = performance.now();
    s.client.frame(now, (now - lastFrame) / 1000);
    lastFrame = now;
    const m = s.client.match, me = m.players[s.side];
    if (s.side < 0 || s.client.paused) return;
    if (m.phase === PHASE.SERVE && m.server === s.side && m.phaseT > 0.7 && served !== m.t - m.phaseT) {
      served = m.t - m.phaseT;
      s.phone.send({ t: 'swing', power: 0.6, q: [0, 0, 0, 1] });
      return;
    }
    if (m.phase !== PHASE.RALLY || m.lastHitter !== 1 - s.side) { me.win = null; return; }
    m.trackWindow(me); // same ideal-moment estimate the server makes
    const shotId = m.rallyLen;
    if (shotId % 4 === 3) swungFor = shotId; // let every 4th shot go so points get scored
    if (me.win && swungFor !== shotId && m.t >= me.win.idealT) {
      swungFor = shotId;
      s.phone.send({ t: 'swing', power: 0.6, q: [0, 0, 0, 1] });
    }
  }, 4);
}

