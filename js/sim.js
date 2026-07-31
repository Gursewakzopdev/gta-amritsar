/* ==========================================================================
   GTA: GRAND TRACTOR AMRITSAR — simulation layer
   Pure gameplay: world generation, physics, entities, missions. No rendering
   and no DOM. Everything here is PLANAR: positions are (x, y) on a flat map,
   which the renderer maps to (x, z) in 3D with y as height.
   ========================================================================== */
'use strict';

import { makeRng } from './rng.js';
import {
  WORLD, TEMPLE as GEN_TEMPLE, generate, onRoad as genOnRoad,
  roadWidth, laneIndex,
} from './worldgen.js';

export const CFG = {
  world:      WORLD.size,
  roadGap:    WORLD.gap,
  runTime:    120,
  jobTime:    46,
  jobBonus:   9,
  cows:       26,
  autos:      18,
  aunties:    14,
  props:      150,
  maxSpeed:   196,    // a Bullet thumps, it does not sprint
  offRoadMul: 0.55,
  accel:      215,
  brake:      330,
  reverse:    90,
  steer:      2.45,
  friction:   0.86,
  playerR:    15,
};

export const TEMPLE = GEN_TEMPLE;

const SHOPS = [
  'Gian Di Lassi', 'Kesar Da Dhaba', 'Novelty Sweets', 'Kulcha Junction',
  'Ahuja Milk Bhandar', 'Bharawan Da Dhaba', 'Golden Jalebi Corner', 'Makhan Fish & Chicken',
];
const HOMES = [
  "Pinky Aunty's kothi", "Sharma ji's flat", "Bittu's barber shop", "Gurpreet's haveli",
  "Chachi ji, 2nd floor", "Happy Singh's gym", "Simran's PG", "Tinku's cycle shop",
];
const CARGO = [
  '6 kg jalebi', 'a bucket of lassi', 'kulchas (extra makhan)',
  'two trays of barfi', 'chole bhature x4', 'a warm gulab jamun tiffin',
  'one very large samosa', 'kheer, still steaming',
];
const CHEERS = ['Chak de phatte!', 'Balle balle!', 'Oye hoye!', 'Kya baat!', 'Shabaash puttar!', 'Full marks ji!'];
const OOPS   = ['Oye hoye!', 'Haye rabba!', 'Bas kar yaar!', 'Ki kar reha ae!'];

/* ------------------------------- helpers ------------------------------- */

export const rnd    = (a, b) => a + Math.random() * (b - a);
export const rndInt = (a, b) => Math.floor(rnd(a, b + 1));
export const pick   = arr => arr[Math.floor(Math.random() * arr.length)];
export const clamp  = (v, a, b) => v < a ? a : v > b ? b : v;
export const dist2  = (ax, ay, bx, by) => { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; };
export const dist   = (ax, ay, bx, by) => Math.sqrt(dist2(ax, ay, bx, by));

export const snapRoad = v => laneIndex(v) * CFG.roadGap;
export const onRoad = genOnRoad;

/* World generation is seeded, so every player in a room gets the same city.
   Entity spawns draw from the same stream for the same reason. */
export let SEED = 1;
let srng = makeRng(SEED);
export function setSeed(seed) { SEED = seed >>> 0; srng = makeRng(SEED); }

/* ------------------------------- world --------------------------------- */

