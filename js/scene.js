/* ==========================================================================
   GTA: GRAND TRACTOR AMRITSAR — 3D renderer (Three.js, WebGL)

   Coordinate mapping: the sim is planar (x, y). Here x -> x, y -> z, and +y
   is up. Every model is built facing +X, so an entity with sim heading `a`
   gets rotation.y = -a (a Y-rotation of ry sends local +X to
   (cos ry, 0, -sin ry), and we want (cos a, 0, sin a)).
   ========================================================================== */
'use strict';

import * as THREE from './vendor/three.module.js';
import { CFG, TEMPLE, World, G, clamp, dist } from './sim.js';

/* Shared geometry/material caches — building 60-odd entities out of fresh
   geometries would be needless allocation. */
const GEO = {
  box:  new THREE.BoxGeometry(1, 1, 1),
  sph:  new THREE.SphereGeometry(1, 14, 10),
  cyl:  new THREE.CylinderGeometry(1, 1, 1, 14),
  cone: new THREE.ConeGeometry(1, 1, 12),
  plane: new THREE.PlaneGeometry(1, 1),
};

const mat = (color, opts = {}) => new THREE.MeshLambertMaterial({ color, ...opts });

export const R = {
  renderer: null, scene: null, camera: null,
  sun: null,
  groups: {},
  camPos: new THREE.Vector3(),
  camLook: new THREE.Vector3(),
  ready: false,
};

/* --------------------------- textures ---------------------------------- */

/* A greyscale window grid. Multiplied by each building's instance colour, so
   one texture serves every building in the city. */
function windowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  x.fillStyle = '#ffffff';
  x.fillRect(0, 0, 128, 128);
  x.fillStyle = '#b9b4aa';
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      if ((i * 7 + j * 5) % 3 === 0) continue;
      x.fillRect(12 + i * 28, 12 + j * 28, 15, 19);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function skyTexture() {
  const c = document.createElement('canvas');
  c.width = 8; c.height = 256;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0.0, '#2a5f8f');
  g.addColorStop(0.45, '#7fa8c4');
  g.addColorStop(0.72, '#e8c48a');
  g.addColorStop(1.0, '#f2d9a8');
  x.fillStyle = g;
  x.fillRect(0, 0, 8, 256);
  return new THREE.CanvasTexture(c);
}

/* ------------------------------- init ---------------------------------- */

export function initScene(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xcfd8c8, 420, 1500);

  const camera = new THREE.PerspectiveCamera(62, 1, 1, 4000);

  // Sky dome. It rides with the camera every frame — anchored at the origin
  // its 2600 radius does not cover a 3200-wide world, so driving to a far
  // corner puts you outside the dome and the sky reads as black.
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(2600, 24, 16),
    new THREE.MeshBasicMaterial({ map: skyTexture(), side: THREE.BackSide, fog: false }),
  );
  sky.frustumCulled = false;
  scene.add(sky);
  R.sky = sky;

  scene.add(new THREE.HemisphereLight(0xbcd6ea, 0x6b7355, 1.05));

  const sun = new THREE.DirectionalLight(0xffe6b8, 1.5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const S = 330;                              // shadow box, follows the player
  Object.assign(sun.shadow.camera, { left: -S, right: S, top: S, bottom: -S, near: 1, far: 900 });
  sun.shadow.bias = -0.0015;
  scene.add(sun, sun.target);

  R.renderer = renderer;
  R.scene = scene;
  R.camera = camera;
  R.sun = sun;
  R.ready = true;
}

/* --------------------------- static world ------------------------------ */

