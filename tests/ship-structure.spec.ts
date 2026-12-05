import { test, expect } from '@playwright/test';
import * as THREE from 'three';
import { DeckManager, WallSegment, WallStyle } from '@/core/DeckManager';
import { GameSim } from '@/sim/GameSim';
import { ThreeAssets, DECK_CLEAR_HEIGHT, DECK_HEIGHT, DECK_PLATE_THICKNESS, deckElevation, deckOffsetX } from '@/systems/ThreeAssets';
import { buildSternBridge } from '@/systems/SternBridge';
import { slantedPanelEnds, WallPanels, WINDOW_BASE_Y, WINDOW_RAKE, WINDOW_TOP_Y } from '@/systems/WallPanels';
import { slantedWallCuts, trimWallMeshes } from '@/systems/WallClipping';
import { bowLength, cabinWallOutline, HULL_BILGE_Y, HULL_KEEL_Y, HULL_WATERLINE_Y, shipOutline, underwaterHullGeometry } from '@/systems/ShipHull';
import { BOARDING_WIDTH, buildBoardingRamp, SHIP_RAIL_Z } from '@/systems/BoardingRamp';
import { glazingRailGaps, visibleRailSegments } from '@/systems/ShipRails';
import { VESSEL_CLASSES } from '@/sim/data/vessels';
import { createDrydockLayout } from '@/systems/DrydockLayout';
import { CameraController } from '@/systems/CameraController';
import { GridInteraction, GridPointer } from '@/systems/GridInteraction';
import { RoomModels } from '@/systems/RoomModels';
import { ROOM_CATALOG } from '@/sim/data/catalog';
import { RoomTypeId } from '@/sim/types';

test('adding decks extends every lower bow by one row and keeps existing cells in place', () => {
  const deck = new DeckManager(10, 6, 1);
  deck.setCell(9, 2, { roomType: 'passenger' });
  deck.addDeck();
  expect([deck.getWidth(0), deck.getWidth(1)]).toEqual([11, 10]);
  expect(deck.getFootprint(0)).toEqual({ width: 11, height: 6 });
  deck.setCell(10, 2, { roomType: 'food' }, 0);
  deck.setActiveDeck(1);
  deck.addDeck();
  expect([deck.getWidth(0), deck.getWidth(1), deck.getWidth(2)]).toEqual([12, 11, 10]);
  expect(deck.getCell(9, 2, 0)?.roomType).toBe('passenger');
  expect(deck.getCell(10, 2, 0)?.roomType).toBe('food');
  expect(deck.findTilePath(0, 3, 11, 3, 0).at(-1)).toEqual({ x: 11, y: 3 });
  expect(deck.planStairPlacement('column', 9, 3, 0)?.map((c) => c.z)).toEqual([0, 1, 2]);
  expect(deck.planStairPlacement('up', 9, 3, 1)?.map((c) => c.z)).toEqual([1, 2]);
  expect(deck.planStairPlacement('column', 11, 3, 0)).toBeNull();
  expect(deck.planStairPlacement('up', 10, 3, 1)).toBeNull();
  expect(deck.planStairPlacement('up_down', 11, 3, 0)).toBeNull();
});

test('added decks stay empty and preserve existing bow glazing choices and deletions', () => {
  const deck = new DeckManager(10, 6, 1);
  expect(deck.getWallSegments(0)).toHaveLength(6);
  expect(deck.getWallSegments(0).every((panel) => panel.style === 'tinted_glass' && panel.bowWindow)).toBe(true);
  deck.toggleWall(9, 2, 1, 0);
  for (let count = 2; count <= 6; count++) {
    deck.addDeck();
    for (let z = 0; z < count; z++) {
      const bow = deck.getWallSegments(z).filter((panel) => panel.bowWindow);
      expect(bow).toHaveLength(z === 0 ? 5 : 0);
      expect(bow.every((panel) => panel.x === deck.getWidth(z) - 1 && panel.edge === 1 &&
        panel.style === 'tinted_glass')).toBe(true);
      if (z > 0) expect(deck.getWallSegments(z)).toEqual([]);
    }
    expect(deck.hasWall(deck.getWidth(0) - 1, 2, 1, 0)).toBe(false);
  }
});

test('commissioned and refitted multi-deck ships leave the top deck open', () => {
  for (const vessel of Object.values(VESSEL_CLASSES)) {
    const deck = new DeckManager(vessel.baseWidth, vessel.baseHeight, vessel.baseDecks);
    for (const reset of [false, true]) {
      if (reset) deck.clearAllWallsAndDoors(true);
      for (let z = 0; z < vessel.baseDecks; z++) {
        const top = vessel.baseDecks > 1 && z === vessel.baseDecks - 1;
        expect(deck.getWallSegments(z)).toHaveLength(top ? 0 : vessel.baseHeight);
        if (top) expect(deck.hasWall(vessel.baseWidth - 1, 0, 1, z)).toBe(false);
      }
    }
  }
});

