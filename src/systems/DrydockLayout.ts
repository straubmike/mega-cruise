import { bowLength } from '@/systems/ShipHull';
import type { FleetShip } from '@/sim/types';
import { deckWidth } from '@/sim/DeckLayout';

export interface DockRect { minX: number; minZ: number; maxX: number; maxZ: number }
export interface DockLock { centerZ: number; width: number; outerX: number }
export const DRYDOCK_DETAIL_SCALE = 0.68;
export const DRYDOCK_BERTH_GAP = 8;

/** Expand the existing repair yard with one outside sea gate per berth. */
export function createDrydockLayout(width: number, height: number, berthCount = 2) {
  const yardStartX = -8;
  const left = yardStartX - Math.max(18, width + 6);
  const right = width + Math.max(8, bowLength(height) + 2.1);
  const back = height + 3.6;
  const front = -5.5;
  const secondBack = front - DRYDOCK_BERTH_GAP;
  const secondFront = secondBack - (height + 9.5);
  const secondCenter = (secondFront + secondBack) / 2;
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
  for (let i = 2; i < berthCount; i++) {
    const maxZ = basins[i - 1].minZ - DRYDOCK_BERTH_GAP;
    const minZ = maxZ - (height + 9.5);
    basins.push({ minX: left, minZ, maxX: right, maxZ });
    locks.push({ centerZ: (minZ + maxZ) / 2, width: height + 5, outerX: coast });
  }
  const lastFront = basins[basins.length - 1].minZ;
  const land: DockRect[] = [
    { minX: coast, minZ: back, maxX: extent, maxZ: extent },
    { minX: right, minZ: lastFront, maxX: extent, maxZ: back },
    { minX: coast, minZ: Math.min(-extent, lastFront - 80), maxX: extent, maxZ: lastFront },
  ];
  for (let i = 1; i < basins.length; i++) {
    land.push({ minX: left, minZ: basins[i].maxZ, maxX: right, maxZ: basins[i - 1].minZ });
  }
  return { left, right, back, front, secondBack, secondFront, coast, yardStartX, shipOffsetX, basins, locks, land };
}

/** All berths fit the fleet's largest hull; each ship is centered in its own basin. */
export function createFleetDrydockLayout(fleet: readonly FleetShip[]) {
  const width = Math.max(...fleet.map((ship) => deckWidth(ship.hullWidth, ship.deckCount, 0)));
  const height = Math.max(...fleet.map((ship) => ship.hullHeight));
  const berthCount = Math.max(...fleet.map((ship) => ship.berth)) + 2;
  const layout = createDrydockLayout(width, height, berthCount);
  const ships = fleet.map((ship) => {
    const basin = layout.basins[ship.berth];
    const shipWidth = deckWidth(ship.hullWidth, ship.deckCount, 0);
    return { ...ship, width: shipWidth,
      x: (basin.minX + basin.maxX - (-1.85 + shipWidth + bowLength(ship.hullHeight))) / 2,
      z: layout.locks[ship.berth].centerZ - (ship.hullHeight - 1) / 2,
    };
  });
  return { ...layout, width, height, ships };
}
