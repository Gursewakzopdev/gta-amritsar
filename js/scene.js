/* ==========================================================================
   GTA: GRAND TRACTOR AMRITSAR — 3D renderer (Three.js, WebGL)

   Coordinate mapping: the sim is planar (x, y). Here x -> x, y -> z, and +y
   is up. Every model is built facing +X, so an entity with sim heading `a`
   gets rotation.y = -a (a Y-rotation of ry sends local +X to
   (cos ry, 0, -sin ry), and we want (cos a, 0, sin a)).

   Static geometry is instanced aggressively — the city is ~120 buildings plus
   several hundred props, and one draw call each would not hold 60fps.
   ========================================================================== */
'use strict';

import * as THREE from './vendor/three.module.js';
import { CFG, TEMPLE, World, G, clamp } from './sim.js';
import { roadWidth, isAvenue, isRing } from './worldgen.js';
import { peerPose } from './net.js';

const GEO = {
  box:   new THREE.BoxGeometry(1, 1, 1),
  sph:   new THREE.SphereGeometry(1, 14, 10),
  cyl:   new THREE.CylinderGeometry(1, 1, 1, 14),
  cone:  new THREE.ConeGeometry(1, 1, 12),
  plane: new THREE.PlaneGeometry(1, 1),
};

const mat  = (color, o = {}) => new THREE.MeshLambertMaterial({ color, ...o });
const flat = (color, o = {}) => new THREE.MeshBasicMaterial({ color, ...o });

export const R = {
  renderer: null, scene: null, camera: null, sun: null, sky: null,
  groups: {},
  peerMeshes: new Map(),
  camPos: new THREE.Vector3(),
  camLook: new THREE.Vector3(),
  ready: false,
};

/* --------------------------- textures ---------------------------------- */

function windowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  x.fillStyle = '#ffffff';
  x.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      if ((i * 7 + j * 5) % 3 === 0) continue;
      x.fillStyle = '#b0aaa0';
      x.fillRect(12 + i * 28, 12 + j * 28, 15, 19);
      x.fillStyle = '#d0cabf';
      x.fillRect(12 + i * 28, 12 + j * 28, 15, 5);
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
  g.addColorStop(0.00, '#123a63');
  g.addColorStop(0.38, '#4d84ad');
  g.addColorStop(0.62, '#8fb0bd');
  g.addColorStop(0.80, '#d3a86c');
  g.addColorStop(1.00, '#dcc08a');
  x.fillStyle = g;
  x.fillRect(0, 0, 8, 256);
  return new THREE.CanvasTexture(c);
}

function nameTexture(name, colour) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const x = c.getContext('2d');
  x.fillStyle = 'rgba(20,15,12,0.74)';
  if (x.roundRect) { x.beginPath(); x.roundRect(6, 10, 244, 44, 14); x.fill(); }
  else x.fillRect(6, 10, 244, 44);
  x.strokeStyle = '#' + colour.toString(16).padStart(6, '0');
  x.lineWidth = 3;
  if (x.roundRect) x.stroke();
  x.fillStyle = '#fdf3dd';
  x.font = 'bold 26px "Trebuchet MS", sans-serif';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.fillText(String(name).slice(0, 14), 128, 33);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/* ------------------------------- init ---------------------------------- */

export function initScene(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.98;

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xc6d2cf, 640, 2200);

  const camera = new THREE.PerspectiveCamera(62, 1, 1, 5600);

  // Sky rides with the camera: a dome anchored at the origin cannot cover a
  // 3600-wide world, and the far corners would render black.
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(3200, 24, 16),
    new THREE.MeshBasicMaterial({ map: skyTexture(), side: THREE.BackSide, fog: false }),
  );
  sky.frustumCulled = false;
  scene.add(sky);

  scene.add(new THREE.HemisphereLight(0xbcd2e6, 0x5f6a4c, 0.85));

  const sun = new THREE.DirectionalLight(0xffe0a6, 1.55);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const S = 360;
  Object.assign(sun.shadow.camera, { left: -S, right: S, top: S, bottom: -S, near: 1, far: 1200 });
  sun.shadow.bias = -0.0014;
  sun.shadow.normalBias = 1.2;
  scene.add(sun, sun.target);

  Object.assign(R, { renderer, scene, camera, sun, sky, ready: true });
}

/* --------------------------- static world ------------------------------ */

