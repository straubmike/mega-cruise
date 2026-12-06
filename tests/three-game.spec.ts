import { test, expect, Page } from '@playwright/test';
import * as THREE from 'three';
import { ACHIEVEMENT_CATALOG } from '@/sim/data/achievements';
import { VESSEL_CLASSES } from '@/sim/data/vessels';
import { createDrydockLayout } from '@/systems/DrydockLayout';
import { bowLength } from '@/systems/ShipHull';
import { DECK_CLEAR_HEIGHT, DECK_HEIGHT, DECK_PLATE_THICKNESS, deckElevation, deckOffsetX } from '@/systems/ThreeAssets';
import type { WallStyle } from '@/core/DeckManager';

const STORAGE_KEY = 'mega_cruise_save_v2';
type Cell = { x: number; y: number; rotation?: number };
type SavedRoom = { id: string; code: string; typeId: string; rotation?: number; x: number; y: number; z: number; cells: Cell[]; cleanliness: number; broken: boolean };
type SavedStair = { x: number; y: number; z: number; graphic: 'column' | 'up_down' | 'up' | 'down' };
type SavedGame = { sim: { v: number; funds: number; rooms: SavedRoom[]; staff?: unknown[]; hullWidth: number; hullHeight: number; deckCount: number; [key: string]: unknown }; walls: { x: number; y: number; z: number; edge: number; style?: WallStyle; bowWindow?: boolean }[]; doors: { x: number; y: number; z: number; edge: number }[]; stairs?: SavedStair[]; bowGlazingVersion?: number; deckGrowthVersion?: number; shipLayouts?: Record<string, unknown> };
type ProbedWindow = Window & {
  __THREE_DEVTOOLS__?: EventTarget;
  __shipProbe?: { scene: THREE.Object3D; camera: THREE.Camera };
};

/** World-space fixtures are projected independently of the input implementation. */
function project(page: Page, x: number, y: number, w = 10, h = 6, deck = 0, azimuth = Math.PI * 3 / 4, zoom = 1.35): Cell {
  const viewport = page.viewportSize()!;
  const bowTip = w + Math.max(7.4, h * 0.65);
  const span = Math.max(22, bowTip + 1.85 + h);
  const aspect = viewport.width / viewport.height;
  const camera = new THREE.OrthographicCamera(-span * aspect / 2, span * aspect / 2, span / 2, -span / 2, 0.1, 180);
  const target = new THREE.Vector3((bowTip - 1.85) / 2, deck * DECK_HEIGHT * 0.75, (h - 1) / 2);
  const polar = 68 * Math.PI / 180;
  camera.position.set(target.x + 40 * Math.sin(polar) * Math.sin(azimuth), target.y + 40 * Math.cos(polar), target.z + 40 * Math.sin(polar) * Math.cos(azimuth));
  camera.zoom = zoom;
  camera.updateProjectionMatrix();
  camera.lookAt(target);
  camera.updateMatrixWorld();
  const point = new THREE.Vector3(x + deckOffsetX(deck), deckElevation(deck), y).project(camera);
  return { x: (point.x + 1) * viewport.width / 2, y: (1 - point.y) * viewport.height / 2 };
}

async function drag(page: Page, from: Cell, to: Cell): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

async function saved(page: Page): Promise<SavedGame | null> {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key) || 'null'), STORAGE_KEY);
}

async function zone(page: Page, category: string, type: string, x: number, y: number, nx = x, ny = y): Promise<void> {
  await page.locator(`[data-bottom-menu="${category}"]`).click();
  await page.locator(`[data-build-room="${type}"]`).click();
  await drag(page, project(page, x, y), project(page, nx, ny));
}

async function seed(page: Page, save: SavedGame): Promise<void> {
  await page.addInitScript(({ key, data }) => {
    if (sessionStorage.getItem('test-seeded')) return;
    localStorage.setItem(key, JSON.stringify(data));
    sessionStorage.setItem('test-seeded', 'yes');
  }, { key: STORAGE_KEY, data: save });
}

function room(id: number, typeId: string, x: number, y: number, z = 0, width = 2, height = 2): SavedRoom {
  const cells: Cell[] = [];
  for (let dx = 0; dx < width; dx++) for (let dy = 0; dy < height; dy++) cells.push({ x: x + dx, y: y + dy });
  return { id: `room-${id}`, code: `${z + 1}${String.fromCharCode(64 + id)}`, typeId, x, y, z, cells, cleanliness: 100, broken: false };
}

function starterSave(): SavedGame {
  return {
    sim: { v: 1, funds: 100_000, hullWidth: 10, hullHeight: 6, deckCount: 1, vesselClassId: 'coastal_bucket', nextRoomSeq: 10,
      rooms: [room(1, 'bunk', 0, 1), room(2, 'staff_cabin', 3, 4), room(3, 'snack', 4, 1), room(4, 'toilet', 8, 1, 0, 1, 2)] },
    walls: [], doors: [], stairs: [], bowGlazingVersion: 1, deckGrowthVersion: 1,
  };
}

test('renders Three.js, zones rooms, inspects and saves the playable layout across reload', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error' && !message.text().includes('favicon')) errors.push(message.text()); });
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await expect(page.locator('canvas')).toHaveCount(1);
  // The starter deck has upright tinted bow glazing and a blank interior.
  await expect.poll(async () => (await saved(page))?.walls.length).toBe(6);
  expect((await saved(page))!.walls.every((wall) => wall.bowWindow && wall.style === 'tinted_glass')).toBe(true);
  await zone(page, 'cabins', 'bunk', 0, 1, 1, 2);
  await expect.poll(async () => (await saved(page))?.sim.rooms.length).toBe(1);
  await zone(page, 'cabins', 'staff_cabin', 3, 4, 4, 5);
  await zone(page, 'food', 'snack', 4, 1, 5, 2);
  await zone(page, 'ops', 'toilet', 8, 1, 8, 2);
  await zone(page, 'fun', 'slots', 7, 4, 8, 5);
  await expect.poll(async () => (await saved(page))?.sim.rooms.length).toBe(5);
  const layout = await saved(page);
  await page.locator('#dock-tool-select').click();
  const p = project(page, 0, 1);
  await page.mouse.click(p.x, p.y);
  await expect(page.locator('#room-inspector')).toContainText('Room 1A');
  await page.reload();
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  expect((await saved(page))?.sim.rooms).toEqual(layout?.sim.rooms);
  await expect(page.locator('#top-funds')).toHaveText(`$${layout!.sim.funds.toLocaleString('en-US')}`);
  await expect(page.locator('#btn-sail')).toBeEnabled();
  await page.locator('#dock-tool-demolish').click();
  await drag(page, project(page, 0, 1), project(page, 1, 2));
  await expect.poll(async () => (await saved(page))?.sim.rooms.length).toBe(4);
  expect((await saved(page))?.sim.rooms.some((room) => room.id === 'room-1')).toBe(false);
  expect(errors).toEqual([]);
});

test('wall and door tools preserve edges; demolish and pointer cancellation work in 3D', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await page.locator('#dock-tool-wall').click();
  await page.locator('[data-build-wall="solid"]').click();
  const a = project(page, 2, 1.53);
  const b = project(page, 4, 1.53);
  await page.mouse.click(a.x, a.y);
  await page.mouse.click(b.x, b.y);
  await expect.poll(async () => (await saved(page))?.walls.filter((w) => w.y === 1 && w.edge === 2 || w.y === 2 && w.edge === 0).length).toBe(3);
  await page.locator('#dock-tool-door').click();
  const middle = project(page, 3, 1.53);
  await page.mouse.click(middle.x, middle.y);
  await expect.poll(async () => (await saved(page))?.doors.length).toBe(1);
  await page.locator('#dock-tool-demolish').click();
  await page.mouse.click(middle.x, middle.y);
  await expect.poll(async () => (await saved(page))?.doors.length).toBe(0);
  await page.locator('[data-bottom-menu="cabins"]').click();
  await page.locator('[data-build-room="bunk"]').click();
  const start = project(page, 6, 3);
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.locator('canvas').dispatchEvent('pointercancel');
  await page.mouse.up();
  expect((await saved(page))?.sim.rooms).toHaveLength(0);
  await page.reload();
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  expect((await saved(page))?.walls.length).toBeGreaterThan(0);
});