export const World = {
  buildings: [],
  solids: [],
  props: [],
  ponds: [],
  landmarks: [],
  lanes: 0,

  /* Regenerate the whole city from the current seed. Deterministic: two
     clients on the same seed produce identical geometry, which is what makes
     multiplayer positions mean anything. */
  build() {
    const city = generate(SEED);
    this.buildings = city.buildings;
    this.solids = city.solids;
    this.props = city.props;
    this.ponds = city.ponds;
    this.landmarks = city.landmarks;
    this.lanes = city.lanes;
  },

  /* Push a circle out of anything solid. Returns true on contact. */
  resolve(p, r) {
    let hit = false;

    const boxes = [this.buildings, this.solids];
    for (const list of boxes) {
      for (const b of list) {
        const nx = clamp(p.x, b.x, b.x + b.w);
        const ny = clamp(p.y, b.y, b.y + b.h);
        const dx = p.x - nx, dy = p.y - ny;
        const d2 = dx * dx + dy * dy;
        if (d2 >= r * r) continue;
        hit = true;
        const d = Math.sqrt(d2) || 0.001;
        if (d2 < 0.0001) {
          // centre is inside the box: shove out along the shallowest axis
          const left = p.x - b.x, right = b.x + b.w - p.x;
          const top = p.y - b.y, bot = b.y + b.h - p.y;
          const m = Math.min(left, right, top, bot);
          if (m === left)       p.x = b.x - r;
          else if (m === right) p.x = b.x + b.w + r;
          else if (m === top)   p.y = b.y - r;
          else                  p.y = b.y + b.h + r;
        } else {
          p.x = nx + (dx / d) * r;
          p.y = ny + (dy / d) * r;
        }
      }
    }

    // the sarovar, and any park pond
    const circles = [{ x: TEMPLE.x, y: TEMPLE.y, r: TEMPLE.water }, ...this.ponds];
    for (const c of circles) {
      const d = dist(p.x, p.y, c.x, c.y);
      if (d < c.r + r) {
        hit = true;
        const a = Math.atan2(p.y - c.y, p.x - c.x);
        p.x = c.x + Math.cos(a) * (c.r + r);
        p.y = c.y + Math.sin(a) * (c.r + r);
      }
    }
    return hit;
  },

  /* A random point on tarmac. Uses the shared seeded stream. */
  roadPoint() {
    const line = clamp(Math.round(srng(0, this.lanes)), 1, this.lanes - 1);
    const along = srng(CFG.roadGap * 0.5, CFG.world - CFG.roadGap * 0.5);
    return srng.chance(0.5)
      ? { x: along, y: line * CFG.roadGap }
      : { x: line * CFG.roadGap, y: along };
  },

  /* A delivery point: kerbside outside a building, reachable from the road. */
  doorPoint() {
    for (let tries = 0; tries < 50; tries++) {
      const b = srng.pick(this.buildings);
      if (!b) break;
      const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
      if (dist(cx, cy, TEMPLE.x, TEMPLE.y) < TEMPLE.calm + 60) continue;

      // step out to whichever bounding road is nearer
      const i = laneIndex(cx), j = laneIndex(cy);
      const tx = i * CFG.roadGap, ty = j * CFG.roadGap;
      const useX = Math.abs(cx - tx) < Math.abs(cy - ty);
      const p = useX
        ? { x: tx + Math.sign(cx - tx || 1) * (roadWidth(i) / 2 + 14), y: cy }
        : { x: cx, y: ty + Math.sign(cy - ty || 1) * (roadWidth(j) / 2 + 14) };
      World.resolve(p, 18);
      return p;
    }
    return { x: CFG.roadGap, y: CFG.roadGap };
  },
};

/* ------------------------------ entities ------------------------------- */

function makeCow() {
  const p = World.roadPoint();
  return { x: p.x, y: p.y, a: srng(0, Math.PI * 2), speed: srng(6, 20), r: 17,
           turn: srng(-0.4, 0.4), chew: srng(0, 6), startled: 0 };
}

function makeAuto() {
  const horiz = srng.chance(0.5);
  const line = clamp(Math.round(srng(1, World.lanes - 1)), 1, World.lanes - 1) * CFG.roadGap;
  const dir = srng.chance(0.5) ? 1 : -1;
  const lane = dir * 24;
  return {
    x: horiz ? srng(0, CFG.world) : line + lane,
    y: horiz ? line + lane : srng(0, CFG.world),
    horiz, dir, speed: srng(70, 150), r: 16,
    color: srng.pick([0xf4d03f, 0x4aa3a3, 0xe07a5f, 0xdfe0d8, 0x8e7cc3]),
  };
}

