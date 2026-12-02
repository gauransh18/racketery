// Online game over + rematch: game to 7 where only serves are hit (server wins each point fast).
// Checks both sides see 'over', then both ready -> a second match starts at 0-0.
import { startServer, site, addr } from './online-helpers.mjs';
import { PHASE } from '../public/shared/sim.js';

let fail = 0;
const check = (c, m) => { if (!c) { fail++; console.error('FAIL', m); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = await startServer(18100);
try {
  const a = await site(addr(18100), 'Ana', 30), b = await site(addr(18100), 'Bo', 30);
  const overs = [0, 0], starts = [0, 0];
  for (const [i, s] of [[0, a], [1, b]]) {
    // count starts / overs by wrapping the client hooks
    const onEvent = s.client.onEvent.bind(s.client);
    s.client.onEvent = (e, now) => { if (e.type === 'over') overs[i]++; onEvent(e, now); };
    const reset = s.client.reset.bind(s.client);
    s.client.reset = () => { starts[i]++; reset(); };
  }
  // Serve-only bots.
  const loops = [a, b].map((s) => {
    let last = performance.now(), served = null;
    return setInterval(() => {
      const now = performance.now();
      s.client.frame(now, (now - last) / 1000); last = now;
      const m = s.client.match;
      if (!s.client.anchor || s.client.paused) return;
      if (m.phase === PHASE.SERVE && m.server === s.side && m.phaseT > 0.5 && served !== m.t - m.phaseT) {
        served = m.t - m.phaseT;
        s.phone.send({ t: 'swing', power: 0.7, q: [0, 0, 0, 1] });
      }
    }, 5);
  });
  a.screen.send({ t: 'online:create', name: 'Ana', target: 7 });
  await a.joinedP;
  b.screen.send({ t: 'online:join', code: a.joinedCode, name: 'Bo' });
  await b.joinedP;
  a.screen.send({ t: 'online:ready', on: true });
  b.screen.send({ t: 'online:ready', on: true });
  for (let i = 0; i < 90 && overs[0] + overs[1] < 2; i++) await sleep(1000);
  console.log('after game 1: overs', overs, 'score', a.client.match.score, b.client.match.score, 'starts', starts);
  check(overs[0] === 1 && overs[1] === 1, 'both sides should see game over once');
  check(a.client.match.score.join() === b.client.match.score.join() && Math.max(...a.client.match.score) === 7, 'final score should match and reach 7');
  a.screen.send({ t: 'online:ready', on: true });
  b.phone.send({ t: 'btn', id: 'start' }); // rematch from a phone button
  await sleep(1500);
  console.log('after rematch: starts', starts, 'score', a.client.match.score, b.client.match.score);
  check(starts[0] === 2 && starts[1] === 2, 'rematch should start a second match on both sides');
  check(a.client.match.score.join() === '0,0', 'rematch should start at 0-0');
  loops.forEach(clearInterval);
  [a, b].forEach((s) => { clearInterval(s.pinger); s.screen.close(); s.phone.close(); });
} finally { server.kill(); }
if (fail) { console.error(`${fail} check(s) failed`); process.exit(1); }
console.log('rematch checks passed');
process.exit(0);