test('Walls submenu builds, replaces, saves, and clears full glass, slanted panels, and window walls', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await page.locator('#dock-tool-wall').click();
  await expect(page.locator('[data-build-wall]')).toHaveCount(6);
  await expect(page.locator('[data-build-wall="glass"] strong')).toHaveText('Full Glass');
  await expect(page.locator('[data-build-wall="window_wall"] strong')).toHaveText('Glass Wall');
  await expect(page.locator('[data-build-wall="tinted_glass"] strong')).toHaveText('Tinted Full Glass');
  await page.screenshot({ path: 'test-results/wall-panel-menu.png' });
  await page.locator('[data-build-wall="glass"]').click();
  await expect(page.locator('#bottom-drawer')).toHaveAttribute('aria-hidden', 'true');
  await expect(page.locator('#active-tool-text')).toContainText('Full Glass');
  const start = project(page, 2, 1.53), end = project(page, 4, 1.53);
  await page.mouse.click(start.x, start.y);
  await page.mouse.click(end.x, end.y);
  await expect.poll(async () => (await saved(page))?.walls.filter((wall) => wall.style === 'glass').length).toBe(3);
  // Paint a different panel over an existing run without creating duplicate barriers.
  await page.locator('#dock-tool-wall').click();
  await page.locator('[data-build-wall="slanted_glass"]').click();
  await page.mouse.click(start.x, start.y);
  await page.mouse.click(end.x, end.y);
  await expect.poll(async () => (await saved(page))?.walls.filter((wall) => wall.style === 'slanted_glass').length).toBe(3);
  expect((await saved(page))!.walls.filter((wall) => !wall.bowWindow)).toHaveLength(3);
  await page.screenshot({ path: 'test-results/slanted-glass-panels.png' });
  for (const style of ['tinted_glass', 'slanted_tinted_glass']) {
    await page.locator('#dock-tool-wall').click();
    await page.locator(`[data-build-wall="${style}"]`).click();
    await page.mouse.click(start.x, start.y);
    await page.mouse.click(end.x, end.y);
    await expect.poll(async () => (await saved(page))?.walls.filter((wall) => !wall.bowWindow && wall.style === style).length).toBe(3);
  }
  await page.screenshot({ path: 'test-results/tinted-slanted-glass-panels.png' });
  await page.locator('#dock-tool-wall').click();
  await page.locator('[data-build-wall="window_wall"]').click();
  await expect(page.locator('#active-tool-text')).toContainText('Glass Wall');
  await page.mouse.click(start.x, start.y);
  await page.mouse.click(end.x, end.y);
  await expect.poll(async () => (await saved(page))?.walls.filter((wall) => !wall.bowWindow && wall.style === 'window_wall').length).toBe(3);
  await page.screenshot({ path: 'test-results/window-wall-panels.png' });
  await page.reload();
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  expect((await saved(page))!.walls.filter((wall) => !wall.bowWindow).every((wall) => wall.style === 'window_wall')).toBe(true);
  await page.locator('#dock-tool-demolish').click();
  const middle = project(page, 3, 1.53);
  await page.mouse.click(middle.x, middle.y);
  await expect.poll(async () => (await saved(page))?.walls.filter((wall) => !wall.bowWindow).length).toBe(2);
  expect(errors).toEqual([]);
});

test('placed walls trim behind slanted glass and restore their shape when the glazing is removed', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const scope = window as ProbedWindow;
    const hook = new EventTarget();
    hook.addEventListener('observe', (event) => {
      const renderer = (event as CustomEvent).detail as THREE.WebGLRenderer;
      if (typeof renderer.render !== 'function') return;
      const render = renderer.render;
      renderer.render = function (scene, camera) {
        if (scene.getObjectByName('ship-renderer')) scope.__shipProbe = { scene, camera };
        render.call(this, scene, camera);
      };
    });
    scope.__THREE_DEVTOOLS__ = hook;
  });
  const save = starterSave();
  save.sim.rooms = [];
  save.walls = [
    { x: 9, y: 1, z: 0, edge: 1, style: 'slanted_tinted_glass' },
    { x: 9, y: 2, z: 0, edge: 1, style: 'slanted_tinted_glass' },
    { x: 9, y: 4, z: 0, edge: 0 }, // Outside this glass run: keep the original shape.
  ];
  await seed(page, save);
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as ProbedWindow).__shipProbe));
  const inspect = () => page.evaluate(() => {
    const level = (window as ProbedWindow).__shipProbe!.scene.getObjectByName('deck-walls-0')!;
    let count = 0, excess = -Infinity, distantMaxX = -Infinity;
    level.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (!mesh.isMesh || (mesh.material as THREE.MeshStandardMaterial).color.getHex() !== 0xe7e4d7) return;
      const positions = mesh.geometry.getAttribute('position');
      for (let i = 0; i < positions.count; i++) {
        const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i);
        if (z > 1.4 && z < 1.6) { count++; excess = Math.max(excess, x - 9.5 + (y - 0.04) / 1.27); }
        if (z > 3.4 && z < 3.6) distantMaxX = Math.max(distantMaxX, x);
      }
    });
    return { count, excess, distantMaxX };
  });
  for (const style of ['solid', 'window_wall']) {
    await page.locator('#dock-tool-wall').click();
    await page.locator(`[data-build-wall="${style}"]`).click();
    const point = project(page, 9, 1.53);
    await page.mouse.click(point.x, point.y);
    await page.mouse.click(point.x, point.y);
    await expect.poll(async () => (await saved(page))?.walls.filter((wall) => wall.x === 9 &&
      (wall.edge === 2 && wall.y === 1 || wall.edge === 0 && wall.y === 2) && (wall.style ?? 'solid') === style).length).toBe(1);
    await expect.poll(async () => (await inspect()).count).toBeGreaterThan(0);
    expect((await inspect()).excess).toBeLessThan(-0.009);
    expect((await inspect()).distantMaxX).toBeCloseTo(9.5125);
  }
  await page.screenshot({ path: 'test-results/trimmed-wall-glass-junction.png' });
  await page.reload();
  await page.waitForFunction(() => Boolean((window as ProbedWindow).__shipProbe));
  expect((await inspect()).excess).toBeLessThan(-0.009);
  await page.locator('#dock-tool-demolish').click();
  for (const y of [1, 2]) {
    const point = project(page, 9.47, y);
    await page.mouse.click(point.x, point.y);
  }
  await expect.poll(async () => (await saved(page))?.walls.filter((wall) => wall.style === 'slanted_tinted_glass').length).toBe(0);
  await expect.poll(async () => (await inspect()).excess).toBeGreaterThan(0.4);
  expect(errors).toEqual([]);
});

test('adding decks extends lower bows with usable cells and preserves the growth through reload', async ({ page }) => {
  const save = starterSave();
  save.sim.vesselClassId = 'party_ferry';
  save.walls = [{ x: 9, y: 2, edge: 1, z: 0, style: 'tinted_glass', bowWindow: true }];
  const originalRooms = save.sim.rooms;
  await seed(page, save);
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await page.screenshot({ path: 'test-results/pointed-bow.png' });
  await page.locator('#top-btn-shipyard').click();
  await page.locator('[data-stamp-deck]').click();
  await expect(page.locator('#dock-deck-size')).toHaveText('10×6');
  await expect.poll(async () => (await saved(page))?.walls.filter((wall) => wall.z === 1).length).toBe(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('q');
  await expect(page.locator('#dock-deck-size')).toHaveText('11×6');
  // The extra bow row is usable space, while existing rooms stay in place.
  await page.locator('#dock-tool-hallway').click();
  await page.waitForTimeout(300);
  await drag(page, project(page, 10, 3), project(page, 10, 4));
  await expect.poll(async () => (await saved(page))?.sim.rooms.some((r) => r.typeId === 'hallway' && r.cells.some((c) => c.x === 10))).toBe(true);
  await page.locator('#top-btn-shipyard').click();
  await page.locator('[data-stamp-deck]').click();
  await expect(page.locator('#dock-deck-num')).toHaveText('Deck 3/3');
  await expect(page.locator('#dock-deck-size')).toHaveText('10×6');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await saved(page))?.walls.length).toBe(1);
  const result = (await saved(page))!;
  expect(result.walls).toEqual([{ x: 11, y: 2, edge: 1, z: 0, style: 'tinted_glass', bowWindow: true }]);
  expect(result.sim.rooms.filter((room) => room.typeId !== 'hallway')).toEqual(originalRooms);
  await page.keyboard.press('v');
  await page.mouse.wheel(0, -240);
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'test-results/three-deck-sloping-bow.png' });
  await page.keyboard.down('Alt');
  await drag(page, { x: 800, y: 500 }, { x: 890, y: 520 });
  await page.keyboard.up('Alt');
  await page.screenshot({ path: 'test-results/three-deck-bow-profile.png' });
  await page.reload();
  await expect(page.locator('#dock-deck-size')).toHaveText('12×6');
  expect((await saved(page))!.walls).toEqual(result.walls);
  await page.keyboard.press('e');
  await expect(page.locator('#dock-deck-size')).toHaveText('11×6');
  await page.keyboard.press('e');
  await expect(page.locator('#dock-deck-size')).toHaveText('10×6');
});

