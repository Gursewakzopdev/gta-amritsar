/* ==========================================================================
   GTA: GRAND TRACTOR AMRITSAR — game server

   Two jobs:
     1. serve the static client
     2. run one shared room over WebSocket

   The room owns the world SEED. Every client generates its city from that
   seed, so all riders share one Amritsar and positions actually line up.
   Player state is relayed, not simulated here: this is a presence/telemetry
   server, so a laggy client can only misplace its own ghost.
   ========================================================================== */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT || 8080);
const ROOT = __dirname;
const TICK_MS = 80;                       // 12.5 snapshots/sec
const STALE_MS = 15000;                   // drop silent sockets

/* ------------------------------- statics -------------------------------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'text/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg':  'image/svg+xml',
  '.png':  'image/png',
  '.ico':  'image/x-icon',
  '.txt':  'text/plain; charset=utf-8',
};

/* Only these top-level entries are reachable, and the resolved path must stay
   inside ROOT — otherwise a request for /../../etc/passwd walks out. */
const SERVE = new Set(['index.html', 'css', 'js', 'favicon.ico']);

function sendFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'content-type': type,
      'cache-control': /\.(js|css)$/.test(file) ? 'public, max-age=3600' : 'no-cache',
    });
    res.end(buf);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let p = decodeURIComponent(url.pathname);

  if (p === '/health') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    return res.end('balle balle\n');
  }
  if (p === '/' || p === '') p = '/index.html';

  const rel = p.replace(/^\/+/, '');
  const top = rel.split('/')[0];
  const full = path.resolve(ROOT, rel);

  if (!SERVE.has(top) || !full.startsWith(ROOT + path.sep)) {
    res.writeHead(404); return res.end('not found');
  }
  sendFile(res, full);
});

/* -------------------------------- room ---------------------------------- */

const NAMES = ['Bunty', 'Pinky', 'Happy', 'Lovely', 'Sweety', 'Jassi', 'Rocky',
               'Honey', 'Sunny', 'Bobby', 'Gurpreet', 'Simran', 'Tinku', 'Chhotu'];
const COLOURS = [0xe6702f, 0x2f7fe6, 0x2fb36b, 0xe6c22f, 0xc0392b, 0x8e44ad,
                 0x16a085, 0xd35400, 0xe84393, 0x0984e3];

// One seed for the life of the process. A restart reshuffles the city, which
// is fine — everyone reconnects and regenerates together.
const SEED = (Math.random() * 0xffffffff) >>> 0;

let nextId = 1;
const players = new Map();               // id -> {id, name, colour, ws, state, seen}

const wss = new WebSocketServer({ server, path: '/ws' });

const send = (ws, obj) => {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
};
const broadcast = (obj, exceptId) => {
  const msg = JSON.stringify(obj);
  for (const p of players.values()) {
    if (p.id !== exceptId && p.ws.readyState === p.ws.OPEN) p.ws.send(msg);
  }
};

wss.on('connection', ws => {
  const id = nextId++;
  const player = {
    id,
    name: NAMES[(id - 1) % NAMES.length] + (id > NAMES.length ? ' ' + Math.ceil(id / NAMES.length) : ''),
    colour: COLOURS[(id - 1) % COLOURS.length],
    ws,
    seen: Date.now(),
    state: { x: 0, y: 0, a: 0, speed: 0, carrying: false, score: 0, delivered: 0, alive: false },
  };
  players.set(id, player);

  send(ws, {
    t: 'welcome',
    id, seed: SEED, name: player.name, colour: player.colour,
    count: players.size,
  });
  broadcast({ t: 'join', id, name: player.name }, id);

  ws.on('message', raw => {
    player.seen = Date.now();
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;

    if (m.t === 'state') {
      const s = player.state;
      // clamp/sanitise: a client is not trusted to send sane numbers
      s.x = Number(m.x) || 0;
      s.y = Number(m.y) || 0;
      s.a = Number(m.a) || 0;
      s.speed = Number(m.speed) || 0;
      s.carrying = !!m.carrying;
      s.score = Math.max(0, Math.min(1e7, Number(m.score) || 0));
      s.delivered = Math.max(0, Math.min(1e5, Number(m.delivered) || 0));
      s.alive = !!m.alive;
      if (typeof m.name === 'string' && m.name.trim()) {
        player.name = m.name.trim().slice(0, 14);
      }
      return;
    }

    if (m.t === 'delivered') {
      broadcast({ t: 'shout', name: player.name, cargo: String(m.cargo || 'an order').slice(0, 40) }, id);
      return;
    }

    if (m.t === 'ping') { send(ws, { t: 'pong' }); }
  });

  const bye = () => {
    if (!players.has(id)) return;
    players.delete(id);
    broadcast({ t: 'left', id, name: player.name });
  };
  ws.on('close', bye);
  ws.on('error', bye);
});

/* Snapshot every tick: each client gets everyone else's state. */
setInterval(() => {
  const now = Date.now();
  for (const p of players.values()) {
    if (now - p.seen > STALE_MS) { try { p.ws.terminate(); } catch {} players.delete(p.id); }
  }
  if (!players.size) return;

  const all = [...players.values()].map(p => ({
    id: p.id, name: p.name, colour: p.colour,
    x: p.state.x, y: p.state.y, a: p.state.a, speed: p.state.speed,
    carrying: p.state.carrying, score: p.state.score,
    delivered: p.state.delivered, alive: p.state.alive,
  }));

  for (const p of players.values()) {
    send(p.ws, { t: 'peers', list: all.filter(o => o.id !== p.id), count: all.length });
  }
}, TICK_MS);

server.listen(PORT, () => {
  console.log(`[gta-amritsar] listening on :${PORT}  seed=${SEED}`);
});
