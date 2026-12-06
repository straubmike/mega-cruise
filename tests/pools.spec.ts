import { expect, test, type Page } from '@playwright/test';
import * as THREE from 'three';
import { GameSim } from '@/sim/GameSim';
import { ROOM_CATALOG } from '@/sim/data/catalog';
import { ACHIEVEMENT_CATALOG } from '@/sim/data/achievements';
import { RoomInstance, PlacementRotation } from '@/sim/types';
import { PoolModels, POOL_WATER_Y } from '@/systems/PoolModels';
import { RoomModels } from '@/systems/RoomModels';
import { ThreeAssets, deckElevation } from '@/systems/ThreeAssets';
import { PARK_SCALE, PARK_SLIDES, parkPoint, parkPoolConnection, parkRunoutEnd } from '@/systems/WaterslideLayout';
import { WaterslideModels } from '@/systems/WaterslideModels';
import { WaterslideRides } from '@/systems/WaterslideRides';

const cells = (x: number, y: number, width: number, height: number) =>
  Array.from({ length: width * height }, (_, i) => ({ x: x + i % width, y: y + Math.floor(i / width) }));

function layout(rotation: PlacementRotation = 0): { park: RoomInstance; pool: RoomInstance } {
  const w = rotation % 2 ? 6 : 5, h = rotation % 2 ? 5 : 6;
  const park: RoomInstance = { id: 'park', code: '1A', typeId: 'waterslide', x: 4, y: 4, z: 0, rotation,
    cells: cells(4, 4, w, h), cleanliness: 100, broken: false };
  const footprints = [cells(4, 10, 5, 2), cells(2, 4, 2, 5), cells(4, 2, 5, 2), cells(10, 4, 2, 5)];
  const pool: RoomInstance = { ...park, id: 'pool', code: '1B', typeId: 'swimming_pool', cells: footprints[rotation] };
  return { park, pool };
}

function simulation(): GameSim {
  const sim = new GameSim({ onResizeFootprint: () => {}, onAddDeck: () => {} });
  sim.importSaveData({ ...sim.exportSaveData(), funds: 100000, reputation: 100, hullWidth: 14, hullHeight: 9,
    deckCount: 1, vesselClassId: 'party_ferry', rooms: [],
    completedMilestones: sim.getSnapshot().milestones.map(m => m.id),
    unlockedAchievements: ACHIEVEMENT_CATALOG.map(a => a.id) });
  return sim;
}

test('a single pool tile grows by painting or dragging, charges only new tiles, and survives copying and reload', () => {
  const sim = simulation(), funds = sim.getSnapshot().funds;
  expect(ROOM_CATALOG.swimming_pool.minCells).toBe(1);
  expect(sim.placeRoom('swimming_pool', 1, 7, 0)).toEqual({ ok: true });
  const id = sim.getRoomAt(1, 7, 0)!.id;
  expect(sim.getSnapshot().funds).toBe(funds - sim.getDrydockCost(2000));
  expect(sim.placeRoom('swimming_pool', 2, 7, 0)).toEqual({ ok: true });
  expect(sim.placeZoneRect('swimming_pool', 1, 7, 5, 8, 0, false, { x: 1, y: 7 })).toEqual({ ok: true });
  expect(sim.getRoomAt(5, 8, 0)!.id).toBe(id);
  expect(sim.getRoomAt(1, 7, 0)!.cells).toHaveLength(10);
  expect(sim.getSnapshot().funds).toBe(funds - sim.getDrydockCost(2000) - sim.getDrydockCost(400) - sim.getDrydockCost(8 * 400));
  expect(sim.placeRoomCells('swimming_pool', cells(7, 7, 5, 2), 0, 1).ok).toBe(true);
  const restored = simulation();
  restored.importSaveData(JSON.parse(JSON.stringify(sim.exportSaveData())));
  expect(restored.getSnapshot().rooms).toEqual(sim.getSnapshot().rooms);
  expect(restored.getSnapshot().funds).toEqual(sim.getSnapshot().funds);
});

