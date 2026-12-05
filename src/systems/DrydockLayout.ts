import { bowLength } from '@/systems/ShipHull';

export interface DockRect { minX: number; minZ: number; maxX: number; maxZ: number }
export interface DockLock { centerZ: number; width: number; outerX: number }
export const DRYDOCK_DETAIL_SCALE = 0.68;

/** Two long drained berths, each closed by a single outside sea gate. */
export function createDrydockLayout(width: number, height: number) {
  const yardStartX = -8;
  const left = yardStartX - Math.max(18, width + 6);
  const right = width + Math.max(8, bowLength(height) + 2.1);
  const back = height + 3.6;
  const front = -5.5;
  const secondCenter = -Math.max(12, height + 5) - 5 - Math.max(24, height * 2 + 10) / 2;
  const secondBack = secondCenter + (height + 9.5) / 2;
  const secondFront = secondCenter - (height + 9.5) / 2;
  const coast = left;
  const shipOffsetX = (left + right - (-1.85 + width + bowLength(height))) / 2;
  const extent = 768;
  const basins: DockRect[] = [
    { minX: left, minZ: front, maxX: right, maxZ: back },
    { minX: left, minZ: secondFront, maxX: right, maxZ: secondBack },
  ];
  const locks: DockLock[] = [
    { centerZ: (height - 1) / 2, width: height + 5, outerX: coast },
    { centerZ: secondCenter, width: height + 5, outerX: coast },
  ];
  const land: DockRect[] = [
    { minX: coast, minZ: back, maxX: extent, maxZ: extent },
    { minX: right, minZ: secondFront, maxX: extent, maxZ: back },
    { minX: coast, minZ: -extent, maxX: extent, maxZ: secondFront },
    { minX: left, minZ: secondBack, maxX: right, maxZ: front },
  ];
  return { left, right, back, front, secondBack, secondFront, coast, yardStartX, shipOffsetX, basins, locks, land };
}