function buildGround(scene) {
  const g = new THREE.Group();
  const gap = CFG.roadGap, lanes = World.lanes, size = CFG.world;
  const m = new THREE.Matrix4(), q = new THREE.Quaternion();
  const v = new THREE.Vector3(), s = new THREE.Vector3();

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mat(0x7c8b5c));
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(size / 2, 0, size / 2);
  ground.receiveShadow = true;
  g.add(ground);

  const roadMat = mat(0x494a48);
  const kerbs = [];
  const avenues = [];

  for (let i = 0; i <= lanes; i++) {
    const pos = i * gap;
    const w = roadWidth(i);
    for (const horiz of [true, false]) {
      const strip = new THREE.Mesh(GEO.plane, roadMat);
      strip.rotation.x = -Math.PI / 2;
      if (horiz) { strip.scale.set(size, w, 1); strip.position.set(size / 2, 0.06, pos); }
      else       { strip.scale.set(w, size, 1); strip.position.set(pos, 0.06, size / 2); }
      strip.receiveShadow = true;
      g.add(strip);
    }
    for (const sd of [-1, 1]) {
      kerbs.push({ horiz: true,  pos, off: sd * (w / 2 + 4) });
      kerbs.push({ horiz: false, pos, off: sd * (w / 2 + 4) });
    }
    if (isAvenue(i) || isRing(i)) avenues.push({ pos, w });
  }

  // raised kerbs, so roads read as roads rather than paint on grass
  const kerbMesh = new THREE.InstancedMesh(GEO.box, mat(0xc9c3b2), kerbs.length);
  kerbMesh.receiveShadow = true;
  kerbs.forEach((k, n) => {
    if (k.horiz) { v.set(size / 2, 1.6, k.pos + k.off); s.set(size, 3.2, 8); }
    else         { v.set(k.pos + k.off, 1.6, size / 2); s.set(8, 3.2, size); }
    m.compose(v, q, s);
    kerbMesh.setMatrixAt(n, m);
  });
  kerbMesh.instanceMatrix.needsUpdate = true;
  g.add(kerbMesh);

  // lane dashes
  const qh = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
  const qv = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, Math.PI / 2));
  const step = 48, perRoad = Math.floor(size / step);
  const dashes = new THREE.InstancedMesh(GEO.plane, flat(0xe8cf72), perRoad * (lanes + 1) * 2);
  let n = 0;
  for (let i = 0; i <= lanes; i++) {
    const pos = i * gap;
    for (let k = 0; k < perRoad; k++) {
      const along = k * step + step / 2;
      m.compose(v.set(along, 0.14, pos), qh, s.set(22, 3, 1)); dashes.setMatrixAt(n++, m);
      m.compose(v.set(pos, 0.14, along), qv, s.set(22, 3, 1)); dashes.setMatrixAt(n++, m);
    }
  }
  dashes.count = n;
  dashes.instanceMatrix.needsUpdate = true;
  g.add(dashes);

  // zebra crossings on the approaches to every avenue/ring junction
  const bars = [];
  for (const a of avenues) {
    for (let j = 0; j <= lanes; j++) {
      const u = j * gap, ow = roadWidth(j) / 2 + 13;
      for (const sd of [-1, 1]) {
        for (let b = 0; b < 6; b++) {
          const t = -a.w / 2 + 9 + b * (a.w - 18) / 5;
          bars.push({ x: a.pos + t, y: u + sd * ow, horiz: true });
          bars.push({ x: u + sd * ow, y: a.pos + t, horiz: false });
        }
      }
    }
  }
  const zebra = new THREE.InstancedMesh(GEO.plane, flat(0xe4e0d4), bars.length);
  bars.forEach((b, k) => {
    m.compose(v.set(b.x, 0.13, b.y), b.horiz ? qh : qv, s.set(15, 7, 1));
    zebra.setMatrixAt(k, m);
  });
  zebra.instanceMatrix.needsUpdate = true;
  g.add(zebra);

  scene.add(g);
  return g;
}

