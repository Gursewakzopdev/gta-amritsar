/* ==========================================================================
   GTA: GRAND TRACTOR AMRITSAR
   A very silly top-down jalebi-delivery game. No crime, plenty of cows.
   Zero dependencies, zero network calls — everything is drawn on a canvas.
   ========================================================================== */
'use strict';

/* ------------------------------- config -------------------------------- */

const CFG = {
  world:      3200,   // world is square: 3200 x 3200
  roadGap:    400,    // distance between road centre-lines
  roadW:      96,     // road width
  runTime:    120,    // seconds on the clock at the start of a run
  jobTime:    46,     // seconds allowed per delivery
  jobBonus:   9,      // seconds added to the clock per delivery
  cows:       28,
  autos:      20,
  aunties:    16,
  maxSpeed:   330,    // px/sec on tarmac
  offRoadMul: 0.52,   // speed multiplier off the road
  accel:      420,
  brake:      560,
  reverse:    150,
  steer:      2.9,    // radians/sec at full speed
  friction:   0.86,
  playerR:    15,
};

const TEMPLE = { x: 1400, y: 1400, water: 132, calm: 250 };

/* Shops you collect from, and homes you deliver to. Affectionate nods to
   the real Amritsar food circuit. */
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

const rnd    = (a, b) => a + Math.random() * (b - a);
const rndInt = (a, b) => Math.floor(rnd(a, b + 1));
const pick   = arr => arr[Math.floor(Math.random() * arr.length)];
const clamp  = (v, a, b) => v < a ? a : v > b ? b : v;
const dist2  = (ax, ay, bx, by) => { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; };
const dist   = (ax, ay, bx, by) => Math.sqrt(dist2(ax, ay, bx, by));

/* Nearest road centre-line to a coordinate. */
const snapRoad = v => Math.round(v / CFG.roadGap) * CFG.roadGap;

/* Is this point on tarmac? True near any grid line in x OR y. */
function onRoad(x, y) {
  const half = CFG.roadW / 2;
  return Math.abs(x - snapRoad(x)) < half || Math.abs(y - snapRoad(y)) < half;
}

/* ------------------------------- audio --------------------------------- */
/* Tiny WebAudio blip synth — no audio files, so nothing to download. */

const SFX = {
  ctx: null,
  on: true,
  init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) this.ctx = new AC();
  },
  blip(freq, dur = 0.09, type = 'square', vol = 0.05) {
    if (!this.on || !this.ctx) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain).connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + dur);
  },
  horn()    { this.blip(420, 0.13, 'sawtooth', 0.06); setTimeout(() => this.blip(560, 0.16, 'sawtooth', 0.06), 110); },
  pickup()  { this.blip(660, 0.07); setTimeout(() => this.blip(880, 0.1), 70); },
  deliver() { [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => this.blip(f, 0.11, 'triangle', 0.06), i * 80)); },
  crash()   { this.blip(90, 0.22, 'sawtooth', 0.07); },
  moo()     { this.blip(150, 0.3, 'sine', 0.06); },
  bad()     { this.blip(200, 0.18, 'square', 0.05); },
};

/* ------------------------------- world --------------------------------- */

