import { ROOM_CATALOG } from '@/sim/data/catalog';
import { OverlayMode, RoomEnvInfo, RoomInstance } from '@/sim/types';

export type WallChecker = (x: number, y: number, edge: 0 | 1 | 2 | 3, z: number) => boolean;

export interface DeckOverlayData {
  width: number;
  height: number;
  z: number;
  /** 0..100 Ocean View & Prestige score per tile (index = y * width + x). */
  oceanView: number[];
  /** 0..100 Noise dB per tile (index = y * width + x). */
  noise: number[];
  /** 0..100 Hygiene/Freshness per tile (100 = sparkling fresh, 0 = biohazard stink). */
  hygiene: number[];
  /** Per-room rolled-up environmental metrics (Ocean View fare bonus, Noise penalty, Hygiene). */
  roomEnv: Record<string, RoomEnvInfo>;
}

const NOISE_SOURCE_DB: Partial<Record<string, number>> = {
  theater: 96,
  pool: 78,
  swimming_pool: 78,
  waterslide: 82,
  slots: 72,
  blackjack: 68,
  buffet: 54,
  cocktail_bar: 58,
  snack: 46,
  restaurant: 34,
  brig: 36,
};

const DIRS: { dx: number; dy: number; edge: 0 | 1 | 2 | 3 }[] = [
  { dx: 0, dy: -1, edge: 0 },
  { dx: 1, dy: 0, edge: 1 },
  { dx: 0, dy: 1, edge: 2 },
  { dx: -1, dy: 0, edge: 3 },
];

/**
 * Pure-TS Oxygen-Not-Included-style environmental field solver for a cruise deck:
 * - Ocean View & Prestige: perimeter hull windows + upper deck altitude bonus!
 * - Noise (dB): radiates from Casinos/Theaters/Pools/Food; walls dampen -42 dB!
 * - Hygiene / Smell: radiates from dirty/clogged Heads & greasy Food; walls dampen -44!
 */
export function computeDeckOverlayData(
  width: number,
  height: number,
  z: number,
  roomsOnDeck: RoomInstance[],
  hasWall: WallChecker,
  /** Extra foot-traffic noise seeds (boarding + player stairs). */
  accessCells: { x: number; y: number }[] = []
): DeckOverlayData {
  const total = width * height;
  const idx = (x: number, y: number) => y * width + x;

  const roomAtCell = new Array<RoomInstance | undefined>(total);
  for (const r of roomsOnDeck) {
    for (const c of r.cells) {
      if (c.x >= 0 && c.y >= 0 && c.x < width && c.y < height) {
        roomAtCell[idx(c.x, c.y)] = r;
      }
    }
  }

  // ── 1. OCEAN VIEW & PRESTIGE (0..100) ───────────────────────────────────────────
  const oceanView = new Array<number>(total).fill(22);
  const deckBonus = Math.min(20, z * 10);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const onXEdge = x === 0 || x === width - 1;
      const onYEdge = y === 0 || y === height - 1;
      let score = 22;
      if (onXEdge && onYEdge) {
        score = Math.min(100, 92 + deckBonus); // Corner panoramic ocean view!
      } else if (onXEdge || onYEdge) {
        score = Math.min(100, 78 + deckBonus); // Exterior porthole / balcony view!
      } else {
        score = Math.min(45, 22 + Math.floor(deckBonus * 0.4)); // Windowless interior core
      }
      oceanView[idx(x, y)] = score;
    }
  }
  // Pool & Deluxe Suites radiate +10 prestige to immediate neighbors
  for (const r of roomsOnDeck) {
    if (r.typeId !== 'pool' && r.typeId !== 'swimming_pool' && r.typeId !== 'deluxe_cabin' && r.typeId !== 'restaurant') continue;
    for (const c of r.cells) {
      for (const d of DIRS) {
        const nx = c.x + d.dx;
        const ny = c.y + d.dy;
        if (nx >= 0 && ny >= 0 && nx < width && ny < height) {
          oceanView[idx(nx, ny)] = Math.min(100, oceanView[idx(nx, ny)] + 8);
        }
      }
    }
  }

  // ── 2. NOISE PROPAGATION (0..100 dB, walls dampen -42 dB!) ─────────────────────
  const noise = new Array<number>(total).fill(10);
  const noiseQueue: { x: number; y: number; val: number }[] = [];

  // Boarding Gangway / Stairs foot traffic baseline noise
  const seeds =
    accessCells.length > 0
      ? accessCells
      : z === 0 && width > 0 && height > 0
        ? [{ x: Math.floor(width / 2), y: 0 }]
        : [];
  for (const seed of seeds) {
    if (seed.x < 0 || seed.y < 0 || seed.x >= width || seed.y >= height) continue;
    noise[idx(seed.x, seed.y)] = Math.max(noise[idx(seed.x, seed.y)], 36);
    noiseQueue.push({ x: seed.x, y: seed.y, val: 36 });
  }

  for (const r of roomsOnDeck) {
    const src = NOISE_SOURCE_DB[r.typeId] ?? 0;
    if (src <= 0) continue;
    for (const c of r.cells) {
      if (c.x < 0 || c.y < 0 || c.x >= width || c.y >= height) continue;
      const i = idx(c.x, c.y);
      if (src > noise[i]) {
        noise[i] = src;
        noiseQueue.push({ x: c.x, y: c.y, val: src });
      }
    }
  }

  propagateField(noise, noiseQueue, width, height, z, hasWall, 18, 42);

  // ── 3. HYGIENE / ODOR PROPAGATION (100 = fresh, 0 = biohazard stink) ───────────
  const stink = new Array<number>(total).fill(0);
  const stinkQueue: { x: number; y: number; val: number }[] = [];

  for (const r of roomsOnDeck) {
    // Crew cabins never generate dirt / odor.
    if (r.typeId === 'staff_cabin') continue;
    let emit = 0;
    if (r.typeId === 'toilet') {
      emit = r.broken ? 95 : r.cleanliness < 55 ? 62 : 26;
    } else if (r.typeId === 'buffet' || r.typeId === 'snack' || r.typeId === 'cocktail_bar') {
      emit = r.broken ? 85 : r.cleanliness < 60 ? 52 : 16;
    } else if (r.cleanliness < 50) {
      emit = Math.round((60 - r.cleanliness) * 1.1);
    }
    if (emit <= 0) continue;
    for (const c of r.cells) {
      if (c.x < 0 || c.y < 0 || c.x >= width || c.y >= height) continue;
      const i = idx(c.x, c.y);
      if (emit > stink[i]) {
        stink[i] = emit;
        stinkQueue.push({ x: c.x, y: c.y, val: emit });
      }
    }
  }

  propagateField(stink, stinkQueue, width, height, z, hasWall, 22, 44);

  const hygiene = new Array<number>(total);
  for (let i = 0; i < total; i++) {
    const r = roomAtCell[i];
    const roomClean = r ? r.cleanliness : 100;
    hygiene[i] = Math.max(0, Math.min(100, Math.round(Math.min(roomClean, 100 - stink[i]))));
  }

  // ── 4. ROLL UP PER-ROOM ENVIRONMENTAL BONUSES & PENALTIES ──────────────────────
  const roomEnv: Record<string, RoomEnvInfo> = {};
  for (const r of roomsOnDeck) {
    const def = ROOM_CATALOG[r.typeId];
    let maxView = 0;
    let noiseSum = 0;
    let hygSum = 0;
    let count = 0;
    let touchesHull = false;

    for (const c of r.cells) {
      if (c.x < 0 || c.y < 0 || c.x >= width || c.y >= height) continue;
      const i = idx(c.x, c.y);
      if (c.x === 0 || c.y === 0 || c.x === width - 1 || c.y === height - 1) touchesHull = true;
      maxView = Math.max(maxView, oceanView[i]);
      noiseSum += noise[i];
      hygSum += hygiene[i];
      count++;
    }

    const avgNoise = count > 0 ? Math.round(noiseSum / count) : 10;
    const avgHygiene = count > 0 ? Math.round(hygSum / count) : 100;
    const hasOceanView = touchesHull;
    // Ocean View grants +15% Cabin Fare (+10% per upper deck, capped +35%)
    const fareViewBonusPct =
      def.category === 'cabin' && hasOceanView ? 15 + Math.min(20, z * 10) : 0;
    // Noisy cabins (exposed to >= 44 dB from nearby Casino/Theater/Pool) take comfort penalty!
    const isNoisy = def.category === 'cabin' && avgNoise >= 44;
    const isSmelly = def.category !== 'utility' && def.category !== 'hallway' && avgHygiene < 68;

    roomEnv[r.id] = {
      roomId: r.id,
      hasOceanView,
      oceanViewScore: maxView,
      fareViewBonusPct,
      noiseDb: avgNoise,
      isNoisy,
      hygieneScore: avgHygiene,
      isSmelly,
    };
  }

  return { width, height, z, oceanView, noise, hygiene, roomEnv };
}

