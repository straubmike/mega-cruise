import * as THREE from 'three';
import { isGlassWall, isSlantedWall, WallSegment } from '@/core/DeckManager';
import { slantedPanelEnds } from '@/systems/WallPanels';

export interface RailGap { minX: number; maxX: number; minZ: number; maxZ: number }

/** Glazing replaces the adjacent outer rail, including the deck's small side overhang. */
export function glazingRailGaps(walls: readonly WallSegment[]): RailGap[] {
  const keys = new Set(walls.filter((wall) => isSlantedWall(wall.style)).map((wall) => `${wall.x},${wall.y},${wall.edge}`));
  return walls.filter((wall) => isGlassWall(wall.style)).flatMap((wall) => {
    const x = wall.x + (wall.edge === 1 ? 0.5 : wall.edge === 3 ? -0.5 : 0);
    const z = wall.y + (wall.edge === 2 ? 0.5 : wall.edge === 0 ? -0.5 : 0);
    const horizontal = wall.edge === 0 || wall.edge === 2;
    const gaps = [{ minX: x - (horizontal ? 0.5 : 0.25), maxX: x + (horizontal ? 0.5 : 0.25),
      minZ: z - (horizontal ? 0.25 : 0.5), maxZ: z + (horizontal ? 0.25 : 0.5) }];
    if (isSlantedWall(wall.style)) {
      const ends = slantedPanelEnds(wall, keys);
      const [nx, nz] = [[0, -1], [1, 0], [0, 1], [-1, 0]][wall.edge];
      for (const side of [-1, 1]) {
        if (!(side < 0 ? ends.left : ends.right)) continue;
        const cx = x + nz * side * 0.5, cz = z - nx * side * 0.5;
        // The glass end returns one full cell inward; remove the rail beside that return too.
        const fromX = cx - nx, fromZ = cz - nz, toX = cx + nx * 0.25, toZ = cz + nz * 0.25;
        gaps.push({ minX: Math.min(fromX, toX) - Math.abs(nz) * 0.25, maxX: Math.max(fromX, toX) + Math.abs(nz) * 0.25,
          minZ: Math.min(fromZ, toZ) - Math.abs(nx) * 0.25, maxZ: Math.max(fromZ, toZ) + Math.abs(nx) * 0.25 });
      }
    }
    return gaps;
  });
}

/** Subtract exact gate/glazing spans rather than dropping whole railing sections. */
export function visibleRailSegments(from: THREE.Vector2, to: THREE.Vector2, gaps: readonly RailGap[]): [THREE.Vector2, THREE.Vector2][] {
  let intervals = [[0, 1]];
  for (const gap of gaps) {
    let low = 0, high = 1;
    for (const [start, end, min, max] of [[from.x, to.x, gap.minX, gap.maxX], [from.y, to.y, gap.minZ, gap.maxZ]]) {
      const delta = end - start;
      if (Math.abs(delta) < 1e-8) {
        if (start < min || start > max) { high = -1; break; }
      } else {
        const a = (min - start) / delta, b = (max - start) / delta;
        low = Math.max(low, Math.min(a, b)); high = Math.min(high, Math.max(a, b));
      }
    }
    if (high <= low) continue;
    intervals = intervals.flatMap(([a, b]) => {
      if (high <= a || low >= b) return [[a, b]];
      const remaining: number[][] = [];
      if (a < low) remaining.push([a, low]);
      if (high < b) remaining.push([high, b]);
      return remaining;
    });
  }
  return intervals.map(([a, b]) => [from.clone().lerp(to, a), from.clone().lerp(to, b)]);
}
