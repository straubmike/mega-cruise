import { expect, test, type Page } from '@playwright/test';
import type * as THREE from 'three';
import type { SavedWallSegment } from '@/core/DeckManager';
import { GameSim } from '@/sim/GameSim';
import { deckWidth } from '@/sim/DeckLayout';
import { ACHIEVEMENT_CATALOG } from '@/sim/data/achievements';
import type { OwnedShip, RoomInstance, StaffMember } from '@/sim/types';
import { createFleetDrydockLayout } from '@/systems/DrydockLayout';
import { bowLength } from '@/systems/ShipHull';
import { deckElevation } from '@/systems/ThreeAssets';

const STORAGE_KEY = 'mega_cruise_save_v2';
const cabin: RoomInstance = {
  id: 'room-1', code: '1A', typeId: 'bunk', x: 0, y: 1, z: 0,
  cells: [{ x: 0, y: 1 }, { x: 1, y: 1 }, { x: 0, y: 2 }, { x: 1, y: 2 }],
  cleanliness: 65, broken: false,
};
const crew: StaffMember = {
  id: 'staff-1', name: 'Carl', role: 'housekeeping', wagePerLeg: 40,
  assignedRoomId: cabin.id, assignedRoomIds: [cabin.id], activeRoomId: cabin.id, tipsEarned: 75,
};

function simulation(overrides: Record<string, unknown> = {}): GameSim {
  const sim = new GameSim({ onResizeFootprint: () => {}, onAddDeck: () => {} });
  sim.importSaveData({ ...sim.exportSaveData(), funds: 200_000, reputation: 100, voyageNumber: 5,
    completedMilestones: sim.getSnapshot().milestones.map((milestone) => milestone.id),
    unlockedAchievements: ACHIEVEMENT_CATALOG.map((achievement) => achievement.id),
    rooms: [structuredClone(cabin)], staff: [structuredClone(crew)], nextRoomSeq: 2, nextStaffSeq: 2,
    ...overrides,
  });
  return sim;
}

test('purchases retain ships and charge full price; selection restores each ship', () => {
  const sim = simulation({ completedRefits: ['custom-refit'], smartManagerEnabled: true });
  const original = structuredClone(sim.getOwnedShips()[0]);
  expect(sim.purchaseVessel('party_ferry')).toEqual({ ok: true });
  expect(sim.getSnapshot()).toMatchObject({ activeShipId: 'ship-2', funds: 188_000, rooms: [], staff: [], deckCount: 2 });
  expect(sim.getOwnedShips()).toHaveLength(2);
  expect(sim.getOwnedShips()[0]).toEqual(original);
  expect(sim.selectShip('ship-1')).toEqual({ ok: true });
  expect(sim.getOwnedShips()[0]).toEqual(original);
  expect(sim.getSnapshot()).toMatchObject({ vesselClassId: 'coastal_bucket', smartManagerEnabled: true, completedRefits: ['custom-refit'] });
  expect(sim.getSnapshot().progressionTier).toBe(4);
  // Another boat of the same class has a unique identity and a separate berth.
  expect(sim.purchaseVessel('party_ferry')).toEqual({ ok: true });
  expect(sim.getSnapshot()).toMatchObject({ activeShipId: 'ship-3', funds: 176_000 });
  expect(sim.getSnapshot().fleet.map((ship) => ship.berth)).toEqual([0, 1, 2]);
  expect(sim.getNetEquity()).toBe(176_000 + 3000 + 8500 * 2 + 300);
});

test('purchase validation leaves fleet and funds untouched on failure', () => {
  const sim = simulation({ funds: 2999 });
  const before = sim.exportSaveData();
  expect(sim.purchaseVessel('party_ferry').ok).toBe(false);
  expect(sim.purchaseVessel('coastal_bucket').ok).toBe(false);
  expect(sim.selectShip('missing-ship').ok).toBe(false);
  expect(sim.exportSaveData()).toEqual(before);
  const locked = simulation({ voyageNumber: 0 });
  expect(locked.purchaseVessel('party_ferry').ok).toBe(false);
  expect(locked.getOwnedShips()).toHaveLength(1);
});