test('pre-growth saves recover bottom glass once and preserve rooms, stairs, doors, and player panels', async ({ page }) => {
  const save = starterSave();
  delete save.deckGrowthVersion;
  save.sim.deckCount = 3;
  save.sim.vesselClassId = 'party_ferry';
  save.walls = [{ x: 11, y: 1, z: 0, edge: 1, style: 'glass' },
    { x: 2, y: 2, z: 0, edge: 1 }, { x: 9, y: 2, z: 2, edge: 1, style: 'tinted_glass' }];
  save.doors = [{ x: 3, y: 3, z: 0, edge: 0 }];
  save.stairs = [{ x: 3, y: 4, z: 0, graphic: 'up' }, { x: 3, y: 4, z: 1, graphic: 'down' }];
  save.shipLayouts = { 'ship-1': { walls: save.walls, doors: save.doors, stairs: save.stairs, activeDeck: 0 } };
  await seed(page, save);
  await page.goto('/');
  await expect(page.locator('#dock-deck-size')).toHaveText('12×6');
  await expect.poll(async () => (await saved(page))?.deckGrowthVersion).toBe(1);
  const repaired = (await saved(page))!;
  expect(repaired.sim.rooms).toEqual(save.sim.rooms);
  expect(repaired.sim.funds).toBe(save.sim.funds);
  expect(repaired.doors).toEqual(save.doors);
  expect(repaired.stairs).toEqual(save.stairs);
  expect(repaired.walls).toEqual(expect.arrayContaining(save.walls));
  expect((repaired.shipLayouts?.['ship-1'] as { walls: unknown[] }).walls).toEqual(repaired.walls);
  const bow = repaired.walls.filter((wall) => wall.z === 0 && wall.x === 11 && wall.edge === 1);
  expect(bow).toHaveLength(6);
  expect(bow.filter((wall) => wall.y !== 1).every((wall) => wall.style === 'slanted_tinted_glass' && wall.bowWindow)).toBe(true);
  expect(repaired.walls.filter((wall) => wall.z === 2)).toEqual(save.walls.filter((wall) => wall.z === 2));
  await page.screenshot({ path: 'test-results/recovered-bottom-glass.png' });
  await page.locator('#dock-tool-wall').click();
  await page.locator('[data-build-wall="glass"]').click();
  const pane = project(page, 11.47, 3, 12);
  await page.keyboard.down('Shift');
  await page.mouse.click(pane.x, pane.y);
  await page.keyboard.up('Shift');
  const hasDeletedPane = async () => (await saved(page))!.walls.some((wall) => wall.z === 0 && wall.x === 11 && wall.y === 3 && wall.edge === 1);
  await expect.poll(hasDeletedPane).toBe(false);
  await page.reload();
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  expect(await hasDeletedPane()).toBe(false);
});

test('deck additions keep the real lower layout and camera scale without forcing glass', async ({ page }) => {
  // Three's existing devtools hook observes the actual renderer without adding game UI or debug APIs.
  await page.addInitScript(() => {
    const scope = window as ProbedWindow;
    const hook = new EventTarget();
    hook.addEventListener('observe', (event) => {
      const observed = (event as CustomEvent).detail as THREE.WebGLRenderer;
      if (typeof observed.render !== 'function') return;
      const render = observed.render;
      observed.render = function (scene, camera) {
        if (scene.getObjectByName('ship-renderer')) scope.__shipProbe = { scene, camera };
        render.call(this, scene, camera);
      };
    });
    scope.__THREE_DEVTOOLS__ = hook;
  });
  const save = starterSave();
  save.sim.vesselClassId = 'party_ferry';
  save.walls = [{ x: 2, y: 2, edge: 1, z: 0 }];
  save.doors = [{ x: 3, y: 4, edge: 0, z: 0 }];
  await seed(page, save);
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as ProbedWindow).__shipProbe));
  await page.locator('#top-btn-crew').click();
  await page.locator('[data-hire-role="housekeeping"]').click();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => {
    const heads = (window as ProbedWindow).__shipProbe?.scene.getObjectByName('ship-agent-heads') as THREE.InstancedMesh | undefined;
    return Boolean(heads && heads.count > 0);
  });
  const inspect = () => page.evaluate(() => {
    const { scene, camera } = (window as ProbedWindow).__shipProbe!;
    const ship = scene.getObjectByName('ship-renderer')!;
    const geometryInfo = (mesh: THREE.Mesh) => {
      mesh.geometry.computeBoundingBox();
      return { color: (mesh.material as THREE.MeshStandardMaterial).color.getHex(),
        vertices: mesh.geometry.getAttribute('position').count,
        min: mesh.geometry.boundingBox!.min.toArray(), max: mesh.geometry.boundingBox!.max.toArray() };
    };
    const floors = scene.getObjectByName('ship-floors')!.children.map((floor) => {
      const tiles = floor.children.find((node) => (node as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh;
      const matrix = floor.matrixWorld.elements;
      tiles.geometry.computeBoundingBox();
      return { name: floor.name, x: matrix[12], y: matrix[13], tiles: tiles.count,
        scale: [Math.hypot(matrix[0], matrix[1], matrix[2]), Math.hypot(matrix[4], matrix[5], matrix[6]), Math.hypot(matrix[8], matrix[9], matrix[10])],
        tileSize: tiles.geometry.boundingBox!.max.toArray().map((max, i) => max - tiles.geometry.boundingBox!.min.toArray()[i]) };
    });
    const rooms = ship.getObjectByName('ship-rooms')!.children.filter((node) => (node as THREE.Mesh).isMesh).map((node) => geometryInfo(node as THREE.Mesh));
    const lowerWalls: ReturnType<typeof geometryInfo>[] = [];
    ship.getObjectByName('deck-walls-0')!.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (mesh.isMesh && !Array.isArray(mesh.material) && (mesh.material as THREE.MeshStandardMaterial).color.getHex() === 0xe7e4d7) lowerWalls.push(geometryInfo(mesh));
    });
    const hullColors: number[] = [];
    const hullHeights: Record<string, number[]> = {};
    ship.getObjectByName('ship-hull')!.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (!mesh.isMesh || Array.isArray(mesh.material)) return;
      const color = (mesh.material as THREE.MeshStandardMaterial).color.getHex();
      hullColors.push(color);
      if (color === 0xe4e4d5 || color === 0xd6c39d) {
        const positions = mesh.geometry.getAttribute('position'), heights = new Set<number>(hullHeights[color] ?? []);
        for (let i = 0; i < positions.count; i++) heights.add(Math.round(positions.getY(i) * 10000) / 10000);
        hullHeights[color] = [...heights];
      }
    });
    const heads = scene.getObjectByName('ship-agent-heads') as THREE.InstancedMesh;
    const matrix = heads.instanceMatrix.array;
    const people = { count: heads.count, y: matrix[13], scale: [Math.hypot(matrix[0], matrix[1], matrix[2]), Math.hypot(matrix[4], matrix[5], matrix[6]), Math.hypot(matrix[8], matrix[9], matrix[10])] };
    const bridge = ship.getObjectByName('stern-bridge');
    return { projection: [camera.projectionMatrix.elements[0], camera.projectionMatrix.elements[5]], floors, rooms, lowerWalls, hullColors, hullHeights, people,
      bridge: bridge ? { x: bridge.matrixWorld.elements[12] - ship.matrixWorld.elements[12], y: bridge.matrixWorld.elements[13] } : null };
  });
  const before = await inspect();
  expect(before.rooms.length).toBeGreaterThan(0);
  expect(before.lowerWalls).toHaveLength(1);
  expect(before.bridge?.y).toBeCloseTo(deckElevation(1));
  for (const count of [2, 3]) {
    await page.locator('#top-btn-shipyard').click();
    await page.locator('[data-stamp-deck]').click();
    await expect(page.locator('#dock-deck-num')).toHaveText(`Deck ${count}/${count}`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(({ z, elevation }) => {
      const level = (window as ProbedWindow).__shipProbe?.scene.getObjectByName(`deck-floor-${z}`);
      return Boolean(level && Math.abs(level.matrixWorld.elements[13] - elevation) < 1e-6);
    }, { z: count - 1, elevation: deckElevation(count - 1) });
    const after = await inspect();
    expect(after.bridge?.x).toBeCloseTo(deckOffsetX(count - 1) - 1.05);
    expect(after.bridge?.y).toBeCloseTo(deckElevation(count));
    expect(after.projection).toEqual(before.projection);
    expect(after.rooms).toEqual(before.rooms);
    expect(after.lowerWalls).toEqual(before.lowerWalls);
    expect(after.people.count).toBe(before.people.count);
    expect(after.people.y).toBeCloseTo(before.people.y);
    after.people.scale.forEach((size, i) => expect(size).toBeCloseTo(before.people.scale[i]));
    expect(after.floors).toHaveLength(count);
    for (const [z, floor] of after.floors.entries()) {
      expect(floor.y).toBeCloseTo(deckElevation(z));
      expect(floor.x - after.floors[0].x).toBeCloseTo(deckOffsetX(z));
      expect(floor.scale).toEqual([1, 1, 1]);
      expect(floor.tileSize[0]).toBeCloseTo(1);
      expect(floor.tileSize[2]).toBeCloseTo(1);
      expect(floor.tiles).toBe((10 + count - 1 - z) * 6);
      if (z > 0) {
        const underside = Math.round((floor.y - DECK_PLATE_THICKNESS) * 10000) / 10000;
        expect(underside - after.floors[z - 1].y).toBeCloseTo(DECK_CLEAR_HEIGHT);
        expect(after.hullHeights[0xd6c39d]).toContain(underside);
        expect(after.hullHeights[0xd6c39d]).toContain(Math.round((floor.y - 0.01) * 10000) / 10000);
      }
    }
    expect(after.hullColors).not.toContain(0xe9e8da); // No solid replacement for built lower decks.
    expect(after.hullColors).not.toContain(0x9dc2bc); // No generated window strips.
    expect((await saved(page))!.walls).toEqual(save.walls);
  }
  await page.screenshot({ path: 'test-results/full-layout-stacked-decks.png' });
  await page.keyboard.press('q');
  await expect(page.locator('#dock-deck-num')).toHaveText('Deck 2/3');
  const lowerCutaway = await inspect();
  expect(lowerCutaway.bridge).toBeNull();
  expect(lowerCutaway.hullColors).not.toContain(0xecebdd);
  await page.screenshot({ path: 'test-results/lower-deck-without-bridge.png' });
  await page.keyboard.press('e');
  await expect(page.locator('#dock-deck-num')).toHaveText('Deck 3/3');
  expect((await inspect()).bridge?.y).toBeCloseTo(deckElevation(3));
  const frontRailAt = async (z: number, side = false) => {
    const data = await page.evaluate(() => {
      const ship = (window as ProbedWindow).__shipProbe!.scene.getObjectByName('ship-renderer')!;
      const rails: { positions: number[]; matrix: number[] }[] = [];
      ship.getObjectByName('ship-hull')!.traverse((node) => {
        const mesh = node as THREE.Mesh;
        if (mesh.isMesh && !Array.isArray(mesh.material) && (mesh.material as THREE.MeshStandardMaterial).color.getHex() === 0xd0b682) {
          rails.push({ positions: Array.from(mesh.geometry.getAttribute('position').array), matrix: mesh.matrixWorld.toArray() });
        }
      });
      return { offset: ship.position.x, rails };
    });
    const ray = new THREE.Raycaster(new THREE.Vector3(data.offset + deckOffsetX(2) + (side ? 8.9 : 10.5),
      deckElevation(2) + 0.38, side ? -1.5 : z), new THREE.Vector3(side ? 0 : -1, 0, side ? 1 : 0), 0, 1.5);
    return data.rails.some(({ positions, matrix }) => {
      const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geometry.applyMatrix4(new THREE.Matrix4().fromArray(matrix));
      const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
      try { return ray.intersectObject(new THREE.Mesh(geometry, material)).length > 0; }
      finally { geometry.dispose(); material.dispose(); }
    });
  };
  expect(await frontRailAt(2)).toBe(true);
  await page.keyboard.press('v');
  await page.locator('#dock-tool-wall').click();
  await page.locator('[data-build-wall="glass"]').click();
  const frontStart = project(page, 9.47, 2, 12, 6, 2), frontEnd = project(page, 9.47, 3, 12, 6, 2);
  await page.mouse.click(frontStart.x, frontStart.y);
  await page.mouse.click(frontEnd.x, frontEnd.y);
  await expect.poll(async () => (await saved(page))!.walls.filter((wall) => wall.z === 2 && wall.style === 'glass').length).toBe(2);
  expect((await saved(page))!.walls.filter((wall) => wall.z === 2)).toEqual([
    { x: 9, y: 2, edge: 1, z: 2, style: 'glass' }, { x: 9, y: 3, edge: 1, z: 2, style: 'glass' },
  ]);
  await expect.poll(() => frontRailAt(2)).toBe(false);
  expect(await frontRailAt(3)).toBe(false);
  await page.screenshot({ path: 'test-results/glass-without-rails.png' });
  await page.keyboard.down('Shift');
  await page.mouse.click(frontStart.x, frontStart.y);
  await page.keyboard.up('Shift');
  await expect.poll(() => frontRailAt(2)).toBe(true);
  expect(await frontRailAt(3)).toBe(false);
  expect(await frontRailAt(0, true)).toBe(true);
  await page.locator('#dock-tool-wall').click();
  await page.locator('[data-build-wall="slanted_glass"]').click();
  const slantedStart = project(page, 9.47, 0, 12, 6, 2), slantedEnd = project(page, 9.47, 5, 12, 6, 2);
  await page.mouse.click(slantedStart.x, slantedStart.y);
  await page.mouse.click(slantedEnd.x, slantedEnd.y);
  await expect.poll(async () => (await saved(page))!.walls.filter((wall) => wall.z === 2 && wall.style === 'slanted_glass').length).toBe(6);
  await expect.poll(() => frontRailAt(0, true)).toBe(false);
  await page.keyboard.press('q');
  const lowerStart = project(page, 10.47, 0, 12, 6, 1), lowerEnd = project(page, 10.47, 5, 12, 6, 1);
  await page.mouse.click(lowerStart.x, lowerStart.y);
  await page.mouse.click(lowerEnd.x, lowerEnd.y);
  await expect.poll(async () => (await saved(page))!.walls.filter((wall) => wall.z === 1 && wall.style === 'slanted_glass').length).toBe(6);
  await page.keyboard.press('e');
  await page.screenshot({ path: 'test-results/stacked-slanted-windows.png' });
});

