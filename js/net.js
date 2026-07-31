/* ==========================================================================
   Multiplayer client.

   Snapshots land at ~12.5 Hz but we draw at 60, so every peer keeps a
   previous and a target sample and the renderer reads an interpolated pose.
   Without that, remote riders teleport 80 ms at a time.

   Offline is a supported mode: if the socket never opens (file://, a static
   host, server down) the game plays exactly as before, solo.
   ========================================================================== */
'use strict';

import { G } from './sim.js';

export const Net = {
  ws: null,
  online: false,
  count: 1,
  status: 'offline',        // offline | connecting | online
  onSeed: null,             // (seed) => void, fired once before the world builds
  seed: null,               // remembered, so a reconnect does not re-seed the city
  _sendTimer: 0,
  _retry: 0,
  _keepalive: 0,
  _closed: false,           // set when we deliberately stop retrying
};

const SEND_MS = 80;
/* The server drops sockets that go quiet for 15s. rAF is suspended in hidden
   tabs, so a backgrounded player would stop reporting and be dropped with no
   way back. A timer keeps the socket alive independently of the frame loop —
   background timers are throttled to ~1Hz, still far inside the window. */
const KEEPALIVE_MS = 3000;

export function connect() {
  // No WebSocket endpoint when opened straight off the filesystem.
  if (location.protocol === 'file:') { Net.status = 'offline'; return; }

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let ws;
  try {
    ws = new WebSocket(`${proto}//${location.host}/ws`);
  } catch {
    Net.status = 'offline';
    return;
  }

  Net.ws = ws;
  Net.status = 'connecting';

  ws.addEventListener('open', () => {
    Net.online = true;
    Net.status = 'online';
    Net._retry = 0;
    clearInterval(Net._keepalive);
    Net._keepalive = setInterval(() => {
      if (Net.online) sendState();
    }, KEEPALIVE_MS);
  });

  ws.addEventListener('message', ev => {
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }

    switch (m.t) {
      case 'welcome': {
        G.me.id = m.id;
        G.me.name = m.name;
        G.me.colour = m.colour;
        Net.count = m.count || 1;
        // The server owns the seed. On a RECONNECT the seed is unchanged, and
        // re-announcing it would pointlessly rebuild the city mid-session.
        const seed = m.seed >>> 0;
        if (Net.seed !== seed) {
          Net.seed = seed;
          Net.onSeed?.(seed);
        }
        break;
      }
      case 'peers': {
        Net.count = m.count || 1;
        const seen = new Set();
        for (const o of m.list) {
          seen.add(o.id);
          let p = G.peers.get(o.id);
          if (!p) {
            p = {
              id: o.id, name: o.name, colour: o.colour,
              prev: { x: o.x, y: o.y, a: o.a },
              next: { x: o.x, y: o.y, a: o.a },
              t0: performance.now(), t1: performance.now() + SEND_MS,
              speed: 0, carrying: false, score: 0, delivered: 0, alive: false,
            };
            G.peers.set(o.id, p);
          }
          // shift target -> previous and take the new sample
          p.prev.x = p.next.x; p.prev.y = p.next.y; p.prev.a = p.next.a;
          p.next.x = o.x; p.next.y = o.y; p.next.a = o.a;
          p.t0 = performance.now();
          p.t1 = p.t0 + SEND_MS;
          p.name = o.name; p.colour = o.colour;
          p.speed = o.speed; p.carrying = o.carrying;
          p.score = o.score; p.delivered = o.delivered; p.alive = o.alive;
        }
        for (const id of [...G.peers.keys()]) if (!seen.has(id)) G.peers.delete(id);
        break;
      }
      case 'join':
        G.events.push({ type: 'toast', msg: `${m.name} joined the gali 🛵`, bad: false });
        break;
      case 'left':
        G.peers.delete(m.id);
        G.events.push({ type: 'toast', msg: `${m.name} went home`, bad: false });
        break;
      case 'shout':
        G.events.push({ type: 'toast', msg: `${m.name} delivered ${m.cargo}!`, bad: false });
        break;
    }
  });

  const down = () => {
    if (!Net.online && Net.status === 'offline') return;   // only react once
    Net.online = false;
    Net.status = 'offline';
    clearInterval(Net._keepalive);
    G.peers.clear();
    if (Net._closed) return;
    // reconnect with backoff, capped — a dropped rider should rejoin the room
    const wait = Math.min(15000, 1000 * Math.pow(2, Net._retry++));
    setTimeout(connect, wait);
  };
  ws.addEventListener('close', down);
  ws.addEventListener('error', down);
}

/* Serialise and send our pose. Shared by the frame loop and the keepalive. */
function sendState() {
  if (!Net.online || !G.player) return;
  const p = G.player;
  try {
    Net.ws.send(JSON.stringify({
      t: 'state',
      x: Math.round(p.x * 10) / 10,
      y: Math.round(p.y * 10) / 10,
      a: Math.round(p.a * 1000) / 1000,
      speed: Math.round(p.speed),
      carrying: p.carrying,
      score: G.score,
      delivered: G.delivered,
      alive: G.mode === 'playing',
    }));
  } catch { /* socket closing; the close handler will pick it up */ }
}

/* Push our own pose. Called every frame; throttled to SEND_MS internally. */
export function pushState(now) {
  if (!Net.online || !G.player) return;
  if (now - Net._sendTimer < SEND_MS) return;
  Net._sendTimer = now;
  sendState();
}

export function shoutDelivery(cargo) {
  if (!Net.online) return;
  try { Net.ws.send(JSON.stringify({ t: 'delivered', cargo })); } catch { /* closing */ }
}

/* Interpolated pose for rendering. Extrapolates a little past the target so a
   dropped packet coasts instead of stalling. */
export function peerPose(p, now) {
  const span = Math.max(1, p.t1 - p.t0);
  const t = Math.min(1.6, (now - p.t0) / span);
  // shortest-arc angle blend, so crossing ±π does not spin the bike around
  let da = p.next.a - p.prev.a;
  while (da > Math.PI) da -= Math.PI * 2;
  while (da < -Math.PI) da += Math.PI * 2;
  return {
    x: p.prev.x + (p.next.x - p.prev.x) * t,
    y: p.prev.y + (p.next.y - p.prev.y) * t,
    a: p.prev.a + da * t,
  };
}
