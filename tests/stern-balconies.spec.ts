import { expect, test, type Page } from '@playwright/test';
import type * as THREE from 'three';
import { DeckManager, type SavedWallSegment, type StairCell, type WallEdge } from '@/core/DeckManager';
import { GameSim } from '@/sim/GameSim';
import { ACHIEVEMENT_CATALOG } from '@/sim/data/achievements';
import type { OwnedShip, RoomInstance } from '@/sim/types';
import { deckElevation, deckOffsetX, SLANTED_WINDOW_RAKE } from '@/systems/ThreeAssets';

const KEY = 'mega_cruise_save_v2';
type Saved = { sim: { funds: number; sternBalconyRows: number; deckCount: number; rooms: RoomInstance[]; inactiveShips: OwnedShip[] };
  walls: SavedWallSegment[]; doors: { x: number; y: number; z: number; edge: WallEdge }[]; stairs: StairCell[] };
type ProbeWindow = Window & { __THREE_DEVTOOLS__?: EventTarget; __balconyProbe?: { scene: THREE.Scene; camera: THREE.Camera } };

function room(z: number, x = 8): RoomInstance {
  return { id: `room-${z + 1}`, code: `${z + 1}A`, typeId: 'bunk', x, y: 3, z,
    cells: [{ x, y: 3 }, { x: x + 1, y: 3 }, { x, y: 4 }, { x: x + 1, y: 4 }], cleanliness: 87, broken: false };
}

function simulation(): GameSim {
  const sim = new GameSim({ onResizeFootprint: () => {}, onAddDeck: () => {} });
  sim.importSaveData({ ...sim.exportSaveData(), funds: 200_000, vesselClassId: 'party_ferry', hullWidth: 12, hullHeight: 8, deckCount: 2,
    reputation: 100, voyageNumber: 5, rooms: [room(0), room(1)], nextRoomSeq: 3,
    completedMilestones: sim.getSnapshot().milestones.map(m => m.id), unlockedAchievements: ACHIEVEMENT_CATALOG.map(a => a.id),
  });
  return sim;
}

test('each added deck inserts one empty stern row below, moves the authored layout together, and retains the front rake', () => {
  const deck = new DeckManager(12, 8, 1);
  deck.setCell(3, 3, { roomType: 'passenger' });
  deck.addWall(4, 4, 0, 0, 'glass');
  deck.toggleDoor(5, 4, 1, 0);
  deck.setStair(6, 2, 'column', 0);
  deck.toggleWall(11, 2, 1, 0);
  for (let count = 2; count <= 6; count++) {
    deck.addDeck();
    expect(deck.getCell(count + 2, 3, 0)?.roomType).toBe('passenger');
    expect(deck.hasWall(count + 3, 4, 0, 0)).toBe(true);
    expect(deck.hasDoor(count + 4, 4, 1, 0)).toBe(true);
    expect(deck.hasStair(count + 5, 2, 0)).toBe(true);
    expect(deck.getCell(0, 3, 0)).toBeUndefined();
    expect(deck.hasWall(deck.getWidth(0) - 1, 2, 1, 0)).toBe(false);
    for (let z = 0; z < count; z++) {
      expect(deck.getWidth(z)).toBe(12 + count - 1 - z);
      if (z > 0) {
        const front = deck.getWidth(z) + deckOffsetX(z);
        const previousFront = deck.getWidth(z - 1) + deckOffsetX(z - 1);
        expect(previousFront - front).toBeCloseTo(SLANTED_WINDOW_RAKE);
        expect(deckOffsetX(z) - deckOffsetX(z - 1)).toBeGreaterThan(0);
      }
    }
  }
  const stairs = deck.planStairPlacement('column', 4, 6, 3)!;
  expect(stairs.map(s => s.x)).toEqual([7, 6, 5, 4, 3, 2]);
  expect(deck.planStairPlacement('up', 0, 6, 0)).toBeNull();
});

test('old shared decks and the interim two-row layout restore to one stern row without duplicating growth or changing funds', () => {
  for (const oldRows of [0, 2]) {
    const source = simulation();
    source.purchaseVessel('resort_liner');
    const data = source.exportSaveData();
    const inactive = data.inactiveShips as OwnedShip[];
    inactive[0].rooms = [room(0, 8 + oldRows), room(1)];
    data.rooms = [room(0, 8 + oldRows * 2), room(2)];
    delete data.sternBalconyRows;
    if (oldRows === 0) delete data.sternBalconyVersion;
    else data.sternBalconyVersion = 1;
    const restored = simulation();
    restored.importSaveData(data);
    expect(restored.getSnapshot().rooms.map(r => r.x)).toEqual([10, 8]);
    expect(restored.getOwnedShips()[0].rooms.map(r => r.x)).toEqual([9, 8]);
    expect(restored.getSnapshot().funds).toBe(data.funds);
    const serialized = JSON.parse(JSON.stringify(restored.exportSaveData()));
    restored.importSaveData(serialized);
    expect(restored.getSnapshot().rooms.map(r => r.x)).toEqual([10, 8]);
    expect(restored.exportSaveData().sternBalconyRows).toBe(1);
    const deck = new DeckManager(12, 8, 2);
    deck.importAllWalls(12, 8, 2, [{ x: 7 + oldRows, y: 5, z: 0, edge: 0, style: 'glass' }],
      [{ x: 6 + oldRows, y: 2, z: 0, edge: 1 }], [{ x: 4 + oldRows, y: 2, z: 0, graphic: 'column' }], false, oldRows);
    expect(deck.getWallStyle(8, 5, 0, 0)).toBe('glass');
    expect(deck.hasDoor(7, 2, 1, 0)).toBe(true);
    expect(deck.hasStair(5, 2, 0)).toBe(true);
  }
});

