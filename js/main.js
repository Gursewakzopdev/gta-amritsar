/* ==========================================================================
   GTA: GRAND TRACTOR AMRITSAR — presentation & control
   Owns input, audio, the DOM HUD, the 2D minimap and the game loop. The sim
   (sim.js) stays DOM-free and hands us events; the 3D view lives in scene.js.
   ========================================================================== */
'use strict';

import { CFG, TEMPLE, World, G, resetRun, update, honk, setSeed } from './sim.js';
import { initScene, buildWorld, renderFrame, resizeScene, R } from './scene.js';
import { Net, connect, pushState, shoutDelivery } from './net.js';

/* ------------------------------- audio --------------------------------- */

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

const input = k => keys[k] || held[k];

addEventListener('keydown', e => {
  const k = KEYMAP[e.code];
  if (k) { keys[k] = 1; e.preventDefault(); }
  if (e.repeat) return;                  // these are one-shot, not held
  if (e.code === 'Space' && G.mode === 'playing') honk();
  if (e.code === 'KeyP') togglePause();
  if (e.code === 'KeyM') SFX.on = !SFX.on;
});
addEventListener('keyup', e => {
  const k = KEYMAP[e.code];
  if (k) { keys[k] = 0; e.preventDefault(); }
});
addEventListener('blur', () => {
  for (const k in keys) keys[k] = 0;
  for (const k in held) held[k] = 0;
});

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

/* --------------------------------- DOM --------------------------------- */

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
  board: document.getElementById('board'),
  boardRows: document.getElementById('boardRows'),
  netDot: document.getElementById('netDot'),
  netLabel: document.getElementById('netLabel'),
};

const cv = document.getElementById('game');
const mm = document.getElementById('minimap');
const mmx = mm.getContext('2d');
let DPR = 1;

function resize() {
  DPR = Math.min(devicePixelRatio || 1, 2);
  resizeScene(innerWidth, innerHeight);
  const ms = mm.clientWidth || 132;
  mm.width = Math.floor(ms * DPR);
  mm.height = Math.floor(ms * DPR);
  mmx.setTransform(DPR, 0, 0, DPR, 0, 0);
}
addEventListener('resize', resize);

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

