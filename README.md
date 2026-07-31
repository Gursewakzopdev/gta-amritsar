# GTA: Grand Tractor Amritsar 🏍️🐄

A very silly **3D multiplayer** jalebi-delivery game set in Amritsar. You are the
fastest sweet-delivery rider in Punjab, on a Royal Enfield Bullet with one working
brake and a lifetime supply of confidence — and everyone who opens the page rides
the same city as you.

No crime, no violence — just cows, brooms, and cold jalebis.

## How to play

| Input | Action |
|---|---|
| `W A S D` / arrow keys | drive |
| `Space` | horn (pee-pee) |
| `P` | pause |
| `M` | mute |

On phones an on-screen d-pad and horn button appear automatically.

### Rules

- **Deliver** sweets before the timer runs out. Each delivery adds time to the clock.
- **Do not** hit the cows. Gau mata is chilling.
- **Definitely** do not annoy the aunties. At Aunty Level 3 they come at you with brooms.
- **Park at Harmandir Sahib** to cool off — the calm zone drains your Aunty Level.

Consecutive deliveries without crashing build a score combo up to ×5.

### Multiplayer

Open the page twice and you get two riders. The server hands every client the
same world **seed**, so all riders generate a byte-identical Amritsar and the
positions on your screen are where those bikes really are. You'll see their name
tags, their turban colour, whether they're carrying an order, and a live
scoreboard. Deliveries are announced to the room.

Presence only — the server relays poses, it does not simulate. Remote riders are
deliberately non-colliding: a laggy ghost shoving you into a wall is worse than
riding through one. With no server reachable the game falls back to solo.

## The map

A 3600-unit grid with a road hierarchy — ring road, avenues every third line,
ordinary streets — and blocks assigned a **district** by ring-distance from
Harmandir Sahib:

| District | Feel |
|---|---|
| Temple precinct | marble parikrama, the sarovar, stalls |
| Old city | tall, dense, narrow gaps, warm ochre |
| Bazaar | low and bright, signboards, awnings everywhere |
| Residential | spaced houses, courtyards, trees |
| Outskirts | sparse and low, mostly open ground |

Landmarks sit on reserved blocks: a **clock tower**, **Hall Gate** arching over
an avenue, a **bus stand** with a parked bus, and two **parks** with ponds.

## Run it locally

```bash
npm install && npm start
# then open http://localhost:8080
```

A plain static server also works, but you'll be solo — multiplayer needs
`server.js` for the `/ws` endpoint.

No build step and no network calls. Three.js is vendored into `js/vendor/`, every
model is assembled from primitives at runtime, and the only audio is a tiny
WebAudio blip synth. Needs a browser with WebGL.

## Run the container

```bash
docker build -t gta-amritsar .
docker run --rm -p 8080:8080 gta-amritsar
# http://localhost:8080  ·  health check at /health
```

Node on **port 8080** as the unprivileged `node` user, `/health` returning 200
for liveness probes. One dependency (`ws`); static serving is allow-listed and
path-traversal guarded.

## Layout

```
index.html        markup, HUD, scoreboard, overlays
css/style.css     all styling
js/rng.js         seeded PRNG (mulberry32) — the basis of a shared world
js/worldgen.js    deterministic city: roads, districts, landmarks
js/sim.js         physics, entities, missions  (no DOM, no rendering)
js/scene.js       Three.js renderer: city, Bullet, peers, chase camera, shadows
js/net.js         WebSocket client, snapshot interpolation
js/main.js        input, audio, HUD, minimap, game loop
js/vendor/        three.module.js (MIT, vendored so the container is offline-safe)
server.js         static serving + the /ws room
Dockerfile        node:20-alpine, non-root, port 8080
```

The sim is planar `(x, y)` and DOM-free; the renderer maps it to `(x, z)` with
`y` as height and drains a small event queue for toasts, audio and HUD updates.
Swapping the renderer does not touch gameplay — which is how the 2D version
became this one.
