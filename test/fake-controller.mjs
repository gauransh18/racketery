// Joins a room as a fake phone over the real HTTPS/WSS path and sends synthetic input.
// Usage: node test/fake-controller.mjs CODE [name] [seconds] [host]
// Verifies the TLS cert (from .cert/) instead of skipping it, so the LAN IP must be in its SAN.
import WebSocket from 'ws';
import fs from 'node:fs';
const [code, name = 'Bot', secs = '20', host = 'localhost'] = process.argv.slice(2);
const { cert } = JSON.parse(fs.readFileSync(new URL('../.cert/cert.json', import.meta.url)));
if (!code) { console.error('usage: node test/fake-controller.mjs CODE [name] [seconds]'); process.exit(1); }
const ws = new WebSocket(`wss://${host}:8443/ws`, { ca: cert, rejectUnauthorized: true });
const pid = 'fake-' + name;
let t0 = Date.now(), swings = 0, haptics = 0, pings = 0, statuses = [];
const timings = {};
ws.on('open', () => ws.send(JSON.stringify({ t: 'join', code, pid, name })));
ws.on('message', (d) => {
  const m = JSON.parse(d);
  if (m.t === 'joined') {
    console.log('joined slot', m.slot);
    ws.send(JSON.stringify({ t: 'cfg', hand: 'R', name }));
    ws.send(JSON.stringify({ t: 'calib' }));
    setTimeout(() => ws.send(JSON.stringify({ t: 'btn', id: 'start' })), 500);
    // Orientation stream: gentle wobble.
    setInterval(() => {
      const a = Math.sin((Date.now() - t0) / 300) * 0.3;
      ws.send(JSON.stringify({ t: 'ori', q: [Math.sin(a / 2), 0, 0, Math.cos(a / 2)] }));
    }, 33);
    // Swing constantly: proves the relay path reaches the sim (shots get returned).
    setInterval(() => { swings++; ws.send(JSON.stringify({ t: 'swing', power: 0.6, axis: [0, 0, 0], q: [0, 0, 0, 1] })); }, 120);
  } else if (m.t === 'haptic') haptics++;
  else if (m.t === 'ping') { pings++; ws.send(JSON.stringify({ t: 'pong', ts: m.ts })); }
  else if (m.t === 'timing') timings[m.result] = (timings[m.result] || 0) + 1;
  else if (m.t === 'status') statuses.push(m.text);
  else if (m.t === 'error') { console.log('error', m.reason); process.exit(1); }
});
setTimeout(() => {
  console.log(`sent ${swings} swings, got ${haptics} haptics, ${pings} pings; timing feedback:`, timings, 'statuses:', [...new Set(statuses)].slice(0, 6));
  process.exit(haptics > 0 ? 0 : 1);
}, Number(secs) * 1000);