function buildGround(scene) {
  const g = new THREE.Group();

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(CFG.world, CFG.world),
    mat(0x7f8f5f),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(CFG.world / 2, 0, CFG.world / 2);
  ground.receiveShadow = true;
  g.add(ground);

  // Roads as flat geometry rather than a baked texture — stays crisp right
  // under the chase camera, and it is only ~18 strips.
  const roadMat = mat(0x4a4a48);
  const lines = Math.floor(CFG.world / CFG.roadGap);
  for (let i = 0; i <= lines; i++) {
    const v = i * CFG.roadGap;
    for (const horiz of [true, false]) {
      const strip = new THREE.Mesh(GEO.plane, roadMat);
      strip.rotation.x = -Math.PI / 2;
      strip.position.y = 0.06;
      if (horiz) {
        strip.scale.set(CFG.world, CFG.roadW, 1);
        strip.position.set(CFG.world / 2, 0.06, v);
      } else {
        strip.scale.set(CFG.roadW, CFG.world, 1);
        strip.position.set(v, 0.06, CFG.world / 2);
      }
      strip.receiveShadow = true;
      g.add(strip);
    }
  }

  // dashed centre lines, one instanced mesh for the lot
  const dashLen = 22, gap = 26, step = dashLen + gap;
  const perRoad = Math.floor(CFG.world / step);
  const total = perRoad * (lines + 1) * 2;
  const dashes = new THREE.InstancedMesh(GEO.plane, mat(0xf4d160), total);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
  const qv = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, Math.PI / 2));
  let n = 0;
  for (let i = 0; i <= lines; i++) {
    const v = i * CFG.roadGap;
    for (let k = 0; k < perRoad; k++) {
      const along = k * step + step / 2;
      m.compose(new THREE.Vector3(along, 0.12, v), q, new THREE.Vector3(dashLen, 3, 1));
      dashes.setMatrixAt(n++, m);
      m.compose(new THREE.Vector3(v, 0.12, along), qv, new THREE.Vector3(dashLen, 3, 1));
      dashes.setMatrixAt(n++, m);
    }
  }
  dashes.count = n;
  dashes.instanceMatrix.needsUpdate = true;
  g.add(dashes);

  scene.add(g);
  return g;
}

function buildCity(scene) {
  const g = new THREE.Group();
  const bs = World.buildings;

  const wallMat = new THREE.MeshLambertMaterial({ map: windowTexture() });
  const walls = new THREE.InstancedMesh(GEO.box, wallMat, bs.length);
  const roofs = new THREE.InstancedMesh(GEO.box, mat(0xffffff), bs.length);
  walls.castShadow = walls.receiveShadow = true;
  roofs.castShadow = true;

  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const col = new THREE.Color();

  bs.forEach((b, i) => {
    const cx = b.x + b.w / 2, cz = b.y + b.h / 2;
    m.compose(new THREE.Vector3(cx, b.height / 2, cz), q, new THREE.Vector3(b.w, b.height, b.h));
    walls.setMatrixAt(i, m);
    walls.setColorAt(i, col.setHex(b.color));

    // a slim darker parapet so roofs read as roofs from the chase camera
    m.compose(new THREE.Vector3(cx, b.height + 1.6, cz), q, new THREE.Vector3(b.w + 3, 3.2, b.h + 3));
    roofs.setMatrixAt(i, m);
    roofs.setColorAt(i, col.setHex(b.color).multiplyScalar(0.62));
  });
  walls.instanceMatrix.needsUpdate = true;
  roofs.instanceMatrix.needsUpdate = true;
  if (walls.instanceColor) walls.instanceColor.needsUpdate = true;
  if (roofs.instanceColor) roofs.instanceColor.needsUpdate = true;
  g.add(walls, roofs);

  // props: tree trunks + canopies, and market stalls
  const trees = World.props.filter(p => p.kind === 'tree');
  const stalls = World.props.filter(p => p.kind === 'stall');

  const trunks = new THREE.InstancedMesh(GEO.cyl, mat(0x6b4c2f), trees.length);
  const leaves = new THREE.InstancedMesh(GEO.sph, mat(0x466b34), trees.length);
  leaves.castShadow = true;
  trees.forEach((p, i) => {
    m.compose(new THREE.Vector3(p.x, 9, p.y), q, new THREE.Vector3(2.2, 18, 2.2));
    trunks.setMatrixAt(i, m);
    m.compose(new THREE.Vector3(p.x, 20 + p.r * 0.4, p.y), q,
              new THREE.Vector3(p.r * 1.15, p.r * 1.0, p.r * 1.15));
    leaves.setMatrixAt(i, m);
    leaves.setColorAt(i, col.setHex(i % 2 ? 0x466b34 : 0x54803c));
  });
  trunks.instanceMatrix.needsUpdate = true;
  leaves.instanceMatrix.needsUpdate = true;
  if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true;
  if (trees.length) g.add(trunks, leaves);

  const canopies = new THREE.InstancedMesh(GEO.box, mat(0xffffff), stalls.length);
  canopies.castShadow = true;
  stalls.forEach((p, i) => {
    const e = new THREE.Euler(0, p.rot, 0);
    q.setFromEuler(e);
    m.compose(new THREE.Vector3(p.x, 7, p.y), q, new THREE.Vector3(p.r * 2.4, 14, p.r * 1.8));
    canopies.setMatrixAt(i, m);
    canopies.setColorAt(i, col.setHex(i % 2 ? 0xd95f43 : 0xf4b93c));
  });
  q.identity();
  canopies.instanceMatrix.needsUpdate = true;
  if (canopies.instanceColor) canopies.instanceColor.needsUpdate = true;
  if (stalls.length) g.add(canopies);

  scene.add(g);
  return g;
}

