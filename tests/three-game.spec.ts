import { test, expect, Page } from '@playwright/test';
import * as THREE from 'three';
import { ACHIEVEMENT_CATALOG } from '@/sim/data/achievements';
import { VESSEL_CLASSES } from '@/sim/data/vessels';
import { createDrydockLayout } from '@/systems/DrydockLayout';

const STORAGE_KEY = 'mega_cruise_save_v2';
type Cell = { x: number; y: number; rotation?: number };
type SavedRoom = { id: string; code: string; typeId: string; rotation?: number; x: number; y: number; z: number; cells: Cell[]; cleanliness: number; broken: boolean };
type SavedStair = { x: number; y: number; z: number; graphic: 'column' | 'up_down' | 'up' | 'down' };
type SavedGame = { sim: { v: number; funds: number; rooms: SavedRoom[]; staff?: unknown[]; hullWidth: number; hullHeight: number; deckCount: number; [key: string]: unknown }; walls: { x: number; y: number; z: number; edge: number }[]; doors: { x: number; y: number; z: number; edge: number }[]; stairs?: SavedStair[] };

/** World-space fixtures are projected independently of the input implementation. */
function project(page: Page, x: number, y: number, w = 10, h = 6, deck = 0, azimuth = Math.PI * 3 / 4, zoom = 1.35): Cell {
  const viewport = page.viewportSize()!;
  const span = Math.max(22, (w + h) * 1.3);
  const aspect = viewport.width / viewport.height;
  const camera = new THREE.OrthographicCamera(-span * aspect / 2, span * aspect / 2, span / 2, -span / 2, 0.1, 180);
  const target = new THREE.Vector3((w - 1) / 2, deck * 1.35 * 0.75, (h - 1) / 2);
  const polar = 68 * Math.PI / 180;
  camera.position.set(target.x + 40 * Math.sin(polar) * Math.sin(azimuth), target.y + 40 * Math.cos(polar), target.z + 40 * Math.sin(polar) * Math.cos(azimuth));
  camera.zoom = zoom;
  camera.updateProjectionMatrix();
  camera.lookAt(target);
  camera.updateMatrixWorld();
  const point = new THREE.Vector3(x, 0.9 + deck * 1.35, y).project(camera);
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
    walls: [], doors: [], stairs: [],
  };
}

test('renders Three.js, zones rooms, inspects and saves the playable layout across reload', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error' && !message.text().includes('favicon')) errors.push(message.text()); });
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await expect(page.locator('canvas')).toHaveCount(1);
  // Fresh vessel is a blank slate — no preinstalled perimeter walls.
  expect((await saved(page))?.walls ?? []).toEqual([]);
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
  // Newly purchased / stamped decks stay blank — no auto perimeter walls on z=1.
  expect(((await saved(page))?.walls ?? []).filter((w) => w.z === 1)).toEqual([]);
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
  await expect(page.locator('#dock-deck-size')).toHaveText('12×7');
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
  await drag(page, project(page, 4, 2, 10, 6, 1), project(page, 5, 3, 10, 6, 1));
  await expect.poll(async () => (await saved(page))?.sim.rooms.filter((room) => room.z === 1).length).toBe(1);
  await page.keyboard.down('Alt');
  await drag(page, { x: 800, y: 500 }, { x: 900, y: 500 });
  await page.keyboard.up('Alt');
  const azimuth = Math.PI * 3 / 4 - 0.6;
  await drag(page, project(page, 7, 2, 10, 6, 1, azimuth), project(page, 8, 3, 10, 6, 1, azimuth));
  await expect.poll(async () => (await saved(page))?.sim.rooms.filter((room) => room.z === 1).length).toBe(2);
  const upperRooms = (await saved(page))!.sim.rooms.filter((room) => room.z === 1);
  expect(upperRooms[1].cells).toEqual(expect.arrayContaining([{ x: 7, y: 2 }, { x: 8, y: 3 }]));
  await page.mouse.wheel(0, -150);
  await page.waitForTimeout(100);
  await page.locator('#dock-tool-select').click();
  const point = project(page, 7, 2, 10, 6, 1, azimuth, 1.35 * Math.exp(0.15));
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
  await seed(page, starterSave());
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
  save.walls = [{ x: 0, y: 1, edge: 0, z: 0 }];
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
  expect(result.walls).toEqual(expect.arrayContaining([{ x: 6, y: 3, edge: 0, z: 0 }]));
  expect(result.doors).toEqual(expect.arrayContaining([{ x: 7, y: 3, edge: 0, z: 0 }]));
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
  save.walls = [{ x: 0, y: 1, edge: 0, z: 0 }];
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
  expect(result.walls).toEqual(expect.arrayContaining([{ x: 7, y: 2, edge: 1, z: 0 }]));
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
  await expect(page.locator('#top-phase-pill')).toHaveClass(/drydock/);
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
  const point = project(page, 2, 2);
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
  await drag(page, project(page, 2, 2), project(page, 3, 3));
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
  await page.mouse.click(project(page, 3, 2).x, project(page, 3, 2).y);
  await expect(page.locator('#hud-toast')).toContainText(/Blocked/i);
  expect((await saved(page))?.stairs ?? []).toHaveLength(0);
  // Clear path: place up/down at empty (1,1) — deck 0 gets up_down, deck 1 gets down.
  await page.locator('#dock-tool-stairs').click();
  await page.locator('[data-build-stair="up_down"]').click();
  await page.mouse.click(project(page, 1, 1).x, project(page, 1, 1).y);
  await expect.poll(async () => (await saved(page))?.stairs?.length).toBe(2);
  expect((await saved(page))!.stairs).toEqual(
    expect.arrayContaining([
      { x: 1, y: 1, z: 0, graphic: 'up_down' },
      { x: 1, y: 1, z: 1, graphic: 'down' },
    ])
  );
});