async function saved(page: Page): Promise<Saved> {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key)!), KEY);
}

test('players add a deck, retain old interiors and stairs, build on the new stern row, and reload the stepped hull', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const data = simulation().exportSaveData();
  delete data.sternBalconyVersion; delete data.sternBalconyRows;
  const initial = { sim: data, bowGlazingVersion: 1,
    walls: [{ x: 11, y: 1, z: 0, edge: 1, style: 'slanted_tinted_glass', bowWindow: true }, { x: 7, y: 5, z: 0, edge: 0, style: 'glass' }],
    doors: [{ x: 6, y: 2, z: 0, edge: 1 }],
    stairs: [{ x: 4, y: 2, z: 0, graphic: 'column' }, { x: 4, y: 2, z: 1, graphic: 'column' }],
  };
  await page.addInitScript(initial => {
    if (!sessionStorage.getItem('balcony-seeded')) {
      localStorage.setItem('mega_cruise_save_v2', JSON.stringify(initial));
      sessionStorage.setItem('balcony-seeded', 'yes');
    }
    const scope = window as ProbeWindow, hook = new EventTarget();
    hook.addEventListener('observe', event => {
      const renderer = (event as CustomEvent).detail as THREE.WebGLRenderer;
      if (typeof renderer.render !== 'function') return;
      const render = renderer.render;
      renderer.render = function (scene, camera) {
        if (scene.getObjectByName('ship-renderer')) scope.__balconyProbe = { scene: scene as THREE.Scene, camera };
        render.call(this, scene, camera);
      };
    });
    scope.__THREE_DEVTOOLS__ = hook;
  }, initial);
  await page.goto('/');
  await expect(page.locator('#dock-deck-size')).toHaveText('13×8');
  await expect.poll(async () => (await saved(page)).sim.sternBalconyRows).toBe(1);
  const before = await saved(page);
  expect(before.sim.rooms.map(r => r.x)).toEqual([9, 8]);
  await page.locator('#top-btn-shipyard').click();
  await page.locator('[data-stamp-deck]').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#dock-deck-num')).toHaveText('Deck 3/3');
  await expect(page.locator('#dock-deck-size')).toHaveText('12×8');
  await expect.poll(async () => (await saved(page)).sim.deckCount).toBe(3);
  const after = await saved(page);
  expect(after.sim.funds).toBe(before.sim.funds - 6000);
  expect(after.sim.rooms).toEqual(before.sim.rooms.map(r => ({ ...r, x: r.x + 1, cells: r.cells.map(c => ({ ...c, x: c.x + 1 })) })));
  expect(after.walls).toEqual(before.walls.map(w => ({ ...w, x: w.x + 1 })));
  expect(after.doors).toEqual(before.doors.map(d => ({ ...d, x: d.x + 1 })));
  expect(after.stairs).toEqual(before.stairs.map(s => ({ ...s, x: s.x + 1 })));
  const floors = await page.evaluate(() => {
    const ship = (window as ProbeWindow).__balconyProbe!.scene.getObjectByName('ship-renderer')!;
    return ship.getObjectByName('ship-floors')!.children.map(floor => {
      const tiles = floor.children.find(child => (child as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh;
      return { x: floor.position.x, tiles: tiles.count };
    });
  });
  expect(floors.map(f => f.tiles)).toEqual([14 * 8, 13 * 8, 12 * 8]);
  floors.forEach((floor, z) => expect(floor.x).toBeCloseTo(deckOffsetX(z)));
  await page.screenshot({ path: 'test-results/stern-balconies-slanted-front.png' });
  await page.locator('[data-mm-deck="0"]').click();
  await expect(page.locator('#dock-deck-size')).toHaveText('14×8');
  await page.locator('#dock-tool-hallway').click();
  const point = await page.evaluate(elevation => {
    const { scene, camera } = (window as ProbeWindow).__balconyProbe!;
    const ship = scene.getObjectByName('ship-renderer')!;
    const p = ship.position.clone().set(0, elevation, 6).applyMatrix4(ship.matrixWorld).project(camera);
    const rect = document.querySelector('canvas')!.getBoundingClientRect();
    return { x: rect.left + (p.x + 1) * rect.width / 2, y: rect.top + (1 - p.y) * rect.height / 2 };
  }, deckElevation(0));
  await page.mouse.click(point.x, point.y);
  await expect.poll(async () => (await saved(page)).sim.rooms.some(r => r.cells.some(c => c.x === 0 && c.y === 6))).toBe(true);
  await page.reload();
  await expect(page.locator('#dock-deck-size')).toHaveText('14×8');
  expect((await saved(page)).stairs).toEqual(after.stairs);
  expect((await saved(page)).sim.rooms.filter(r => r.typeId === 'bunk')).toEqual(after.sim.rooms);
  await page.locator('[data-mm-deck="2"]').click();
  await expect(page.locator('#dock-deck-size')).toHaveText('12×8');
  expect(errors).toEqual([]);
});