function makeAunty() {
  const p = World.doorPoint();
  return { x: p.x, y: p.y, homeX: p.x, homeY: p.y, a: srng(0, Math.PI * 2),
           r: 14, speed: 0, anger: 0, bob: srng(0, 6),
           saree: srng.pick([0xe3557f, 0x7a5fb0, 0x2f9e6e, 0xd1622f, 0x3b7bbf]) };
}

/* ------------------------------- state --------------------------------- */

export const G = {
  mode: 'title',
  t: 0,
  clock: CFG.runTime,
  jobClock: 0,
  score: 0,
  delivered: 0,
  combo: 1,
  auntyLevel: 0,
  shake: 0,
  best: Number(localStorage.getItem('gta-amritsar-best') || 0),
  player: null,
  cows: [], autos: [], aunties: [], dust: [],
  job: null,
  /* Other players, keyed by id. Populated by net.js; purely visual — remote
     riders do not collide, because a laggy ghost shoving you into a wall is
     worse than riding through one. */
  peers: new Map(),
  me: { id: null, name: '', colour: 0xe6702f },
  /* Drained by the presentation layer each frame — keeps the sim DOM-free. */
  events: [],
};

const emit = (type, payload) => G.events.push({ type, ...payload });

export function resetRun() {
  srng = makeRng(SEED);
  World.build();
  const start = World.roadPoint();
  G.player = { x: start.x, y: start.y, a: 0, speed: 0, r: CFG.playerR,
               carrying: false, wobble: 0, revHold: 0 };
  G.cows    = Array.from({ length: CFG.cows },    makeCow);
  G.autos   = Array.from({ length: CFG.autos },   makeAuto);
  G.aunties = Array.from({ length: CFG.aunties }, makeAunty);
  G.dust    = [];
  G.clock = CFG.runTime;
  G.score = 0;
  G.delivered = 0;
  G.combo = 1;
  G.auntyLevel = 0;
  G.shake = 0;
  G.events.length = 0;
  newJob();
}

export function newJob() {
  const from = World.doorPoint();
  let to = World.doorPoint();
  let guard = 0;
  while (dist(from.x, from.y, to.x, to.y) < 500 && guard++ < 20) to = World.doorPoint();
  G.job = { from, to, shop: pick(SHOPS), home: pick(HOMES), cargo: pick(CARGO), stage: 'pickup' };
  G.jobClock = CFG.jobTime;
  G.player.carrying = false;
  emit('job');
}

/* ------------------------------ mechanics ------------------------------ */

function bumpAunty(amount, msg) {
  const before = Math.floor(G.auntyLevel);
  G.auntyLevel = clamp(G.auntyLevel + amount, 0, 5);
  if (msg && Math.floor(G.auntyLevel) > before) emit('toast', { msg, bad: true });
  emit('stars');
}

function crash(msg, penalty) {
  G.combo = 1;
  G.shake = Math.min(18, G.shake + 12);
  G.clock = Math.max(0, G.clock - penalty);
  emit('toast', { msg, bad: true });
  emit('sfx', { name: 'crash' });
}

export function honk(input) {
  emit('sfx', { name: 'horn' });
  const p = G.player;
  for (const c of G.cows) {
    if (dist2(c.x, c.y, p.x, p.y) < 150 * 150) {
      c.a = Math.atan2(c.y - p.y, c.x - p.x);
      c.startled = 1.6;
    }
  }
  for (const a of G.aunties) {
    if (dist2(a.x, a.y, p.x, p.y) < 130 * 130) {
      a.anger = Math.min(1, a.anger + 0.5);
      bumpAunty(0.34, 'Aunty ji: "Horn band kar!"');
    }
  }
}