function buildCity(scene) {
  const g = new THREE.Group();
  const bs = World.buildings;
  const m = new THREE.Matrix4(), q = new THREE.Quaternion();
  const v = new THREE.Vector3(), s = new THREE.Vector3(), col = new THREE.Color();

  const walls = new THREE.InstancedMesh(GEO.box, new THREE.MeshLambertMaterial({ map: windowTexture() }), bs.length);
  const roofs = new THREE.InstancedMesh(GEO.box, mat(0xffffff), bs.length);
  walls.castShadow = walls.receiveShadow = true;
  roofs.castShadow = true;

  const signs = [], tanks = [];
  bs.forEach((b, i) => {
    const cx = b.x + b.w / 2, cz = b.y + b.h / 2;
    m.compose(v.set(cx, b.height / 2, cz), q, s.set(b.w, b.height, b.h));
    walls.setMatrixAt(i, m);
    walls.setColorAt(i, col.setHex(b.color));

    m.compose(v.set(cx, b.height + 1.7, cz), q, s.set(b.w + 3, 3.4, b.h + 3));
    roofs.setMatrixAt(i, m);
    roofs.setColorAt(i, col.setHex(b.color).multiplyScalar(0.6));

    if (b.sign) signs.push({ cx, cz, b });
    if (b.tank) tanks.push({ cx, cz, b });
  });
  walls.instanceMatrix.needsUpdate = true;
  roofs.instanceMatrix.needsUpdate = true;
  if (walls.instanceColor) walls.instanceColor.needsUpdate = true;
  if (roofs.instanceColor) roofs.instanceColor.needsUpdate = true;
  g.add(walls, roofs);

  if (signs.length) {
    const signMesh = new THREE.InstancedMesh(GEO.box, mat(0xffffff), signs.length);
    signs.forEach((it, i) => {
      m.compose(v.set(it.cx, 21, it.cz), q, s.set(it.b.w + 2.5, 9, it.b.h + 2.5));
      signMesh.setMatrixAt(i, m);
      signMesh.setColorAt(i, col.setHex(it.b.sign));
    });
    signMesh.instanceMatrix.needsUpdate = true;
    if (signMesh.instanceColor) signMesh.instanceColor.needsUpdate = true;
    g.add(signMesh);
  }

  if (tanks.length) {
    const tankMesh = new THREE.InstancedMesh(GEO.cyl, mat(0x2f6f7a), tanks.length);
    tankMesh.castShadow = true;
    tanks.forEach((it, i) => {
      m.compose(v.set(it.cx + it.b.w * 0.26, it.b.height + 8, it.cz + it.b.h * 0.26), q, s.set(6, 9, 6));
      tankMesh.setMatrixAt(i, m);
    });
    tankMesh.instanceMatrix.needsUpdate = true;
    g.add(tankMesh);
  }

  const trees  = World.props.filter(p => p.kind === 'tree');
  const stalls = World.props.filter(p => p.kind === 'stall');
  const lamps  = World.props.filter(p => p.kind === 'lamp');

  if (trees.length) {
    const trunks = new THREE.InstancedMesh(GEO.cyl, mat(0x6b4c2f), trees.length);
    const leaves = new THREE.InstancedMesh(GEO.sph, mat(0xffffff), trees.length);
    leaves.castShadow = true;
    trees.forEach((p, i) => {
      m.compose(v.set(p.x, 10, p.y), q, s.set(2.4, 20, 2.4)); trunks.setMatrixAt(i, m);
      m.compose(v.set(p.x, 22 + p.r * 0.45, p.y), q, s.set(p.r * 1.2, p.r * 1.05, p.r * 1.2));
      leaves.setMatrixAt(i, m);
      leaves.setColorAt(i, col.setHex(i % 3 === 0 ? 0x3f6b34 : i % 3 === 1 ? 0x4d7f3c : 0x578a40));
    });
    trunks.instanceMatrix.needsUpdate = true;
    leaves.instanceMatrix.needsUpdate = true;
    if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true;
    g.add(trunks, leaves);
  }

  if (stalls.length) {
    const legs    = new THREE.InstancedMesh(GEO.box, mat(0x6b5334), stalls.length);
    const awnings = new THREE.InstancedMesh(GEO.box, mat(0xffffff), stalls.length);
    awnings.castShadow = true;
    stalls.forEach((p, i) => {
      q.setFromEuler(new THREE.Euler(0, p.rot || 0, 0));
      m.compose(v.set(p.x, 7, p.y), q, s.set(p.r * 1.9, 14, p.r * 1.4)); legs.setMatrixAt(i, m);
      m.compose(v.set(p.x, 17, p.y), q, s.set(p.r * 2.5, 3, p.r * 2.0)); awnings.setMatrixAt(i, m);
      awnings.setColorAt(i, col.setHex(p.color || 0xd95f43));
    });
    q.identity();
    legs.instanceMatrix.needsUpdate = true;
    awnings.instanceMatrix.needsUpdate = true;
    if (awnings.instanceColor) awnings.instanceColor.needsUpdate = true;
    g.add(legs, awnings);
  }

  if (lamps.length) {
    const poles = new THREE.InstancedMesh(GEO.cyl, mat(0x50545a), lamps.length);
    const heads = new THREE.InstancedMesh(GEO.box, flat(0xffe9b0), lamps.length);
    lamps.forEach((p, i) => {
      m.compose(v.set(p.x, 17, p.y), q, s.set(1.6, 34, 1.6)); poles.setMatrixAt(i, m);
      m.compose(v.set(p.x, 35, p.y), q, s.set(7, 2.2, 4)); heads.setMatrixAt(i, m);
    });
    poles.instanceMatrix.needsUpdate = true;
    heads.instanceMatrix.needsUpdate = true;
    g.add(poles, heads);
  }

  scene.add(g);
  return g;
}

/* ---------------------------- landmarks --------------------------------- */