test('multiple Starter Boats can be purchased without trading in existing boats, including after reload', () => {
  const sim = simulation();
  for (let i = 0; i < 3; i++) expect(sim.purchaseVessel('coastal_bucket').ok).toBe(true);
  expect(sim.getSnapshot()).toMatchObject({ funds: 191_000, vesselClassId: 'coastal_bucket', activeShipId: 'ship-4' });
  expect(sim.getSnapshot().fleet.map((ship) => ship.vesselClassId)).toEqual(Array(4).fill('coastal_bucket'));
  expect(new Set(sim.getSnapshot().fleet.map((ship) => ship.id)).size).toBe(4);
  const restored = simulation();
  restored.importSaveData(JSON.parse(JSON.stringify(sim.exportSaveData())));
  expect(restored.purchaseVessel('coastal_bucket').ok).toBe(true);
  expect(restored.getSnapshot()).toMatchObject({ funds: 188_000, activeShipId: 'ship-5' });
  expect(restored.getOwnedShips()).toHaveLength(5);
});

test('only the active boat simulates and fleet changes are blocked away from drydock', () => {
  const sim = simulation();
  sim.purchaseVessel('party_ferry');
  const inactive = structuredClone(sim.getOwnedShips().find((ship) => ship.id === 'ship-2'));
  sim.selectShip('ship-1');
  expect(sim.startVoyage().ok).toBe(true);
  const funds = sim.getSnapshot().funds;
  expect(sim.selectShip('ship-2').ok).toBe(false);
  expect(sim.purchaseVessel('resort_liner').ok).toBe(false);
  expect(sim.getSnapshot().funds).toBe(funds);
  sim.tick(5);
  expect(sim.getSnapshot().activeShipId).toBe('ship-1');
  expect(sim.getOwnedShips().find((ship) => ship.id === 'ship-2')).toEqual(inactive);
  sim.returnToDockNow();
  expect(sim.getSnapshot().phase).toBe('docked');
  expect(sim.selectShip('ship-2').ok).toBe(false);
  sim.returnToDrydock();
  expect(sim.selectShip('ship-2').ok).toBe(true);
});

test('fleet saves round-trip and trade-in replaces only the active berth', () => {
  const sim = simulation();
  sim.purchaseVessel('party_ferry');
  const original = structuredClone(sim.getOwnedShips()[0]);
  const reloaded = simulation();
  expect(reloaded.importSaveData(JSON.parse(JSON.stringify(sim.exportSaveData())))).toBe(true);
  expect(reloaded.getOwnedShips()).toEqual(sim.getOwnedShips());
  expect(reloaded.getSnapshot().activeShipId).toBe('ship-2');
  expect(reloaded.upgradeVesselClass('resort_liner').ok).toBe(true);
  expect(reloaded.getSnapshot().fleet).toHaveLength(2);
  expect(reloaded.getOwnedShips()[0]).toEqual(original);
  expect(reloaded.getOwnedShips()[1]).toMatchObject({ id: 'ship-2', berth: 1, vesselClassId: 'resort_liner' });
  expect(reloaded.purchaseVessel('party_ferry').ok).toBe(true);
  expect(reloaded.getSnapshot().activeShipId).toBe('ship-3');
});

test('legacy single-ship saves get an initial berth and expandable fleet', () => {
  const sim = simulation();
  expect(sim.importSaveData({ v: 1, funds: 50_000, voyageNumber: 1,
    vesselClassId: 'coastal_bucket', hullWidth: 10, hullHeight: 6, deckCount: 1,
    rooms: [structuredClone(cabin)], staff: [],
  })).toBe(true);
  expect(sim.getSnapshot().fleet).toEqual([{ id: 'ship-1', berth: 0, vesselClassId: 'coastal_bucket', hullWidth: 10, hullHeight: 6, deckCount: 1 }]);
  expect(createFleetDrydockLayout(sim.getSnapshot().fleet).ships[0].z).toBe(0);
  expect(sim.purchaseVessel('party_ferry').ok).toBe(true);
  expect(sim.selectShip('ship-1').ok).toBe(true);
  expect(sim.getRooms()).toEqual([cabin]);
});

test('fleet dock creates one empty berth and fits every hull without overlapping basins', () => {
  const sim = simulation({ funds: 1_000_000 });
  for (const id of ['party_ferry', 'resort_liner', 'mega_leviathan', 'party_ferry'] as const) sim.purchaseVessel(id);
  const layout = createFleetDrydockLayout(sim.getSnapshot().fleet);
  expect(layout.basins).toHaveLength(6);
  expect(layout.locks).toHaveLength(6);
  expect(layout.ships.map((ship) => ship.berth)).toEqual([0, 1, 2, 3, 4]);
  for (const ship of layout.ships) {
    expect(ship.width).toBe(deckWidth(ship.hullWidth, ship.deckCount, 0));
    const basin = layout.basins[ship.berth];
    expect(ship.x - 1.85).toBeGreaterThan(basin.minX);
    expect(ship.x + ship.width + bowLength(ship.hullHeight)).toBeLessThan(basin.maxX);
    expect(ship.z - 0.8).toBeGreaterThan(basin.minZ);
    expect(ship.z + ship.hullHeight).toBeLessThan(basin.maxZ);
    expect(ship.z + (ship.hullHeight - 1) / 2).toBeCloseTo(layout.locks[ship.berth].centerZ);
    expect((ship.x - 1.85 - basin.minX)).toBeCloseTo(basin.maxX - (ship.x + ship.width + bowLength(ship.hullHeight)));
  }
  for (let i = 1; i < layout.basins.length; i++) {
    expect(layout.basins[i - 1].minZ - layout.basins[i].maxZ).toBe(8);
  }
});