test('drydock land leaves both basins and full-length lock channels clear for every vessel', () => {
  for (const vessel of Object.values(VESSEL_CLASSES)) {
    for (const [width, height] of [[vessel.baseWidth, vessel.baseHeight], [vessel.maxWidth, vessel.maxHeight]]) {
      const layout = createDrydockLayout(width, height);
      const waterChannels = layout.locks.map((lock) => ({
        minX: lock.outerX, maxX: lock.innerX,
        minZ: lock.centerZ - lock.width / 2, maxZ: lock.centerZ + lock.width / 2,
      }));
      for (const [index, lock] of layout.locks.entries()) {
        expect(lock.innerX - lock.outerX).toBeGreaterThanOrEqual(width + 4);
        expect(lock.width).toBeGreaterThanOrEqual(height + 2);
        expect(waterChannels[index].minZ).toBeGreaterThan(layout.basins[index].minZ + 1);
        expect(waterChannels[index].maxZ).toBeLessThan(layout.basins[index].maxZ - 1);
      }
      for (const land of layout.land) {
        expect(land.maxX).toBeGreaterThan(land.minX);
        expect(land.maxZ).toBeGreaterThan(land.minZ);
        for (const clear of [...layout.basins, ...waterChannels]) {
          const overlapX = Math.max(0, Math.min(land.maxX, clear.maxX) - Math.max(land.minX, clear.minX));
          const overlapZ = Math.max(0, Math.min(land.maxZ, clear.maxZ) - Math.max(land.minZ, clear.minZ));
          expect(overlapX * overlapZ).toBe(0);
        }
      }
    }
  }
});

test('compact drydock preserves the original locks and fits every unchanged ship footprint', () => {
  // Recorded lock anchors for the base and maximum size of each existing vessel.
  for (const [width, height, outerX, secondCenter] of [
    [10, 6, -26, -29], [12, 7, -26, -29], [12, 8, -26, -31], [14, 9, -28, -33],
    [16, 10, -30, -35], [18, 11, -32, -37], [20, 12, -34, -39], [22, 13, -36, -41],
  ]) {
    const layout = createDrydockLayout(width, height);
    expect(layout.locks).toEqual([
      { centerZ: (height - 1) / 2, width: height + 5, outerX, innerX: -8 },
      { centerZ: secondCenter, width: height + 5, outerX, innerX: -8 },
    ]);
    const [basin] = layout.basins;
    expect(basin.minX).toBeLessThan(-2);
    expect(basin.maxX).toBeGreaterThan(width + 2);
    expect(basin.minZ).toBeLessThan(-2);
    expect(basin.maxZ).toBeGreaterThan(height + 2);
    const area = layout.basins.reduce((total, rect) => total + (rect.maxX - rect.minX) * (rect.maxZ - rect.minZ), 0);
    const previousArea = (Math.max(32, width + 20) + 8)
      * (height + 5.6 + Math.max(12, height + 5) + Math.max(24, height * 2 + 10));
    expect(area).toBeLessThan(previousArea * 0.5);
  }
});