function buildLandmarks(scene) {
  const g = new THREE.Group();

  for (const L of World.landmarks) {
    if (L.type === 'park') {
      const lawn = new THREE.Mesh(GEO.plane, mat(0x5f8443));
      lawn.rotation.x = -Math.PI / 2;
      lawn.position.set(L.x + L.w / 2, 0.12, L.y + L.h / 2);
      lawn.scale.set(L.w, L.h, 1);
      lawn.receiveShadow = true;
      g.add(lawn);
      for (const [dx, dz, sw, sh] of [[0, -L.h / 2, L.w, 2], [0, L.h / 2, L.w, 2],
                                      [-L.w / 2, 0, 2, L.h], [L.w / 2, 0, 2, L.h]]) {
        const rail = new THREE.Mesh(GEO.box, mat(0x8a7f66));
        rail.position.set(L.x + L.w / 2 + dx, 5, L.y + L.h / 2 + dz);
        rail.scale.set(sw, 10, sh);
        g.add(rail);
      }
    }

    if (L.type === 'clocktower') {
      const t = new THREE.Group();
      t.position.set(L.x, 0, L.y);
      const base = new THREE.Mesh(GEO.box, mat(0xb8836a));
      base.scale.set(54, 16, 54); base.position.y = 8; base.castShadow = true; t.add(base);
      const shaft = new THREE.Mesh(GEO.box, mat(0xc9926f));
      shaft.scale.set(34, 108, 34); shaft.position.y = 70; shaft.castShadow = true; t.add(shaft);
      for (const [dx, dz, ry] of [[17.6, 0, 0], [-17.6, 0, Math.PI], [0, 17.6, Math.PI / 2], [0, -17.6, -Math.PI / 2]]) {
        const face = new THREE.Mesh(GEO.cyl, flat(0xf6efdc));
        face.scale.set(11, 1.2, 11);
        face.rotation.set(Math.PI / 2, 0, 0);
        face.rotation.y = ry;
        face.position.set(dx, 112, dz);
        t.add(face);
        const hand = new THREE.Mesh(GEO.box, flat(0x2b2119));
        hand.scale.set(1.6, 9, 1.6);
        hand.position.set(dx * 1.07, 112, dz * 1.07);
        t.add(hand);
      }
      const cap = new THREE.Mesh(GEO.box, mat(0x9c6a4f));
      cap.scale.set(42, 8, 42); cap.position.y = 130; cap.castShadow = true; t.add(cap);
      const dome = new THREE.Mesh(GEO.sph, mat(0xd9a441));
      dome.scale.set(17, 20, 17); dome.position.y = 142; dome.castShadow = true; t.add(dome);
      const spike = new THREE.Mesh(GEO.cone, mat(0xd9a441));
      spike.scale.set(3, 16, 3); spike.position.y = 164; t.add(spike);
      g.add(t);
    }

    if (L.type === 'busstand') {
      const t = new THREE.Group();
      t.position.set(L.x, 0, L.y);
      const roof = new THREE.Mesh(GEO.box, mat(0x8d9aa6));
      roof.scale.set(L.w * 0.8, 4, L.h * 0.55); roof.position.y = 34; roof.castShadow = true; t.add(roof);
      for (let i = -2; i <= 2; i++) {
        for (const sd of [-1, 1]) {
          const pole = new THREE.Mesh(GEO.cyl, mat(0x6e7780));
          pole.scale.set(2.2, 34, 2.2);
          pole.position.set(i * L.w * 0.17, 17, sd * L.h * 0.24);
          t.add(pole);
        }
      }
      const wall = new THREE.Mesh(GEO.box, mat(0xc2b7a2));
      wall.scale.set(28, 26, L.h * 0.5); wall.position.y = 13; wall.castShadow = true; t.add(wall);

      const bus = new THREE.Group();
      bus.position.set(0, 0, L.h * 0.34);
      const body = new THREE.Mesh(GEO.box, mat(0x2f7d4f));
      body.scale.set(120, 34, 30); body.position.y = 26; body.castShadow = true; bus.add(body);
      const stripe = new THREE.Mesh(GEO.box, flat(0xf0e6cf));
      stripe.scale.set(121, 6, 31); stripe.position.y = 30; bus.add(stripe);
      for (const wx of [-42, 0, 42]) {
        for (const sd of [-1, 1]) {
          const w = new THREE.Mesh(GEO.cyl, mat(0x1c1a17));
          w.scale.set(9, 6, 9); w.rotation.x = Math.PI / 2; w.position.set(wx, 9, sd * 15); bus.add(w);
        }
      }
      t.add(bus);
      g.add(t);
    }

    if (L.type === 'gate') {
      const t = new THREE.Group();
      t.position.set(L.x, 0, L.y);
      t.rotation.y = L.rot;
      const half = L.span / 2 + 16;
      for (const sd of [-1, 1]) {
        const pillar = new THREE.Mesh(GEO.box, mat(0xc06a4a));
        pillar.scale.set(20, 74, 20); pillar.position.set(0, 37, sd * half);
        pillar.castShadow = true; t.add(pillar);
        const cap = new THREE.Mesh(GEO.sph, mat(0xd9a441));
        cap.scale.set(11, 12, 11); cap.position.set(0, 80, sd * half); t.add(cap);
      }
      const span = new THREE.Mesh(GEO.box, mat(0xc06a4a));
      span.scale.set(18, 20, half * 2 + 20); span.position.y = 84; span.castShadow = true; t.add(span);
      const band = new THREE.Mesh(GEO.box, flat(0xf0d79a));
      band.scale.set(19, 5, half * 2 + 21); band.position.y = 92; t.add(band);
      g.add(t);
    }
  }

  for (const p of World.ponds) {
    const water = new THREE.Mesh(new THREE.CircleGeometry(p.r, 28),
                                 mat(0x2f7f96, { transparent: true, opacity: 0.92 }));
    water.rotation.x = -Math.PI / 2;
    water.position.set(p.x, 0.5, p.y);
    g.add(water);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(p.r + 3, 3, 6, 28), mat(0xc9c3b2));
    rim.rotation.x = -Math.PI / 2;
    rim.position.set(p.x, 1.4, p.y);
    g.add(rim);
  }

  scene.add(g);
  return g;
}