type SavedGame = { sim: Record<string, unknown> & { inactiveShips: OwnedShip[]; rooms: RoomInstance[] }; walls: SavedWallSegment[]; doors: unknown[]; stairs: unknown[]; shipLayouts: Record<string, unknown> };
type ProbedWindow = Window & { __THREE_DEVTOOLS__?: EventTarget; __fleetProbe?: { scene: THREE.Scene; camera: THREE.Camera } };

function shipButton(page: Page, shipId: string) {
  return page.locator(`[data-select-ship="${shipId}"]`);
}

async function saved(page: Page): Promise<SavedGame> {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY);
}

async function seedBrowser(page: Page, overrides: Record<string, unknown> = {},
  layout: { walls?: SavedWallSegment[]; shipLayouts?: Record<string, unknown> } = {}): Promise<void> {
  const sim = simulation({ rooms: [{ ...structuredClone(cabin), cleanliness: 100 }],
    staff: [{ ...structuredClone(crew), activeRoomId: null }], ...overrides }).exportSaveData();
  const initial = { sim,
    walls: [{ x: 3, y: 2, z: 0, edge: 1, style: 'window_wall' }],
    doors: [{ x: 3, y: 2, z: 0, edge: 1 }],
    stairs: Number(sim.deckCount) > 1 ? [{ x: 3, y: 4, z: 0, graphic: 'column' }, { x: 3, y: 4, z: 1, graphic: 'column' }] : [],
    bowGlazingVersion: 1,
    ...layout,
  };
  await page.addInitScript(({ key, data }) => {
    if (!sessionStorage.getItem('fleet-test-seeded')) {
      localStorage.setItem(key, JSON.stringify(data));
      sessionStorage.setItem('fleet-test-seeded', 'yes');
    }
    const scope = window as ProbedWindow;
    const hook = new EventTarget();
    hook.addEventListener('observe', (event) => {
      const renderer = (event as CustomEvent).detail as THREE.WebGLRenderer;
      if (typeof renderer.render !== 'function') return;
      const render = renderer.render;
      renderer.render = function (scene, camera) {
        scope.__fleetProbe = { scene: scene as THREE.Scene, camera };
        return render.call(this, scene, camera);
      };
    });
    scope.__THREE_DEVTOOLS__ = hook;
  }, { key: STORAGE_KEY, data: initial });
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  const activeShipId = String(sim.activeShipId ?? 'ship-1');
  await expect(shipButton(page, activeShipId)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => Boolean((await saved(page)).shipLayouts?.[activeShipId])).toBe(true);
}

async function projectActiveCell(page: Page, x: number, y: number) {
  return page.evaluate(({ x, y, elevation }) => {
    const { scene, camera } = (window as ProbedWindow).__fleetProbe!;
    const ship = scene.children.find((object) => object.userData.active === true)!;
    const point = ship.position.clone().set(x, elevation, y).applyMatrix4(ship.matrixWorld).project(camera);
    const rect = document.querySelector('canvas')!.getBoundingClientRect();
    return { x: rect.left + (point.x + 1) * rect.width / 2, y: rect.top + (1 - point.y) * rect.height / 2 };
  }, { x, y, elevation: deckElevation(0) });
}