function buildTemple(scene) {
  const g = new THREE.Group();
  g.position.set(TEMPLE.x, 0, TEMPLE.y);

  // the sarovar
  const water = new THREE.Mesh(
    new THREE.CircleGeometry(TEMPLE.water, 48),
    new THREE.MeshLambertMaterial({ color: 0x24708c, transparent: true, opacity: 0.92 }),
  );
  water.rotation.x = -Math.PI / 2;
  water.position.y = 0.4;
  g.add(water);

  // marble rim
  const rim = new THREE.Mesh(
    new THREE.TorusGeometry(TEMPLE.water + 5, 5, 8, 56),
    mat(0xefe6d0),
  );
  rim.rotation.x = -Math.PI / 2;
  rim.position.y = 1.6;
  rim.receiveShadow = true;
  g.add(rim);

  const gold = mat(0xe8a92c);
  const brightGold = mat(0xffd964);

  // sanctum
  const core = new THREE.Mesh(GEO.box, gold);
  core.scale.set(58, 40, 58);
  core.position.y = 20;
  core.castShadow = true;
  g.add(core);

  const upper = new THREE.Mesh(GEO.box, brightGold);
  upper.scale.set(42, 16, 42);
  upper.position.y = 46;
  upper.castShadow = true;
  g.add(upper);

  // central dome
  const dome = new THREE.Mesh(GEO.sph, brightGold);
  dome.scale.set(19, 15, 19);
  dome.position.y = 55;
  dome.castShadow = true;
  g.add(dome);

  const finial = new THREE.Mesh(GEO.cone, brightGold);
  finial.scale.set(3.5, 12, 3.5);
  finial.position.y = 74;
  g.add(finial);

  // four corner cupolas
  for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const c = new THREE.Mesh(GEO.sph, gold);
    c.scale.set(7, 8, 7);
    c.position.set(dx * 22, 44, dz * 22);
    c.castShadow = true;
    g.add(c);
  }

  // causeway out to the northern edge
  const path = new THREE.Mesh(GEO.box, mat(0xefe6d0));
  path.scale.set(26, 3, TEMPLE.water);
  path.position.set(0, 1.2, -TEMPLE.water / 2 - 14);
  path.receiveShadow = true;
  g.add(path);

  scene.add(g);
  return g;
}

/* ------------------------------ entities -------------------------------- */