test('boarding ramps align with the reserved cell and leave one rail opening in drydock and harbor', async ({ page }) => {
  await page.addInitScript(() => {
    const scope = window as ProbedWindow;
    scope.__THREE_DEVTOOLS__ = new EventTarget();
    scope.__THREE_DEVTOOLS__.addEventListener('observe', (event) => {
      const renderer = (event as CustomEvent).detail as THREE.WebGLRenderer;
      if (typeof renderer.render !== 'function') return;
      const render = renderer.render;
      renderer.render = function (scene, camera) {
        if (scene.getObjectByName('ship-renderer')) scope.__shipProbe = { scene, camera };
        render.call(this, scene, camera);
      };
    });
  });
  const save = starterSave();
  save.sim.deckCount = 3; // Lower bow growth must not move the reserved boarding cell.
  save.sim.vesselClassId = 'party_ferry';
  await seed(page, save);
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as ProbedWindow).__shipProbe));
  expect((await saved(page))!.sim.deckCount).toBe(3);
  const inspect = () => page.evaluate(() => {
    const scene = (window as ProbedWindow).__shipProbe!.scene;
    const ship = scene.getObjectByName('ship-renderer')!;
    const drydock = scene.getObjectByName('pier-9-drydock')!;
    const ramps = scene.getObjectsByProperty('name', 'boarding-ramp');
    const ramp = ramps.find((node) => {
      for (let p: THREE.Object3D | null = node; p; p = p.parent) if (!p.visible) return false;
      return true;
    })!;
    const meshes = (root: THREE.Object3D, color: number) => {
      const result: { positions: number[]; matrix: number[] }[] = [];
      root.traverse((node) => {
        const mesh = node as THREE.Mesh;
        if (mesh.isMesh && !Array.isArray(mesh.material) && (mesh.material as THREE.MeshStandardMaterial).color.getHex() === color) {
          result.push({ positions: Array.from(mesh.geometry.getAttribute('position').array), matrix: mesh.matrixWorld.toArray() });
        }
      });
      return result;
    };
    return { offset: ship.position.x, drydock: drydock.visible, rails: meshes(ship.getObjectByName('ship-hull')!, 0xd0b682),
      ramp: meshes(ramp, 0xc1c8be) };
  });
  for (const phase of ['drydock', 'docked']) {
    if (phase === 'docked') {
      await page.locator('#btn-sail').click();
      await expect(page.locator('#top-phase-pill')).toHaveClass(/sailing/);
      await page.locator('#btn-return-now').click();
      await expect(page.locator('#btn-return-drydock')).toBeVisible();
    }
    const data = await inspect(), x = 5 + data.offset;
    expect(data.drydock).toBe(phase === 'drydock');
    const rebuild = (items: typeof data.rails) => items.map(({ positions, matrix }) => {
      const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geometry.applyMatrix4(new THREE.Matrix4().fromArray(matrix));
      return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    });
    const rails = rebuild(data.rails), ramp = rebuild(data.ramp);
    try {
      for (const dx of [-0.55, -0.45, 0, 0.45, 0.55]) {
        const hits = new THREE.Raycaster(new THREE.Vector3(x + dx, 1.28, -2), new THREE.Vector3(0, 0, 1), 0, 2).intersectObjects(rails);
        expect(hits.length > 0).toBe(Math.abs(dx) > 0.5);
      }
      const shoreZ = phase === 'drydock' ? -5.9 : -2.8, shoreY = phase === 'drydock' ? 2.435 : 0.683;
      for (const [z, y] of [[shoreZ + 0.01, shoreY], [-0.51, 0.9]]) {
        const hit = new THREE.Raycaster(new THREE.Vector3(x, 4, z), new THREE.Vector3(0, -1, 0)).intersectObjects(ramp)[0];
        expect(hit).toBeTruthy();
        expect(hit.point.y).toBeCloseTo(y, 2);
      }
    } finally {
      for (const mesh of [...rails, ...ramp]) { mesh.geometry.dispose(); mesh.material.dispose(); }
    }
    await page.screenshot({ path: `test-results/boarding-ramp-${phase}.png` });
  }
});