test('saved top decks lose only their tagged default flat front and retain player glass', () => {
  const walls = [
    { x: 12, y: 0, z: 0, edge: 1 as const, style: 'slanted_tinted_glass' as const, bowWindow: true },
    { x: 11, y: 0, z: 1, edge: 1 as const, style: 'tinted_glass' as const, bowWindow: true },
    { x: 11, y: 1, z: 1, edge: 1 as const, style: 'tinted_glass' as const },
    { x: 11, y: 2, z: 1, edge: 1 as const, style: 'glass' as const },
    { x: 11, y: 3, z: 1, edge: 1 as const, style: 'slanted_tinted_glass' as const, bowWindow: true },
    { x: 3, y: 3, z: 1, edge: 0 as const },
  ];
  for (const initializeDefaults of [false, true]) {
    const deck = new DeckManager(1, 1, 1);
    deck.importAllWalls(12, 8, 2, walls, [], [], initializeDefaults);
    expect(deck.getWallSegments(1)).toEqual(walls.filter((wall) => wall.z === 1 && wall.y !== 0)
      .map(({ z: _z, ...wall }) => { void _z; return wall; }));
    expect(deck.getWallStyle(12, 0, 1, 0)).toBe('slanted_tinted_glass');
    deck.resizeFootprint(14, 9);
    expect(deck.getWallSegments(1).some((wall) => wall.bowWindow && wall.style === 'tinted_glass')).toBe(false);
    const restored = new DeckManager(1, 1, 1);
    restored.importAllWalls(14, 9, 2, deck.exportAllWalls());
    expect(restored.exportAllWalls()).toEqual(deck.exportAllWalls());
  }
});

test('updated bow defaults preserve player walls and saved window deletions', () => {
  const legacy = new DeckManager(1, 1, 1);
  legacy.importAllWalls(10, 6, 1, [{ x: 9, y: 0, edge: 1, z: 0 }], [], [], true);
  expect(legacy.getWallStyle(9, 0, 1, 0)).toBe('solid');
  expect(legacy.getWallStyle(9, 1, 1, 0)).toBe('tinted_glass');
  legacy.toggleWall(9, 1, 1, 0);
  const restored = new DeckManager(1, 1, 1);
  restored.importAllWalls(10, 6, 1, legacy.exportAllWalls());
  expect(restored.getWallStyle(9, 1, 1, 0)).toBeNull();
});

test('existing bow glazing follows deck growth and widening without restoring deleted panels', () => {
  const deck = new DeckManager(10, 6, 1);
  deck.addDeck();
  expect(deck.getWallSegments(1)).toEqual([]);
  deck.addWall(9, 0, 1, 1, 'slanted_tinted_glass', true);
  deck.addWall(9, 2, 1, 1, 'tinted_glass', true);
  deck.addWall(4, 2, 0, 1, 'glass');
  deck.toggleWall(9, 2, 1, 1);
  deck.addDeck();
  expect(deck.getWallStyle(10, 0, 1, 1)).toBe('slanted_tinted_glass');
  expect(deck.hasWall(10, 2, 1, 1)).toBe(false);
  expect(deck.getWallStyle(4, 2, 0, 1)).toBe('glass');
  deck.resizeFootprint(12, 7);
  expect(deck.getWidth(0)).toBe(14);
  expect(deck.getWidth(2)).toBe(12);
  expect(deck.getWallStyle(12, 6, 1, 1)).toBe('slanted_tinted_glass');
  const restored = new DeckManager(1, 1, 1);
  restored.importAllWalls(12, 7, 3, deck.exportAllWalls());
  expect(restored.exportAllWalls()).toEqual(deck.exportAllWalls());
  expect(restored.getWidth(0)).toBe(14);
  expect(restored.getWidth(1)).toBe(13);
  expect(restored.hasWall(12, 2, 1, 1)).toBe(false);
});