function makeCowMesh() {
  const g = new THREE.Group();
  const hide = mat(0xf2ece0);

  const body = new THREE.Mesh(GEO.sph, hide);
  body.scale.set(19, 11, 12);
  body.position.y = 13;
  body.castShadow = true;
  g.add(body);

  const head = new THREE.Mesh(GEO.sph, mat(0xe8dfcd));
  head.scale.set(8, 7, 7);
  head.position.set(19, 16, 0);
  head.castShadow = true;
  g.add(head);

  for (const s of [-1, 1]) {
    const horn = new THREE.Mesh(GEO.cone, mat(0xc9b48b));
    horn.scale.set(1.6, 6, 1.6);
    horn.position.set(21, 22, s * 4);
    horn.rotation.z = -0.4;
    g.add(horn);
  }

  const patch = new THREE.Mesh(GEO.sph, mat(0x5b4a3a));
  patch.scale.set(7, 4.5, 8.5);
  patch.position.set(-4, 18, 0);
  g.add(patch);

  for (const [lx, lz] of [[10, 6], [10, -6], [-10, 6], [-10, -6]]) {
    const leg = new THREE.Mesh(GEO.cyl, mat(0xe0d6c2));
    leg.scale.set(2.4, 8, 2.4);
    leg.position.set(lx, 4, lz);
    g.add(leg);
  }

  const tail = new THREE.Mesh(GEO.cyl, mat(0xd8cdb8));
  tail.scale.set(1.2, 12, 1.2);
  tail.position.set(-19, 12, 0);
  tail.rotation.z = 0.5;
  g.add(tail);
  g.userData.tail = tail;

  return g;
}

function makeAutoMesh(color) {
  const g = new THREE.Group();

  const body = new THREE.Mesh(GEO.box, mat(color));
  body.scale.set(34, 15, 22);
  body.position.y = 13;
  body.castShadow = true;
  g.add(body);

  const roof = new THREE.Mesh(GEO.box, mat(0x23201c));
  roof.scale.set(26, 12, 22);
  roof.position.set(-3, 26, 0);
  roof.castShadow = true;
  g.add(roof);

  const screen = new THREE.Mesh(GEO.box, mat(0xbfe4f5));
  screen.scale.set(2, 9, 17);
  screen.position.set(11, 26, 0);
  g.add(screen);

  for (const [wx, wz] of [[13, 0], [-11, 10], [-11, -10]]) {
    const w = new THREE.Mesh(GEO.cyl, mat(0x1c1a17));
    w.scale.set(6, 4, 6);
    w.rotation.x = Math.PI / 2;
    w.position.set(wx, 5, wz);
    g.add(w);
  }
  return g;
}

function makeAuntyMesh(saree) {
  const g = new THREE.Group();

  const body = new THREE.Mesh(GEO.cone, mat(saree));
  body.scale.set(11, 26, 11);
  body.position.y = 13;
  body.castShadow = true;
  g.add(body);

  const head = new THREE.Mesh(GEO.sph, mat(0xc98a5e));
  head.scale.setScalar(6);
  head.position.y = 31;
  head.castShadow = true;
  g.add(head);

  const bun = new THREE.Mesh(GEO.sph, mat(0x241a14));
  bun.scale.setScalar(3.6);
  bun.position.set(-4, 33, 0);
  g.add(bun);

  // the jhaadu, shown only when she is annoyed
  const broom = new THREE.Group();
  const stick = new THREE.Mesh(GEO.cyl, mat(0x8a6b3f));
  stick.scale.set(1.2, 22, 1.2);
  stick.rotation.z = Math.PI / 2;
  stick.position.set(11, 0, 0);
  broom.add(stick);
  const bristles = new THREE.Mesh(GEO.cone, mat(0xd8b25c));
  bristles.scale.set(5, 10, 5);
  bristles.rotation.z = -Math.PI / 2;
  bristles.position.set(26, 0, 0);
  broom.add(bristles);
  broom.position.y = 24;
  broom.visible = false;
  g.add(broom);
  g.userData.broom = broom;

  return g;
}

/* A Royal Enfield Bullet, built facing +X. Teardrop tank, single-cylinder
   thumper, sprung saddle, chrome headlamp and that long right-side silencer.
   Wheels are real geometry so they can spin with road speed. */
