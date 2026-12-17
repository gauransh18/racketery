// Webcam signalling relay: online:rtc from one screen reaches only the other screen of the
// same match, tagged with the sender's side. Runs the shared Rooms code with fake sockets.
// Run: node test/rtc-relay.test.mjs
import { Rooms } from '../server/rooms.js';

let fail = 0;
const check = (c, m) => { if (!c) { fail++; console.error('FAIL', m); } };

function conn() {
  const c = { readyState: 1, inbox: [], send: (s) => c.inbox.push(JSON.parse(s)), close() { c.readyState = 3; } };
  return c;
}
const last = (c, t) => c.inbox.filter((m) => m.t === t).at(-1);

const rooms = new Rooms();
const [a, b, c] = [conn(), conn(), conn()];
for (const s of [a, b, c]) { rooms.connect(s); rooms.raw(s, JSON.stringify({ t: 'host:create' })); }

rooms.raw(a, JSON.stringify({ t: 'online:create', name: 'Ana', target: 11, sport: 'badminton' }));
const code = last(a, 'online:joined').code;
rooms.raw(b, JSON.stringify({ t: 'online:join', code, name: 'Bo' }));
check(last(b, 'online:joined').side === 1, 'second screen should sit on side 1');

const offer = { sdp: { type: 'offer', sdp: 'v=0\r\n' } };
rooms.raw(a, JSON.stringify({ t: 'online:rtc', d: offer }));
const got = last(b, 'online:rtc');
check(got && got.side === 0 && got.d.sdp.type === 'offer', 'offer from side 0 should reach side 1');
check(!last(a, 'online:rtc'), 'sender must not get its own signal back');
check(!last(c, 'online:rtc'), 'a screen outside the match must not see the signal');

rooms.raw(b, JSON.stringify({ t: 'online:rtc', d: { ice: { candidate: 'x' } } }));
check(last(a, 'online:rtc')?.side === 1, 'ICE from side 1 should reach side 0');

const before = b.inbox.length;
rooms.raw(a, JSON.stringify({ t: 'online:rtc', d: 'nope' }));
rooms.raw(c, JSON.stringify({ t: 'online:rtc', d: offer })); // not in any match
check(b.inbox.length === before, 'malformed or out-of-match signals should be dropped');

if (fail) { console.error(`\n${fail} check(s) failed`); process.exit(1); }
console.log('rtc relay checks passed');