test('only a complete adjacent 5 by 2 landing area connects, in all four rotations', () => {
  for (const rotation of [0, 1, 2, 3] as const) {
    const { park, pool } = layout(rotation);
    const connection = parkPoolConnection(park, [park, pool]);
    expect(connection?.edge).toBe(rotation);
    expect(new Set(connection!.cells.map(c => `${c.x},${c.y}`))).toEqual(new Set(pool.cells.map(c => `${c.x},${c.y}`)));
    for (const missing of pool.cells) {
      expect(parkPoolConnection(park, [{ ...pool, cells: pool.cells.filter(c => c !== missing) }])).toBeNull();
    }
    expect(parkPoolConnection(park, [{ ...pool, z: 1 }])).toBeNull();
    expect(parkPoolConnection(park, [{ ...pool, typeId: 'pool' }])).toBeNull();
    expect(parkPoolConnection(park, [{ ...pool, cells: pool.cells.map(c => ({ x: c.x + 1, y: c.y + 1 })) }])).toBeNull();
    // Separate pool zones still form one continuous body of water; larger pools work too.
    expect(parkPoolConnection(park, pool.cells.map(c => ({ ...pool, cells: [c] })))).toBeTruthy();
    expect(parkPoolConnection(park, [{ ...pool, cells: [...pool.cells, { x: 12, y: 12 }] }])).toBeTruthy();
  }
});

test('connected outlets lose exactly three end blocks and keep separate cached runout and splash geometry', () => {
  const assets = new ThreeAssets(), model = new WaterslideModels(assets);
  try {
    for (const connected of [false, true, false, true]) {
      const root = new THREE.Group(); model.build(root, connected);
      for (let lane = 0; lane < 4; lane++) {
        expect(Boolean(root.getObjectByName(`waterslide-end-block-${lane}`))).toBe(!connected || lane === 3);
        const extended = connected && lane < 3;
        const runout = root.getObjectByName(`waterslide-runout-${lane}${extended ? '-pool' : ''}`) as THREE.Mesh;
        runout.geometry.computeBoundingBox();
        expect(runout.geometry.boundingBox!.max.x).toBeCloseTo(parkRunoutEnd(lane, connected), 4);
        if (extended) expect(parkRunoutEnd(lane, connected) * PARK_SCALE).toBeGreaterThan(3.5);
      }
      const foam = root.children.filter((o): o is THREE.Mesh => o instanceof THREE.Mesh && (o.material as THREE.Material).name === 'waterslide/foam');
      foam[0].geometry.computeBoundingBox();
      expect(foam[0].geometry.boundingBox!.max.x).toBeCloseTo(parkRunoutEnd(0, connected) - 0.012, 4);
      assets.clear(root);
    }
  } finally { assets.dispose(); }
});

test('green runouts meet the angled tube mouth without gaps in either pool or standalone mode', () => {
  const assets = new ThreeAssets(), models = new WaterslideModels(assets);
  try {
    for (const connected of [false, true]) {
      const root = new THREE.Group(); models.build(root, connected);
      const tube = (root.getObjectByName('waterslide-green') as THREE.Mesh<THREE.TubeGeometry>).geometry;
      const flume = (root.getObjectByName(`waterslide-runout-1${connected ? '-pool' : ''}`) as THREE.Mesh).geometry;
      const tubePositions = tube.getAttribute('position'), flumePositions = flume.getAttribute('position');
      const uv = flume.getAttribute('uv'), firstRing: THREE.Vector3[] = [];
      for (let i = 0; i < uv.count && uv.getX(i) === 0; i++) {
        firstRing.push(new THREE.Vector3().fromBufferAttribute(flumePositions, i));
      }
      const center = tube.parameters.path.getPointAt(1), sides = tube.parameters.radialSegments;
      const offset = tubePositions.count - sides - 1;
      let worstGap = 0;
      for (let j = 0; j < sides; j++) {
        const vertex = new THREE.Vector3().fromBufferAttribute(tubePositions, offset + j);
        if (vertex.y >= center.y - 0.01) continue;
        worstGap = Math.max(worstGap, Math.min(...firstRing.map(p => p.distanceTo(vertex))));
      }
      expect(worstGap, `green tube/runout seam (${connected ? 'pool' : 'standalone'})`).toBeLessThan(1e-6);
      expect(Array.from(flume.getAttribute('normal').array).every(Number.isFinite)).toBe(true);
      assets.clear(root);
    }
  } finally { assets.dispose(); }
});