function buildTemple(scene) {
  const g = new THREE.Group();
  g.position.set(TEMPLE.x, 0, TEMPLE.y);

  const plaza = new THREE.Mesh(new THREE.CircleGeometry(TEMPLE.calm - 8, 48), mat(0xe8e0cb));
  plaza.rotation.x = -Math.PI / 2;
  plaza.position.y = 0.2;
  plaza.receiveShadow = true;
  g.add(plaza);

  const water = new THREE.Mesh(new THREE.CircleGeometry(TEMPLE.water, 48),
                               mat(0x24708c, { transparent: true, opacity: 0.93 }));
  water.rotation.x = -Math.PI / 2;
  water.position.y = 0.5;
  g.add(water);

  const rim = new THREE.Mesh(new THREE.TorusGeometry(TEMPLE.water + 5, 5, 8, 56), mat(0xefe6d0));
  rim.rotation.x = -Math.PI / 2;
  rim.position.y = 1.8;
  rim.receiveShadow = true;
  g.add(rim);

  const gold = mat(0xe8a92c), bright = mat(0xffd964);

  const core = new THREE.Mesh(GEO.box, gold);
  core.scale.set(64, 44, 64); core.position.y = 22; core.castShadow = true; g.add(core);
  const upper = new THREE.Mesh(GEO.box, bright);
  upper.scale.set(46, 18, 46); upper.position.y = 51; upper.castShadow = true; g.add(upper);
  const dome = new THREE.Mesh(GEO.sph, bright);
  dome.scale.set(21, 17, 21); dome.position.y = 62; dome.castShadow = true; g.add(dome);
  const finial = new THREE.Mesh(GEO.cone, bright);
  finial.scale.set(4, 14, 4); finial.position.y = 84; g.add(finial);

  for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const c = new THREE.Mesh(GEO.sph, gold);
    c.scale.set(8, 9, 8); c.position.set(dx * 24, 49, dz * 24); c.castShadow = true; g.add(c);
  }

  const path = new THREE.Mesh(GEO.box, mat(0xefe6d0));
  path.scale.set(28, 3, TEMPLE.water);
  path.position.set(0, 1.4, -TEMPLE.water / 2 - 16);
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
  body.scale.set(19, 11, 12); body.position.y = 13; body.castShadow = true; g.add(body);
  const head = new THREE.Mesh(GEO.sph, mat(0xe8dfcd));
  head.scale.set(8, 7, 7); head.position.set(19, 16, 0); head.castShadow = true; g.add(head);
  for (const sd of [-1, 1]) {
    const horn = new THREE.Mesh(GEO.cone, mat(0xc9b48b));
    horn.scale.set(1.6, 6, 1.6); horn.position.set(21, 22, sd * 4); horn.rotation.z = -0.4; g.add(horn);
  }
  const patch = new THREE.Mesh(GEO.sph, mat(0x5b4a3a));
  patch.scale.set(7, 4.5, 8.5); patch.position.set(-4, 18, 0); g.add(patch);
  for (const [lx, lz] of [[10, 6], [10, -6], [-10, 6], [-10, -6]]) {
    const leg = new THREE.Mesh(GEO.cyl, mat(0xe0d6c2));
    leg.scale.set(2.4, 8, 2.4); leg.position.set(lx, 4, lz); g.add(leg);
  }
  const tail = new THREE.Mesh(GEO.cyl, mat(0xd8cdb8));
  tail.scale.set(1.2, 12, 1.2); tail.position.set(-19, 12, 0); tail.rotation.z = 0.5; g.add(tail);
  g.userData.tail = tail;
  return g;
}

function makeAutoMesh(color) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(GEO.box, mat(color));
  body.scale.set(34, 15, 22); body.position.y = 13; body.castShadow = true; g.add(body);
  const roof = new THREE.Mesh(GEO.box, mat(0x23201c));
  roof.scale.set(26, 12, 22); roof.position.set(-3, 26, 0); roof.castShadow = true; g.add(roof);
  const screen = new THREE.Mesh(GEO.box, mat(0xbfe4f5));
  screen.scale.set(2, 9, 17); screen.position.set(11, 26, 0); g.add(screen);
  for (const [wx, wz] of [[13, 0], [-11, 10], [-11, -10]]) {
    const w = new THREE.Mesh(GEO.cyl, mat(0x1c1a17));
    w.scale.set(6, 4, 6); w.rotation.x = Math.PI / 2; w.position.set(wx, 5, wz); g.add(w);
  }
  return g;
}

function makeAuntyMesh(saree) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(GEO.cone, mat(saree));
  body.scale.set(11, 26, 11); body.position.y = 13; body.castShadow = true; g.add(body);
  const head = new THREE.Mesh(GEO.sph, mat(0xc98a5e));
  head.scale.setScalar(6); head.position.y = 31; head.castShadow = true; g.add(head);
  const bun = new THREE.Mesh(GEO.sph, mat(0x241a14));
  bun.scale.setScalar(3.6); bun.position.set(-4, 33, 0); g.add(bun);

  const broom = new THREE.Group();
  const stick = new THREE.Mesh(GEO.cyl, mat(0x8a6b3f));
  stick.scale.set(1.2, 22, 1.2); stick.rotation.z = Math.PI / 2; stick.position.set(11, 0, 0); broom.add(stick);
  const bristles = new THREE.Mesh(GEO.cone, mat(0xd8b25c));
  bristles.scale.set(5, 10, 5); bristles.rotation.z = -Math.PI / 2; bristles.position.set(26, 0, 0); broom.add(bristles);
  broom.position.y = 24;
  broom.visible = false;
  g.add(broom);
  g.userData.broom = broom;
  return g;
}

/* A Royal Enfield Bullet, built facing +X. Teardrop tank, single-cylinder
   thumper, sprung saddle, chrome headlamp and that long right-side silencer.
   `turban` tints the rider so players can tell each other apart. */