function makePlayerMesh() {
  const g = new THREE.Group();
  const tilt = new THREE.Group();          // rolls into corners
  g.add(tilt);
  g.userData.tilt = tilt;

  const MAROON = mat(0x6e1f24);
  const BLACK  = mat(0x1b1917);
  const CHROME = mat(0xc9ccd1);
  const GOLD   = mat(0xd9a441);

  /* ---- wheels: tyre, chrome rim, hub and spokes ---- */
  const wheels = [];
  for (const [wx, wr] of [[23, 12], [-21, 12]]) {
    const w = new THREE.Group();
    w.position.set(wx, wr, 0);

    const tyre = new THREE.Mesh(GEO.cyl, BLACK);
    tyre.scale.set(wr, 5, wr);
    tyre.rotation.x = Math.PI / 2;
    tyre.castShadow = true;
    w.add(tyre);

    const rim = new THREE.Mesh(GEO.cyl, CHROME);
    rim.scale.set(wr * 0.72, 5.4, wr * 0.72);
    rim.rotation.x = Math.PI / 2;
    w.add(rim);

    const hub = new THREE.Mesh(GEO.cyl, CHROME);
    hub.scale.set(wr * 0.26, 6.2, wr * 0.26);
    hub.rotation.x = Math.PI / 2;
    w.add(hub);

    for (let i = 0; i < 6; i++) {
      const spoke = new THREE.Mesh(GEO.box, CHROME);
      spoke.scale.set(wr * 1.35, 0.9, 0.9);
      spoke.rotation.z = (i / 6) * Math.PI;
      w.add(spoke);
    }
    tilt.add(w);
    wheels.push(w);
  }
  g.userData.wheels = wheels;

  /* ---- mudguards, valanced the way a Bullet's are ---- */
  for (const [mx, start] of [[23, Math.PI * 0.15], [-21, Math.PI * 0.05]]) {
    const guard = new THREE.Mesh(
      new THREE.CylinderGeometry(15, 15, 7, 14, 1, true, start, Math.PI * 0.7),
      MAROON,
    );
    guard.rotation.x = Math.PI / 2;
    guard.position.set(mx, 12, 0);
    guard.castShadow = true;
    tilt.add(guard);
  }

  /* ---- frame spine + engine ---- */
  const spine = new THREE.Mesh(GEO.box, BLACK);
  spine.scale.set(40, 4, 7);
  spine.position.set(0, 20, 0);
  tilt.add(spine);

  const crank = new THREE.Mesh(GEO.box, BLACK);
  crank.scale.set(17, 13, 15);
  crank.position.set(1, 13, 0);
  crank.castShadow = true;
  tilt.add(crank);

  // the single cylinder, leaning forward, with cooling fins
  const barrel = new THREE.Mesh(GEO.box, BLACK);
  barrel.scale.set(10, 13, 12);
  barrel.position.set(4, 22, 0);
  barrel.rotation.z = -0.16;
  barrel.castShadow = true;
  tilt.add(barrel);
  for (let i = 0; i < 4; i++) {
    const fin = new THREE.Mesh(GEO.box, CHROME);
    fin.scale.set(12.5, 1, 14);
    fin.position.set(4 + i * 0.4, 18 + i * 3, 0);
    fin.rotation.z = -0.16;
    tilt.add(fin);
  }

  /* ---- teardrop fuel tank with a gold pinstripe ---- */
  const tank = new THREE.Mesh(GEO.sph, MAROON);
  tank.scale.set(13, 8.5, 9.5);
  tank.position.set(3, 31, 0);
  tank.castShadow = true;
  tilt.add(tank);

  const stripe = new THREE.Mesh(GEO.sph, GOLD);
  stripe.scale.set(13.2, 2.2, 9.7);
  stripe.position.set(3, 31, 0);
  tilt.add(stripe);

  /* ---- saddle + rear carrier ---- */
  const saddle = new THREE.Mesh(GEO.box, BLACK);
  saddle.scale.set(19, 4.5, 11);
  saddle.position.set(-11, 30, 0);
  saddle.castShadow = true;
  tilt.add(saddle);

  const carrier = new THREE.Mesh(GEO.box, CHROME);
  carrier.scale.set(12, 1.4, 12);
  carrier.position.set(-24, 29, 0);
  tilt.add(carrier);

  /* ---- forks, bars, headlamp ---- */
  for (const s of [-1, 1]) {
    const fork = new THREE.Mesh(GEO.cyl, CHROME);
    fork.scale.set(1.6, 26, 1.6);
    fork.position.set(21, 24, s * 4.5);
    fork.rotation.z = 0.2;
    tilt.add(fork);
  }

  const bars = new THREE.Mesh(GEO.cyl, CHROME);
  bars.scale.set(1.4, 24, 1.4);
  bars.rotation.x = Math.PI / 2;
  bars.position.set(17, 39, 0);
  tilt.add(bars);

  for (const s of [-1, 1]) {
    const mirror = new THREE.Mesh(GEO.sph, CHROME);
    mirror.scale.set(1.2, 3, 3.6);
    mirror.position.set(16, 45, s * 10);
    tilt.add(mirror);
  }

  const lamp = new THREE.Mesh(GEO.sph, CHROME);
  lamp.scale.setScalar(6.4);
  lamp.position.set(24, 34, 0);
  lamp.castShadow = true;
  tilt.add(lamp);

  const lens = new THREE.Mesh(GEO.cyl, mat(0xfff2c4));
  lens.scale.set(4.6, 1.4, 4.6);
  lens.rotation.z = Math.PI / 2;
  lens.position.set(29, 34, 0);
  tilt.add(lens);

  /* ---- that long right-side silencer ---- */
  const pipe = new THREE.Mesh(GEO.cyl, CHROME);
  pipe.scale.set(2.1, 46, 2.1);
  pipe.rotation.z = Math.PI / 2;
  pipe.position.set(-6, 11, 8);
  tilt.add(pipe);

  const silencer = new THREE.Mesh(GEO.cyl, CHROME);
  silencer.scale.set(3.4, 20, 3.4);
  silencer.rotation.z = Math.PI / 2;
  silencer.position.set(-26, 11, 8);
  silencer.castShadow = true;
  tilt.add(silencer);

  /* ---- Bunty ---- */
  const torso = new THREE.Mesh(GEO.box, mat(0x3f7fa8));
  torso.scale.set(11, 17, 12);
  torso.position.set(-10, 42, 0);
  torso.castShadow = true;
  tilt.add(torso);

  for (const s of [-1, 1]) {
    const arm = new THREE.Mesh(GEO.box, mat(0x3f7fa8));
    arm.scale.set(22, 4, 4);
    arm.position.set(2, 43, s * 7);
    arm.rotation.z = 0.22;
    tilt.add(arm);

    const leg = new THREE.Mesh(GEO.box, mat(0x2f4858));
    leg.scale.set(6, 16, 6);
    leg.position.set(-6, 26, s * 9);
    tilt.add(leg);
  }

  const head = new THREE.Mesh(GEO.sph, mat(0xc98a5e));
  head.scale.setScalar(5.4);
  head.position.set(-9, 55, 0);
  head.castShadow = true;
  tilt.add(head);

  const pagg = new THREE.Mesh(GEO.sph, mat(0xe6702f));
  pagg.scale.set(6.6, 5.6, 6.6);
  pagg.position.set(-9, 59.5, 0);
  pagg.castShadow = true;
  tilt.add(pagg);

  // the tiffin, strapped to the carrier only while carrying an order
  const tiffin = new THREE.Mesh(GEO.box, mat(0xf4b93c));
  tiffin.scale.set(12, 15, 12);
  tiffin.position.set(-24, 37, 0);
  tiffin.castShadow = true;
  tiffin.visible = false;
  tilt.add(tiffin);
  g.userData.tiffin = tiffin;

  return g;
}