test('railing ends beside slanted glazing and the gangway have upright end posts on every visible deck', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const scope = window as ProbedWindow;
    scope.__THREE_DEVTOOLS__ = new EventTarget();
    scope.__THREE_DEVTOOLS__.addEventListener('observe', (event) => {
      const renderer = (event as CustomEvent).detail as THREE.WebGLRenderer;
      if (typeof renderer.render !== 'function') return;
      const render = renderer.render;
      renderer.render = function (scene, camera) {
        if (scene.getObjectByName('ship-renderer')) scope.__shipProbe = { scene, camera };
        render.call(this, scene, camera);
      };
    });
  });
  const save = starterSave();
  save.sim.vesselClassId = 'party_ferry';
  save.sim.hullWidth = 12;
  save.sim.hullHeight = 8;
  save.sim.deckCount = 2;
  save.sim.rooms = [];
  save.sim.staff = [];
  save.doors = [];
  save.walls = [0, 1].flatMap((z) => Array.from({ length: 8 }, (_, y) => ({
    x: 11, y, z, edge: 1, style: 'slanted_tinted_glass' as const, bowWindow: true,
  })));
  await seed(page, save);
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as ProbedWindow).__shipProbe));
  for (const selectedDeck of [0, 1]) {
    if (selectedDeck) await page.locator('[data-mm-deck="1"]').click();
    await page.screenshot({ path: `test-results/rail-end-posts-deck-${selectedDeck}.png` });
    const data = await page.evaluate(() => {
      const ship = (window as ProbedWindow).__shipProbe!.scene.getObjectByName('ship-renderer')!;
      const meshes: { positions: number[]; matrix: number[] }[] = [];
      ship.getObjectByName('ship-hull')!.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (mesh.isMesh && !Array.isArray(mesh.material) && (mesh.material as THREE.MeshStandardMaterial).color.getHex() === 0xe2e4d7) {
          meshes.push({ positions: Array.from(mesh.geometry.getAttribute('position').array), matrix: mesh.matrixWorld.toArray() });
        }
      });
      return { meshes, x: ship.position.x, z: ship.position.z };
    });
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const meshes = data.meshes.map(({ positions, matrix }) => new THREE.Mesh(
      new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
        .applyMatrix4(new THREE.Matrix4().fromArray(matrix)), material));
    const hasPost = (x: number, z: number, deck: number, height: number) => new THREE.Raycaster(
      new THREE.Vector3(data.x + x, deckElevation(deck) + height, data.z + z - 0.1),
      new THREE.Vector3(0, 0, 1), 0, 0.2).intersectObjects(meshes).length > 0;
    try {
      // Check below and above the middle rail so a horizontal rail cannot mask a missing upright.
      for (const height of [0.1, 0.28]) {
        for (const x of [5.5, 6.5]) expect(hasPost(x, -0.72, 0, height), `gangway end x=${x}, height=${height}`).toBe(true);
        expect(hasPost(6, -0.72, 0, height), 'gangway remains open').toBe(false);
        for (let deck = 0; deck <= selectedDeck; deck++) {
          for (const z of [-0.72, 7.72]) {
            const width = 13 - deck;
            expect(hasPost(width - 1.5 + deckOffsetX(deck), z, deck, height),
              `glazing end on deck ${deck + 1}, side ${z}, height=${height}`).toBe(true);
            expect(hasPost(width - 0.9 + deckOffsetX(deck), z, deck, height), 'glazing return remains clear').toBe(false);
          }
        }
      }
    } finally {
      meshes.forEach((mesh) => mesh.geometry.dispose());
      material.dispose();
    }
  }
  expect(errors).toEqual([]);
});

test('voyages, crew, pause and return-to-dock remain playable', async ({ page }) => {
  await seed(page, starterSave());
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await page.locator('#top-btn-crew').click();
  await page.locator('[data-hire-role="housekeeping"]').click();
  await expect(page.locator('#top-crew-pill')).toContainText('1/2');
  await page.keyboard.press('Escape');
  // Mid-screen route tracker removed; Voyage Planner owns the route graphic.
  await expect(page.locator('#voyage-tracker')).toHaveCount(0);
  await page.locator('#btn-sail').click();
  await expect(page.locator('#top-phase-pill')).toHaveClass(/sailing/);
  await expect(page.locator('#btn-flip-view')).toHaveCount(0);
  await expect(page.locator('#top-passengers')).toContainText('1/');
  await page.keyboard.press('Space');
  await expect(page.locator('#btn-speed-0')).toHaveClass(/active/);
  await page.keyboard.press('2');
  await expect(page.locator('#btn-speed-2')).toHaveClass(/active/);
  await page.locator('#btn-return-now').click();
  await expect(page.locator('#top-phase-pill')).not.toHaveClass(/sailing/);
  await expect.poll(async () => (await saved(page))?.sim.staff?.length).toBe(1);
  await page.locator('#btn-return-drydock').click();
  await expect(page.locator('#voyage-tracker')).toHaveCount(0);
  await page.locator('#btn-sail').click();
  await expect(page.locator('#voyage-tracker')).toHaveCount(0);
});

test('hull expansion, upper decks, overlays, orbit, resize, and reset keep a single usable canvas', async ({ page }) => {
  await seed(page, starterSave());
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await page.locator('#top-btn-shipyard').click();
  await page.locator('[data-widen-hull]').click();
  await expect(page.locator('#dock-deck-size')).toHaveText('12×7');
  await page.locator('[data-stamp-deck]').click();
  await expect(page.locator('#dock-deck-num')).toHaveText('Deck 2/2');
  // New decks start empty; glazing is optional.
  await expect.poll(async () => (await saved(page))?.walls.filter((w) => w.z === 1).length).toBe(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('q');
  await expect(page.locator('#dock-deck-num')).toHaveText('Deck 1/2');
  await page.keyboard.press('e');
  await expect(page.locator('#dock-deck-num')).toHaveText('Deck 2/2');
  await page.keyboard.press('o');
  await expect(page.locator('[data-overlay="view"]')).toHaveClass(/active/);
  await page.keyboard.down('Alt');
  await drag(page, { x: 800, y: 500 }, { x: 930, y: 550 });
  await page.keyboard.up('Alt');
  await page.mouse.wheel(0, -200);
  for (const [width, height] of [[1920, 1080], [1366, 768], [2560, 1440], [3440, 1440], [1024, 640]]) {
    await page.setViewportSize({ width, height });
    await expect(page.locator('canvas')).toHaveJSProperty('clientWidth', width);
    await expect(page.locator('canvas')).toHaveJSProperty('clientHeight', height);
  }
  await page.keyboard.press('v');
  await expect(page.locator('canvas')).toHaveCount(1);
  await expect.poll(async () => (await saved(page))?.sim.deckCount).toBe(2);
  await page.reload();
  await expect(page.locator('#dock-deck-num')).toHaveText('Deck 1/2');
  await expect(page.locator('#dock-deck-size')).toHaveText('13×7');
});

test('all room models and the largest six-deck liner render from the existing save format', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const types = ['bunk', 'staff_cabin', 'snack', 'cocktail_bar', 'toilet', 'slots', 'cabin', 'buffet', 'restaurant', 'blackjack', 'medbay', 'deluxe_cabin', 'pool', 'theater', 'brig'];
  const save: SavedGame = { sim: { v: 1, funds: 100000, hullWidth: 22, hullHeight: 13, deckCount: 6, vesselClassId: 'mega_leviathan', reputation: 100, voyageNumber: 10,
    rooms: types.map((type, i) => room(i + 1, type, i % 5 * 4, 1 + Math.floor(i / 5) * 4, 5, 3, 2)) }, walls: [], doors: [] };
  await seed(page, save);
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  for (let i = 0; i < 5; i++) await page.keyboard.press('e');
  await expect(page.locator('#dock-deck-num')).toHaveText('Deck 6/6');
  await page.waitForTimeout(800);
  await page.screenshot({ path: 'test-results/three-largest-liner.png' });
  expect(errors).toEqual([]);
});

test('fresh ship reset clears the prior layout instead of saving it again during unload', async ({ page }) => {
  await seed(page, starterSave());
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  page.on('dialog', (dialog) => dialog.accept());
  await page.locator('#btn-reset-ship').click();
  await expect(page.locator('#top-funds')).toHaveText('$10,000');
  await expect(page.locator('#top-crew-pill')).toContainText('0/0');
  await expect(page.locator('#dock-deck-num')).toHaveText('Deck 1/1');
  await page.reload();
  await expect(page.locator('#top-funds')).toHaveText('$10,000');
});