test('pool tiles share a continuous water level and leave the three chute openings clear of coping', () => {
  for (const rotation of [0, 1, 2, 3] as const) {
    const assets = new ThreeAssets(), root = new THREE.Group(), { park, pool } = layout(rotation);
    try {
      const connection = parkPoolConnection(park, [pool])!;
      new PoolModels(assets).buildZone(root, pool.cells, [connection]);
      expect(root.getObjectsByProperty('name', 'pool-water')).toHaveLength(10);
      expect(root.getObjectsByProperty('name', 'pool-basin-floor')).toHaveLength(10);
      expect(root.getObjectsByProperty('name', 'pool-ladder')).toHaveLength(1);
      root.updateMatrixWorld(true);
      const coping = root.getObjectsByProperty('name', 'pool-coping');
      for (const mouth of connection.mouths) {
        const ray = new THREE.Raycaster(new THREE.Vector3(mouth.x, 0.4, mouth.z), new THREE.Vector3(0, -1, 0));
        expect(ray.intersectObjects(coping, false)).toHaveLength(0);
      }
      for (const water of root.getObjectsByProperty('name', 'pool-water')) expect(water.position.y).toBe(POOL_WATER_Y);
      assets.batch(root);
      expect(root.children.filter(o => o instanceof THREE.Mesh)).toHaveLength(6);
      assets.clear(root);
    } finally { assets.dispose(); }
  }
});

test('single tiles and irregular pools stay inside their footprint without internal coping', () => {
  const assets = new ThreeAssets(), models = new PoolModels(assets);
  try {
    for (const [footprint, edges] of [[cells(0, 0, 1, 1), 4], [cells(0, 0, 5, 2), 14], [[{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }], 8]] as const) {
      const root = new THREE.Group(); models.buildZone(root, footprint);
      expect(root.getObjectsByProperty('name', 'pool-coping')).toHaveLength(edges);
      const bounds = new THREE.Box3().setFromObject(root);
      expect(bounds.min.x).toBeGreaterThanOrEqual(-0.501);
      expect(bounds.min.z).toBeGreaterThanOrEqual(-0.501);
      expect(bounds.min.y).toBeGreaterThan(0.01);
      expect(bounds.max.y).toBeLessThan(0.5);
      assets.clear(root);
    }
  } finally { assets.dispose(); }
});

test('riders reach the connected pool in every orientation and return to the park gate', () => {
  for (const rotation of [0, 1, 2, 3] as const) {
    const { park, pool } = layout(rotation), rides = new WaterslideRides(), reached = new Set<number>();
    let invalidPosition = false;
    for (let i = 0; i < 4; i++) expect(rides.join(i, park)).toBe(true);
    for (let frame = 0; frame < 2000; frame++) {
      rides.update(0.05, [park, pool]);
      for (let i = 0; i < 4; i++) {
        const visit = rides.get(i)!;
        invalidPosition ||= !visit.position.toArray().every(Number.isFinite);
        if (visit.phase !== 'runout' || visit.lane === 3 || visit.hidden) continue;
        const center = parkPoint(park, [0, 0, PARK_SLIDES[visit.lane].exitZ]);
        if (Math.hypot(visit.position.x - center.x, visit.position.z - center.z) > parkRunoutEnd(visit.lane, true) * PARK_SCALE + 0.2) reached.add(visit.lane);
      }
    }
    expect([...reached].sort()).toEqual([0, 1, 2]);
    expect(invalidPosition).toBe(false);
    expect(rides.completed).toEqual([1, 1, 1, 1]);
    for (let i = 0; i < 4; i++) expect(rides.get(i)!.phase).toBe('done');
  }
});