function makeMarker() {
  const g = new THREE.Group();

  const beam = new THREE.Mesh(
    new THREE.CylinderGeometry(30, 30, 300, 20, 1, true),
    new THREE.MeshBasicMaterial({ color: 0x4ad4a0, transparent: true, opacity: 0.2,
                                  side: THREE.DoubleSide, depthWrite: false, fog: false }),
  );
  beam.position.y = 150;
  g.add(beam);
  g.userData.beam = beam;

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(30, 38, 32),
    new THREE.MeshBasicMaterial({ color: 0x4ad4a0, transparent: true, opacity: 0.85,
                                  side: THREE.DoubleSide, depthWrite: false }),
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.6;
  g.add(ring);
  g.userData.ring = ring;

  return g;
}

/* --------------------------- scene assembly ----------------------------- */

export function buildWorld() {
  const scene = R.scene;

  // tear down the previous run's world so a restart does not leak meshes
  for (const key of ['ground', 'city', 'temple', 'cows', 'autos', 'aunties', 'player', 'marker', 'dust']) {
    const old = R.groups[key];
    if (old) {
      scene.remove(old);
      old.traverse(o => { if (o.isMesh && o.geometry && !Object.values(GEO).includes(o.geometry)) o.geometry.dispose(); });
    }
  }

  R.groups.ground = buildGround(scene);
  R.groups.city   = buildCity(scene);
  R.groups.temple = buildTemple(scene);

  const cows = new THREE.Group();
  G.cows.forEach(() => cows.add(makeCowMesh()));
  scene.add(cows);
  R.groups.cows = cows;

  const autos = new THREE.Group();
  G.autos.forEach(v => autos.add(makeAutoMesh(v.color)));
  scene.add(autos);
  R.groups.autos = autos;

  const aunties = new THREE.Group();
  G.aunties.forEach(a => aunties.add(makeAuntyMesh(a.saree)));
  scene.add(aunties);
  R.groups.aunties = aunties;

  const player = makePlayerMesh();
  scene.add(player);
  R.groups.player = player;

  const marker = makeMarker();
  scene.add(marker);
  R.groups.marker = marker;

  const dust = new THREE.InstancedMesh(
    GEO.sph,
    new THREE.MeshBasicMaterial({ color: 0xbfae86, transparent: true, opacity: 0.3, depthWrite: false }),
    80,
  );
  dust.count = 0;
  dust.frustumCulled = false;
  scene.add(dust);
  R.groups.dust = dust;

  // put the camera behind the scooter immediately, so frame one is not a
  // swoop in from the origin
  const p = G.player;
  R.camPos.set(p.x - Math.cos(p.a) * 60, 30, p.y - Math.sin(p.a) * 60);
  R.camLook.set(p.x, 10, p.y);
}