test('buying, building and selecting ships moves the camera and preserves layouts across reload', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await seedBrowser(page, { deckCount: 2 });
  const original = await saved(page);
  const firstCamera = await page.evaluate(() => (window as ProbedWindow).__fleetProbe!.camera.position.toArray());
  await page.locator('#top-btn-shipyard').click();
  await expect(page.locator('[data-upgrade-vessel="party_ferry"]')).toBeEnabled();
  await page.locator('[data-purchase-vessel="party_ferry"]').click();
  await expect(shipButton(page, 'ship-2')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-select-ship]')).toHaveCount(2);
  await expect(page.locator('#fleet-selector')).toContainText('Berth 3 empty');
  await expect.poll(async () => (await saved(page)).sim.activeShipId).toBe('ship-2');
  const purchase = await saved(page);
  expect(purchase.walls.filter((wall) => wall.z === 1)).toEqual([]);
  expect(purchase.walls.filter((wall) => wall.z === 0 && wall.bowWindow)).toHaveLength(8);
  expect(purchase.sim.funds).toBe(188_000);
  expect(purchase.sim.rooms).toEqual([]);
  expect(purchase.sim.inactiveShips[0].rooms).toEqual(original.sim.rooms);
  expect(purchase.sim.inactiveShips[0].staff).toEqual(original.sim.staff);
  await expect.poll(() => page.evaluate(() => {
    const scene = (window as ProbedWindow).__fleetProbe!.scene;
    return scene.children.find((object) => object.name === 'pier-9-drydock')!.userData.berthCount;
  })).toBe(3);
  const secondCamera = await page.evaluate(() => (window as ProbedWindow).__fleetProbe!.camera.position.toArray());
  expect(Math.abs(secondCamera[2] - firstCamera[2])).toBeGreaterThan(20);
  // Close the drawer, then construct on the boat in the second berth using actual world projection.
  await page.keyboard.press('Escape');
  await page.locator('[data-mm-deck="1"]').click();
  expect(await page.evaluate(() => (window as ProbedWindow).__fleetProbe!.scene
    .getObjectByName('ship-renderer')!.getObjectByName('deck-walls-1')!.children.length)).toBe(0);
  await page.screenshot({ path: 'test-results/open-top-deck.png' });
  await page.locator('[data-mm-deck="0"]').click();
  await page.locator('[data-bottom-menu="cabins"]').click();
  await page.locator('[data-build-room="bunk"]').click();
  const start = await projectActiveCell(page, 0, 1), end = await projectActiveCell(page, 1, 2);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await saved(page)).sim.rooms.length).toBe(1);
  const secondRooms = (await saved(page)).sim.rooms;
  expect(secondRooms[0].cells).toHaveLength(4);
  await page.locator('#dock-tool-wall').click();
  await page.locator('[data-build-wall="solid"]').click();
  const wallStart = await projectActiveCell(page, 3, 1.53), wallEnd = await projectActiveCell(page, 5, 1.53);
  await page.mouse.click(wallStart.x, wallStart.y);
  await page.mouse.click(wallEnd.x, wallEnd.y);
  await expect.poll(async () => (await saved(page)).walls.filter((wall) => !wall.bowWindow).map((wall) => wall.x).sort()).toEqual([3, 4, 5]);
  const secondWalls = (await saved(page)).walls;
  await page.locator('[data-mm-deck="1"]').click();
  await shipButton(page, 'ship-1').click();
  await expect.poll(async () => (await saved(page)).sim.activeShipId).toBe('ship-1');
  const restored = await saved(page);
  expect(restored.sim.rooms).toEqual(original.sim.rooms);
  expect(restored.sim.staff).toEqual(original.sim.staff);
  expect(restored.walls).toEqual(original.walls);
  expect(restored.doors).toEqual(original.doors);
  expect(restored.stairs).toEqual(original.stairs);
  await page.reload();
  await expect(shipButton(page, 'ship-1')).toHaveAttribute('aria-pressed', 'true');
  await shipButton(page, 'ship-2').click();
  await expect.poll(async () => (await saved(page)).sim.activeShipId).toBe('ship-2');
  expect((await saved(page)).sim.rooms).toEqual(secondRooms);
  expect((await saved(page)).walls).toEqual(secondWalls);
  await expect(page.locator('[data-mm-deck="1"]')).toHaveClass(/active/);
  await page.reload();
  await expect(shipButton(page, 'ship-2')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-mm-deck="0"]')).toHaveClass(/active/);
  await page.locator('#top-btn-shipyard').click();
  await page.locator('[data-purchase-vessel="party_ferry"]').click();
  await expect(page.locator('[data-select-ship]')).toHaveCount(3);
  await expect(page.locator('[data-select-ship] svg')).toHaveCount(3);
  await expect(page.locator('#fleet-selector select')).toHaveCount(0);
  await expect(shipButton(page, 'ship-3')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#fleet-selector')).toContainText('Berth 4 empty');
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => {
    const scene = (window as ProbedWindow).__fleetProbe!.scene;
    return scene.children.filter((object) => object.userData.shipId && object.userData.active === true).length;
  })).toBe(1);
  await page.screenshot({ path: 'test-results/multi-ship-selected.png' });
  expect(errors).toEqual([]);
});