test('glass variants block passage and room merging; replacements retain one canonical panel', () => {
  const deck = new DeckManager(10, 6, 2);
  deck.setActiveDeck(1);
  for (const style of ['solid', 'window_wall', 'glass', 'slanted_glass', 'tinted_glass', 'slanted_tinted_glass'] as WallStyle[]) {
    for (let y = 0; y < 6; y++) deck.addWall(4, y, 1, 0, style);
    expect(deck.getWallStyle(5, 2, 3, 0)).toBe(style);
    expect(deck.getWallSegments(0).filter((panel) => !panel.bowWindow)).toHaveLength(6);
    expect(deck.findTilePath(2, 2, 7, 2, 0)).toEqual([]);
    expect(deck.hasInteriorWallInRect({ x0: 4, y0: 1, x1: 5, y1: 2 }, 0)).toBe(true);
    const restored = new DeckManager(1, 1, 1);
    restored.importAllWalls(10, 6, 2, deck.exportAllWalls());
    expect(restored.exportAllWalls()).toEqual(deck.exportAllWalls());
  }
  deck.toggleDoor(5, 2, 3, 0);
  expect(deck.hasWall(4, 2, 1, 0)).toBe(false);
  expect(deck.findTilePath(2, 2, 7, 2, 0).at(-1)).toEqual({ x: 7, y: 2 });
  deck.addWall(4, 2, 1, 0, 'glass');
  expect(deck.hasDoor(5, 2, 3, 0)).toBe(false);
});

test('simulation accepts added lower bow rows and retains their rooms through save/reload', () => {
  const deck = new DeckManager(10, 6, 1);
  const sim = new GameSim({ onResizeFootprint: (w, h) => deck.resizeFootprint(w, h), onAddDeck: () => { deck.addDeck(); } });
  expect(sim.stampVesselDeck().ok).toBe(true);
  expect(sim.getDeckWidth(0)).toBe(11);
  expect(sim.getDeckWidth(1)).toBe(10);
  expect(sim.placeZoneRect('hallway', 10, 2, 10, 3, 0).ok).toBe(true);
  expect(sim.placeRoom('hallway', 10, 2, 1).ok).toBe(false);
  expect(sim.placeRoomCells('hallway', [{ x: 10, y: 3 }], 1).ok).toBe(false);
  expect(sim.computeAllRoomEnv()).toHaveProperty(sim.getSnapshot().rooms[0].id);
  const restored = new GameSim({ onResizeFootprint: () => {}, onAddDeck: () => {} });
  restored.importSaveData(sim.exportSaveData());
  expect(restored.getDeckWidth(0)).toBe(11);
  expect(restored.getDeckWidth(1)).toBe(10);
  expect(restored.getSnapshot().rooms[0].cells).toEqual([{ x: 10, y: 2 }, { x: 10, y: 3 }]);
});

test('window walls have a clear inset opening with solid surrounding bulkhead before and after batching', () => {
  const assets = new ThreeAssets(), panels = new WallPanels(assets);
  const group = new THREE.Group();
  try {
    panels.build(group, 'window_wall');
    const pane = group.getObjectByName('window-pane') as THREE.Mesh;
    expect(pane.material).toBe(panels.glass);
    group.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(pane);
    expect(bounds.min.x).toBeCloseTo(-0.32);
    expect(bounds.max.x).toBeCloseTo(0.32);
    expect(bounds.min.y).toBeCloseTo(0.25);
    expect(bounds.max.y).toBeCloseTo(0.57);
    expect(new THREE.Box3().setFromObject(group).max.y).toBeLessThan(0.75);
    for (const batched of [false, true]) {
      if (batched) assets.batch(group);
      group.updateMatrixWorld(true);
      for (const side of [-1, 1]) {
        const cast = (x: number, y: number) => new THREE.Raycaster(
          new THREE.Vector3(x, y, side), new THREE.Vector3(0, 0, -side), 0, 2,
        ).intersectObject(group, true);
        const through = cast(0, 0.41);
        expect(through.length).toBeGreaterThan(0);
        // No opaque geometry blocks the aperture on either side of the pane.
        expect(through.every((hit) => (hit.object as THREE.Mesh).material === panels.glass)).toBe(true);
        for (const [x, y] of [[-0.45, 0.41], [0.45, 0.41], [0, 0.18], [0, 0.63]]) {
          const hit = cast(x, y)[0].object as THREE.Mesh;
          expect((hit.material as THREE.MeshStandardMaterial).color.getHex()).toBe(0xe7e4d7);
        }
      }
    }
  } finally { assets.clear(group); panels.dispose(); assets.dispose(); }
});