function updatePlayer(dt, input) {
  const p = G.player;
  const road = onRoad(p.x, p.y);
  const cap = CFG.maxSpeed * (road ? 1 : CFG.offRoadMul);

  if (input('up')) {
    p.speed += CFG.accel * dt;
    p.revHold = 0;
  } else if (input('down')) {
    if (p.speed > 5) {
      // brake stops AT zero rather than sailing through into reverse
      p.speed = Math.max(0, p.speed - CFG.brake * dt);
      p.revHold = 0;
    } else {
      p.revHold += dt;
      if (p.revHold > 0.25) p.speed -= CFG.accel * 0.6 * dt;
    }
  } else {
    p.speed *= Math.pow(CFG.friction, dt * 6);
    p.revHold = 0;
  }

  p.speed = clamp(p.speed, -CFG.reverse, cap);
  if (Math.abs(p.speed) < 3 && !input('down')) p.speed = 0;

  // Left is ALWAYS screen-left, including in reverse.
  const grip = clamp(Math.abs(p.speed) / (CFG.maxSpeed * 0.55), 0, 1);
  if (input('left'))  p.a -= CFG.steer * grip * dt;
  if (input('right')) p.a += CFG.steer * grip * dt;

  p.x += Math.cos(p.a) * p.speed * dt;
  p.y += Math.sin(p.a) * p.speed * dt;
  p.x = clamp(p.x, 20, CFG.world - 20);
  p.y = clamp(p.y, 20, CFG.world - 20);
  p.wobble += Math.abs(p.speed) * dt * 0.05;

  if (World.resolve(p, p.r)) {
    if (Math.abs(p.speed) > 140) {
      crash(pick(OOPS) + ' Deewar!', 1.5);
      p.speed *= -0.22;
    } else {
      p.speed *= 0.4;
    }
  }

  if (Math.abs(p.speed) > 60 && (!road || input('down'))) {
    G.dust.push({
      x: p.x - Math.cos(p.a) * 14, y: p.y - Math.sin(p.a) * 14,
      vx: rnd(-14, 14), vy: rnd(-14, 14),
      life: 0.5, max: 0.5, r: rnd(3, 7), road,
    });
  }

  const dT = dist(p.x, p.y, TEMPLE.x, TEMPLE.y);
  if (dT < TEMPLE.calm && G.auntyLevel > 0) {
    const was = G.auntyLevel;
    G.auntyLevel = Math.max(0, G.auntyLevel - dt * 1.4);
    emit('stars');
    if (was > 0 && G.auntyLevel === 0) emit('toast', { msg: 'Sat Sri Akal 🙏  All forgiven', bad: false });
  }
}

function updateCows(dt) {
  const p = G.player;
  for (const c of G.cows) {
    c.chew += dt;
    if (c.startled > 0) {
      c.startled -= dt;
      c.x += Math.cos(c.a) * 70 * dt;
      c.y += Math.sin(c.a) * 70 * dt;
    } else {
      c.turn = clamp(c.turn + rnd(-1, 1) * dt, -0.6, 0.6);
      c.a += c.turn * dt;
      c.x += Math.cos(c.a) * c.speed * dt;
      c.y += Math.sin(c.a) * c.speed * dt;
    }
    c.x = clamp(c.x, 30, CFG.world - 30);
    c.y = clamp(c.y, 30, CFG.world - 30);
    World.resolve(c, c.r);

    const rr = c.r + p.r;
    if (dist2(c.x, c.y, p.x, p.y) < rr * rr) {
      const a = Math.atan2(p.y - c.y, p.x - c.x);
      p.x = c.x + Math.cos(a) * rr;
      p.y = c.y + Math.sin(a) * rr;
      if (Math.abs(p.speed) > 110) {
        crash('Gau mata!! 🐄 Watch it!', 2);
        bumpAunty(0.5);
        emit('sfx', { name: 'moo' });
        c.startled = 1.6;
        c.a = a + Math.PI;
      }
      p.speed *= -0.15;
    }
  }
}

function updateAutos(dt) {
  const p = G.player;
  for (const v of G.autos) {
    if (v.horiz) {
      v.x += v.dir * v.speed * dt;
      if (v.x < -40) v.x = CFG.world + 40;
      if (v.x > CFG.world + 40) v.x = -40;
    } else {
      v.y += v.dir * v.speed * dt;
      if (v.y < -40) v.y = CFG.world + 40;
      if (v.y > CFG.world + 40) v.y = -40;
    }
    const rr = v.r + p.r;
    if (dist2(v.x, v.y, p.x, p.y) < rr * rr) {
      const a = Math.atan2(p.y - v.y, p.x - v.x);
      p.x = v.x + Math.cos(a) * rr;
      p.y = v.y + Math.sin(a) * rr;
      if (Math.abs(p.speed) > 120) {
        crash('Auto-wale bhaji is UPSET', 2);
        bumpAunty(0.7);
      }
      p.speed *= -0.2;
    }
  }
}

