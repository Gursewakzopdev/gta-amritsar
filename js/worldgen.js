/* ==========================================================================
   City generation — deterministic from a seed.

   The map is a grid, but not a uniform one. Roads come in three widths, and
   each block is assigned a DISTRICT by its ring-distance from Harmandir
   Sahib, which drives how tall/dense/colourful its buildings are. Landmarks
   sit on reserved blocks so they never collide with generated buildings.

   Everything here is planar (x, y). The renderer maps y -> z.
   ========================================================================== */
'use strict';

import { makeRng } from './rng.js';

export const WORLD = { size: 3600, gap: 400 };
WORLD.lanes = Math.round(WORLD.size / WORLD.gap);      // 9 blocks, 10 road lines

export const TEMPLE = { x: 1800, y: 1800, water: 150, calm: 275 };

/* Road hierarchy. The ring road bounds the city, avenues are every third
   line, everything else is an ordinary street. */
export const ROADW = { ring: 138, avenue: 116, street: 78 };

export function roadWidth(i) {
  if (i <= 0 || i >= WORLD.lanes) return ROADW.ring;
  return i % 3 === 0 ? ROADW.avenue : ROADW.street;
}

export const isAvenue = i => i > 0 && i < WORLD.lanes && i % 3 === 0;
export const isRing   = i => i <= 0 || i >= WORLD.lanes;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/* Nearest road line index for a coordinate. */
export const laneIndex = v => clamp(Math.round(v / WORLD.gap), 0, WORLD.lanes);

export function onRoad(x, y) {
  const i = laneIndex(x), j = laneIndex(y);
  return Math.abs(x - i * WORLD.gap) < roadWidth(i) / 2
      || Math.abs(y - j * WORLD.gap) < roadWidth(j) / 2;
}

/* Ring distance from the temple block, in blocks — this is the district. */
const CENTRE_BLOCK = 4;                                  // temple sits on (4,4)
export function districtOf(bx, by) {
  const d = Math.max(Math.abs(bx - CENTRE_BLOCK), Math.abs(by - CENTRE_BLOCK));
  if (d === 0) return 'temple';
  if (d === 1) return 'oldcity';
  if (d === 2) return 'bazaar';
  if (d === 3) return 'residential';
  return 'outskirts';
}

/* Per-district look. Heights are in world units; a storey is ~26. */
const STYLE = {
  oldcity: {
    palette: [0xc9743f, 0xb7523f, 0xa8623c, 0xc2953c, 0x9c5a72, 0xb8674a],
    grid: [2, 2], height: [78, 148], fill: 0.94, margin: [4, 9],
    trees: 0.1, stalls: 0.3,
  },
  bazaar: {
    palette: [0xd9843f, 0xe0a53c, 0x4f9a8c, 0xd4574f, 0xc96f9c, 0xe0b455],
    grid: [2, 2], height: [30, 62], fill: 0.86, margin: [7, 14],
    trees: 0.2, stalls: 1.0,
  },
  residential: {
    palette: [0xd8bb8a, 0xbfa9c9, 0x9fbfa8, 0xd6a48f, 0xc2b48a, 0xb9c4d4],
    grid: [1, 2], height: [34, 78], fill: 0.72, margin: [12, 24],
    trees: 0.75, stalls: 0.12,
  },
  outskirts: {
    palette: [0xb3a888, 0xa89b7d, 0xc0b596, 0x98a184],
    grid: [1, 1], height: [26, 46], fill: 0.4, margin: [22, 46],
    trees: 0.9, stalls: 0.05,
  },
};

/* Blocks reserved for landmarks — no generated buildings go here. */
const RESERVED = {
  '2,6': 'park',
  '7,3': 'busstand',
  '6,6': 'clocktower',
  '1,2': 'park',
};