test('partitions and their trim stay behind slanted glazing in every direction with closed cut faces', () => {
  const assets = new ThreeAssets(), panels = new WallPanels(assets);
  const originalBox = Array.from(assets.boxGeometry.getAttribute('position').array);
  try {
    for (const edge of [0, 1, 2, 3] as const) {
      const glazing: WallSegment = { x: 4, y: 3, edge, style: 'slanted_tinted_glass' };
      const wall: WallSegment = { x: 4, y: 3, edge: edge % 2 === 0 ? 1 : 2 };
      const cuts = slantedWallCuts(wall, [glazing, glazing]);
      expect(cuts).toHaveLength(1);
      expect(slantedWallCuts({ ...wall, x: 0, y: 0 }, [glazing])).toEqual([]);
      expect(slantedWallCuts({ ...glazing, x: 5, style: 'solid' }, [glazing])).toEqual([]);
      expect(slantedWallCuts(wall, [{ ...glazing, style: 'glass' }])).toEqual([]);
      for (const style of ['solid', 'window_wall', 'glass', 'tinted_glass'] as const) {
        const level = new THREE.Group();
        // The same cut works on upper decks and with the ship offset in drydock.
        level.position.set(12, deckElevation(3), -2);
        const group = new THREE.Group();
        group.position.set(wall.x + (wall.edge === 1 ? 0.5 : 0), 0, wall.y + (wall.edge === 2 ? 0.5 : 0));
        group.rotation.y = [Math.PI, Math.PI / 2, 0, -Math.PI / 2][wall.edge];
        level.add(group);
        panels.build(group, style);
        trimWallMeshes(group, cuts);
        for (const batched of [false, true]) {
          if (batched) assets.batch(level);
          level.updateMatrixWorld(true);
          let vertices = 0, maxDistance = -Infinity;
          level.traverse((node) => {
            if (!(node instanceof THREE.Mesh)) return;
            const transform = level.matrixWorld.clone().invert().multiply(node.matrixWorld);
            const positions = node.geometry.getAttribute('position');
            for (let i = 0; i < positions.count; i++) {
              const point = new THREE.Vector3().fromBufferAttribute(positions, i).applyMatrix4(transform);
              maxDistance = Math.max(maxDistance, cuts[0].distanceToPoint(point));
              vertices++;
            }
          });
          expect(maxDistance).toBeLessThan(1e-6);
          expect(vertices).toBeGreaterThan(0);
          if (style === 'solid') {
            const point = cuts[0].projectPoint(new THREE.Vector3(group.position.x, 0.35, group.position.z), new THREE.Vector3());
            const origin = point.clone().addScaledVector(cuts[0].normal, 0.1).applyMatrix4(level.matrixWorld);
            const hit = new THREE.Raycaster(origin, cuts[0].normal.clone().negate(), 0, 0.5).intersectObject(level, true)[0];
            expect(hit?.distance).toBeCloseTo(0.1, 5);
            expect((hit.object as THREE.Mesh).material).toBe(assets.material(0xe7e4d7));
          }
        }
        assets.clear(level);
      }
    }
    expect(Array.from(assets.boxGeometry.getAttribute('position').array)).toEqual(originalBox);
  } finally { panels.dispose(); assets.dispose(); }
});

test('solid and window walls have visible baseboards on both sides', () => {
  const assets = new ThreeAssets(), panels = new WallPanels(assets);
  try {
    for (const style of ['solid', 'window_wall'] as const) {
      const group = new THREE.Group();
      panels.build(group, style);
      for (const batched of [false, true]) {
        if (batched) assets.batch(group);
        group.updateMatrixWorld(true);
        for (const side of [-1, 1]) {
          const hit = new THREE.Raycaster(new THREE.Vector3(0, 0.075, side), new THREE.Vector3(0, 0, -side), 0, 2).intersectObject(group, true)[0];
          expect(((hit.object as THREE.Mesh).material as THREE.MeshStandardMaterial).color.getHex()).toBe(0x567875);
        }
      }
      assets.clear(group);
    }
  } finally { panels.dispose(); assets.dispose(); }
});

