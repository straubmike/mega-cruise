import { expect, test, type Page } from '@playwright/test';
import type * as THREE from 'three';
import { GameSim } from '@/sim/GameSim';
import { ACHIEVEMENT_CATALOG } from '@/sim/data/achievements';
import type { OwnedShip, RoomInstance } from '@/sim/types';
import { deckElevation } from '@/systems/ThreeAssets';

const KEY = 'mega_cruise_save_v2';
type SavedSim = { funds: number; hullWidth: number; hullHeight: number; deckCount: number; rooms: RoomInstance[]; inactiveShips: OwnedShip[] };
type SavedGame = ReturnType<typeof oldFleet>;
type ProbedWindow = Window & { __THREE_DEVTOOLS__?: EventTarget; __longShip?: { scene: THREE.Scene; camera: THREE.Camera } };

function simulation(): GameSim {
  const sim = new GameSim({ onResizeFootprint: () => {}, onAddDeck: () => {} });
  sim.importSaveData({ ...sim.exportSaveData(), funds: 1_000_000, reputation: 100, voyageNumber: 5,
    completedMilestones: sim.getSnapshot().milestones.map(m => m.id),
    unlockedAchievements: ACHIEVEMENT_CATALOG.map(a => a.id),
  });
  return sim;
}

function oldFleet() {
  const sim = simulation();
  sim.purchaseVessel('mega_leviathan');
  sim.purchaseVessel('mega_leviathan');
  const data = sim.exportSaveData() as SavedSim;
  data.hullWidth = 20;
  data.rooms = [{ id: 'room-1', code: '1A', typeId: 'hallway', x: 18, y: 2, z: 0,
    cells: [{ x: 18, y: 2 }, { x: 19, y: 2 }], cleanliness: 100, broken: false }];
  const berthed = data.inactiveShips.find(s => s.id === 'ship-2')!;
  berthed.hullWidth = 22;
  berthed.hullHeight = 13;
  berthed.deckCount = 6;
  return { sim: data,
    walls: [{ x: 19, y: 1, z: 0, edge: 1, style: 'slanted_tinted_glass', bowWindow: true },
      { x: 18, y: 4, z: 0, edge: 1 },
      { x: 19, y: 3, z: 0, edge: 1, style: 'glass' }],
    doors: [{ x: 18, y: 5, z: 1, edge: 1 }],
    stairs: [{ x: 5, y: 3, z: 0, graphic: 'column' }], bowGlazingVersion: 1,
    shipLayouts: { 'ship-2': { activeDeck: 5,
      walls: [{ x: 21, y: 1, z: 0, edge: 1, style: 'slanted_tinted_glass', bowWindow: true },
        { x: 20, y: 4, z: 0, edge: 1 }], doors: [], stairs: [] } },
  };
}

test('Leviathan purchase and trade-in provide 50% more deck length and a single hull refit reaches 33 cells', () => {
  for (const tradeIn of [false, true]) {
    const sim = simulation();
    expect((tradeIn ? sim.upgradeVesselClass('mega_leviathan') : sim.purchaseVessel('mega_leviathan')).ok).toBe(true);
    expect(sim.getSnapshot()).toMatchObject({ hullWidth: 30, hullHeight: 12, deckCount: 4 });
    expect(sim.placeRoom('hallway', 29, 5, 3).ok).toBe(true);
    expect(sim.widenVesselHull().ok).toBe(true);
    expect(sim.getSnapshot()).toMatchObject({ hullWidth: 33, hullHeight: 13 });
    const funds = sim.getSnapshot().funds;
    expect(sim.widenVesselHull().ok).toBe(false);
    expect(sim.getSnapshot().funds).toBe(funds);
  }
});

test('saved active and berthed Leviathans extend once while preserving rooms and company funds', () => {
  const old = oldFleet(), sim = simulation();
  expect(sim.importSaveData(old.sim)).toBe(true);
  expect(sim.getSnapshot()).toMatchObject({ hullWidth: 30, hullHeight: 12, funds: old.sim.funds, rooms: old.sim.rooms });
  expect(sim.getOwnedShips().find(s => s.id === 'ship-2')).toMatchObject({ hullWidth: 33, hullHeight: 13, deckCount: 6 });
  expect(sim.getOwnedShips().find(s => s.id === 'ship-1')).toMatchObject({ hullWidth: 10, hullHeight: 6 });
  const updated = sim.exportSaveData();
  sim.importSaveData(JSON.parse(JSON.stringify(updated)));
  expect(sim.getSnapshot().hullWidth).toBe(30);
  sim.selectShip('ship-2');
  expect(sim.getSnapshot().hullWidth).toBe(33);
});

