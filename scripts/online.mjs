// One command for internet play hosted on this computer:
// opens a free Cloudflare quick tunnel, then starts the game server with PUBLIC_URL set to it.
// Usage: npm run online
import { spawn } from 'node:child_process';

const PORT = process.env.PORT || 8080;
const cf = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://localhost:${PORT}`], { stdio: ['ignore', 'pipe', 'pipe'] });
let started = false;

function onData(d) {
  const m = String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
  if (m && !started) { started = true; start(m[0]); }
}
cf.stdout.on('data', onData);
cf.stderr.on('data', onData);
cf.on('error', () => {
  console.error('\n  cloudflared is not installed. On a Mac: brew install cloudflared\n');
  process.exit(1);
});
cf.on('exit', (code) => {
  console.error(`\n  The tunnel closed (code ${code}). Online play stopped.\n`);
  process.exit(1);
});
setTimeout(() => {
  if (!started) { console.error('\n  No tunnel address after 30 s. Check your internet connection.\n'); process.exit(1); }
}, 30000).unref();

async function start(url) {
  process.env.PUBLIC_URL = url;
  await import('../server/index.js');
  // Keep this Mac awake while hosting (the game stops if it sleeps).
  if (process.platform === 'darwin') spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).unref();
  console.log(`  Internet play is on. Your friend opens: ${url}`);
  console.log('  (The address changes each time you run this. Ctrl+C stops it.)\n');
}

const stop = () => { cf.kill(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.on('exit', () => cf.kill());