test('selector is locked while cruising and other boats remain unchanged', async ({ page }) => {
  await seedBrowser(page);
  await page.locator('#top-btn-shipyard').click();
  await page.locator('[data-purchase-vessel="party_ferry"]').click();
  await page.keyboard.press('Escape');
  await shipButton(page, 'ship-1').click();
  await expect.poll(async () => (await saved(page)).sim.activeShipId).toBe('ship-1');
  const berthed = (await saved(page)).sim.inactiveShips;
  await page.locator('#btn-sail').click();
  await expect(page.locator('[data-select-ship]:enabled')).toHaveCount(0);
  await expect(page.locator('#fleet-selector')).toContainText('Return to drydock');
  await expect.poll(() => page.evaluate(() => {
    const scene = (window as ProbedWindow).__fleetProbe!.scene;
    return scene.children.filter((object) => object.name.startsWith('berthed-') && object.visible).length;
  })).toBe(0);
  await page.locator('#btn-return-now').click();
  await expect(page.locator('[data-select-ship]:enabled')).toHaveCount(0);
  await page.locator('#btn-return-drydock').click();
  await expect(page.locator('[data-select-ship]:enabled')).toHaveCount(2);
  await expect.poll(async () => (await saved(page)).sim.inactiveShips).toEqual(berthed);
  await shipButton(page, 'ship-2').click();
  await expect(page.locator('#btn-sail')).toBeDisabled();
});

test('Starter Boats remain purchasable while owned and have separate icon selectors', async ({ page }) => {
  await seedBrowser(page);
  await page.locator('#top-btn-shipyard').click();
  const starter = page.locator('[data-purchase-vessel="coastal_bucket"]');
  await expect(starter).toBeEnabled();
  await expect(starter).toContainText('$3,000');
  await starter.click();
  await expect(shipButton(page, 'ship-2')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-select-ship]')).toHaveCount(2);
  await expect(starter).toBeEnabled();
  await starter.click();
  await expect(shipButton(page, 'ship-3')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await saved(page)).sim.funds).toBe(194_000);
  await expect(page.locator('[data-select-ship] svg use')).toHaveCount(3);
  await expect(shipButton(page, 'ship-3').locator('use')).toHaveAttribute('href', '/hud/icons.svg#boat-starter');
  await page.keyboard.press('Escape');
  await shipButton(page, 'ship-1').click();
  await page.locator('#top-btn-shipyard').click();
  await expect(starter).toBeEnabled();
  await page.reload();
  await expect(shipButton(page, 'ship-1')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#top-btn-shipyard').click();
  await expect(starter).toBeEnabled();
});

test('saved fleet boats remove factory top fronts while preserving lower glazing and player glass', async ({ page }) => {
  const sim = simulation({ vesselClassId: 'party_ferry', hullWidth: 12, hullHeight: 8, deckCount: 2 });
  sim.purchaseVessel('party_ferry');
  const lower = Array.from({ length: 8 }, (_, y) => ({
    x: 12, y, z: 0, edge: 1 as const, style: 'slanted_tinted_glass' as const, bowWindow: true,
  }));
  const retainedLower = lower;
  const playerGlass = { x: 11, y: 0, z: 1, edge: 1 as const, style: 'tinted_glass' as const };
  const legacyWalls = [...lower, playerGlass, ...Array.from({ length: 7 }, (_, i) => ({
    x: 11, y: i + 1, z: 1, edge: 1 as const, style: 'tinted_glass' as const, bowWindow: true,
  }))];
  await seedBrowser(page, sim.exportSaveData(), { walls: legacyWalls,
    shipLayouts: { 'ship-1': { walls: legacyWalls, doors: [], stairs: [], activeDeck: 0 } },
  });
  const cleaned = await saved(page);
  expect(cleaned.walls).toEqual([...retainedLower, playerGlass]);
  expect((cleaned.shipLayouts['ship-1'] as { walls: SavedWallSegment[] }).walls).toEqual([...retainedLower, playerGlass]);
  await shipButton(page, 'ship-1').click();
  await expect.poll(async () => (await saved(page)).sim.activeShipId).toBe('ship-1');
  expect((await saved(page)).walls).toEqual([...retainedLower, playerGlass]);
  await page.reload();
  await expect(shipButton(page, 'ship-1')).toHaveAttribute('aria-pressed', 'true');
  expect((await saved(page)).walls).toEqual([...retainedLower, playerGlass]);
});