function updateAunties(dt) {
  const p = G.player;
  const chasing = G.auntyLevel >= 3;
  for (const a of G.aunties) {
    a.bob += dt * 4;
    a.anger = Math.max(0, a.anger - dt * 0.25);
    const d = dist(a.x, a.y, p.x, p.y);

    if (chasing && d < 520) {
      a.speed = 96 + G.auntyLevel * 12;
      a.a = Math.atan2(p.y - a.y, p.x - a.x);
      a.anger = 1;
    } else if (d > 40 && dist(a.x, a.y, a.homeX, a.homeY) > 8) {
      a.speed = 36;
      a.a = Math.atan2(a.homeY - a.y, a.homeX - a.x);
    } else {
      a.speed = 0;
    }

    a.x += Math.cos(a.a) * a.speed * dt;
    a.y += Math.sin(a.a) * a.speed * dt;
    World.resolve(a, a.r);

    const rr = a.r + p.r;
    if (dist2(a.x, a.y, p.x, p.y) < rr * rr) {
      const ang = Math.atan2(p.y - a.y, p.x - a.x);
      p.x = a.x + Math.cos(ang) * rr;
      p.y = a.y + Math.sin(ang) * rr;
      p.speed *= -0.3;
      if (a.anger > 0.2) {
        a.anger = 0;
        G.score = Math.max(0, G.score - 60);
        crash('WHACK! 🧹 Jhaadu to the helmet', 2.5);
        bumpAunty(0.4);
        emit('sfx', { name: 'bad' });
      }
    }
  }
}

function updateJob(dt) {
  const p = G.player, j = G.job;
  if (!j) return;

  G.jobClock -= dt;
  if (G.jobClock <= 0) {
    emit('toast', { msg: 'Order cancelled! 😤 Too slow', bad: true });
    G.combo = 1;
    bumpAunty(0.6);
    emit('sfx', { name: 'bad' });
    newJob();
    return;
  }

  const target = j.stage === 'pickup' ? j.from : j.to;
  if (dist2(p.x, p.y, target.x, target.y) < 42 * 42 && Math.abs(p.speed) < 150) {
    if (j.stage === 'pickup') {
      j.stage = 'drop';
      p.carrying = true;
      emit('sfx', { name: 'pickup' });
      emit('toast', { msg: 'Picked up ' + j.cargo, bad: false });
      emit('job');
    } else {
      const timeBonus = Math.round(G.jobClock * 4);
      const gained = Math.round((120 + timeBonus) * G.combo);
      G.score += gained;
      G.delivered++;
      G.combo = Math.min(5, G.combo + 1);
      G.clock += CFG.jobBonus;
      emit('sfx', { name: 'deliver' });
      emit('toast', { msg: pick(CHEERS) + '  +' + gained, bad: false });
      newJob();
    }
  }
}

function updateDust(dt) {
  for (let i = G.dust.length - 1; i >= 0; i--) {
    const d = G.dust[i];
    d.life -= dt;
    d.x += d.vx * dt;
    d.y += d.vy * dt;
    d.r += dt * 6;
    if (d.life <= 0) G.dust.splice(i, 1);
  }
}

export function update(dt, input) {
  G.t += dt;
  if (G.mode !== 'playing') return;

  updatePlayer(dt, input);
  updateCows(dt);
  updateAutos(dt);
  updateAunties(dt);
  updateJob(dt);
  updateDust(dt);

  G.shake = Math.max(0, G.shake - dt * 40);

  G.clock -= dt;
  if (G.clock <= 0) { G.clock = 0; emit('over'); }
}
