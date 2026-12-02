// End-to-end online test: real server process, two sites (screen + phone each) with injected
// network delay, bots that swing at the moment their *replica* says is ideal.
// Checks: both sites see the same points; lag compensation keeps well-timed swings on time.
// Run: node test/online.test.mjs   (takes ~60 s)
import { startServer, site, bot, addr, TARGET } from './online-helpers.mjs';

const DELAY = Number(process.env.DELAY || 70);
const SPORT = process.env.SPORT || 'badminton';  // ms one-way, each direction, per socket
const SECONDS = Number(process.env.SECONDS || 25);
let fail = 0;
const check = (c, m) => { if (!c) { fail++; console.error('FAIL', m); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(port, env, label) {
  const server = await startServer(port, env);
  try {
    const a = await site(addr(port), 'Ana', DELAY);
    const b = await site(addr(port), 'Bo', DELAY);
    a.screen.send({ t: 'online:create', name: 'Ana', target: 21, sport: SPORT });
    await a.joinedP;
    b.screen.send({ t: 'online:join', code: a.joinedCode, name: 'Bo' });
    await b.joinedP;
    a.screen.send({ t: 'online:ready', on: true });
    b.screen.send({ t: 'online:ready', on: true });
    const bots = [bot(a), bot(b)];
    await sleep(SECONDS * 1000);
    bots.forEach(clearInterval);
    [a, b].forEach((s) => { clearInterval(s.pinger); s.screen.close(); s.phone.close(); });
    const all = [...a.timings, ...b.timings];
    const tally = {};
    for (const e of all) tally[e.result] = (tally[e.result] || 0) + 1;
    const connected = all.filter((e) => ['perfect', 'early-hit', 'late-hit'].includes(e.result));
    const meanAbs = connected.length ? connected.reduce((s, e) => s + Math.abs(e.ms), 0) / connected.length : 999;
    console.log(`${label}: sides ${a.side}/${b.side}, points A [${a.points.join(' ')}] B [${b.points.join(' ')}]`);
    console.log(`${label}: timing`, tally, `mean |offset| ${meanAbs.toFixed(0)} ms, rtt est ${a.client.rtt.toFixed(0)}/${b.client.rtt.toFixed(0)} ms`);
    return { a, b, tally, meanAbs, total: all.length };
  } finally {
    server.kill();
  }
}

const on = await run(18080, {}, `${SPORT} lag comp ON  (${DELAY} ms each way)`);
check(on.a.side === 0 && on.b.side === 1, 'sides not assigned');
check(on.a.points.length >= 2, 'too few points played');
check(on.a.points.join() === on.b.points.join(), 'sites disagree on the score sequence');
check(on.total - (on.tally.missed || 0) >= 4, 'too few swings judged');
check((on.tally.perfect || 0) >= (on.total - (on.tally.missed || 0)) * 0.8, 'well-timed swings should mostly be perfect with lag compensation');

if (!TARGET) { // the comparison run needs a server we can start with lag compensation switched off
  const off = await run(18090, { ONLINE_NO_LAGCOMP: '1' }, `${SPORT} lag comp OFF (${DELAY} ms each way)`);
  check(off.meanAbs > on.meanAbs + 40, 'lag compensation should clearly reduce timing error');
}

if (fail) { console.error(`\n${fail} check(s) failed`); process.exit(1); }
console.log('\nonline checks passed');
process.exit(0);