/* top-down minimap stays 2D — it is a map, not a view */
function drawMinimap() {
  const S = mm.clientWidth || 132;
  const k = S / CFG.world;
  mmx.clearRect(0, 0, S, S);
  mmx.fillStyle = 'rgba(90,100,70,.55)';
  mmx.fillRect(0, 0, S, S);

  mmx.strokeStyle = 'rgba(240,235,220,.28)';
  mmx.lineWidth = 1;
  mmx.beginPath();
  for (let i = 0; i <= World.lanes; i++) {
    const v = i * CFG.roadGap * k;
    mmx.moveTo(v, 0); mmx.lineTo(v, S);
    mmx.moveTo(0, v); mmx.lineTo(S, v);
  }
  mmx.stroke();

  mmx.fillStyle = '#f4b93c';
  mmx.beginPath(); mmx.arc(TEMPLE.x * k, TEMPLE.y * k, 4, 0, Math.PI * 2); mmx.fill();

  if (G.job) {
    const t = G.job.stage === 'pickup' ? G.job.from : G.job.to;
    mmx.fillStyle = G.job.stage === 'pickup' ? '#4ad4a0' : '#e3557f';
    mmx.beginPath(); mmx.arc(t.x * k, t.y * k, 4, 0, Math.PI * 2); mmx.fill();
  }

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

function paintBoard() {
  const rows = [
    { name: (G.me.name || 'You') + ' (you)', score: G.score, delivered: G.delivered, me: true },
    ...[...G.peers.values()].map(p => ({ name: p.name, score: p.score, delivered: p.delivered, me: false })),
  ].sort((a, b) => b.score - a.score).slice(0, 8);

  el.boardRows.innerHTML = rows.map((r, i) =>
    '<div class="brow' + (r.me ? ' me' : '') + '">' +
      '<span class="bpos">' + (i + 1) + '</span>' +
      '<span class="bname">' + r.name.replace(/[<>&]/g, '') + '</span>' +
      '<span class="bdel">' + r.delivered + '</span>' +
      '<span class="bscore">' + r.score + '</span>' +
    '</div>').join('');

  const online = Net.status === 'online';
  el.netDot.className = 'dot ' + Net.status;
  el.netLabel.textContent = online
    ? Net.count + (Net.count === 1 ? ' rider' : ' riders')
    : Net.status === 'connecting' ? 'connecting…' : 'solo';
  el.board.classList.toggle('hidden', !online && G.peers.size === 0);
}

/* --------------------------- sim event drain ---------------------------- */

function drainEvents() {
  for (const e of G.events) {
    switch (e.type) {
      case 'toast': toast(e.msg, e.bad); break;
      case 'job':   paintMission(); break;
      case 'stars': paintStars(); break;
      case 'sfx':
        SFX[e.name]?.();
        if (e.name === 'deliver') shoutDelivery(G.job ? G.job.cargo : 'an order');
        break;
      case 'over':  gameOver(); break;
    }
  }
  G.events.length = 0;
}

/* ------------------------------ game flow ------------------------------ */

/* A world seed that landed mid-run, waiting for the next one to start. */
let pendingSeed = null;

function startGame() {
  SFX.init();
  if (SFX.ctx && SFX.ctx.state === 'suspended') SFX.ctx.resume();
  // adopt a seed that arrived while the last run was in progress
  if (pendingSeed !== null) { setSeed(pendingSeed); pendingSeed = null; }
  resetRun();
  buildWorld();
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

  document.getElementById('overLine').textContent =
    G.delivered === 0  ? 'Zero deliveries. Even the cows are disappointed.' :
    G.delivered < 4    ? 'Not bad. Your mother will still ask why you are not an engineer.' :
    G.delivered < 8    ? 'Solid run! Bittu says you can borrow the good scooter.' :
                         'LEGEND. The aunties have named a street after you.';
  document.getElementById('overTitle').textContent =
    G.delivered >= 8 ? 'WAH JI WAH!' : 'TIME UP, PUTTAR';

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

let last = 0, lastBoard = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000 || 0);
  last = now;

  update(dt, input);
  drainEvents();
  renderFrame(dt, now);
  pushState(now);

  if (G.mode === 'playing') {
    paintStats();
    drawMinimap();
  }
  if (now - lastBoard > 400) { lastBoard = now; paintBoard(); }
  requestAnimationFrame(frame);
}

/* --------------------------------- boot -------------------------------- */

initScene(cv);
resize();

/* The server owns the world seed so every rider gets the same Amritsar.
   If it answers, rebuild on its seed; if it never does, we already have a
   local city up and the game plays solo.

   It must NOT rebuild mid-run. The welcome packet can land after the player
   has already pressed start (slow link, slow first load of three.js, or a
   reconnect), and regenerating there dropped the mode back to 'title' while
   the title overlay stayed hidden — the HUD looked live but the controls were
   dead. Hold the seed and apply it when the next run begins. */
Net.onSeed = seed => {
  if (seed === undefined || seed === null) return;
  if (G.mode === 'playing' || G.mode === 'paused') { pendingSeed = seed; return; }
  setSeed(seed);
  resetRun();
  G.mode = 'title';
  buildWorld();
};
connect();

setSeed((Math.random() * 0xffffffff) >>> 0);
resetRun();
G.mode = 'title';
buildWorld();

document.getElementById('titleBest').textContent = G.best;
requestAnimationFrame(frame);

/* Test hooks. The smoke tests drive the sim at a fixed dt through __sim.update
   so measurements do not depend on frame rate. */
window.G = G;
window.World = World;
window.TEMPLE = TEMPLE;
window.__scene = { R };
window.__net = { Net };
window.__sim = { update };