export function generate(seed) {
  const rng = makeRng(seed);
  const g = WORLD.gap, lanes = WORLD.lanes;

  const buildings = [];      // {x,y,w,h,height,color,district}  solid + drawn
  const solids = [];         // {x,y,w,h}                         solid, not drawn
  const props = [];          // trees / stalls / lamps
  const ponds = [];          // {x,y,r} solid circles
  const landmarks = [];      // {type,x,y,rot,...} bespoke meshes

  for (let bx = 0; bx < lanes; bx++) {
    for (let by = 0; by < lanes; by++) {
      const district = districtOf(bx, by);

      // block interior, inset by each bounding road's own half-width
      const x0 = bx * g + roadWidth(bx) / 2 + 10;
      const x1 = (bx + 1) * g - roadWidth(bx + 1) / 2 - 10;
      const y0 = by * g + roadWidth(by) / 2 + 10;
      const y1 = (by + 1) * g - roadWidth(by + 1) / 2 - 10;
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;

      if (district === 'temple') { placeTemplePrecinct(rng, props); continue; }

      const reserved = RESERVED[bx + ',' + by];
      if (reserved) {
        placeLandmark(reserved, rng, { x0, x1, y0, y1, cx, cy }, landmarks, solids, props, ponds);
        continue;
      }

      const st = STYLE[district];
      const [cols, rows] = [rng.int(st.grid[0], st.grid[1]), rng.int(st.grid[0], st.grid[1])];
      const cw = (x1 - x0) / cols, ch = (y1 - y0) / rows;

      for (let i = 0; i < cols; i++) {
        for (let j = 0; j < rows; j++) {
          if (!rng.chance(st.fill)) continue;
          const m = rng(st.margin[0], st.margin[1]);
          const b = {
            x: x0 + i * cw + m,
            y: y0 + j * ch + m,
            w: cw - m * 2,
            h: ch - m * 2,
            height: rng(st.height[0], st.height[1]),
            color: rng.pick(st.palette),
            district,
            // a signboard band over the ground floor, bazaar-style
            sign: district === 'bazaar' || (district === 'oldcity' && rng.chance(0.5))
              ? rng.pick([0xe94f37, 0x2e8b57, 0x1f6feb, 0xf0a202, 0x8e44ad]) : 0,
            tank: rng.chance(district === 'outskirts' ? 0.15 : 0.55),
            seed: rng(),
          };
          if (b.w > 24 && b.h > 24) buildings.push(b);
        }
      }

      // courtyard greenery and market stalls, weighted per district
      const treeN = Math.round(st.trees * rng.int(1, 4));
      for (let k = 0; k < treeN; k++) {
        const p = { x: rng(x0, x1), y: rng(y0, y1), kind: 'tree', r: rng(9, 15), rot: rng(0, 6.28) };
        if (!hits(buildings, p.x, p.y, p.r)) props.push(p);
      }
      const stallN = Math.round(st.stalls * rng.int(1, 3));
      for (let k = 0; k < stallN; k++) {
        // stalls hug the kerb, where the customers are
        const side = rng.chance(0.5);
        const p = side
          ? { x: rng(x0, x1), y: rng.chance(0.5) ? y0 - 6 : y1 + 6 }
          : { x: rng.chance(0.5) ? x0 - 6 : x1 + 6, y: rng(y0, y1) };
        p.kind = 'stall'; p.r = rng(9, 13); p.rot = side ? 0 : Math.PI / 2;
        p.color = rng.pick([0xd95f43, 0xf4b93c, 0x3f9c7c, 0xc9518a]);
        if (!hits(buildings, p.x, p.y, p.r)) props.push(p);
      }
    }
  }

  // street lamps down every avenue and the ring road
  for (let i = 0; i <= lanes; i++) {
    if (!isAvenue(i) && !isRing(i)) continue;
    const off = roadWidth(i) / 2 + 9;
    for (let s = 0; s < WORLD.size; s += 150) {
      props.push({ x: i * g - off, y: s, kind: 'lamp', r: 3, rot: 0 });
      props.push({ x: s, y: i * g + off, kind: 'lamp', r: 3, rot: Math.PI / 2 });
    }
  }

  // Hall Gate — the arch straddles an avenue, pillars clear of the tarmac
  landmarks.push({ type: 'gate', x: 3 * g, y: 1000, rot: Math.PI / 2, span: ROADW.avenue });

  return { seed, buildings, solids, props, ponds, landmarks, lanes };
}

function hits(buildings, x, y, r) {
  for (const b of buildings) {
    if (x > b.x - r && x < b.x + b.w + r && y > b.y - r && y < b.y + b.h + r) return true;
  }
  return false;
}

/* The temple block itself: a marble plaza ringed with a few stalls. */
function placeTemplePrecinct(rng, props) {
  for (let k = 0; k < 7; k++) {
    const a = rng(0, Math.PI * 2);
    const d = TEMPLE.calm - rng(14, 40);
    props.push({
      x: TEMPLE.x + Math.cos(a) * d,
      y: TEMPLE.y + Math.sin(a) * d,
      kind: rng.chance(0.6) ? 'tree' : 'stall',
      r: rng(9, 13), rot: a,
      color: 0xe0b455,
    });
  }
}

function placeLandmark(type, rng, box, landmarks, solids, props, ponds) {
  const { x0, x1, y0, y1, cx, cy } = box;

  if (type === 'park') {
    landmarks.push({ type: 'park', x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    ponds.push({ x: cx, y: cy, r: Math.min(x1 - x0, y1 - y0) * 0.22 });
    for (let k = 0; k < 16; k++) {
      const p = { x: rng(x0 + 8, x1 - 8), y: rng(y0 + 8, y1 - 8), kind: 'tree', r: rng(11, 18), rot: rng(0, 6.28) };
      const d = Math.hypot(p.x - cx, p.y - cy);
      if (d > ponds[ponds.length - 1].r + 18) props.push(p);
    }
    return;
  }

  if (type === 'busstand') {
    landmarks.push({ type: 'busstand', x: cx, y: cy, w: x1 - x0, h: y1 - y0 });
    // the canopy's supporting wall is solid; the shelter itself is not
    solids.push({ x: cx - 14, y: y0 + 10, w: 28, h: y1 - y0 - 20 });
    return;
  }

  if (type === 'clocktower') {
    landmarks.push({ type: 'clocktower', x: cx, y: cy });
    solids.push({ x: cx - 26, y: cy - 26, w: 52, h: 52 });
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      props.push({ x: cx + Math.cos(a) * 78, y: cy + Math.sin(a) * 78, kind: 'tree', r: rng(9, 13), rot: a });
    }
    return;
  }
}