test('ray picking still builds and selects the correct cells on an elevated, rotated, zoomed deck', async ({ page }) => {
  await seed(page, starterSave());
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await page.locator('#top-btn-shipyard').click();
  await page.locator('[data-stamp-deck]').click();
  await expect(page.locator('#dock-deck-num')).toHaveText('Deck 2/2');
  await page.keyboard.press('Escape');
  await page.keyboard.press('v');
  await page.locator('[data-bottom-menu="cabins"]').click();
  await page.locator('[data-build-room="bunk"]').click();
  await drag(page, project(page, 4, 2, 11, 6, 1), project(page, 5, 3, 11, 6, 1));
  await expect.poll(async () => (await saved(page))?.sim.rooms.filter((room) => room.z === 1).length).toBe(1);
  await page.keyboard.down('Alt');
  await drag(page, { x: 800, y: 500 }, { x: 900, y: 500 });
  await page.keyboard.up('Alt');
  const azimuth = Math.PI * 3 / 4 - 0.6;
  await drag(page, project(page, 7, 2, 11, 6, 1, azimuth), project(page, 8, 3, 11, 6, 1, azimuth));
  await expect.poll(async () => (await saved(page))?.sim.rooms.filter((room) => room.z === 1).length).toBe(2);
  const upperRooms = (await saved(page))!.sim.rooms.filter((room) => room.z === 1);
  expect(upperRooms[1].cells).toEqual(expect.arrayContaining([{ x: 7, y: 2 }, { x: 8, y: 3 }]));
  await page.mouse.wheel(0, -150);
  await page.waitForTimeout(100);
  await page.locator('#dock-tool-select').click();
  const point = project(page, 7, 2, 11, 6, 1, azimuth, 1.35 * Math.exp(0.15));
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('#room-inspector')).toContainText(`Room ${upperRooms[1].code}`);
});

test('room upgrades retain room identity and footprint while updating the 3D model', async ({ page }) => {
  const save = starterSave();
  save.sim.vesselClassId = 'resort_liner';
  save.sim.reputation = 80;
  save.sim.voyageNumber = 4;
  await seed(page, save);
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  const point = project(page, 0, 1);
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('[data-upgrade-zone="cabin"]')).toBeEnabled();
  await page.locator('[data-upgrade-zone="cabin"]').click();
  await expect.poll(async () => (await saved(page))?.sim.rooms[0].typeId).toBe('cabin');
  await page.locator('[data-upgrade-zone="deluxe_cabin"]').click();
  await expect.poll(async () => (await saved(page))?.sim.rooms[0].typeId).toBe('deluxe_cabin');
  expect((await saved(page))?.sim.rooms[0].id).toBe('room-1');
  expect((await saved(page))?.sim.rooms[0].cells).toEqual(save.sim.rooms[0].cells);
});

test('hallway zones and drag-to-extend survive the merge into the 3D build tools', async ({ page }) => {
  const save = starterSave();
  // Leave the gangway corridor clear: the generic fixture's snack bar occupies (5,1–2).
  save.sim.rooms = save.sim.rooms.filter((room) => room.typeId !== 'snack');
  await seed(page, save);
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await page.locator('[data-bottom-menu="cabins"]').click();
  await page.locator('[data-build-room="bunk"]').click();
  await drag(page, project(page, 1, 1), project(page, 2, 2));
  await expect.poll(async () => (await saved(page))?.sim.rooms[0].cells.length).toBe(6);
  expect((await saved(page))?.sim.rooms[0].id).toBe('room-1');
  const funds = (await saved(page))!.sim.funds;
  await page.locator('#dock-tool-hallway').click();
  await drag(page, project(page, 3, 0), project(page, 3, 3));
  await expect.poll(async () => (await saved(page))?.sim.rooms.filter((room) => room.typeId === 'hallway').length).toBe(1);
  const corridor = (await saved(page))!.sim.rooms.find((room) => room.typeId === 'hallway')!;
  expect(corridor.cells).toHaveLength(4);
  expect((await saved(page))!.sim.funds).toBe(funds);
  // Hall drag that includes the gold gangway (x=5 on a 10-wide hull) must succeed,
  // skipping the reserved entrance tile so Set Sail connectivity still works.
  await drag(page, project(page, 5, 0), project(page, 5, 3));
  await expect.poll(async () => {
    const halls = (await saved(page))?.sim.rooms.filter((room) => room.typeId === 'hallway') ?? [];
    return halls.some((room) => room.cells.some((c) => c.x === 5 && c.y === 1));
  }).toBe(true);
  const fromGangway = (await saved(page))!.sim.rooms.find(
    (room) => room.typeId === 'hallway' && room.cells.some((c) => c.x === 5 && c.y === 1)
  )!;
  expect(fromGangway.cells.every((c) => !(c.x === 5 && c.y === 0))).toBe(true);
  expect(fromGangway.cells).toEqual(
    expect.arrayContaining([{ x: 5, y: 1 }, { x: 5, y: 2 }, { x: 5, y: 3 }])
  );
  await page.reload();
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  expect((await saved(page))!.sim.rooms.find((room) => room.id === corridor.id)?.cells).toEqual(corridor.cells);
});

test('box copy and paste retain complete room footprints, bulkheads, and doors', async ({ page }) => {
  const save = starterSave();
  save.walls = [{ x: 0, y: 1, edge: 0, z: 0, style: 'glass' }];
  save.doors = [{ x: 1, y: 1, edge: 0, z: 0 }];
  await seed(page, save);
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await page.locator('#dock-tool-copy').click();
  // A partial box must grab the complete room, including its second row of cells.
  await drag(page, project(page, 0, 1), project(page, 1, 1));
  await expect(page.locator('#hud-toast')).toContainText('Copied');
  const point = project(page, 6, 3);
  await page.mouse.move(point.x, point.y);
  await page.keyboard.press('Control+v');
  await expect.poll(async () => (await saved(page))?.sim.rooms.length).toBe(5);
  const result = (await saved(page))!;
  const copy = result.sim.rooms.find((room) => room.id !== 'room-1' && room.typeId === 'bunk')!;
  expect(copy.cells).toEqual(expect.arrayContaining([{ x: 6, y: 3 }, { x: 6, y: 4 }, { x: 7, y: 3 }, { x: 7, y: 4 }]));
  expect(result.walls).toEqual(expect.arrayContaining([{ x: 6, y: 3, edge: 0, z: 0, style: 'glass' }]));
  expect(result.doors).toEqual(expect.arrayContaining([{ x: 7, y: 3, edge: 0, z: 0 }]));
});

test('R rotates the selected room, updates its model, and saves without changing the camera or copied room', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const scope = window as ProbedWindow;
    const hook = new EventTarget();
    hook.addEventListener('observe', event => {
      const renderer = (event as CustomEvent).detail as THREE.WebGLRenderer;
      if (typeof renderer.render !== 'function') return;
      const render = renderer.render;
      renderer.render = function (scene, camera) {
        if (scene.getObjectByName('ship-renderer')) scope.__shipProbe = { scene, camera };
        render.call(this, scene, camera);
      };
    });
    scope.__THREE_DEVTOOLS__ = hook;
  });
  const initial = starterSave();
  initial.sim.rooms[0].cells[1].rotation = 3;
  initial.walls = [{ x: 0, y: 1, z: 0, edge: 0 }];
  initial.doors = [{ x: 1, y: 1, z: 0, edge: 0 }];
  await seed(page, initial);
  await page.goto('/');
  await page.waitForFunction(() => (window as ProbedWindow).__shipProbe);
  const geometry = () => page.evaluate(() => {
    const { scene, camera } = (window as ProbedWindow).__shipProbe!;
    const checksums: number[] = [];
    scene.getObjectByName('ship-rooms')!.traverse(object => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || !(mesh.material as THREE.Material).name.startsWith('cabin/')) return;
      const values = mesh.geometry.getAttribute('position').array;
      let checksum = 0;
      for (let i = 0; i < values.length; i++) checksum += Math.round(values[i] * 10000) * (i % 61 + 1);
      checksums.push(checksum);
    });
    return { checksums, camera: camera.matrixWorld.toArray(), projection: camera.projectionMatrix.toArray() };
  });
  const before = await geometry();
  expect(before.checksums.length).toBeGreaterThan(0);
  // Selecting any tile of a zone rotates that zone, even while hovering another room.
  const selected = project(page, 1, 2);
  await page.mouse.click(selected.x, selected.y);
  await expect(page.locator('#room-inspector')).toContainText('Room 1A');
  const other = project(page, 4, 1);
  await page.mouse.move(other.x, other.y);
  await page.keyboard.press('r');
  await expect.poll(async () => (await saved(page))?.sim.rooms[0].rotation).toBe(1);
  await expect(page.locator('#room-inspector')).toContainText('R: rotate · 90°');
  const once = (await saved(page))!;
  expect(once.sim.rooms[0].cells[1].rotation).toBe(0);
  expect(once.sim.rooms[0].cells.map(({ x, y }) => ({ x, y }))).toEqual(initial.sim.rooms[0].cells.map(({ x, y }) => ({ x, y })));
  expect(once.sim.rooms.slice(1)).toEqual(initial.sim.rooms.slice(1));
  expect(once.sim.funds).toBe(initial.sim.funds);
  expect(once.walls).toEqual(initial.walls);
  expect(once.doors).toEqual(initial.doors);
  const after = await geometry();
  expect(after.checksums).not.toEqual(before.checksums);
  expect(after.camera).toEqual(before.camera);
  expect(after.projection).toEqual(before.projection);
  for (let i = 0; i < 3; i++) await page.keyboard.press('r');
  await expect.poll(async () => (await saved(page))?.sim.rooms[0].rotation).toBe(0);
  expect((await geometry()).checksums).toEqual(before.checksums);
  await page.locator('#dock-tool-copy').click();
  await drag(page, project(page, 0, 1), project(page, 1, 2));
  await expect(page.locator('#hud-toast')).toContainText('Copied');
  await page.mouse.click(selected.x, selected.y);
  const empty = project(page, 6, 3);
  await page.mouse.move(empty.x, empty.y);
  await page.keyboard.press('r');
  await expect.poll(async () => (await saved(page))?.sim.rooms[0].rotation).toBe(1);
  await page.keyboard.press('Control+v');
  await expect.poll(async () => (await saved(page))?.sim.rooms.length).toBe(5);
  expect((await saved(page))?.sim.rooms.find(room => room.x === 6 && room.y === 3)?.rotation).toBe(0);
  await page.reload();
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  expect((await saved(page))?.sim.rooms[0].rotation).toBe(1);
  expect((await saved(page))?.sim.rooms[0].cells[1].rotation).toBe(0);
  await page.mouse.click(selected.x, selected.y);
  await page.locator('#btn-sail').click();
  await expect(page.locator('#top-phase-pill')).toHaveClass(/sailing/);
  await page.keyboard.press('r');
  expect((await saved(page))?.sim.rooms[0].rotation).toBe(1);
  expect(errors).toEqual([]);
});