test('glass stops at the marked low height, preserves its slope, and has no interior bars', () => {
  const assets = new ThreeAssets(), panels = new WallPanels(assets);
  try {
    for (const style of ['glass', 'slanted_glass', 'tinted_glass', 'slanted_tinted_glass'] as const) {
      const group = new THREE.Group();
      panels.build(group, style);
      group.updateMatrixWorld(true);
      const pane = group.getObjectByName('window-pane') as THREE.Mesh;
      const bounds = new THREE.Box3().setFromObject(pane);
      expect(bounds.min.y).toBeCloseTo(WINDOW_BASE_Y);
      expect(bounds.max.y).toBeCloseTo(0.7);
      expect(new THREE.Box3().setFromObject(group).max.y).toBeLessThanOrEqual(0.73);
      const slanted = style.startsWith('slanted');
      expect(bounds.min.z).toBeCloseTo(slanted ? -WINDOW_RAKE : 0);
      if (slanted) expect((WINDOW_TOP_Y - WINDOW_BASE_Y) / -bounds.min.z).toBeCloseTo(1.27);
      const material = style.includes('tinted') ? panels.tintedGlass : panels.glass;
      expect(pane.material).toBe(material);
      expect(material.depthWrite).toBe(false);
      expect(material.opacity).toBe(style.includes('tinted') ? 0.64 : 0.24);
      // Edge-to-edge coverage is glass, including positions formerly occupied by grey mullions.
      for (const x of [-0.49, 0, 0.49]) {
        const hit = new THREE.Raycaster(new THREE.Vector3(x, 0.35, 1), new THREE.Vector3(0, 0, -1), 0, 3).intersectObject(group, true)[0];
        expect((hit?.object as THREE.Mesh).material).toBe(material);
      }
      group.traverse((object) => {
        if (!(object instanceof THREE.Mesh) || object.material === material) return;
        expect((object.material as THREE.MeshStandardMaterial).color.getHex()).toBe(0xd0b47c);
        const trim = new THREE.Box3().setFromObject(object);
        expect(trim.max.y - trim.min.y).toBeLessThan(0.05);
      });
      assets.clear(group);
    }
    for (const vessel of Object.values(VESSEL_CLASSES)) {
      const width = vessel.maxWidth + vessel.maxDecks - 1;
      const points = shipOutline(width, vessel.maxHeight).getPoints(128);
      const tip = points.reduce((a, b) => a.x > b.x ? a : b);
      expect(tip.x).toBeGreaterThanOrEqual(width + 7.4);
      expect(tip.x).toBeCloseTo(width + bowLength(vessel.maxHeight));
      expect(tip.y).toBeCloseTo(-(vessel.maxHeight - 1) / 2);
      const nearTip = points.filter((p) => p.x > tip.x - 0.2);
      expect(Math.max(...nearTip.map(p => p.y)) - Math.min(...nearTip.map(p => p.y))).toBeLessThan(0.6);
      expect(tip.x).toBeLessThan(createDrydockLayout(width, vessel.maxHeight).right - 2);
    }
  } finally { panels.dispose(); assets.dispose(); }
});

test('the long bow retains a broad foredeck beyond the previous tip and tapers gradually to its stem', () => {
  const width = 10, height = 6;
  const outline = shipOutline(width, height).getPoints(256);
  const breadth = (x: number) => {
    const hits: number[] = [];
    for (let i = 1; i < outline.length; i++) {
      const a = outline[i - 1], b = outline[i];
      if (Math.min(a.x, b.x) <= x && Math.max(a.x, b.x) >= x && a.x !== b.x) {
        hits.push(a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x));
      }
    }
    return Math.max(...hits) - Math.min(...hits);
  };
  expect(breadth(width + 3.15)).toBeGreaterThan(height * 0.5);
  expect(breadth(width + 2)).toBeGreaterThan(breadth(width + 4));
  expect(breadth(width + 4)).toBeGreaterThan(breadth(width + 6));
  expect(breadth(width + 7.2)).toBeLessThan(0.3);
});

test('slanted glass runs keep cropped transparent end pieces only at exposed ends', () => {
  const assets = new ThreeAssets(), panels = new WallPanels(assets);
  try {
    const joined = new Set(['4,1,1', '4,2,1', '4,3,1']);
    expect(slantedPanelEnds({ x: 4, y: 1, edge: 1 }, joined)).toEqual({ left: false, right: true });
    expect(slantedPanelEnds({ x: 4, y: 2, edge: 1 }, joined)).toEqual({ left: false, right: false });
    expect(slantedPanelEnds({ x: 4, y: 3, edge: 1 }, joined)).toEqual({ left: true, right: false });
    for (const left of [false, true]) {
      const group = new THREE.Group();
      panels.build(group, 'slanted_glass', { left, right: true });
      group.updateMatrixWorld(true);
      const hits = new THREE.Raycaster(new THREE.Vector3(-1, 0.4, -0.7), new THREE.Vector3(1, 0, 0), 0, 0.75).intersectObject(group, true);
      if (left) {
        expect(hits[0]?.object.name).toBe('slanted-glass-end');
        expect((hits[0].object as THREE.Mesh).material).toBe(panels.glass);
        expect(new THREE.Box3().setFromObject(hits[0].object).max.y).toBeCloseTo(WINDOW_TOP_Y);
      } else expect(hits).toEqual([]);
      // Glass ends remain intact when geometry is merged for rendering.
      assets.batch(group);
      const batched = new THREE.Raycaster(new THREE.Vector3(-1, 0.4, -0.7), new THREE.Vector3(1, 0, 0), 0, 0.75).intersectObject(group, true);
      expect(batched.length > 0).toBe(left);
      assets.clear(group);
    }
  } finally { panels.dispose(); assets.dispose(); }
});