function propagateField(
  grid: number[],
  queue: { x: number; y: number; val: number }[],
  width: number,
  height: number,
  z: number,
  hasWall: WallChecker,
  openDecay: number,
  wallDecay: number
): void {
  const idx = (x: number, y: number) => y * width + x;
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    if (cur.val < grid[idx(cur.x, cur.y)]) continue;
    for (const d of DIRS) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const blocked = hasWall(cur.x, cur.y, d.edge, z);
      const nextVal = cur.val - (blocked ? wallDecay : openDecay);
      if (nextVal <= 12) continue;
      const ni = idx(nx, ny);
      if (nextVal > grid[ni]) {
        grid[ni] = nextVal;
        queue.push({ x: nx, y: ny, val: nextVal });
      }
    }
  }
}

/** Map a 0..100 tile metric into a crisp Oxygen-Not-Included-style RGB hex + alpha. */
export function getOverlayTileStyle(
  mode: OverlayMode,
  value: number
): { color: number; alpha: number } {
  if (mode === 'view') {
    if (value >= 90) return { color: 0x26e6c8, alpha: 0.52 }; // Panoramic ocean suite
    if (value >= 72) return { color: 0x38bdf8, alpha: 0.44 }; // Ocean view hull edge
    if (value >= 40) return { color: 0x64748b, alpha: 0.28 };
    return { color: 0x334155, alpha: 0.46 }; // Inside windowless core
  }
  if (mode === 'noise') {
    if (value >= 70) return { color: 0xff3d5a, alpha: 0.58 }; // LOUD!
    if (value >= 45) return { color: 0xff9f43, alpha: 0.48 }; // Noisy for cabins
    if (value >= 28) return { color: 0xfacc15, alpha: 0.30 }; // Mild bustle
    return { color: 0x22c55e, alpha: 0.22 }; // Quiet
  }
  if (mode === 'hygiene') {
    if (value < 40) return { color: 0x84cc16, alpha: 0.62 }; // Biohazard green-yellow stink!
    if (value < 68) return { color: 0xf59e0b, alpha: 0.45 }; // Odorous
    if (value < 85) return { color: 0x38bdf8, alpha: 0.24 };
    return { color: 0x22d3ee, alpha: 0.20 }; // Fresh ocean air
  }
  return { color: 0x000000, alpha: 0 };
}
