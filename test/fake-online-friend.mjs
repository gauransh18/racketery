// Joins an online match as a remote friend (screen + phone bot) with injected lag.
// Usage: node test/fake-online-friend.mjs CODE|new [delayMs=70] [seconds=60] [port-or-public-url=8080]
// 'new' creates a match and prints its code, so a browser can join as the second side.
// SPORT=tabletennis picks the sport for 'new'.
import { site, bot } from './online-helpers.mjs';

const [code, delay = '70', secs = '60', port = '8080'] = process.argv.slice(2);
if (!code) { console.error('usage: node test/fake-online-friend.mjs CODE [delayMs] [seconds] [port]'); process.exit(1); }
const s = await site(/^https?:/.test(port) ? port : Number(port), 'Friend', Number(delay));
if (code === 'new') s.screen.send({ t: 'online:create', name: 'Friend', target: 11, sport: process.env.SPORT || 'badminton' });
else s.screen.send({ t: 'online:join', code, name: 'Friend' });
const j = await Promise.race([s.joinedP, new Promise((r) => setTimeout(() => r(null), 3000))]);
if (!j) { console.error('could not join', code); process.exit(1); }
console.log('joined as side', s.side, 'code', s.joinedCode);
s.screen.send({ t: 'online:ready', on: true });
const b = bot(s);
setTimeout(() => {
  clearInterval(b);
  console.log('measured round trip to server:', s.client.rtt.toFixed(0), 'ms');
  console.log('points seen:', s.points.join(' ') || 'none', '· my timing:', s.timings.map((e) => e.result + ':' + e.ms).join(' '));
  process.exit(0);
}, Number(secs) * 1000);