test('existing tinted bow panels retain their finish and end enclosure through save/load and growth', () => {
  const deck = new DeckManager(10, 6, 1);
  deck.addDeck();
  for (let y = 0; y < 6; y++) deck.addWall(9, y, 1, 1, 'slanted_tinted_glass', true);
  deck.addWall(2, 2, 0, 0, 'tinted_glass');
  const restored = new DeckManager(1, 1, 1);
  restored.importAllWalls(10, 6, 2, deck.exportAllWalls());
  expect(restored.exportAllWalls()).toEqual(deck.exportAllWalls());
  restored.addDeck();
  const bow = restored.getWallSegments(1);
  expect(bow).toHaveLength(6);
  expect(bow.every((panel) => panel.x === 10 && panel.style === 'slanted_tinted_glass' && panel.bowWindow)).toBe(true);
  expect(restored.getWallStyle(2, 2, 0, 0)).toBe('tinted_glass');
});

test('closed lower decks have a clear interior behind front glazing with no solid backing', () => {
  const geometry = new THREE.ExtrudeGeometry(cabinWallOutline(12, 6), { depth: DECK_HEIGHT, bevelEnabled: false });
  geometry.rotateX(-Math.PI / 2);
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const walls = new THREE.Mesh(geometry, material);
  walls.updateMatrixWorld(true);
  try {
    for (const z of [0.5, 2.5, 4.5]) {
      const hits = new THREE.Raycaster(new THREE.Vector3(14, 0.6, z), new THREE.Vector3(-1, 0, 0)).intersectObject(walls);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0].point.x).toBeLessThan(-0.5); // First opaque surface is the stern, beyond the interior.
    }
  } finally { geometry.dispose(); material.dispose(); }
});

test('every upper deck plate sits at the existing low wall height without raising the walls', () => {
  const assets = new ThreeAssets(), panels = new WallPanels(assets);
  try {
    for (const style of ['solid', 'glass', 'tinted_glass'] as const) {
      const wall = new THREE.Group();
      panels.build(wall, style);
      const bounds = new THREE.Box3().setFromObject(wall);
      expect(bounds.max.y).toBeLessThan(0.75);
      for (let z = 1; z <= 6; z++) {
        const underside = deckElevation(z) - DECK_PLATE_THICKNESS;
        expect(underside - deckElevation(z - 1)).toBeCloseTo(DECK_CLEAR_HEIGHT);
        expect(underside).toBeLessThanOrEqual(deckElevation(z - 1) + bounds.max.y + 1e-6);
      }
      assets.clear(wall);
    }
  } finally { panels.dispose(); assets.dispose(); }
});

test('glass removes only its adjacent rail span in every direction; solid walls leave rails intact', () => {
  for (const style of ['solid', 'window_wall', 'glass', 'slanted_glass', 'tinted_glass', 'slanted_tinted_glass'] as const) {
    for (const edge of [0, 1, 2, 3] as const) {
      const wall = { x: 3, y: 3, edge, style }, horizontal = edge % 2 === 0;
      const offset = edge === 0 || edge === 3 ? -0.72 : 0.72;
      const from = horizontal ? new THREE.Vector2(1, 3 + offset) : new THREE.Vector2(3 + offset, 1);
      const to = horizontal ? new THREE.Vector2(5, 3 + offset) : new THREE.Vector2(3 + offset, 5);
      const segments = visibleRailSegments(from, to, glazingRailGaps([wall]));
      expect(segments).toHaveLength(style === 'solid' ? 1 : 2);
      if (style !== 'solid' && !style.startsWith('slanted')) {
        expect(horizontal ? segments[0][1].x : segments[0][1].y).toBeCloseTo(2.5);
        expect(horizontal ? segments[1][0].x : segments[1][0].y).toBeCloseTo(3.5);
      }
    }
  }
});

test('upper decks align with lower slanted window tops without changing the shared cell scale', () => {
  const assets = new ThreeAssets(), panels = new WallPanels(assets), deck = new DeckManager(10, 6, 6);
  try {
    for (let z = 1; z < 6; z++) {
      const pane = new THREE.Group();
      pane.position.set(deck.getWidth(z - 1) - 0.5 + deckOffsetX(z - 1), deckElevation(z - 1), 2);
      pane.rotation.y = Math.PI / 2;
      panels.build(pane, 'slanted_glass');
      pane.updateMatrixWorld(true);
      const bounds = new THREE.Box3().setFromObject(pane.getObjectByName('window-pane')!);
      const upperFront = deck.getWidth(z) - 0.5 + deckOffsetX(z);
      expect(upperFront).toBeCloseTo(bounds.min.x);
      expect(deckElevation(z) - DECK_PLATE_THICKNESS).toBeCloseTo(bounds.max.y);
      expect(pane.scale.toArray()).toEqual([1, 1, 1]);
      assets.clear(pane);
    }
  } finally { panels.dispose(); assets.dispose(); }
});