test('R rotates new furniture without resetting the camera and saves its orientation', async ({ page }) => {
  await seed(page, starterSave());
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await expect(page.locator('.camera-tools')).toHaveCount(0);
  await page.locator('[data-bottom-menu="cabins"]').click();
  await page.locator('[data-build-room="bunk"]').click();
  await page.keyboard.down('Alt');
  await drag(page, { x: 800, y: 500 }, { x: 900, y: 500 });
  await page.keyboard.up('Alt');
  const azimuth = Math.PI * 3 / 4 - 0.6;
  const point = project(page, 7, 3, 10, 6, 0, azimuth);
  await page.mouse.move(point.x, point.y);
  await page.screenshot({ path: 'test-results/furniture-preview-before-rotation.png' });
  await page.keyboard.press('r');
  await page.screenshot({ path: 'test-results/furniture-preview-after-rotation.png' });
  await page.mouse.click(point.x, point.y);
  await expect.poll(async () => (await saved(page))?.sim.rooms.find((room) => room.x === 7 && room.y === 3)?.rotation).toBe(1);
  await page.locator('[data-bottom-menu="ops"]').click();
  await page.locator('[data-build-room="toilet"]').click();
  const extension = project(page, 8, 3, 10, 6, 0, azimuth);
  await page.mouse.move(extension.x, extension.y);
  await page.keyboard.press('r');
  await page.keyboard.press('r');
  await page.mouse.click(extension.x, extension.y);
  await expect.poll(async () => (await saved(page))?.sim.rooms.find((room) => room.id === 'room-4')?.cells.find((cell) => cell.x === 8 && cell.y === 3)?.rotation).toBe(2);
  await page.reload();
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  expect((await saved(page))?.sim.rooms.find((room) => room.x === 7 && room.y === 3)?.rotation).toBe(1);
  expect((await saved(page))?.sim.rooms.find((room) => room.id === 'room-4')?.cells.find((cell) => cell.x === 8 && cell.y === 3)?.rotation).toBe(2);
});

test('R rotates a room footprint before release and rejects a rotated footprint outside the deck', async ({ page }) => {
  const save = starterSave(); save.sim.rooms = [];
  await seed(page, save);
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await page.locator('[data-bottom-menu="cabins"]').click();
  await page.locator('[data-build-room="bunk"]').click();
  const start = project(page, 2, 1), end = project(page, 4, 2);
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 6 });
  await page.keyboard.press('r'); await page.mouse.up();
  await expect.poll(async () => (await saved(page))?.sim.rooms.length).toBe(1);
  const placed = (await saved(page))!.sim.rooms[0];
  expect(placed.rotation).toBe(1);
  expect(placed.cells).toHaveLength(6);
  expect(placed.cells).toEqual(expect.arrayContaining([{ x: 2, y: 1 }, { x: 2, y: 2 }, { x: 2, y: 3 }, { x: 3, y: 1 }, { x: 3, y: 2 }, { x: 3, y: 3 }]));
  const funds = (await saved(page))!.sim.funds;
  const edgeStart = project(page, 7, 5), edgeEnd = project(page, 9, 5);
  await page.mouse.move(edgeStart.x, edgeStart.y); await page.mouse.down();
  await page.mouse.move(edgeEnd.x, edgeEnd.y, { steps: 6 });
  await page.keyboard.press('r'); await page.mouse.up();
  await expect(page.locator('#hud-toast')).toContainText('fit entirely on the deck');
  expect((await saved(page))!.sim.rooms).toHaveLength(1);
  expect((await saved(page))!.sim.funds).toBe(funds);
});

test('R rotates copied rooms with their doors and walls and stays inactive outside drydock', async ({ page }) => {
  const save = starterSave();
  save.sim.rooms = [room(1, 'bunk', 0, 1, 0, 3, 2)];
  save.walls = [{ x: 0, y: 1, edge: 0, z: 0, style: 'slanted_tinted_glass' }];
  save.doors = [{ x: 2, y: 1, edge: 0, z: 0 }];
  await seed(page, save);
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await page.locator('#dock-tool-copy').click();
  await drag(page, project(page, 0, 1), project(page, 1, 1));
  await expect(page.locator('#dock-tool-paste')).toHaveAttribute('title', /3×2/);
  const point = project(page, 6, 2);
  await page.mouse.move(point.x, point.y);
  for (let i = 0; i < 4; i++) await page.keyboard.press('r');
  await expect(page.locator('#dock-tool-paste')).toHaveAttribute('title', /3×2/);
  await page.keyboard.press('r');
  await expect(page.locator('#dock-tool-paste')).toHaveAttribute('title', /2×3/);
  await page.keyboard.press('Control+v');
  await expect.poll(async () => (await saved(page))?.sim.rooms.length).toBe(2);
  const result = (await saved(page))!;
  const copy = result.sim.rooms.find((room) => room.id !== 'room-1')!;
  expect(copy.rotation).toBe(1);
  expect(copy.cells).toEqual(expect.arrayContaining([{ x: 6, y: 2 }, { x: 7, y: 2 }, { x: 6, y: 3 }, { x: 7, y: 3 }, { x: 6, y: 4 }, { x: 7, y: 4 }]));
  expect(result.walls).toEqual(expect.arrayContaining([{ x: 7, y: 2, edge: 1, z: 0, style: 'slanted_tinted_glass' }]));
  expect(result.doors).toEqual(expect.arrayContaining([{ x: 7, y: 4, edge: 1, z: 0 }]));
  expect(result.sim.rooms.find((room) => room.id === 'room-1')!.cells).toEqual(save.sim.rooms[0].cells);
  const offDeck = project(page, 9, 5);
  await page.mouse.move(offDeck.x, offDeck.y);
  await page.keyboard.press('Control+v');
  await expect(page.locator('#hud-toast')).toContainText('so they fit on this deck');
  expect((await saved(page))!.sim.rooms).toHaveLength(2);
  expect((await saved(page))!.sim.funds).toBe(result.sim.funds);
  await page.locator('#btn-sail').click();
  await expect(page.locator('#top-phase-pill')).toHaveClass(/sailing/);
  await page.keyboard.press('r');
  await expect(page.locator('#dock-tool-paste')).toHaveAttribute('title', /2×3/);
});

for (const [target, cost] of [['cocktail_bar', 900], ['buffet', 2100]] as const) {
  test(`branching snack upgrade to ${target} keeps the room and charges its own price`, async ({ page }) => {
    const save = starterSave();
    save.sim.vesselClassId = 'resort_liner';
    save.sim.reputation = 80;
    // A mature ship has already received its progression rewards; isolate the upgrade price.
    save.sim.completedMilestones = ['ms_first_build', 'ms_first_voyage', 'ms_expand_vessel', 'ms_crew_up', 'ms_upgrade_vessel', 'ms_food_evolution', 'ms_perpetual_casino'];
    save.sim.unlockedAchievements = ACHIEVEMENT_CATALOG.map((achievement) => achievement.id);
    await seed(page, save);
    await page.goto('/');
    await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
    const point = project(page, 4, 1);
    await page.mouse.click(point.x, point.y);
    await expect(page.locator('[data-upgrade-zone="cocktail_bar"]')).toBeEnabled();
    await expect(page.locator('[data-upgrade-zone="buffet"]')).toBeEnabled();
    await page.locator(`[data-upgrade-zone="${target}"]`).click();
    await expect.poll(async () => (await saved(page))?.sim.rooms.find((room) => room.id === 'room-3')?.typeId).toBe(target);
    expect((await saved(page))!.sim.funds).toBe(save.sim.funds - cost);
    expect((await saved(page))!.sim.rooms.find((room) => room.id === 'room-3')?.cells).toEqual(save.sim.rooms[2].cells);
  });
}