function makeBullet(turban = 0xe6702f) {
  const g = new THREE.Group();
  const tilt = new THREE.Group();
  g.add(tilt);
  g.userData.tilt = tilt;

  const MAROON = mat(0x6e1f24), BLACK = mat(0x1b1917), CHROME = mat(0xc9ccd1), GOLD = mat(0xd9a441);

  const wheels = [];
  for (const wx of [23, -21]) {
    const w = new THREE.Group();
    w.position.set(wx, 12, 0);
    const tyre = new THREE.Mesh(GEO.cyl, BLACK);
    tyre.scale.set(12, 5, 12); tyre.rotation.x = Math.PI / 2; tyre.castShadow = true; w.add(tyre);
    const rim = new THREE.Mesh(GEO.cyl, CHROME);
    rim.scale.set(8.6, 5.4, 8.6); rim.rotation.x = Math.PI / 2; w.add(rim);
    const hub = new THREE.Mesh(GEO.cyl, CHROME);
    hub.scale.set(3.1, 6.2, 3.1); hub.rotation.x = Math.PI / 2; w.add(hub);
    for (let i = 0; i < 6; i++) {
      const sp = new THREE.Mesh(GEO.box, CHROME);
      sp.scale.set(16, 0.9, 0.9); sp.rotation.z = (i / 6) * Math.PI; w.add(sp);
    }
    tilt.add(w);
    wheels.push(w);
  }
  g.userData.wheels = wheels;

  for (const [mx, start] of [[23, Math.PI * 0.15], [-21, Math.PI * 0.05]]) {
    const guard = new THREE.Mesh(
      new THREE.CylinderGeometry(15, 15, 7, 14, 1, true, start, Math.PI * 0.7), MAROON);
    guard.rotation.x = Math.PI / 2;
    guard.position.set(mx, 12, 0);
    guard.castShadow = true;
    tilt.add(guard);
  }

  const spine = new THREE.Mesh(GEO.box, BLACK);
  spine.scale.set(40, 4, 7); spine.position.set(0, 20, 0); tilt.add(spine);
  const crank = new THREE.Mesh(GEO.box, BLACK);
  crank.scale.set(17, 13, 15); crank.position.set(1, 13, 0); crank.castShadow = true; tilt.add(crank);
  const barrel = new THREE.Mesh(GEO.box, BLACK);
  barrel.scale.set(10, 13, 12); barrel.position.set(4, 22, 0); barrel.rotation.z = -0.16;
  barrel.castShadow = true; tilt.add(barrel);
  for (let i = 0; i < 4; i++) {
    const fin = new THREE.Mesh(GEO.box, CHROME);
    fin.scale.set(12.5, 1, 14); fin.position.set(4 + i * 0.4, 18 + i * 3, 0); fin.rotation.z = -0.16;
    tilt.add(fin);
  }

  const tank = new THREE.Mesh(GEO.sph, MAROON);
  tank.scale.set(13, 8.5, 9.5); tank.position.set(3, 31, 0); tank.castShadow = true; tilt.add(tank);
  const stripe = new THREE.Mesh(GEO.sph, GOLD);
  stripe.scale.set(13.2, 2.2, 9.7); stripe.position.set(3, 31, 0); tilt.add(stripe);

  const saddle = new THREE.Mesh(GEO.box, BLACK);
  saddle.scale.set(19, 4.5, 11); saddle.position.set(-11, 30, 0); saddle.castShadow = true; tilt.add(saddle);
  const carrier = new THREE.Mesh(GEO.box, CHROME);
  carrier.scale.set(12, 1.4, 12); carrier.position.set(-24, 29, 0); tilt.add(carrier);

  for (const sd of [-1, 1]) {
    const fork = new THREE.Mesh(GEO.cyl, CHROME);
    fork.scale.set(1.6, 26, 1.6); fork.position.set(21, 24, sd * 4.5); fork.rotation.z = 0.2; tilt.add(fork);
  }
  const bars = new THREE.Mesh(GEO.cyl, CHROME);
  bars.scale.set(1.4, 24, 1.4); bars.rotation.x = Math.PI / 2; bars.position.set(17, 39, 0); tilt.add(bars);
  for (const sd of [-1, 1]) {
    const mir = new THREE.Mesh(GEO.sph, CHROME);
    mir.scale.set(1.2, 3, 3.6); mir.position.set(16, 45, sd * 10); tilt.add(mir);
  }
  const lamp = new THREE.Mesh(GEO.sph, CHROME);
  lamp.scale.setScalar(6.4); lamp.position.set(24, 34, 0); lamp.castShadow = true; tilt.add(lamp);
  const lens = new THREE.Mesh(GEO.cyl, flat(0xfff2c4));
  lens.scale.set(4.6, 1.4, 4.6); lens.rotation.z = Math.PI / 2; lens.position.set(29, 34, 0); tilt.add(lens);

  const pipe = new THREE.Mesh(GEO.cyl, CHROME);
  pipe.scale.set(2.1, 46, 2.1); pipe.rotation.z = Math.PI / 2; pipe.position.set(-6, 11, 8); tilt.add(pipe);
  const sil = new THREE.Mesh(GEO.cyl, CHROME);
  sil.scale.set(3.4, 20, 3.4); sil.rotation.z = Math.PI / 2; sil.position.set(-26, 11, 8);
  sil.castShadow = true; tilt.add(sil);

  const shirt = mat(0x3f7fa8);
  const torso = new THREE.Mesh(GEO.box, shirt);
  torso.scale.set(11, 17, 12); torso.position.set(-10, 42, 0); torso.castShadow = true; tilt.add(torso);
  for (const sd of [-1, 1]) {
    const arm = new THREE.Mesh(GEO.box, shirt);
    arm.scale.set(22, 4, 4); arm.position.set(2, 43, sd * 7); arm.rotation.z = 0.22; tilt.add(arm);
    const leg = new THREE.Mesh(GEO.box, mat(0x2f4858));
    leg.scale.set(6, 16, 6); leg.position.set(-6, 26, sd * 9); tilt.add(leg);
  }
  const head = new THREE.Mesh(GEO.sph, mat(0xc98a5e));
  head.scale.setScalar(5.4); head.position.set(-9, 55, 0); head.castShadow = true; tilt.add(head);
  const pagg = new THREE.Mesh(GEO.sph, mat(turban));
  pagg.scale.set(6.6, 5.6, 6.6); pagg.position.set(-9, 59.5, 0); pagg.castShadow = true; tilt.add(pagg);

  const tiffin = new THREE.Mesh(GEO.box, mat(0xf4b93c));
  tiffin.scale.set(12, 15, 12); tiffin.position.set(-24, 37, 0); tiffin.castShadow = true;
  tiffin.visible = false;
  tilt.add(tiffin);
  g.userData.tiffin = tiffin;

  return g;
}