/* ------------------------------ per frame ------------------------------- */

const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();

export function renderFrame(dt) {
  if (!R.ready || !G.player) return;
  const p = G.player;

  /* ---- player ---- */
  const pm = R.groups.player;
  pm.position.set(p.x, 0, p.y);
  pm.rotation.y = -p.a;
  const speedFrac = p.speed / CFG.maxSpeed;
  // roll into the turn, and bob a little with the engine
  const tilt = pm.userData.tilt;
  tilt.rotation.x = clamp(-speedFrac * 0.05, -0.08, 0.08);
  tilt.rotation.z = Math.sin(p.wobble * 0.6) * 0.02;
  tilt.position.y = Math.sin(p.wobble * 2) * 0.4;
  pm.userData.tiffin.visible = p.carrying;

  // roll the wheels at road speed (12 is the wheel radius, so v/r is rad/sec)
  const spin = (p.speed / 12) * dt;
  for (const w of pm.userData.wheels) w.rotation.z -= spin;

  /* ---- cows ---- */
  R.groups.cows.children.forEach((mesh, i) => {
    const c = G.cows[i];
    if (!c) return;
    mesh.position.set(c.x, 0, c.y);
    mesh.rotation.y = -c.a;
    mesh.userData.tail.rotation.x = Math.sin(c.chew * 3) * 0.5;
  });

  /* ---- autos ---- */
  R.groups.autos.children.forEach((mesh, i) => {
    const v = G.autos[i];
    if (!v) return;
    mesh.position.set(v.x, 0, v.y);
    const heading = v.horiz ? (v.dir > 0 ? 0 : Math.PI) : (v.dir > 0 ? Math.PI / 2 : -Math.PI / 2);
    mesh.rotation.y = -heading;
  });

  /* ---- aunties ---- */
  R.groups.aunties.children.forEach((mesh, i) => {
    const a = G.aunties[i];
    if (!a) return;
    mesh.position.set(a.x, a.speed > 0 ? Math.abs(Math.sin(a.bob)) * 1.6 : 0, a.y);
    mesh.rotation.y = -a.a;
    const angry = a.anger > 0.15;
    mesh.userData.broom.visible = angry;
    if (angry) mesh.userData.broom.rotation.z = Math.sin(G.t * 18) * 0.6;
  });

  /* ---- objective marker ---- */
  const mk = R.groups.marker;
  if (G.job) {
    const t = G.job.stage === 'pickup' ? G.job.from : G.job.to;
    const col = G.job.stage === 'pickup' ? 0x4ad4a0 : 0xe3557f;
    mk.visible = true;
    mk.position.set(t.x, 0, t.y);
    mk.userData.beam.material.color.setHex(col);
    mk.userData.ring.material.color.setHex(col);
    const pulse = 1 + Math.sin(G.t * 4) * 0.1;
    mk.userData.ring.scale.setScalar(pulse);
    mk.userData.beam.material.opacity = 0.14 + Math.sin(G.t * 4) * 0.05;
  } else {
    mk.visible = false;
  }

  /* ---- dust ---- */
  const dust = R.groups.dust;
  let n = 0;
  for (const d of G.dust) {
    if (n >= 80) break;
    const life = d.life / d.max;
    _s.setScalar(d.r * 0.5 * (2 - life));
    _m.compose(_v.set(d.x, 3 + (1 - life) * 6, d.y), _q, _s);
    dust.setMatrixAt(n++, _m);
  }
  dust.count = n;
  dust.instanceMatrix.needsUpdate = true;

  /* ---- chase camera ---- */
  // Sit behind the heading, rise with speed, and look ahead of the scooter so
  // you can read the road rather than the mudguard. The scooter+rider stack is
  // ~50 units tall, so the camera needs ~3x that back or the rider fills the
  // frame and you cannot see the corner you are about to take.
  const back = 108 + Math.abs(speedFrac) * 34;
  const high = 46 + Math.abs(speedFrac) * 12;
  const wantX = p.x - Math.cos(p.a) * back;
  const wantZ = p.y - Math.sin(p.a) * back;

  // a soft, frame-rate independent follow
  const k = 1 - Math.pow(0.0016, dt);
  R.camPos.x += (wantX - R.camPos.x) * k;
  R.camPos.z += (wantZ - R.camPos.z) * k;
  R.camPos.y += (high - R.camPos.y) * k;

  const aheadX = p.x + Math.cos(p.a) * 58;
  const aheadZ = p.y + Math.sin(p.a) * 58;
  R.camLook.x += (aheadX - R.camLook.x) * k;
  R.camLook.z += (aheadZ - R.camLook.z) * k;
  R.camLook.y += (18 - R.camLook.y) * k;

  R.camera.position.copy(R.camPos);
  if (G.shake > 0) {
    R.camera.position.x += (Math.random() - 0.5) * G.shake * 0.6;
    R.camera.position.y += (Math.random() - 0.5) * G.shake * 0.4;
    R.camera.position.z += (Math.random() - 0.5) * G.shake * 0.6;
  }
  R.camera.lookAt(R.camLook);
  R.sky.position.copy(R.camera.position);

  // a touch of speed-FOV
  const wantFov = 62 + Math.abs(speedFrac) * 9;
  R.camera.fov += (wantFov - R.camera.fov) * k;
  R.camera.updateProjectionMatrix();

  // keep the shadow box centred on the action
  R.sun.position.set(p.x + 180, 320, p.y + 120);
  R.sun.target.position.set(p.x, 0, p.y);
  R.sun.target.updateMatrixWorld();

  R.renderer.render(R.scene, R.camera);
}

export function resizeScene(w, h) {
  if (!R.ready) return;
  R.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  R.renderer.setSize(w, h, false);
  R.camera.aspect = w / h;
  R.camera.updateProjectionMatrix();
}