test('Pool and Pool Deck remain separate zones; only the deck furnishes reclining chairs', () => {
  const assets = new ThreeAssets(), models = new RoomModels(assets), deck = new THREE.Group(), pool = new THREE.Group();
  try {
    models.build('pool', deck, 0, 0);
    expect(ROOM_CATALOG.pool.name).toBe('Pool Deck');
    expect(ROOM_CATALOG.swimming_pool.name).toBe('Pool');
    expect(deck.getObjectsByProperty('name', 'pool-deck-lounger')).toHaveLength(2);
    expect(deck.getObjectByName('pool-water')).toBeUndefined();
    models.buildPool(pool, cells(2, 2, 5, 2));
    expect(pool.getObjectsByProperty('name', 'pool-water')).toHaveLength(10);
    expect(pool.getObjectByName('pool-deck-lounger')).toBeUndefined();
    const liner = (pool.getObjectByName('pool-basin-floor') as THREE.Mesh).material as THREE.MeshPhysicalMaterial;
    expect(liner.name).toBe('pool/liner');
    expect(liner.map).toBeNull();
    const sim = simulation();
    expect(sim.placeZoneRect('swimming_pool', 1, 3, 5, 4, 0).ok).toBe(true);
    expect(sim.placeZoneRect('pool', 1, 5, 5, 5, 0).ok).toBe(true);
    expect(sim.placeRoom('pool', 8, 5, 0).ok).toBe(true);
    expect(sim.getSnapshot().rooms.map(r => r.typeId)).toEqual(['swimming_pool', 'pool', 'pool']);
  } finally { assets.clear(deck); assets.clear(pool); assets.dispose(); }
});

type ProbeWindow = Window & { __THREE_DEVTOOLS__?: EventTarget;
  __poolProbe?: { scene: THREE.Object3D; camera: THREE.Camera; renderer: THREE.WebGLRenderer } };
const storageKey = 'mega_cruise_save_v2';

async function seed(page: Page, sim: GameSim): Promise<void> {
  await page.addInitScript(({ key, save }) => {
    const scope = window as ProbeWindow, hook = new EventTarget();
    hook.addEventListener('observe', event => {
      const renderer = (event as CustomEvent).detail as THREE.WebGLRenderer;
      if (typeof renderer.render !== 'function') return;
      const render = renderer.render;
      renderer.render = function(scene, camera) {
        if (scene.getObjectByName('ship-renderer')) scope.__poolProbe = { scene, camera, renderer };
        render.call(this, scene, camera);
      };
    });
    scope.__THREE_DEVTOOLS__ = hook;
    if (!sessionStorage.getItem('pool-seeded')) {
      localStorage.setItem(key, JSON.stringify({ sim: save, walls: [], doors: [], stairs: [], bowGlazingVersion: 1, deckGrowthVersion: 1 }));
      sessionStorage.setItem('pool-seeded', 'yes');
    }
  }, { key: storageKey, save: sim.exportSaveData() });
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as ProbeWindow).__poolProbe));
}

async function point(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  return page.evaluate(({ x, y, elevation }) => {
    const { scene, camera } = (window as ProbeWindow).__poolProbe!;
    const p = scene.position.clone().set(x, elevation, y);
    scene.getObjectByName('ship-renderer')!.localToWorld(p); p.project(camera);
    return { x: (p.x + 1) * innerWidth / 2, y: (1 - p.y) * innerHeight / 2 };
  }, { x, y, elevation: deckElevation(0) });
}

