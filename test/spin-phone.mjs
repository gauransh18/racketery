// Fake phone that swings about device x (peak 12 rad/s), sending q + angular velocity at 60 Hz.
// Usage: node test/spin-phone.mjs CODE [sendW=1]. Used to measure racket tracking lag on the host.
import WebSocket from 'ws';
const [code, withW = '1'] = process.argv.slice(2);
const ws = new WebSocket('wss://localhost:8443/ws', { rejectUnauthorized: false });
const T0 = Date.now();
const theta = (t) => 1.2 * Math.sin(t * 10);       // rad, peak rate 12 rad/s
const rate = (t) => 12 * Math.cos(t * 10);
ws.on('open', () => ws.send(JSON.stringify({ t: 'join', code, pid: 'spinbot', name: 'Spin' })));
ws.on('message', (d) => {
  const m = JSON.parse(d);
  if (m.t !== 'joined') return;
  console.log('T0', T0);
  setInterval(() => {
    const t = (Date.now() - T0) / 1000, a = theta(t);
    ws.send(JSON.stringify({ t: 'ori', q: [Math.sin(a / 2), 0, 0, Math.cos(a / 2)], w: withW === '1' ? [rate(t), 0, 0] : undefined }));
  }, 16);
});
setTimeout(() => process.exit(0), 12000);