async function saved(page: Page): Promise<SavedGame> {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key)!), KEY);
}

test('longer saved Leviathans retain authored layouts, move factory bow glazing, and build in the added columns', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const old = oldFleet();
  await page.addInitScript(data => {
    if (!sessionStorage.getItem('long-ship-seeded')) {
      localStorage.setItem('mega_cruise_save_v2', JSON.stringify(data));
      sessionStorage.setItem('long-ship-seeded', 'yes');
    }
    const scope = window as ProbedWindow, hook = new EventTarget();
    hook.addEventListener('observe', event => {
      const renderer = (event as CustomEvent).detail as THREE.WebGLRenderer;
      if (typeof renderer.render !== 'function') return;
      const render = renderer.render;
      renderer.render = function (scene, camera) {
        if (scene.getObjectByName('ship-renderer')) scope.__longShip = { scene: scene as THREE.Scene, camera };
        render.call(this, scene, camera);
      };
    });
    scope.__THREE_DEVTOOLS__ = hook;
  }, old);
  await page.goto('/');
  await expect(page.locator('#dock-deck-size')).toHaveText('33×12');
  await expect.poll(async () => (await saved(page)).sim.hullWidth).toBe(30);
  const loaded = await saved(page);
  expect(loaded.sim.rooms).toEqual(old.sim.rooms);
  expect(loaded.sim.funds).toBe(old.sim.funds);
  expect(loaded.doors).toEqual(old.doors);
  expect(loaded.stairs).toEqual(old.stairs);
  expect(loaded.walls.filter(w => w.bowWindow)).toEqual([{ ...old.walls[0], x: 32 }]);
  expect(loaded.walls.filter(w => !w.bowWindow)).toEqual(old.walls.filter(w => !w.bowWindow));
  expect(loaded.shipLayouts['ship-2'].walls.filter(w => w.bowWindow)).toEqual([{ ...old.shipLayouts['ship-2'].walls[0], x: 37 }]);
  expect(loaded.shipLayouts['ship-2'].walls.filter(w => !w.bowWindow)).toEqual(old.shipLayouts['ship-2'].walls.filter(w => !w.bowWindow));
  await page.locator('#dock-tool-hallway').click();
  const point = await page.evaluate(elevation => {
    const { scene, camera } = (window as ProbedWindow).__longShip!;
    const ship = scene.getObjectByName('ship-renderer')!;
    const p = ship.position.clone().set(31, elevation, 5).applyMatrix4(ship.matrixWorld).project(camera);
    const rect = document.querySelector('canvas')!.getBoundingClientRect();
    return { x: rect.left + (p.x + 1) * rect.width / 2, y: rect.top + (1 - p.y) * rect.height / 2 };
  }, deckElevation(0));
  await page.mouse.click(point.x, point.y);
  await expect.poll(async () => (await saved(page)).sim.rooms.some(r => r.cells.some(c => c.x === 31 && c.y === 5))).toBe(true);
  await page.locator('[data-select-ship="ship-2"]').click();
  await expect(page.locator('#dock-deck-size')).toHaveText('33×13');
  await page.locator('[data-mm-deck="5"]').click();
  await page.screenshot({ path: 'test-results/leviathan-long-forward-bridge.png' });
  await page.reload();
  await expect(page.locator('#dock-deck-size')).toHaveText('38×13');
  await page.locator('[data-select-ship="ship-3"]').click();
  await expect(page.locator('#dock-deck-size')).toHaveText('33×12');
  await expect.poll(async () => (await saved(page)).sim.hullWidth).toBe(30);
  expect((await saved(page)).walls.filter(w => w.bowWindow).every(w => w.x === 32)).toBe(true);
  expect(errors).toEqual([]);
});