test('rounded upper front corners retain every usable front corner tile', () => {
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  try {
    for (const vessel of Object.values(VESSEL_CLASSES)) {
      const width = vessel.baseWidth, height = vessel.baseHeight;
      const geometry = new THREE.ShapeGeometry(shipOutline(width, height, false), 64);
      const mesh = new THREE.Mesh(geometry, material);
      const contains = (x: number, y: number) => new THREE.Raycaster(
        new THREE.Vector3(x, y, 1), new THREE.Vector3(0, 0, -1), 0, 2).intersectObject(mesh).length > 0;
      try {
        // Only the overhanging outer tips are rounded away; front construction tiles remain complete.
        expect(contains(width - 0.51, 0.71)).toBe(false);
        expect(contains(width - 0.51, -(height - 0.29))).toBe(false);
        for (let y = 0; y < height; y++) {
          for (const edge of [-0.4999, 0.4999]) expect(contains(width - 0.5001, -y + edge)).toBe(true);
        }
      } finally { geometry.dispose(); }
    }
  } finally { material.dispose(); }
});

test('slanted window end pieces replace the side rail along their full inward return', () => {
  for (const style of ['slanted_glass', 'slanted_tinted_glass'] as const) {
    const gaps = glazingRailGaps(Array.from({ length: 6 }, (_, y) => ({ x: 9, y, edge: 1 as const, style })));
    for (const z of [-0.72, 5.72]) {
      const segments = visibleRailSegments(new THREE.Vector2(7, z), new THREE.Vector2(9.5, z), gaps);
      expect(segments).toHaveLength(1);
      expect(segments[0][1].x).toBeCloseTo(8.5);
    }
  }
});

test('room furniture fits below the next deck while cell placement and parent scale stay unchanged', () => {
  const assets = new ThreeAssets(), models = new RoomModels(assets);
  try {
    for (const type of Object.keys(ROOM_CATALOG) as RoomTypeId[]) {
      for (const rotation of [0, 1, 2, 3] as const) {
        const parent = new THREE.Group();
        parent.position.set(deckOffsetX(2), deckElevation(2), 0);
        models.build(type, parent, 3, 2, rotation);
        const furniture = parent.children[0];
        expect(furniture.position.toArray()).toEqual([3, 0, 2]);
        expect(parent.scale.toArray()).toEqual([1, 1, 1]);
        if (furniture.children.length) {
          parent.updateMatrixWorld(true);
          const bounds = new THREE.Box3().setFromObject(furniture);
          expect(bounds.max.y - deckElevation(2)).toBeLessThanOrEqual(DECK_CLEAR_HEIGHT - 0.019);
          expect(furniture.scale.x).toBeLessThanOrEqual(0.85);
          expect(furniture.scale.y).toBe(furniture.scale.x);
          expect(furniture.scale.z).toBe(furniture.scale.x);
        }
        assets.clear(parent);
      }
    }
  } finally { assets.dispose(); }
});

test('boarding ramps meet the quay and deck at full tile width with continuous handrails', () => {
  const assets = new ThreeAssets();
  try {
    for (const [shoreZ, shoreY] of [[-5.9, 2.435], [-2.8, 0.683]]) {
      const ramp = buildBoardingRamp(new THREE.Group(), assets, 5, shoreZ, shoreY);
      ramp.updateMatrixWorld(true);
      for (const t of [0.001, 0.25, 0.5, 0.75, 0.999]) {
        const z = THREE.MathUtils.lerp(shoreZ, SHIP_RAIL_Z, t);
        const y = THREE.MathUtils.lerp(shoreY, deckElevation(0), t);
        for (const dx of [-BOARDING_WIDTH / 2 + 0.01, 0, BOARDING_WIDTH / 2 - 0.01]) {
          const hit = new THREE.Raycaster(new THREE.Vector3(5 + dx, 4, z), new THREE.Vector3(0, -1, 0)).intersectObject(ramp)
            .find(({ object }) => ((object as THREE.Mesh).material as THREE.MeshStandardMaterial).color.getHex() === 0xc1c8be);
          expect(hit).toBeTruthy();
          expect(hit!.point.y).toBeCloseTo(y, 3);
        }
      }
      for (const dx of [-0.5, 0.5]) {
        const hit = new THREE.Raycaster(new THREE.Vector3(5 + dx, 3, SHIP_RAIL_Z), new THREE.Vector3(0, -1, 0)).intersectObject(ramp)[0];
        expect(hit.point.y).toBeCloseTo(deckElevation(0) + 0.38, 1);
      }
      assets.clear(ramp);
    }
  } finally { assets.dispose(); }
});

