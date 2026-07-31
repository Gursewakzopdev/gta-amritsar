# GTA: Grand Tractor Amritsar 🏍️🐄

A very silly **3D** jalebi-delivery game set in Amritsar. You are **Bunty**, the
fastest sweet-delivery boy in Punjab, on a Royal Enfield Bullet with one working
brake and a lifetime supply of confidence.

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

## Run it locally

```bash
python3 -m http.server 8931
# then open http://localhost:8931
```

No build step and no network calls. Three.js is vendored into `js/vendor/`, every
model is assembled from primitives at runtime, and the only audio is a tiny
WebAudio blip synth. Needs a browser with WebGL.

## Run the container

```bash
docker build -t gta-amritsar .
docker run --rm -p 8080:8080 gta-amritsar
# http://localhost:8080  ·  health check at /health
```

Serves on **port 8080** as an unprivileged user, with `/health` returning 200
for liveness probes.

## Layout

```
index.html        markup, HUD, overlays
css/style.css     all styling
js/sim.js         world gen, physics, entities, missions  (no DOM, no rendering)
js/scene.js       Three.js renderer: city, Bullet, chase camera, shadows
js/main.js        input, audio, HUD, minimap, game loop
js/vendor/        three.module.js (MIT, vendored so the container is offline-safe)
Dockerfile        nginx:alpine, non-root, port 8080
nginx.conf        static serving + /health
```

The sim is planar `(x, y)` and DOM-free; the renderer maps it to `(x, z)` with
`y` as height and drains a small event queue for toasts, audio and HUD updates.
Swapping the renderer does not touch gameplay — which is how the 2D version
became this one.