const World = {
  buildings: [],
  props: [],       // trees / stalls / potholes, purely decorative
  lanes: 0,

  build() {
    this.buildings = [];
    this.props = [];
    const g = CFG.roadGap, half = CFG.roadW / 2, pad = 16;
    this.lanes = Math.floor(CFG.world / g);

    const palette = ['#c9743f', '#b7523f', '#5d8a86', '#c2953c', '#9c5a72', '#7a6a52', '#a8623c'];

    for (let bx = 0; bx < this.lanes; bx++) {
      for (let by = 0; by < this.lanes; by++) {
        // interior of this city block, inset off the roads
        const x0 = bx * g + half + pad, x1 = (bx + 1) * g - half - pad;
        const y0 = by * g + half + pad, y1 = (by + 1) * g - half - pad;
        const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;

        // leave the temple precinct clear
        if (dist(cx, cy, TEMPLE.x, TEMPLE.y) < TEMPLE.calm) {
          continue;
        }

        const cols = rndInt(1, 2), rows = rndInt(1, 2);
        const cw = (x1 - x0) / cols, ch = (y1 - y0) / rows;

        for (let i = 0; i < cols; i++) {
          for (let j = 0; j < rows; j++) {
            if (Math.random() < 0.16) continue;         // vacant plot
            const m = rnd(6, 14);
            const b = {
              x: x0 + i * cw + m,
              y: y0 + j * ch + m,
              w: cw - m * 2,
              h: ch - m * 2,
              color: pick(palette),
              floors: rndInt(1, 3),
              seed: Math.random(),
            };
            if (b.w > 26 && b.h > 26) this.buildings.push(b);
          }
        }
      }
    }

    // roadside decoration
    for (let i = 0; i < 160; i++) {
      const along = rnd(0, CFG.world);
      const line = snapRoad(rnd(0, CFG.world));
      const side = (Math.random() < 0.5 ? -1 : 1) * rnd(half + 6, half + 20);
      const horiz = Math.random() < 0.5;
      this.props.push({
        x: horiz ? along : line + side,
        y: horiz ? line + side : along,
        kind: Math.random() < 0.55 ? 'tree' : 'stall',
        r: rnd(8, 14),
        seed: Math.random(),
      });
    }
  },

  /* Push a circle out of any building it overlaps. Returns true on contact. */
  resolve(p, r) {
    let hit = false;
    for (const b of this.buildings) {
      const nx = clamp(p.x, b.x, b.x + b.w);
      const ny = clamp(p.y, b.y, b.y + b.h);
      const dx = p.x - nx, dy = p.y - ny;
      const d2 = dx * dx + dy * dy;
      if (d2 < r * r) {
        hit = true;
        const d = Math.sqrt(d2) || 0.001;
        // if the centre is inside the box, shove out along the shallowest axis
        if (d2 < 0.0001) {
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
    // the sarovar (water tank) around the temple is solid too
    const dT = dist(p.x, p.y, TEMPLE.x, TEMPLE.y);
    if (dT < TEMPLE.water + r) {
      hit = true;
      const a = Math.atan2(p.y - TEMPLE.y, p.x - TEMPLE.x);
      p.x = TEMPLE.x + Math.cos(a) * (TEMPLE.water + r);
      p.y = TEMPLE.y + Math.sin(a) * (TEMPLE.water + r);
    }
    return hit;
  },

  /* A random point on tarmac — used to spawn things that belong on roads. */
  roadPoint() {
    const line = clamp(snapRoad(rnd(0, CFG.world)), CFG.roadGap, CFG.world - CFG.roadGap);
    const along = rnd(CFG.roadGap * 0.5, CFG.world - CFG.roadGap * 0.5);
    return Math.random() < 0.5 ? { x: along, y: line } : { x: line, y: along };
  },

  /* A delivery point: just outside a building, so the marker is reachable. */
  doorPoint() {
    for (let tries = 0; tries < 40; tries++) {
      const b = pick(this.buildings);
      if (!b) break;
      const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
      if (dist(cx, cy, TEMPLE.x, TEMPLE.y) < TEMPLE.calm + 60) continue;
      // step from the building centre toward the nearest road line
      const tx = snapRoad(cx), ty = snapRoad(cy);
      const useX = Math.abs(cx - tx) < Math.abs(cy - ty);
      const p = useX
        ? { x: tx, y: cy }
        : { x: cx, y: ty };
      if (!World.resolve(p, 18)) return p;
      return p;
    }
    return { x: CFG.roadGap, y: CFG.roadGap };
  },
};

/* ------------------------------ entities ------------------------------- */

function makeCow() {
  const p = World.roadPoint();
  return {
    x: p.x, y: p.y,
    a: rnd(0, Math.PI * 2),
    speed: rnd(6, 20),
    r: 17,
    turn: rnd(-0.4, 0.4),
    chew: Math.random() * 6,
    startled: 0,
  };
}

function makeAuto() {
  const horiz = Math.random() < 0.5;
  const line = clamp(snapRoad(rnd(0, CFG.world)), CFG.roadGap, CFG.world - CFG.roadGap);
  const dir = Math.random() < 0.5 ? 1 : -1;
  const lane = dir * 22;                               // keep left, more or less
  return {
    x: horiz ? rnd(0, CFG.world) : line + lane,
    y: horiz ? line + lane : rnd(0, CFG.world),
    horiz, dir,
    speed: rnd(70, 150),
    r: 16,
    color: pick(['#f4d03f', '#4aa3a3', '#e07a5f', '#dfe0d8']),
  };
}

function makeAunty() {
  const p = World.doorPoint();
  return {
    x: p.x, y: p.y,
    homeX: p.x, homeY: p.y,
    a: rnd(0, Math.PI * 2),
    r: 14,
    speed: 0,
    anger: 0,
    bob: Math.random() * 6,
    saree: pick(['#e3557f', '#7a5fb0', '#2f9e6e', '#d1622f', '#3b7bbf']),
  };
}

/* ------------------------------- state --------------------------------- */

const G = {
  mode: 'title',        // title | playing | paused | over
  t: 0,                 // wall clock for animation
  clock: CFG.runTime,   // seconds remaining in the run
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
};

function resetRun() {
  World.build();

  const start = World.roadPoint();
  G.player = {
    x: start.x, y: start.y,
    a: 0, speed: 0,
    r: CFG.playerR,
    carrying: false,
    wobble: 0,
    revHold: 0,
  };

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
  newJob();
}

function newJob() {
  const from = World.doorPoint();
  let to = World.doorPoint();
  let guard = 0;
  while (dist(from.x, from.y, to.x, to.y) < 500 && guard++ < 20) to = World.doorPoint();

  G.job = {
    from, to,
    shop: pick(SHOPS),
    home: pick(HOMES),
    cargo: pick(CARGO),
    stage: 'pickup',
  };
  G.jobClock = CFG.jobTime;
  G.player.carrying = false;
  paintMission();
}

/* ------------------------------- input --------------------------------- */

const keys = Object.create(null);
const held = { up: 0, down: 0, left: 0, right: 0, horn: 0 };

const KEYMAP = {
  ArrowUp: 'up', KeyW: 'up',
  ArrowDown: 'down', KeyS: 'down',
  ArrowLeft: 'left', KeyA: 'left',
  ArrowRight: 'right', KeyD: 'right',
  Space: 'horn',
};

addEventListener('keydown', e => {
  const k = KEYMAP[e.code];
  if (k) { keys[k] = 1; e.preventDefault(); }
  if (e.code === 'Space' && G.mode === 'playing') honk();
  if (e.code === 'KeyP') togglePause();
  if (e.code === 'KeyM') SFX.on = !SFX.on;
});
addEventListener('keyup', e => {
  const k = KEYMAP[e.code];
  if (k) { keys[k] = 0; e.preventDefault(); }
});
addEventListener('blur', () => { for (const k in keys) keys[k] = 0; });

/* touch buttons */
document.querySelectorAll('.tbtn').forEach(btn => {
  const k = btn.dataset.key;
  const set = v => e => {
    e.preventDefault();
    held[k] = v;
    if (k === 'horn' && v && G.mode === 'playing') honk();
  };
  btn.addEventListener('touchstart', set(1), { passive: false });
  btn.addEventListener('touchend', set(0), { passive: false });
  btn.addEventListener('touchcancel', set(0), { passive: false });
  btn.addEventListener('mousedown', set(1));
  btn.addEventListener('mouseup', set(0));
  btn.addEventListener('mouseleave', set(0));
});

const input = k => keys[k] || held[k];

function honk() {
  SFX.horn();
  const p = G.player;
  // cows scatter, aunties take it personally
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

/* ------------------------------ mechanics ------------------------------ */

function bumpAunty(amount, msg) {
  const before = Math.floor(G.auntyLevel);
  G.auntyLevel = clamp(G.auntyLevel + amount, 0, 5);
  if (msg && Math.floor(G.auntyLevel) > before) toast(msg, true);
  paintStars();
}

function crash(msg, penalty) {
  G.combo = 1;
  G.shake = Math.min(18, G.shake + 12);
  G.clock = Math.max(0, G.clock - penalty);
  toast(msg, true);
  SFX.crash();
}

function updatePlayer(dt) {
  const p = G.player;

  // ---- throttle / brake ----
  const road = onRoad(p.x, p.y);
  const cap = CFG.maxSpeed * (road ? 1 : CFG.offRoadMul);

  if (input('up')) {
    p.speed += CFG.accel * dt;
    p.revHold = 0;
  } else if (input('down')) {
    if (p.speed > 5) {
      // still rolling forward, so this is the brake — and it stops AT zero
      // instead of sailing through into reverse
      p.speed = Math.max(0, p.speed - CFG.brake * dt);
      p.revHold = 0;
    } else {
      // stopped: hold the key a beat before reverse engages, so a quick
      // brake tap mid-corner never flips you backwards
      p.revHold += dt;
      if (p.revHold > 0.25) p.speed -= CFG.accel * 0.6 * dt;
    }
  } else {
    p.speed *= Math.pow(CFG.friction, dt * 6);
    p.revHold = 0;
  }

  p.speed = clamp(p.speed, -CFG.reverse, cap);
  if (Math.abs(p.speed) < 3 && !input('down')) p.speed = 0;

  // ---- steering ----
  // Scales with speed so you cannot pirouette on the spot. Left is ALWAYS
  // screen-left, including in reverse: true reverse steering is realistic
  // but just reads as "the controls are inverted".
  const grip = clamp(Math.abs(p.speed) / (CFG.maxSpeed * 0.55), 0, 1);
  if (input('left'))  p.a -= CFG.steer * grip * dt;
  if (input('right')) p.a += CFG.steer * grip * dt;

  // ---- move ----
  p.x += Math.cos(p.a) * p.speed * dt;
  p.y += Math.sin(p.a) * p.speed * dt;
  p.x = clamp(p.x, 20, CFG.world - 20);
  p.y = clamp(p.y, 20, CFG.world - 20);

  p.wobble += Math.abs(p.speed) * dt * 0.05;

  // ---- buildings ----
  if (World.resolve(p, p.r)) {
    if (Math.abs(p.speed) > 140) {
      crash(pick(OOPS) + ' Deewar!', 1.5);
      p.speed *= -0.22;
    } else {
      p.speed *= 0.4;
    }
  }

  // ---- dust when off-road or braking hard ----
  if (Math.abs(p.speed) > 60 && (!road || input('down'))) {
    G.dust.push({
      x: p.x - Math.cos(p.a) * 14, y: p.y - Math.sin(p.a) * 14,
      vx: rnd(-14, 14), vy: rnd(-14, 14),
      life: 0.5, max: 0.5, r: rnd(3, 7),
      road,
    });
  }

  // ---- the calm zone around Harmandir Sahib ----
  const dT = dist(p.x, p.y, TEMPLE.x, TEMPLE.y);
  if (dT < TEMPLE.calm && G.auntyLevel > 0) {
    const was = G.auntyLevel;
    G.auntyLevel = Math.max(0, G.auntyLevel - dt * 1.4);
    paintStars();
    if (was > 0 && G.auntyLevel === 0) toast('Sat Sri Akal 🙏  All forgiven', false);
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
      // an unhurried random walk, because she has nowhere to be
      c.turn += rnd(-1, 1) * dt;
      c.turn = clamp(c.turn, -0.6, 0.6);
      c.a += c.turn * dt;
      c.x += Math.cos(c.a) * c.speed * dt;
      c.y += Math.sin(c.a) * c.speed * dt;
    }
    c.x = clamp(c.x, 30, CFG.world - 30);
    c.y = clamp(c.y, 30, CFG.world - 30);
    World.resolve(c, c.r);

    // contact with the player
    const rr = (c.r + p.r);
    if (dist2(c.x, c.y, p.x, p.y) < rr * rr) {
      const a = Math.atan2(p.y - c.y, p.x - c.x);
      p.x = c.x + Math.cos(a) * rr;
      p.y = c.y + Math.sin(a) * rr;
      if (Math.abs(p.speed) > 110) {
        crash('Gau mata!! 🐄 Watch it!', 2);
        bumpAunty(0.5);
        SFX.moo();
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
      // broom mode
      a.speed = 96 + G.auntyLevel * 12;
      a.a = Math.atan2(p.y - a.y, p.x - a.x);
      a.anger = 1;
    } else if (d > 40 && dist(a.x, a.y, a.homeX, a.homeY) > 8) {
      // wander home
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
        SFX.bad();
      }
    }
  }
}

function updateJob(dt) {
  const p = G.player, j = G.job;
  if (!j) return;

  G.jobClock -= dt;
  if (G.jobClock <= 0) {
    toast('Order cancelled! 😤 Too slow', true);
    G.combo = 1;
    bumpAunty(0.6);
    SFX.bad();
    newJob();
    return;
  }

  const target = j.stage === 'pickup' ? j.from : j.to;
  if (dist2(p.x, p.y, target.x, target.y) < 42 * 42 && Math.abs(p.speed) < 150) {
    if (j.stage === 'pickup') {
      j.stage = 'drop';
      p.carrying = true;
      SFX.pickup();
      toast('Picked up ' + j.cargo, false);
      paintMission();
    } else {
      // delivered!
      const timeBonus = Math.round(G.jobClock * 4);
      const gained = Math.round((120 + timeBonus) * G.combo);
      G.score += gained;
      G.delivered++;
      G.combo = Math.min(5, G.combo + 1);
      G.clock += CFG.jobBonus;
      SFX.deliver();
      toast(pick(CHEERS) + '  +' + gained, false);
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

function update(dt) {
  G.t += dt;
  if (G.mode !== 'playing') return;

  updatePlayer(dt);
  updateCows(dt);
  updateAutos(dt);
  updateAunties(dt);
  updateJob(dt);
  updateDust(dt);

  G.shake = Math.max(0, G.shake - dt * 40);

  G.clock -= dt;
  if (G.clock <= 0) { G.clock = 0; gameOver(); }

  paintStats();
}

/* ------------------------------ rendering ------------------------------ */

const cv = document.getElementById('game');
const ctx = cv.getContext('2d');
const mm = document.getElementById('minimap');
const mmx = mm.getContext('2d');

let VW = 0, VH = 0, DPR = 1;

function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  VW = window.innerWidth;
  VH = window.innerHeight;
  cv.width = Math.floor(VW * DPR);
  cv.height = Math.floor(VH * DPR);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);

  const ms = mm.clientWidth || 132;
  mm.width = Math.floor(ms * DPR);
  mm.height = Math.floor(ms * DPR);
  mmx.setTransform(DPR, 0, 0, DPR, 0, 0);
}
addEventListener('resize', resize);

/* camera, clamped so you never see past the edge of the world */
function camera() {
  const p = G.player;
  let cx = p.x - VW / 2, cy = p.y - VH / 2;
  cx = clamp(cx, 0, Math.max(0, CFG.world - VW));
  cy = clamp(cy, 0, Math.max(0, CFG.world - VH));
  if (G.shake > 0) {
    cx += rnd(-G.shake, G.shake);
    cy += rnd(-G.shake, G.shake);
  }
  return { cx, cy };
}

function drawGround(cx, cy) {
  ctx.fillStyle = '#8d9a6b';
  ctx.fillRect(0, 0, VW, VH);

  // faint dirt texture, stable across frames (hash off the tile position)
  ctx.fillStyle = 'rgba(0,0,0,0.035)';
  const tile = 64;
  const sx = Math.floor(cx / tile) * tile, sy = Math.floor(cy / tile) * tile;
  for (let x = sx; x < cx + VW + tile; x += tile) {
    for (let y = sy; y < cy + VH + tile; y += tile) {
      if (((x * 73856093) ^ (y * 19349663)) % 3 === 0) {
        ctx.fillRect(x - cx, y - cy, tile, tile);
      }
    }
  }
}

function drawRoads(cx, cy) {
  const g = CFG.roadGap, w = CFG.roadW, half = w / 2;

  ctx.fillStyle = '#4a4a48';
  const first = Math.max(0, Math.floor(cx / g)), lastX = Math.ceil((cx + VW) / g);
  const firstY = Math.max(0, Math.floor(cy / g)), lastY = Math.ceil((cy + VH) / g);

  for (let i = first; i <= lastX; i++) ctx.fillRect(i * g - half - cx, -cy, w, CFG.world);
  for (let j = firstY; j <= lastY; j++) ctx.fillRect(-cx, j * g - half - cy, CFG.world, w);

  // dashed centre lines
  ctx.strokeStyle = 'rgba(244,209,96,.55)';
  ctx.lineWidth = 3;
  ctx.setLineDash([22, 26]);
  ctx.beginPath();
  for (let i = first; i <= lastX; i++) {
    const x = i * g - cx;
    ctx.moveTo(x, -cy); ctx.lineTo(x, CFG.world - cy);
  }
  for (let j = firstY; j <= lastY; j++) {
    const y = j * g - cy;
    ctx.moveTo(-cx, y); ctx.lineTo(CFG.world - cx, y);
  }
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawTemple(cx, cy) {
  const x = TEMPLE.x - cx, y = TEMPLE.y - cy;
  if (x < -400 || y < -400 || x > VW + 400 || y > VH + 400) return;

  // sarovar
  const grad = ctx.createRadialGradient(x, y, 20, x, y, TEMPLE.water);
  grad.addColorStop(0, '#2f7f96');
  grad.addColorStop(1, '#1c5a6e');
  ctx.fillStyle = grad;
  ctx.beginPath(); ctx.arc(x, y, TEMPLE.water, 0, Math.PI * 2); ctx.fill();

  // marble rim
  ctx.strokeStyle = '#efe6d0';
  ctx.lineWidth = 10;
  ctx.beginPath(); ctx.arc(x, y, TEMPLE.water + 5, 0, Math.PI * 2); ctx.stroke();

  // gentle ripples
  ctx.strokeStyle = 'rgba(255,255,255,.13)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 3; i++) {
    const r = 34 + i * 30 + Math.sin(G.t * 1.2 + i) * 5;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
  }

  // the golden sanctum, with a warm glow off the water
  const s = 62;
  const halo = ctx.createRadialGradient(x, y, s * 0.4, x, y, s * 1.9);
  halo.addColorStop(0, 'rgba(255,207,92,.42)');
  halo.addColorStop(1, 'rgba(255,207,92,0)');
  ctx.fillStyle = halo;
  ctx.beginPath(); ctx.arc(x, y, s * 1.9, 0, Math.PI * 2); ctx.fill();

  ctx.fillStyle = 'rgba(0,0,0,.3)';
  ctx.fillRect(x - s / 2 + 4, y - s / 2 + 5, s, s);

  const gg = ctx.createLinearGradient(x - s, y - s, x + s, y + s);
  gg.addColorStop(0, '#ffd964');
  gg.addColorStop(0.5, '#e8a92c');
  gg.addColorStop(1, '#c98a1c');
  ctx.fillStyle = gg;
  ctx.fillRect(x - s / 2, y - s / 2, s, s);

  // central dome seen from above, plus four corner cupolas
  ctx.fillStyle = '#ffe08a';
  ctx.beginPath(); ctx.arc(x, y, 15, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#fff3c4';
  ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#e8a92c';
  for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    ctx.beginPath();
    ctx.arc(x + dx * s * 0.33, y + dy * s * 0.33, 5.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // causeway to the north edge
  ctx.fillStyle = '#efe6d0';
  ctx.fillRect(x - 13, y - TEMPLE.water - 6, 26, TEMPLE.water - s / 2 + 6);

  ctx.fillStyle = 'rgba(253,243,221,.85)';
  ctx.font = 'bold 13px "Trebuchet MS", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Harmandir Sahib', x, y + TEMPLE.water + 30);
  ctx.font = '11px "Trebuchet MS", sans-serif';
  ctx.fillStyle = 'rgba(253,243,221,.5)';
  ctx.fillText('park here to calm the aunties', x, y + TEMPLE.water + 46);
  ctx.textAlign = 'left';
}

function drawBuildings(cx, cy) {
  for (const b of World.buildings) {
    const x = b.x - cx, y = b.y - cy;
    if (x + b.w < -20 || y + b.h < -20 || x > VW + 20 || y > VH + 20) continue;

    // shadow, offset away from the screen centre for a cheap 3D feel
    const px = (b.x + b.w / 2 - cx - VW / 2) * 0.045;
    const py = (b.y + b.h / 2 - cy - VH / 2) * 0.045;
    ctx.fillStyle = 'rgba(0,0,0,.34)';
    ctx.fillRect(x + px, y + py, b.w, b.h);

    ctx.fillStyle = b.color;
    ctx.fillRect(x, y, b.w, b.h);

    // rooftop trim
    ctx.strokeStyle = 'rgba(0,0,0,.22)';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, b.w - 2, b.h - 2);

    // water tanks + windows — hashed off WORLD offsets, not screen position,
    // otherwise the pattern crawls across the wall as the camera moves
    ctx.fillStyle = 'rgba(255,255,255,.14)';
    const step = 18;
    const salt = (b.seed * 977) | 0;
    for (let ox = 7; ox < b.w - 9; ox += step) {
      for (let oy = 7; oy < b.h - 9; oy += step) {
        if ((((ox / step) | 0) * 31 + (((oy / step) | 0) * 17) + salt) % 3 === 0) {
          ctx.fillRect(x + ox, y + oy, 7, 7);
        }
      }
    }
    if (b.seed > 0.6 && b.w > 40 && b.h > 40) {
      ctx.fillStyle = '#2b6b7a';
      ctx.fillRect(x + b.w - 18, y + 8, 11, 11);
    }
  }
}

function drawProps(cx, cy) {
  for (const p of World.props) {
    const x = p.x - cx, y = p.y - cy;
    if (x < -30 || y < -30 || x > VW + 30 || y > VH + 30) continue;
    if (p.kind === 'tree') {
      ctx.fillStyle = 'rgba(0,0,0,.25)';
      ctx.beginPath(); ctx.arc(x + 2, y + 3, p.r, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = p.seed > 0.5 ? '#3f6b3a' : '#4b7d40';
      ctx.beginPath(); ctx.arc(x, y, p.r, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.09)';
      ctx.beginPath(); ctx.arc(x - p.r * .3, y - p.r * .3, p.r * .45, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.fillStyle = 'rgba(0,0,0,.25)';
      ctx.fillRect(x - p.r + 2, y - p.r * .7 + 3, p.r * 2, p.r * 1.4);
      ctx.fillStyle = p.seed > 0.5 ? '#d95f43' : '#f4b93c';
      ctx.fillRect(x - p.r, y - p.r * .7, p.r * 2, p.r * 1.4);
      ctx.fillStyle = 'rgba(255,255,255,.2)';
      ctx.fillRect(x - p.r, y - p.r * .7, p.r * 2, 3);
    }
  }
}

function drawMarker(cx, cy, pt, color, label) {
  const x = pt.x - cx, y = pt.y - cy;
  const pulse = 1 + Math.sin(G.t * 4) * 0.12;

  // if the target is off screen, pin an arrow to the edge instead
  if (x < 30 || y < 30 || x > VW - 30 || y > VH - 30) {
    const px = clamp(x, 34, VW - 34), py = clamp(y, 34, VH - 34);
    const ang = Math.atan2(y - VH / 2, x - VW / 2);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(ang);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(14, 0); ctx.lineTo(-9, -9); ctx.lineTo(-9, 9);
    ctx.closePath(); ctx.fill();
    ctx.restore();

    ctx.fillStyle = 'rgba(0,0,0,.6)';
    ctx.beginPath(); ctx.arc(px, py, 20, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = color;
    ctx.font = 'bold 10px "Trebuchet MS", sans-serif';
    ctx.textAlign = 'center';
    const d = Math.round(dist(G.player.x, G.player.y, pt.x, pt.y) / 10);
    ctx.fillText(d + 'm', px, py + 3);
    ctx.textAlign = 'left';
    return;
  }

  ctx.save();
  ctx.globalAlpha = 0.28;
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.arc(x, y, 40 * pulse, 0, Math.PI * 2); ctx.fill();
  ctx.restore();

  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(x, y, 40, 0, Math.PI * 2); ctx.stroke();

  // pin
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y - 34, 11, 0, Math.PI * 2);
  ctx.moveTo(x - 7, y - 28); ctx.lineTo(x, y - 14); ctx.lineTo(x + 7, y - 28);
  ctx.fill();

  ctx.fillStyle = '#1a1410';
  ctx.font = 'bold 12px "Trebuchet MS", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(label, x, y - 30);
  ctx.textAlign = 'left';
}

function drawCows(cx, cy) {
  for (const c of G.cows) {
    const x = c.x - cx, y = c.y - cy;
    if (x < -40 || y < -40 || x > VW + 40 || y > VH + 40) continue;

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(c.a);

    ctx.fillStyle = 'rgba(0,0,0,.28)';
    ctx.beginPath(); ctx.ellipse(2, 3, 20, 12, 0, 0, Math.PI * 2); ctx.fill();

    ctx.fillStyle = '#f2ece0';
    ctx.beginPath(); ctx.ellipse(0, 0, 19, 11, 0, 0, Math.PI * 2); ctx.fill();

    // patches
    ctx.fillStyle = '#5b4a3a';
    ctx.beginPath(); ctx.ellipse(-5, -3, 6, 4, 0.4, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(6, 4, 4, 3, -0.3, 0, Math.PI * 2); ctx.fill();

    // head + horns
    ctx.fillStyle = '#e8dfcd';
    ctx.beginPath(); ctx.ellipse(18, 0, 8, 7, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#c9b48b';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(20, -6); ctx.lineTo(26, -10);
    ctx.moveTo(20, 6);  ctx.lineTo(26, 10);
    ctx.stroke();

    // tail, swishing
    ctx.strokeStyle = '#d8cdb8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-18, 0);
    ctx.lineTo(-26, Math.sin(c.chew * 3) * 6);
    ctx.stroke();

    ctx.restore();
  }
}

function drawAutos(cx, cy) {
  for (const v of G.autos) {
    const x = v.x - cx, y = v.y - cy;
    if (x < -50 || y < -50 || x > VW + 50 || y > VH + 50) continue;

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(v.horiz ? (v.dir > 0 ? 0 : Math.PI) : (v.dir > 0 ? Math.PI / 2 : -Math.PI / 2));

    ctx.fillStyle = 'rgba(0,0,0,.3)';
    ctx.fillRect(-15, -10, 32, 21);

    ctx.fillStyle = v.color;
    ctx.fillRect(-17, -11, 32, 22);
    ctx.fillStyle = '#23201c';
    ctx.fillRect(-17, -11, 32, 5);
    ctx.fillRect(-17, 6, 32, 5);
    // windscreen
    ctx.fillStyle = 'rgba(200,235,255,.55)';
    ctx.fillRect(6, -7, 7, 14);

    ctx.restore();
  }
}

function drawAunties(cx, cy) {
  for (const a of G.aunties) {
    const x = a.x - cx, y = a.y - cy;
    if (x < -40 || y < -40 || x > VW + 40 || y > VH + 40) continue;

    const bob = Math.sin(a.bob) * (a.speed > 0 ? 2 : 0.6);

    ctx.fillStyle = 'rgba(0,0,0,.28)';
    ctx.beginPath(); ctx.ellipse(x + 2, y + 4, 12, 7, 0, 0, Math.PI * 2); ctx.fill();

    // saree
    ctx.fillStyle = a.saree;
    ctx.beginPath(); ctx.arc(x, y + bob, 11, 0, Math.PI * 2); ctx.fill();
    // head
    ctx.fillStyle = '#c98a5e';
    ctx.beginPath(); ctx.arc(x, y + bob, 6, 0, Math.PI * 2); ctx.fill();
    // bun
    ctx.fillStyle = '#241a14';
    ctx.beginPath(); ctx.arc(x - 4, y - 4 + bob, 3.4, 0, Math.PI * 2); ctx.fill();

    // the jhaadu, brandished
    if (a.anger > 0.15) {
      ctx.save();
      ctx.translate(x, y + bob);
      ctx.rotate(a.a + Math.sin(G.t * 18) * 0.5);
      ctx.strokeStyle = '#8a6b3f';
      ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.moveTo(6, 0); ctx.lineTo(20, 0); ctx.stroke();
      ctx.strokeStyle = '#d8b25c';
      ctx.lineWidth = 1.4;
      for (let i = -3; i <= 3; i++) {
        ctx.beginPath(); ctx.moveTo(20, 0); ctx.lineTo(27, i * 1.9); ctx.stroke();
      }
      ctx.restore();

      // anger puff
      ctx.fillStyle = 'rgba(227,85,127,' + (0.35 * a.anger) + ')';
      ctx.beginPath(); ctx.arc(x + 9, y - 13 + bob, 5, 0, Math.PI * 2); ctx.fill();
    }
  }
}

function drawDust(cx, cy) {
  for (const d of G.dust) {
    const t = d.life / d.max;
    ctx.fillStyle = d.road
      ? 'rgba(40,40,40,' + (0.28 * t) + ')'
      : 'rgba(178,158,112,' + (0.5 * t) + ')';
    ctx.beginPath(); ctx.arc(d.x - cx, d.y - cy, d.r, 0, Math.PI * 2); ctx.fill();
  }
}

function drawPlayer(cx, cy) {
  const p = G.player;
  const x = p.x - cx, y = p.y - cy;
  const lean = Math.sin(p.wobble) * 0.04;

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(p.a + lean);

  // shadow
  ctx.fillStyle = 'rgba(0,0,0,.35)';
  ctx.beginPath(); ctx.ellipse(2, 4, 17, 10, 0, 0, Math.PI * 2); ctx.fill();

  // wheels
  ctx.fillStyle = '#1c1a17';
  ctx.fillRect(-14, -6, 7, 12);
  ctx.fillRect(9, -5, 6, 10);

  // scooter body
  const bg = ctx.createLinearGradient(-16, 0, 16, 0);
  bg.addColorStop(0, '#c0392b');
  bg.addColorStop(1, '#e74c3c');
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.ellipse(0, 0, 16, 8, 0, 0, Math.PI * 2);
  ctx.fill();

  // handlebar
  ctx.strokeStyle = '#d8d4cc';
  ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.moveTo(11, -7); ctx.lineTo(11, 7); ctx.stroke();

  // the tiffin box on the back, if carrying
  if (p.carrying) {
    ctx.fillStyle = '#f4b93c';
    ctx.fillRect(-16, -7, 9, 14);
    ctx.strokeStyle = '#8a5f14';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(-16, -7, 9, 14);
  }

  // Bunty himself
  ctx.fillStyle = '#c98a5e';
  ctx.beginPath(); ctx.arc(0, 0, 6, 0, Math.PI * 2); ctx.fill();
  // pagg (turban)
  ctx.fillStyle = '#e6702f';
  ctx.beginPath(); ctx.arc(0, 0, 7.5, Math.PI * 0.15, Math.PI * 1.85); ctx.fill();
  ctx.fillStyle = '#ff9350';
  ctx.beginPath(); ctx.arc(-1, -1, 4.5, Math.PI * 0.15, Math.PI * 1.85); ctx.fill();

  ctx.restore();

  // speed streaks
  if (Math.abs(p.speed) > CFG.maxSpeed * 0.72) {
    ctx.strokeStyle = 'rgba(255,255,255,.16)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 5; i++) {
      const off = (i - 2) * 9;
      const bx = x - Math.cos(p.a) * (26 + i * 5) - Math.sin(p.a) * off;
      const by = y - Math.sin(p.a) * (26 + i * 5) + Math.cos(p.a) * off;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(bx - Math.cos(p.a) * 16, by - Math.sin(p.a) * 16);
      ctx.stroke();
    }
  }
}

function drawMinimap() {
  const S = mm.clientWidth || 132;
  const k = S / CFG.world;
  mmx.clearRect(0, 0, S, S);

  mmx.fillStyle = 'rgba(90,100,70,.55)';
  mmx.fillRect(0, 0, S, S);

  // roads
  mmx.strokeStyle = 'rgba(240,235,220,.28)';
  mmx.lineWidth = 1;
  mmx.beginPath();
  for (let i = 0; i <= World.lanes; i++) {
    const v = i * CFG.roadGap * k;
    mmx.moveTo(v, 0); mmx.lineTo(v, S);
    mmx.moveTo(0, v); mmx.lineTo(S, v);
  }
  mmx.stroke();

  // temple
  mmx.fillStyle = '#f4b93c';
  mmx.beginPath(); mmx.arc(TEMPLE.x * k, TEMPLE.y * k, 4, 0, Math.PI * 2); mmx.fill();

  // objective
  if (G.job) {
    const t = G.job.stage === 'pickup' ? G.job.from : G.job.to;
    mmx.fillStyle = G.job.stage === 'pickup' ? '#4ad4a0' : '#e3557f';
    mmx.beginPath(); mmx.arc(t.x * k, t.y * k, 4, 0, Math.PI * 2); mmx.fill();
  }

  // player
  const p = G.player;
  mmx.save();
  mmx.translate(p.x * k, p.y * k);
  mmx.rotate(p.a);
  mmx.fillStyle = '#fdf3dd';
  mmx.beginPath();
  mmx.moveTo(5, 0); mmx.lineTo(-3.5, -3.5); mmx.lineTo(-3.5, 3.5);
  mmx.closePath(); mmx.fill();
  mmx.restore();
}

function render() {
  if (!G.player) { ctx.clearRect(0, 0, VW, VH); return; }
  const { cx, cy } = camera();

  drawGround(cx, cy);
  drawRoads(cx, cy);
  drawTemple(cx, cy);
  drawProps(cx, cy);
  drawBuildings(cx, cy);

  if (G.job) {
    const t = G.job.stage === 'pickup' ? G.job.from : G.job.to;
    drawMarker(cx, cy, t, G.job.stage === 'pickup' ? '#4ad4a0' : '#e3557f',
               G.job.stage === 'pickup' ? '🍬' : '🏠');
  }

  drawDust(cx, cy);
  drawCows(cx, cy);
  drawAutos(cx, cy);
  drawAunties(cx, cy);
  drawPlayer(cx, cy);

  // red vignette when the aunties are on the warpath
  if (G.auntyLevel >= 3) {
    const v = ctx.createRadialGradient(VW / 2, VH / 2, Math.min(VW, VH) * 0.3,
                                       VW / 2, VH / 2, Math.max(VW, VH) * 0.75);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(1, 'rgba(180,30,60,' + (0.1 + (G.auntyLevel - 3) * 0.08) + ')');
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, VW, VH);
  }

  drawMinimap();
}

/* --------------------------------- HUD --------------------------------- */

const el = {
  hud: document.getElementById('hud'),
  touch: document.getElementById('touch'),
  score: document.getElementById('score'),
  delivered: document.getElementById('delivered'),
  clock: document.getElementById('clock'),
  stars: document.getElementById('auntyStars'),
  mission: document.getElementById('mission'),
  toast: document.getElementById('toast'),
  kmph: document.getElementById('kmph'),
  title: document.getElementById('title'),
  over: document.getElementById('over'),
  paused: document.getElementById('paused'),
};

function paintStats() {
  el.score.textContent = G.score;
  el.delivered.textContent = G.delivered;
  const s = Math.ceil(G.clock);
  el.clock.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  el.clock.classList.toggle('low', s <= 20);
  el.kmph.textContent = Math.round(Math.abs(G.player.speed) * 0.42);
}

function paintStars() {
  const lvl = Math.floor(G.auntyLevel);
  let html = '';
  for (let i = 0; i < 5; i++) html += '<span class="' + (i < lvl ? 'on' : 'off') + '">🧹</span>';
  el.stars.innerHTML = html;
}

function paintMission() {
  const j = G.job;
  if (!j) return;
  const txt = j.stage === 'pickup'
    ? 'Collect <b>' + j.cargo + '</b> from <b>' + j.shop + '</b>'
    : 'Deliver <b>' + j.cargo + '</b> to <b>' + j.home + '</b>';
  el.mission.innerHTML = '<span class="m-label">' +
    (j.stage === 'pickup' ? 'Pickup' : 'Dropoff') +
    (G.combo > 1 ? ' · combo x' + G.combo : '') + '</span>' + txt;
}

let toastTimer = null;
function toast(msg, bad) {
  el.toast.textContent = msg;
  el.toast.classList.toggle('bad', !!bad);
  el.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('show'), 1500);
}

/* ------------------------------ game flow ------------------------------ */

function startGame() {
  SFX.init();
  if (SFX.ctx && SFX.ctx.state === 'suspended') SFX.ctx.resume();
  resetRun();
  G.mode = 'playing';
  el.title.classList.add('hidden');
  el.over.classList.add('hidden');
  el.paused.classList.add('hidden');
  el.hud.classList.remove('hidden');
  if (isTouch()) el.touch.classList.remove('hidden');
  paintStats();
  paintStars();
  paintMission();
  toast('Chak de phatte!', false);
}

function gameOver() {
  G.mode = 'over';
  if (G.score > G.best) {
    G.best = G.score;
    localStorage.setItem('gta-amritsar-best', String(G.best));
  }
  document.getElementById('finalScore').textContent = G.score;
  document.getElementById('finalDeliv').textContent = G.delivered;
  document.getElementById('finalBest').textContent = G.best;

  const line = G.delivered === 0
    ? 'Zero deliveries. Even the cows are disappointed.'
    : G.delivered < 4
      ? 'Not bad. Your mother will still ask why you are not an engineer.'
      : G.delivered < 8
        ? 'Solid run! Bittu says you can borrow the good scooter.'
        : 'LEGEND. The aunties have named a street after you.';
  document.getElementById('overLine').textContent = line;
  document.getElementById('overTitle').textContent = G.delivered >= 8 ? 'WAH JI WAH!' : 'TIME UP, PUTTAR';

  el.hud.classList.add('hidden');
  el.touch.classList.add('hidden');
  el.over.classList.remove('hidden');
}

function togglePause() {
  if (G.mode === 'playing') {
    G.mode = 'paused';
    el.paused.classList.remove('hidden');
  } else if (G.mode === 'paused') {
    G.mode = 'playing';
    el.paused.classList.add('hidden');
  }
}

const isTouch = () => matchMedia('(hover: none) and (pointer: coarse)').matches;

document.getElementById('startBtn').addEventListener('click', startGame);
document.getElementById('againBtn').addEventListener('click', startGame);
document.getElementById('resumeBtn').addEventListener('click', togglePause);

/* ------------------------------- main loop ----------------------------- */

let last = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000 || 0);
  last = now;
  update(dt);
  render();
  requestAnimationFrame(frame);
}

/* boot */
resize();
World.build();
G.player = { x: CFG.roadGap, y: CFG.roadGap, a: 0.6, speed: 0, r: CFG.playerR, carrying: false, wobble: 0, revHold: 0 };
document.getElementById('titleBest').textContent = G.best;
requestAnimationFrame(frame);