test('reference home view overrides the retired flip setting and preserves picking after reload', async ({ page }) => {
  await seed(page, starterSave());
  await page.addInitScript(() => localStorage.setItem('mega_cruise_view_facing_left', 'true'));
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await expect(page.locator('#btn-flip-view')).toHaveCount(0);
  await expect(page.locator('#voyage-tracker')).toHaveCount(0);
  await page.mouse.move(800, 500);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(880, 500, { steps: 5 });
  await page.mouse.up({ button: 'middle' });
  const orbited = project(page, 0, 1, 10, 6, 0, Math.PI * 3 / 4 - 0.48);
  await page.mouse.click(orbited.x, orbited.y);
  await expect(page.locator('#room-inspector')).toContainText('Room 1A');
  await page.keyboard.press('v');
  const point = project(page, 0, 1);
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('#room-inspector')).toContainText('Room 1A');
  await page.reload();
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('#room-inspector')).toContainText('Room 1A');
  await page.keyboard.down('Alt');
  await drag(page, { x: 800, y: 500 }, { x: 910, y: 540 });
  await page.keyboard.up('Alt');
  await page.mouse.wheel(0, 300);
  await page.mouse.move(1100, 650);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(1180, 690, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  await page.keyboard.press('v');
  const crewCabin = project(page, 3, 4);
  await page.mouse.click(crewCabin.x, crewCabin.y);
  await expect(page.locator('#room-inspector')).toContainText('Room 1B');
  await page.mouse.wheel(0, -250);
  await page.keyboard.press('v');
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('#room-inspector')).toContainText('Room 1A');
  await expect(page.locator('canvas')).toHaveCount(1);
});

test('Pier 9 basin stays dry during refits and restores the ocean for sailing', async ({ page }) => {
  await seed(page, starterSave());
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  // Sample open repair floor, below the ship and clear of the HUD. This catches
  // water drawn over the lowered concrete even when all gameplay controls work.
  const floorColor = async () => {
    const png = (await page.screenshot()).toString('base64');
    return page.evaluate(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const surface = document.createElement('canvas');
      surface.width = image.width; surface.height = image.height;
      const context = surface.getContext('2d')!;
      context.drawImage(image, 0, 0);
      return Array.from(context.getImageData(900, 790, 1, 1).data);
    }, png);
  };
  const isConcrete = async () => {
    const [r, , b] = await floorColor();
    return r > 25 && r > b * 0.95;
  };
  await expect.poll(isConcrete).toBe(true);
  await page.locator('#btn-sail').click();
  await expect(page.locator('#top-phase-pill')).toHaveClass(/sailing/);
  await expect.poll(async () => {
    const [r, , b] = await floorColor();
    return b > r * 1.5;
  }).toBe(true);
  await page.locator('#btn-return-now').click();
  await page.locator('#btn-return-drydock').click();
  await expect(page.locator('#btn-return-drydock')).toHaveCount(0);
  await expect(page.locator('#btn-sail')).toBeVisible();
  await expect.poll(isConcrete).toBe(true);
  await expect(page.locator('canvas')).toHaveCount(1);
  // A low, wide camera used to clip away the entire foreground land.
  await page.keyboard.down('Alt');
  await drag(page, { x: 1100, y: 500 }, { x: 1100, y: 600 });
  await page.keyboard.up('Alt');
  await page.mouse.wheel(0, 1200);
  await expect.poll(isConcrete).toBe(true);
});

test('stairs tool places a column, blocks rooms, and persists through reload', async ({ page }) => {
  const save = starterSave();
  save.sim.rooms = [];
  save.sim.deckCount = 2;
  await seed(page, save);
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await page.locator('#dock-tool-stairs').click();
  await expect(page.locator('[data-build-stair="column"]')).toBeVisible();
  await page.locator('[data-build-stair="column"]').click();
  const point = project(page, 2, 2, 11);
  await page.mouse.click(point.x, point.y);
  await expect.poll(async () => (await saved(page))?.stairs?.length).toBe(2);
  const stairs = (await saved(page))!.stairs!;
  expect(stairs).toEqual(
    expect.arrayContaining([
      { x: 2, y: 2, z: 0, graphic: 'column' },
      { x: 2, y: 2, z: 1, graphic: 'column' },
    ])
  );
  // Rooms cannot overwrite stair cells.
  await page.locator('[data-bottom-menu="cabins"]').click();
  await page.locator('[data-build-room="bunk"]').click();
  await drag(page, project(page, 2, 2, 11), project(page, 3, 3, 11));
  await expect(page.locator('#hud-toast')).toContainText(/stairs|Gangway/i);
  expect((await saved(page))!.sim.rooms).toHaveLength(0);
  await page.reload();
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  expect((await saved(page))!.stairs).toEqual(
    expect.arrayContaining([
      { x: 2, y: 2, z: 0, graphic: 'column' },
      { x: 2, y: 2, z: 1, graphic: 'column' },
    ])
  );
});

test('up/down stairs place paired graphics and red-block when a neighbor deck has a room', async ({ page }) => {
  const save = starterSave();
  save.sim.rooms = [room(1, 'bunk', 3, 2, 1, 1, 1)];
  save.sim.deckCount = 2;
  await seed(page, save);
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await page.locator('#dock-tool-stairs').click();
  await page.locator('[data-build-stair="up_down"]').click();
  // Deck 0 targeting (3,2) writes down-stair onto deck 1 — room blocks.
  await page.mouse.click(project(page, 3, 2, 11).x, project(page, 3, 2, 11).y);
  await expect(page.locator('#hud-toast')).toContainText(/Blocked/i);
  expect((await saved(page))?.stairs ?? []).toHaveLength(0);
  // Clear path: place up/down at empty (1,1) — deck 0 gets up_down, deck 1 gets down.
  await page.locator('#dock-tool-stairs').click();
  await page.locator('[data-build-stair="up_down"]').click();
  await page.mouse.click(project(page, 1, 1, 11).x, project(page, 1, 1, 11).y);
  await expect.poll(async () => (await saved(page))?.stairs?.length).toBe(2);
  expect((await saved(page))!.stairs).toEqual(
    expect.arrayContaining([
      { x: 1, y: 1, z: 0, graphic: 'up_down' },
      { x: 1, y: 1, z: 1, graphic: 'down' },
    ])
  );
});

test('drydock land leaves the full extended basins clear up to their outside gates', () => {
  for (const vessel of Object.values(VESSEL_CLASSES)) {
    for (const [width, height] of [[vessel.baseWidth, vessel.baseHeight], [vessel.maxWidth, vessel.maxHeight]]) {
      const layout = createDrydockLayout(width, height);
      for (const [index, lock] of layout.locks.entries()) {
        expect(lock.width).toBeGreaterThanOrEqual(height + 2);
        expect(lock.outerX).toBe(layout.basins[index].minX);
        expect(lock.centerZ - lock.width / 2).toBeGreaterThan(layout.basins[index].minZ + 1);
        expect(lock.centerZ + lock.width / 2).toBeLessThan(layout.basins[index].maxZ - 1);
      }
      for (const land of layout.land) {
        expect(land.maxX).toBeGreaterThan(land.minX);
        expect(land.maxZ).toBeGreaterThan(land.minZ);
        for (const clear of layout.basins) {
          const overlapX = Math.max(0, Math.min(land.maxX, clear.maxX) - Math.max(land.minX, clear.minX));
          const overlapZ = Math.max(0, Math.min(land.maxZ, clear.maxZ) - Math.max(land.minZ, clear.minZ));
          expect(overlapX * overlapZ).toBe(0);
        }
      }
    }
  }
});

test('single outside gates retain seaward anchors and ships center in equally spaced berths', () => {
  // Seaward X anchors stay fixed; the second berth moves closer to match later quay gaps.
  for (const [width, height, outerX, secondCenter] of [
    [10, 6, -26, -21.25], [12, 7, -26, -21.75], [12, 8, -26, -22.25], [14, 9, -28, -22.75],
    [16, 10, -30, -23.25], [18, 11, -32, -23.75], [20, 12, -34, -24.25], [22, 13, -36, -24.75],
  ]) {
    const layout = createDrydockLayout(width, height);
    expect(layout.locks).toEqual([
      { centerZ: (height - 1) / 2, width: height + 5, outerX },
      { centerZ: secondCenter, width: height + 5, outerX },
    ]);
    const [basin] = layout.basins;
    expect(basin.minX).toBeLessThan(-2);
    expect(basin.maxX).toBeGreaterThan(width + 2);
    expect(basin.minZ).toBeLessThan(-2);
    expect(basin.maxZ).toBeGreaterThan(height + 2);
    expect(basin.minX).toBe(outerX);
    expect(basin.maxX - basin.minX).toBeGreaterThan(width + bowLength(height) + 1.85 + 20);
    const stern = -1.85 + layout.shipOffsetX, bow = width + bowLength(height) + layout.shipOffsetX;
    expect(stern - basin.minX).toBeCloseTo(basin.maxX - bow);
    expect((stern + bow) / 2).toBeCloseTo((basin.minX + basin.maxX) / 2);
    expect(stern - basin.minX).toBeGreaterThan(10);
    expect(layout.yardStartX).toBe(-8);
  }
});