test('stern bridge stays one level above the top deck with its support confined to that deck', () => {
  const assets = new ThreeAssets();
  const deck = new DeckManager(10, 6, 1);
  try {
    for (let count = 1; count <= 6; count++) {
      const parent = new THREE.Group();
      const bridge = buildSternBridge(parent, assets, deck.getHeight(), deck.getDeckCount());
      parent.updateMatrixWorld(true);
      const cabin = new THREE.Box3().setFromObject(bridge.getObjectByName('stern-bridge-cabin')!);
      const bounds = new THREE.Box3().setFromObject(bridge);
      const topDeck = count - 1;
      const support = new THREE.Box3().setFromObject(bridge.getObjectByName('stern-bridge-support')!);
      expect(cabin.min.y).toBeCloseTo(deckElevation(count));
      expect(cabin.min.y - deckElevation(topDeck)).toBeCloseTo(DECK_HEIGHT);
      expect(bridge.position.x).toBeCloseTo(deckOffsetX(topDeck) - 1.05);
      expect(support.min.y).toBeCloseTo(deckElevation(topDeck));
      expect(support.max.y).toBeCloseTo(cabin.min.y);
      expect(bounds.min.y).toBeCloseTo(deckElevation(topDeck));
      expect(cabin.max.x).toBeLessThan(deckOffsetX(topDeck) - 0.5); // Clear of top-deck build cells.
      if (topDeck > 0) expect(bounds.min.y).toBeGreaterThan(deckElevation(topDeck - 1) + DECK_CLEAR_HEIGHT);
      assets.clear(parent);
      if (count < 6) deck.addDeck();
    }
  } finally { assets.dispose(); }
});

test('recentered drydock camera and ray picking retain local build cells and reset for sailing', () => {
  const canvas = {
    addEventListener: () => {},
    getBoundingClientRect: () => ({ width: 1600, height: 1000 }),
  } as unknown as HTMLCanvasElement;
  const camera = new CameraController(canvas);
  const layout = createDrydockLayout(10, 6);
  try {
    camera.setWorldOffset(layout.shipOffsetX);
    camera.frame(10, 6, deckElevation(0), true);
    camera.resize(1600, 1000);
    expect(camera.target.x).toBeCloseTo((layout.left + layout.right) / 2);
    for (const [x, y] of [[0, 1], [9, 5], [5, 0]]) {
      const point = new THREE.Vector3(x + layout.shipOffsetX, deckElevation(0), y).project(camera.camera);
      const pointer = { x: (point.x + 1) * 800, y: (1 - point.y) * 500 } as GridPointer;
      expect(GridInteraction.getCellAtPointer(pointer, camera.camera, canvas, 10, 6, deckElevation(0), layout.shipOffsetX)).toEqual({ x, y });
    }
    camera.setWorldOffset(0);
    expect(camera.target.x).toBeCloseTo((-1.85 + 10 + bowLength(6)) / 2);
  } finally { camera.dispose(); }
});

test('underwater hull has closed outward-facing bilges, a raked stem, and a keel above the repair floor', () => {
  for (const vessel of Object.values(VESSEL_CLASSES)) {
    const width = vessel.maxWidth + vessel.maxDecks - 1, height = vessel.maxHeight;
    const geometry = underwaterHullGeometry(width, height);
    const material = new THREE.MeshBasicMaterial();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.updateMatrixWorld(true);
    try {
      geometry.computeBoundingBox();
      expect(geometry.boundingBox!.min.y).toBeCloseTo(HULL_KEEL_Y);
      expect(geometry.boundingBox!.max.y).toBeCloseTo(HULL_WATERLINE_Y);
      expect(HULL_KEEL_Y).toBeGreaterThan(-1.3);
      const side = new THREE.Raycaster(new THREE.Vector3(width / 2, -0.55, -height), new THREE.Vector3(0, 0, 1)).intersectObject(mesh)[0];
      expect(side).toBeTruthy();
      expect(side.face!.normal.z).toBeLessThan(0);
      expect(side.point.z).toBeGreaterThan(-0.72);
      const keel = new THREE.Raycaster(new THREE.Vector3(width / 2, -1.25, (height - 1) / 2), new THREE.Vector3(0, 1, 0)).intersectObject(mesh)[0];
      expect(keel?.point.y).toBeCloseTo(HULL_KEEL_Y);
      expect(keel.face!.normal.y).toBeLessThan(-0.5);
      const stem = new THREE.Raycaster(new THREE.Vector3(width + bowLength(height) + 1, HULL_BILGE_Y, (height - 1) / 2), new THREE.Vector3(-1, 0, 0)).intersectObject(mesh)[0];
      expect(stem).toBeTruthy();
      expect(stem.point.x).toBeLessThan(width + bowLength(height) - 0.9);
    } finally { geometry.dispose(); material.dispose(); }
  }
});