function makeMarker() {
  const g = new THREE.Group();
  const beam = new THREE.Mesh(
    new THREE.CylinderGeometry(30, 30, 320, 20, 1, true),
    new THREE.MeshBasicMaterial({ color: 0x4ad4a0, transparent: true, opacity: 0.2,
                                  side: THREE.DoubleSide, depthWrite: false, fog: false }));
  beam.position.y = 160;
  g.add(beam);
  g.userData.beam = beam;

  const ring = new THREE.Mesh(new THREE.RingGeometry(30, 38, 32),
    new THREE.MeshBasicMaterial({ color: 0x4ad4a0, transparent: true, opacity: 0.85,
                                  side: THREE.DoubleSide, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.7;
  g.add(ring);
  g.userData.ring = ring;
  return g;
}

/* --------------------------- scene assembly ----------------------------- */

const SHARED = new Set(Object.values(GEO));

function disposeGroup(scene, group) {
  if (!group) return;
  scene.remove(group);
  group.traverse(o => {
    if (o.isMesh && o.geometry && !SHARED.has(o.geometry)) o.geometry.dispose();
  });
}

export function buildWorld() {
  const scene = R.scene;
  for (const key of ['ground', 'city', 'landmarks', 'temple', 'cows', 'autos',
                     'aunties', 'player', 'marker', 'dust', 'peers']) {
    disposeGroup(scene, R.groups[key]);
    R.groups[key] = null;
  }
  R.peerMeshes.clear();

  R.groups.ground    = buildGround(scene);
  R.groups.city      = buildCity(scene);
  R.groups.landmarks = buildLandmarks(scene);
  R.groups.temple    = buildTemple(scene);

  const cows = new THREE.Group();
  G.cows.forEach(() => cows.add(makeCowMesh()));
  scene.add(cows); R.groups.cows = cows;

  const autos = new THREE.Group();
  G.autos.forEach(v => autos.add(makeAutoMesh(v.color)));
  scene.add(autos); R.groups.autos = autos;

  const aunties = new THREE.Group();
  G.aunties.forEach(a => aunties.add(makeAuntyMesh(a.saree)));
  scene.add(aunties); R.groups.aunties = aunties;

  const player = makeBullet(G.me.colour || 0xe6702f);
  scene.add(player); R.groups.player = player;

  const peers = new THREE.Group();
  scene.add(peers); R.groups.peers = peers;

  const marker = makeMarker();
  scene.add(marker); R.groups.marker = marker;

  const dust = new THREE.InstancedMesh(GEO.sph,
    new THREE.MeshBasicMaterial({ color: 0xbfae86, transparent: true, opacity: 0.3, depthWrite: false }), 80);
  dust.count = 0;
  dust.frustumCulled = false;
  scene.add(dust); R.groups.dust = dust;

  const p = G.player;
  R.camPos.set(p.x - Math.cos(p.a) * 108, 46, p.y - Math.sin(p.a) * 108);
  R.camLook.set(p.x, 18, p.y);
}

/* ---------------------------- peer riders -------------------------------- */

function syncPeers(now) {
  const group = R.groups.peers;
  if (!group) return;

  for (const [id, peer] of G.peers) {
    let entry = R.peerMeshes.get(id);
    if (!entry) {
      const mesh = makeBullet(peer.colour);
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: nameTexture(peer.name, peer.colour), depthTest: false, transparent: true, fog: false,
      }));
      sprite.scale.set(58, 14.5, 1);
      sprite.position.y = 88;
      sprite.renderOrder = 10;
      mesh.add(sprite);
      group.add(mesh);
      entry = { mesh, sprite, name: peer.name };
      R.peerMeshes.set(id, entry);
    }
    if (entry.name !== peer.name) {
      entry.sprite.material.map.dispose();
      entry.sprite.material.map = nameTexture(peer.name, peer.colour);
      entry.name = peer.name;
    }

    const pose = peerPose(peer, now);
    entry.mesh.position.set(pose.x, 0, pose.y);
    entry.mesh.rotation.y = -pose.a;
    entry.mesh.userData.tiffin.visible = peer.carrying;
    const spin = (peer.speed / 12) * 0.016;
    for (const w of entry.mesh.userData.wheels) w.rotation.z -= spin;
  }

  for (const [id, entry] of R.peerMeshes) {
    if (G.peers.has(id)) continue;
    group.remove(entry.mesh);
    entry.sprite.material.map.dispose();
    entry.sprite.material.dispose();
    R.peerMeshes.delete(id);
  }
}

/* --------------------------- camera collision ---------------------------- */

/* Is this ground position inside something the camera would clip through?
   Only tall enough geometry counts — the camera flies at ~46 and should not
   be shoved forward by a single-storey shack it comfortably clears. */
