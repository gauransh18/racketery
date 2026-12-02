// Racketery server: static files + room relay over WebSocket.
// HTTP  :8080 -> host display on this machine (localhost is a secure context).
// HTTPS :8443 -> phones on the LAN (iOS needs HTTPS for motion sensors).
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import selfsigned from 'selfsigned';
import { Rooms } from './rooms.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const HTTP_PORT = Number(process.env.PORT || 8080);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 8443);
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const NO_HTTPS = process.env.NO_HTTPS === '1'; // cloud hosts terminate TLS themselves and expose one port

function lanIPs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  // Prefer typical home-LAN ranges first.
  return out.sort((a, b) => score(b) - score(a));
  function score(ip) { return ip.startsWith('192.168.') ? 3 : ip.startsWith('10.') ? 2 : ip.startsWith('172.') ? 1 : 0; }
}

// Cert is generated once and reused so phones only accept the warning once.
// Regenerated only when the LAN IPs it covers change.
async function loadCert(ips) {
  const dir = path.join(ROOT, '.cert');
  const file = path.join(dir, 'cert.json');
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (ips.every((ip) => saved.ips.includes(ip))) return saved;
  } catch {}
  const notAfter = new Date();
  notAfter.setFullYear(notAfter.getFullYear() + 2);
  const pems = await selfsigned.generate([{ name: 'commonName', value: 'racketery.local' }], {
    keySize: 2048,
    algorithm: 'sha256',
    notAfterDate: notAfter,
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      {
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: 'localhost' },
          { type: 7, ip: '127.0.0.1' },
          ...ips.map((ip) => ({ type: 7, ip })),
        ],
      },
    ],
  });
  const saved = { ips, key: pems.private, cert: pems.cert };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(saved));
  return saved;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
};

function sendFile(res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
}

function safeJoin(base, rel) {
  const p = path.normalize(path.join(base, rel));
  return p.startsWith(base) ? p : null;
}

const ips = lanIPs();
const lanIP = process.env.LAN_IP || ips[0] || 'localhost';

async function handler(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = decodeURIComponent(url.pathname);
  if (p === '/api/info') {
    res.writeHead(200, { 'content-type': 'application/json' });
    // PUBLIC_URL (a real https address, e.g. a tunnel or cloud host) makes phones skip the cert warning
    // and is what a remote friend opens for online play.
    const controllerBase = PUBLIC_URL ? `${PUBLIC_URL}/c` : `https://${lanIP}:${HTTPS_PORT}/c`;
    res.end(JSON.stringify({ lanIP, ips, httpsPort: HTTPS_PORT, controllerBase, publicUrl: PUBLIC_URL || null }));
    return;
  }
  if (p === '/api/qr.svg') {
    const svg = await QRCode.toString(url.searchParams.get('d') || '', { type: 'svg', margin: 1, color: { dark: '#1b1b2f', light: '#ffffff' } });
    res.writeHead(200, { 'content-type': 'image/svg+xml' });
    res.end(svg);
    return;
  }
  if (p === '/' ) return sendFile(res, path.join(PUBLIC, 'index.html'));
  if (p === '/c' || p === '/c/') return sendFile(res, path.join(PUBLIC, 'controller.html'));
  if (p.startsWith('/vendor/three/')) {
    const f = safeJoin(path.join(ROOT, 'node_modules/three'), p.slice('/vendor/three/'.length));
    return f ? sendFile(res, f) : (res.writeHead(403), res.end());
  }
  const f = safeJoin(PUBLIC, p);
  return f ? sendFile(res, f) : (res.writeHead(403), res.end());
}

const rooms = new Rooms();
const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
wss.on('connection', (ws) => {
  rooms.connect(ws);
  ws.on('message', (data) => rooms.raw(ws, data));
  ws.on('close', () => { clearInterval(heartbeat); rooms.closed(ws); });
  // Drop dead sockets (phones that lost Wi-Fi without closing).
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));
  const heartbeat = setInterval(() => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    try { ws.ping(); } catch {}
  }, 10000);
});

function upgrade(server) {
  server.on('upgrade', (req, socket, head) => {
    if (!req.url.startsWith('/ws')) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });
}

const httpServer = http.createServer(handler);
upgrade(httpServer);

// Local HTTPS (self-signed) is for phones on the LAN. Optional: skipped with NO_HTTPS=1,
// and a read-only filesystem or cert error only disables it instead of crashing.
let httpsServer = null;
if (!NO_HTTPS) {
  try {
    const cert = await loadCert(ips);
    httpsServer = https.createServer({ key: cert.key, cert: cert.cert }, handler);
    upgrade(httpsServer);
  } catch (e) {
    console.warn('  Local HTTPS disabled:', e.message);
  }
}

httpServer.listen(HTTP_PORT, () => {
  const done = () => {
    console.log(`\n  Racketery running`);
    console.log(`  Game screen (open on this computer):  http://localhost:${HTTP_PORT}`);
    if (PUBLIC_URL) console.log(`  Public address (phones + online friends): ${PUBLIC_URL}`);
    if (httpsServer) {
      console.log(`  Phones on this Wi-Fi: QR code on screen, or https://${lanIP}:${HTTPS_PORT}/c`);
      if (!PUBLIC_URL) console.log(`  (phones will show a certificate warning once - accept it)`);
    }
    console.log('');
  };
  if (httpsServer) httpsServer.listen(HTTPS_PORT, done); else done();
});
