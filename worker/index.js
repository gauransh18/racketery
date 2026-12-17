// Cloudflare deployment: static files come from Workers Static Assets (built into dist/);
// this Worker handles /api/* and hands every WebSocket to one Durable Object ("Hub")
// that runs the same Rooms + Online code as the Node server.
//
// One Hub keeps rooms, phones and online matches together in one place, which is what
// the relay and lag-compensation code expect. Plenty for friends-scale traffic; shard by
// room later if it ever gets busy.
import QRCode from 'qrcode';
import { Rooms } from '../server/rooms.js';
import { PROTOCOL } from '../public/shared/sports.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
      // A running Hub keeps its old code across deploys while anyone stays connected, so each
      // protocol version gets its own Hub: new pages land on fresh code, old ones reload (checkVersion).
      const hub = env.HUB.get(env.HUB.idFromName(`hub-v${PROTOCOL}`));
      return hub.fetch(request);
    }
    if (url.pathname === '/api/info') {
      // On Cloudflare the public address is simply where we're being served from.
      const origin = url.origin;
      return Response.json({ publicUrl: origin, controllerBase: `${origin}/c`, lanIP: null, ips: [] });
    }
    if (url.pathname === '/api/qr.svg') {
      const svg = await QRCode.toString(url.searchParams.get('d') || '', { type: 'svg', margin: 1, color: { dark: '#1b1b2f', light: '#ffffff' } });
      return new Response(svg, { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=86400' } });
    }
    return env.ASSETS.fetch(request);
  },
};

// Plain (non-hibernating) WebSockets: room and match state live in memory. The object
// stays awake while anyone is connected and sleeps when everyone leaves.
export class Hub {
  constructor(state, env) {
    this.state = state;
    this.rooms = new Rooms();
  }

  async fetch(request) {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    // Rooms tags connections with fields (role, code, slot...), so give it a plain object.
    const conn = {
      get readyState() { return server.readyState; },
      send: (s) => { try { server.send(s); } catch {} },
      close: () => { try { server.close(1000, 'bye'); } catch {} },
    };
    this.rooms.connect(conn);
    server.addEventListener('message', (e) => this.rooms.raw(conn, e.data));
    const gone = () => { if (!conn.dead) { conn.dead = true; this.rooms.closed(conn); } };
    server.addEventListener('close', gone);
    server.addEventListener('error', gone);
    return new Response(null, { status: 101, webSocket: client });
  }
}