test('players paint a single pool tile, drag it into a connected 5 by 2 pool, reload, and disconnect by demolition', async ({ page }) => {
  test.setTimeout(90000);
  const sim = simulation(), errors: string[] = [];
  expect(sim.placeRoom('waterslide', 1, 1, 0).ok).toBe(true);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await seed(page, sim);
  const savedRooms = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).sim.rooms as RoomInstance[], storageKey);
  const connected = () => page.evaluate(() => (window as ProbeWindow).__poolProbe!.scene.getObjectByName('waterslide-park')!.userData.poolConnected);
  await page.locator('[data-bottom-menu="fun"]').click();
  await expect(page.locator('[data-build-room="pool"]')).toContainText('Pool Deck');
  await expect(page.locator('[data-build-room="swimming_pool"]')).toContainText('1 tile minimum');
  await page.locator('[data-build-room="swimming_pool"]').click();
  const start = await point(page, 1, 7), end = await point(page, 5, 8);
  await page.mouse.click(start.x, start.y);
  await expect.poll(async () => (await savedRooms()).find(r => r.typeId === 'swimming_pool')?.cells.length).toBe(1);
  expect(await connected()).toBe(false);
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 16 });
  await page.screenshot({ path: 'test-results/pool-resize-preview.png' });
  await page.mouse.up();
  await expect.poll(async () => (await savedRooms()).find(r => r.typeId === 'swimming_pool')?.cells.length).toBe(10);
  await expect.poll(connected).toBe(true);
  await page.locator('[data-bottom-menu="fun"]').click();
  await page.locator('[data-build-room="pool"]').click();
  const deckStart = await point(page, 6, 7), deckEnd = await point(page, 7, 8);
  await page.mouse.move(deckStart.x, deckStart.y); await page.mouse.down();
  await page.mouse.move(deckEnd.x, deckEnd.y, { steps: 12 }); await page.mouse.up();
  await expect.poll(async () => (await savedRooms()).find(r => r.typeId === 'pool')?.cells.length).toBe(4);
  expect((await savedRooms()).find(r => r.typeId === 'swimming_pool')!.cells).toHaveLength(10);
  expect(await page.evaluate(() => (window as ProbeWindow).__poolProbe!.scene.getObjectByName('ship-rooms')!.getObjectsByProperty('name', 'pool-deck-lounger').length)).toBe(8);
  await page.keyboard.press('Escape');
  await page.screenshot({ path: 'test-results/pool-connected.png' });
  await page.reload(); await page.waitForFunction(() => Boolean((window as ProbeWindow).__poolProbe));
  await expect.poll(connected).toBe(true);
  await page.locator('#dock-tool-demolish').click();
  await page.mouse.click(start.x, start.y);
  await expect.poll(async () => (await savedRooms()).some(r => r.typeId === 'swimming_pool')).toBe(false);
  expect((await savedRooms()).find(r => r.typeId === 'pool')!.cells).toHaveLength(4);
  await expect.poll(connected).toBe(false);
  expect(errors).toEqual([]);
});

test('a 5 by 2 Pool Deck keeps loungers and standalone slides without connecting to them', async ({ page }) => {
  const sim = simulation();
  expect(sim.placeRoom('waterslide', 1, 1, 0).ok).toBe(true);
  expect(sim.placeZoneRect('pool', 1, 7, 5, 8, 0).ok).toBe(true);
  await seed(page, sim);
  const actual = await page.evaluate(() => {
    const scene = (window as ProbeWindow).__poolProbe!.scene;
    return { connected: scene.getObjectByName('waterslide-park')!.userData.poolConnected,
      loungers: scene.getObjectsByProperty('name', 'pool-deck-lounger').length,
      water: scene.getObjectsByProperty('name', 'pool-water').length };
  });
  expect(actual).toEqual({ connected: false, loungers: 20, water: 0 });
  await page.locator('[data-bottom-menu="fun"]').click();
  await expect(page.locator('[data-build-room="pool"] strong')).toHaveText('Pool Deck');
  await expect(page.locator('[data-build-room="swimming_pool"] strong')).toHaveText('Pool');
  await expect(page.locator('[data-build-room="pool"]')).not.toContainText('Lido');
});

for (const rotation of [0, 1, 2, 3] as const) test(`rendered pool connections survive save and reload at park rotation ${rotation}`, async ({ page }) => {
  const sim = simulation(), errors: string[] = [];
  const parkOrigins = [[1, 1], [4, 1], [1, 3], [1, 1]];
  const poolRects = [[1, 7, 5, 8], [2, 1, 3, 5], [1, 1, 5, 2], [7, 1, 8, 5]];
  const [px, py] = parkOrigins[rotation], [x0, y0, x1, y1] = poolRects[rotation];
  expect(sim.placeRoom('waterslide', px, py, 0, false, rotation).ok).toBe(true);
  expect(sim.placeZoneRect('swimming_pool', x0, y0, x1, y1, 0).ok).toBe(true);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await seed(page, sim);
  expect(await page.evaluate(() => (window as ProbeWindow).__poolProbe!.scene.getObjectByName('waterslide-park')!.userData.poolConnected)).toBe(true);
  const waterBounds = await page.evaluate(() => {
    const level = (window as ProbeWindow).__poolProbe!.scene.getObjectByName('ship-rooms')!;
    const waters: number[] = [];
    level.traverse(node => {
      const mesh = node as THREE.Mesh;
      if (mesh.isMesh && (mesh.material as THREE.Material).name === 'pool/water') waters.push(mesh.geometry.getAttribute('position').count);
    });
    return waters;
  });
  expect(waterBounds).toEqual([60]);
  await page.screenshot({ path: `test-results/pool-rotation-${rotation}.png` });
  expect(errors).toEqual([]);
});
