/* ==========================================================================
   Seeded pseudo-random numbers.

   Multiplayer needs every client to generate BYTE-IDENTICAL cities from the
   seed the server hands out — with Math.random() each player would drive
   around their own private Amritsar and nothing would line up. mulberry32 is
   tiny, fast and deterministic across engines.
   ========================================================================== */
'use strict';

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* A small bundle of the helpers world generation actually reaches for, all
   drawing from one deterministic stream. */
export function makeRng(seed) {
  const r = mulberry32(seed);
  const f = (a = 1, b) => (b === undefined ? r() * a : a + r() * (b - a));
  f.int = (a, b) => Math.floor(a + r() * (b - a + 1));
  f.pick = arr => arr[Math.floor(r() * arr.length)];
  f.chance = p => r() < p;
  f.raw = r;
  return f;
}

/* Turn an arbitrary string into a 32-bit seed (FNV-1a). */
export function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}
