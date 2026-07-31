# GTA: Grand Tractor Amritsar 🛵🐄

A very silly top-down jalebi-delivery game set in Amritsar. You are **Bunty**, the
fastest sweet-delivery boy in Punjab. Your scooter has one working brake and a
lifetime supply of confidence.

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

It is plain HTML, CSS and one JavaScript file. No build step, no dependencies,
no network calls — all art is drawn on a `<canvas>` at runtime and the only
audio is a tiny WebAudio blip synth.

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
index.html      markup, HUD, overlays
css/style.css   all styling
js/game.js      world gen, physics, entities, missions, rendering
Dockerfile      nginx:alpine, non-root, port 8080
nginx.conf      static serving + /health
```