function blocked(x, y, camY) {
  const pad = 10;
  for (const b of World.buildings) {
    if (b.height + 4 < camY) continue;
    if (x > b.x - pad && x < b.x + b.w + pad && y > b.y - pad && y < b.y + b.h + pad) return true;
  }
  for (const b of World.solids) {
    if (x > b.x - pad && x < b.x + b.w + pad && y > b.y - pad && y < b.y + b.h + pad) return true;
  }
  return false;
}

/* March back from the rider and stop short of any wall, so tight galis pull
   the camera in instead of putting it inside a building. */
function clearBack(px, py, a, want, camY) {
  const STEPS = 12;
  for (let i = STEPS; i >= 4; i--) {
    const d = want * (i / STEPS);
    if (!blocked(px - Math.cos(a) * d, py - Math.sin(a) * d, camY)) return d;
  }
  return want * (4 / STEPS);
}

/* ------------------------------ per frame ------------------------------- */

const _v = new THREE.Vector3(), _m = new THREE.Matrix4();
const _q = new THREE.Quaternion(), _s = new THREE.Vector3();

export function renderFrame(dt, now = performance.now()) {
  if (!R.ready || !G.player) return;
  const p = G.player;

  const pm = R.groups.player;
  pm.position.set(p.x, 0, p.y);
  pm.rotation.y = -p.a;
  const speedFrac = p.speed / CFG.maxSpeed;
  const tilt = pm.userData.tilt;
  tilt.rotation.x = clamp(-speedFrac * 0.05, -0.08, 0.08);
  tilt.rotation.z = Math.sin(p.wobble * 0.6) * 0.02;
  tilt.position.y = Math.sin(p.wobble * 2) * 0.4;
  pm.userData.tiffin.visible = p.carrying;

  // roll the wheels at road speed (12 is the wheel radius, so v/r is rad/sec)
  const spin = (p.speed / 12) * dt;
  for (const w of pm.userData.wheels) w.rotation.z -= spin;

  R.groups.cows.children.forEach((mesh, i) => {
    const c = G.cows[i]; if (!c) return;
    mesh.position.set(c.x, 0, c.y);
    mesh.rotation.y = -c.a;
    mesh.userData.tail.rotation.x = Math.sin(c.chew * 3) * 0.5;
  });

  R.groups.autos.children.forEach((mesh, i) => {
    const v = G.autos[i]; if (!v) return;
    mesh.position.set(v.x, 0, v.y);
    mesh.rotation.y = -(v.horiz ? (v.dir > 0 ? 0 : Math.PI) : (v.dir > 0 ? Math.PI / 2 : -Math.PI / 2));
  });

  R.groups.aunties.children.forEach((mesh, i) => {
    const a = G.aunties[i]; if (!a) return;
    mesh.position.set(a.x, a.speed > 0 ? Math.abs(Math.sin(a.bob)) * 1.6 : 0, a.y);
    mesh.rotation.y = -a.a;
    const angry = a.anger > 0.15;
    mesh.userData.broom.visible = angry;
    if (angry) mesh.userData.broom.rotation.z = Math.sin(G.t * 18) * 0.6;
  });

  syncPeers(now);

  const mk = R.groups.marker;
  if (G.job) {
    const t = G.job.stage === 'pickup' ? G.job.from : G.job.to;
    const col = G.job.stage === 'pickup' ? 0x4ad4a0 : 0xe3557f;
    mk.visible = true;
    mk.position.set(t.x, 0, t.y);
    mk.userData.beam.material.color.setHex(col);
    mk.userData.ring.material.color.setHex(col);
    mk.userData.ring.scale.setScalar(1 + Math.sin(G.t * 4) * 0.1);
    mk.userData.beam.material.opacity = 0.14 + Math.sin(G.t * 4) * 0.05;
  } else {
    mk.visible = false;
  }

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
  const high = 46 + Math.abs(speedFrac) * 12;
  const back = clearBack(p.x, p.y, p.a, 108 + Math.abs(speedFrac) * 34, high);
  const wantX = p.x - Math.cos(p.a) * back;
  const wantZ = p.y - Math.sin(p.a) * back;

  // snap in fast when a wall intrudes, ease out gently when it clears
  const tooClose = Math.hypot(R.camPos.x - p.x, R.camPos.z - p.y) > back + 12;
  const k = tooClose ? 1 - Math.pow(0.000002, dt) : 1 - Math.pow(0.0016, dt);
  R.camPos.x += (wantX - R.camPos.x) * k;
  R.camPos.z += (wantZ - R.camPos.z) * k;
  R.camPos.y += (high - R.camPos.y) * k;

  R.camLook.x += (p.x + Math.cos(p.a) * 58 - R.camLook.x) * k;
  R.camLook.z += (p.y + Math.sin(p.a) * 58 - R.camLook.z) * k;
  R.camLook.y += (18 - R.camLook.y) * k;

  R.camera.position.copy(R.camPos);
  if (G.shake > 0) {
    R.camera.position.x += (Math.random() - 0.5) * G.shake * 0.6;
    R.camera.position.y += (Math.random() - 0.5) * G.shake * 0.4;
    R.camera.position.z += (Math.random() - 0.5) * G.shake * 0.6;
  }
  R.camera.lookAt(R.camLook);
  R.sky.position.copy(R.camera.position);

  const wantFov = 62 + Math.abs(speedFrac) * 9;
  R.camera.fov += (wantFov - R.camera.fov) * k;
  R.camera.updateProjectionMatrix();

  R.sun.position.set(p.x + 200, 360, p.y + 140);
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
