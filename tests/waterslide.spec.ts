import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import * as THREE from 'three';
import { GameSim } from '@/sim/GameSim';
import { ACHIEVEMENT_CATALOG } from '@/sim/data/achievements';
import { ROOM_CATALOG } from '@/sim/data/catalog';
import { ThreeAssets, deckElevation, deckOffsetX } from '@/systems/ThreeAssets';
import { WaterslideModels } from '@/systems/WaterslideModels';
import { WaterslideMaterials } from '@/systems/WaterslideMaterials';
import { PARK_SLIDES, PARK_TUBE_WINDOWS, parkPoint, parkSlideCurve } from '@/systems/WaterslideLayout';
import type { RoomInstance } from '@/sim/types';

const cells = (x: number, y: number, width = 5, height = 6) =>
  Array.from({ length: width * height }, (_, i) => ({ x: x + i % width, y: y + Math.floor(i / width) }));

function simulation(decks = 2, callbacks = { onResizeFootprint: () => {}, onAddDeck: () => {} }): GameSim {
  const sim = new GameSim(callbacks);
  sim.importSaveData({ ...sim.exportSaveData(), funds: 100_000, reputation: 100, deckCount: decks, hullWidth: 14, hullHeight: 9, vesselClassId: 'party_ferry',
    completedMilestones: sim.getSnapshot().milestones.map(m => m.id),
    unlockedAchievements: ACHIEVEMENT_CATALOG.map(a => a.id), completedRefits: ['hull_8x6'], rooms: [] });
  return sim;
}

test('waterslides reject lower decks, small or incomplete footprints without changing the ship or funds', () => {
  const sim = simulation();
  const before = structuredClone(sim.exportSaveData());
  for (const result of [
    sim.placeRoom('waterslide', 1, 1, 0),
    sim.placeZoneRect('waterslide', 1, 1, 5, 6, 0),
    sim.placeRoomCells('waterslide', cells(1, 1), 0),
  ]) expect(result).toEqual({ ok: false, message: 'Waterslide Park can only be built on the top deck (Deck 2).' });
  for (const result of [
    sim.placeZoneRect('waterslide', 1, 1, 1, 2, 1),
    sim.placeZoneRect('waterslide', 1, 1, 2, 4, 1),
    sim.placeRoomCells('waterslide', cells(1, 1).slice(1), 1),
  ]) expect(result).toEqual({ ok: false, message: 'Waterslide Park has a fixed 5 × 6 footprint; it cannot be resized.' });
  expect(sim.exportSaveData()).toEqual(before);
});

test('a park works on a single deck, requires Tier 2 and keeps independent adjacent parks', () => {
  const locked = new GameSim({ onResizeFootprint: () => {}, onAddDeck: () => {} });
  expect(locked.placeRoom('waterslide', 0, 0, 0).ok).toBe(false);
  const sim = simulation(1), funds = sim.getSnapshot().funds;
  expect(sim.placeRoom('waterslide', 1, 1, 0)).toEqual({ ok: true });
  expect(sim.getSnapshot().funds).toBe(funds - 12300);
  expect(sim.getServiceCapacity().fun).toBe(90);
  expect(sim.placeRoom('waterslide', 6, 1, 0)).toEqual({ ok: true });
  expect(sim.getSnapshot().rooms.map(r => r.cells.length)).toEqual([30, 30]);
  expect(sim.getSnapshot().rooms[0].typeId).toBe('waterslide');
  expect(ROOM_CATALOG.waterslide.boredomRelief).toBeGreaterThan(ROOM_CATALOG.pool.boredomRelief);
});

test('parks cannot extend; fixed-footprint rotation and copying survive reload and retain open sky', () => {
  let added = 0;
  const sim = simulation(1, { onResizeFootprint: () => {}, onAddDeck: () => { added++; } });
  expect(sim.placeRoom('waterslide', 1, 1, 0).ok).toBe(true);
  const before = structuredClone(sim.exportSaveData());
  expect(sim.placeZoneRect('waterslide', 1, 1, 6, 6, 0, false, { x: 1, y: 1 }).ok).toBe(false);
  expect(sim.exportSaveData()).toEqual(before);
  const room = sim.getRoomAt(1, 1, 0)!;
  expect(room.cells).toHaveLength(30);
  expect(sim.rotateRoom(room.id).ok).toBe(true);
  expect(room.cells).toEqual(cells(1, 1, 6, 5));
  expect(sim.placeRoomCells('waterslide', cells(7, 1, 6, 5), 0, 1).ok).toBe(true);
  const saved = structuredClone(sim.exportSaveData()), restored = simulation();
  restored.importSaveData(JSON.parse(JSON.stringify(saved)));
  expect(restored.getSnapshot().rooms).toEqual(sim.getSnapshot().rooms);
  for (const result of [sim.stampVesselDeck(), sim.applyRefit('deck_2')]) {
    expect(result).toEqual({ ok: false, message: 'Remove Waterslide Park before adding a deck; its launch tower needs open sky.' });
    expect(sim.exportSaveData()).toEqual(saved);
  }
  expect(added).toBe(0);
  expect(sim.removeRoom(1, 1, 0).ok).toBe(true);
  expect(sim.removeRoom(7, 1, 0).ok).toBe(true);
  expect(sim.stampVesselDeck().ok).toBe(true);
  expect(added).toBe(1);
});

test('rotation rejects occupied cells and older parks convert without overwriting neighboring rooms', () => {
  const sim = simulation();
  expect(sim.placeRoom('waterslide', 1, 1, 1).ok).toBe(true);
  expect(sim.placeRoom('bunk', 6, 1, 1).ok).toBe(true);
  const before = structuredClone(sim.exportSaveData());
  expect(sim.rotateRoom(sim.getRoomAt(1, 1, 1)!.id).ok).toBe(false);
  expect(sim.exportSaveData()).toEqual(before);
  const oldPark = { ...sim.getRoomAt(1, 1, 1)!, cells: cells(1, 1, 3, 3) };
  const converted = simulation();
  converted.importSaveData({ ...converted.exportSaveData(), rooms: [structuredClone(oldPark)] });
  expect(converted.getSnapshot().rooms[0].cells).toEqual(cells(1, 1));
  const neighbor = { ...sim.getRoomAt(6, 1, 1)!, x: 4, y: 4, cells: [{ x: 4, y: 4 }] };
  const funds = converted.getSnapshot().funds;
  converted.importSaveData({ ...converted.exportSaveData(), rooms: [structuredClone(oldPark), neighbor] });
  expect(converted.getSnapshot().rooms).toEqual([neighbor]);
  expect(converted.getSnapshot().funds).toBe(funds + 6000);
});

test('whole-park geometry fits rotated rectangular footprints, stays above deck, and batches within a fixed material budget', () => {
  const assets = new ThreeAssets(), models = new WaterslideModels(assets);
  try {
    for (const rotation of [0, 1, 2, 3] as const) {
      const w = rotation % 2 ? 6 : 5, h = rotation % 2 ? 5 : 6;
      const root = new THREE.Group();
      models.buildZone(root, cells(2, 1, w, h), rotation);
      const bounds = new THREE.Box3().setFromObject(root);
      expect(bounds.min.x).toBeGreaterThan(1.5);
      expect(bounds.max.x).toBeLessThan(1.5 + w);
      expect(bounds.min.z).toBeGreaterThan(0.5);
      expect(bounds.max.z).toBeLessThan(0.5 + h);
      expect(bounds.min.y).toBeGreaterThan(0.018);
      expect(bounds.max.y).toBeGreaterThan(2);
      for (const name of ['magenta', 'green', 'blue', 'yellow']) expect(root.getObjectByName(`waterslide-${name}`)).toBeTruthy();
      assets.batch(root);
      expect(root.children.length).toBeLessThan(32);
      let triangles = 0;
      root.traverse(object => {
        if (!(object instanceof THREE.Mesh)) return;
        triangles += object.geometry.getAttribute('position').count / 3;
        expect(Array.from(object.geometry.getAttribute('normal').array).every(Number.isFinite)).toBe(true);
      });
      expect(triangles).toBeLessThan(150_000);
      assets.clear(root);
    }
  } finally { assets.dispose(); }
});

test('enclosed slide routes maintain clearance between their tubes', () => {
  const assets = new ThreeAssets(), root = new THREE.Group();
  try {
    new WaterslideModels(assets).build(root);
    const paths = ['magenta', 'green'].map(name =>
      ((root.getObjectByName(`waterslide-${name}`) as THREE.Mesh).geometry as THREE.TubeGeometry).parameters.path.getSpacedPoints(400));
    let distance = Infinity;
    for (const first of paths[0]) for (const second of paths[1]) distance = Math.min(distance, first.distanceTo(second));
    expect(distance).toBeGreaterThan(0.28);
  } finally { assets.clear(root); assets.dispose(); }
});

test('enclosed slides have two clear spans with no missing or overlapping tube faces', () => {
  const assets = new ThreeAssets(), root = new THREE.Group();
  try {
    new WaterslideModels(assets).build(root);
    for (const name of ['magenta', 'green']) {
      const opaque = (root.getObjectByName(`waterslide-${name}`) as THREE.Mesh<THREE.TubeGeometry>).geometry;
      const windows = root.getObjectByName(`waterslide-${name}-windows`) as THREE.Mesh<THREE.TubeGeometry, THREE.MeshPhysicalMaterial>;
      expect(PARK_TUBE_WINDOWS).toHaveLength(2);
      expect(windows.material.transparent).toBe(true);
      expect(windows.material.opacity).toBeLessThan(0.3);
      expect(windows.material.depthWrite).toBe(false);
      const segments = opaque.parameters.tubularSegments, perRow = opaque.parameters.radialSegments + 1;
      const coverage = (geometry: THREE.BufferGeometry): number[] => {
        const counts = Array<number>(segments).fill(0), index = geometry.index!;
        for (let i = 0; i < index.count; i += 3) {
          const segment = Math.floor(Math.min(index.getX(i), index.getX(i + 1), index.getX(i + 2)) / perRow);
          counts[segment]++;
        }
        return counts;
      };
      const solid = coverage(opaque), clear = coverage(windows.geometry);
      for (let segment = 0; segment < segments; segment++) {
        expect(solid[segment] + clear[segment]).toBe(48);
        expect(solid[segment] * clear[segment]).toBe(0);
      }
      expect(opaque.getAttribute('position').array).toEqual(windows.geometry.getAttribute('position').array);
    }
    assets.batch(root);
    expect(root.children.some(o => o instanceof THREE.Mesh && (o.material as THREE.Material).name === 'waterslide/viewing-tube')).toBe(true);
  } finally { assets.clear(root); assets.dispose(); }
});

test('park finishes share their PBR maps across colors and release each texture once', () => {
  const assets = new ThreeAssets(), finishes = new WaterslideMaterials(assets);
  const textures = new Set<THREE.Texture>();
  let disposed = 0;
  for (const kind of ['fiberglass', 'powdercoat', 'steel', 'deck', 'rubber'] as const) {
    const first = finishes.finish(kind, 0xe836a6), second = finishes.finish(kind, 0x71ce30);
    expect(finishes.finish(kind, 0xe836a6)).toBe(first);
    expect(second.map).toBe(first.map);
    expect(second.bumpMap).toBe(first.bumpMap);
    expect(second.roughnessMap).toBe(first.roughnessMap);
    expect(first.map!.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(first.bumpMap!.colorSpace).toBe(THREE.NoColorSpace);
    expect(first.roughnessMap!.colorSpace).toBe(THREE.NoColorSpace);
    if (kind === 'fiberglass') expect(first).toBeInstanceOf(THREE.MeshPhysicalMaterial);
    for (const texture of [first.map!, first.bumpMap!, first.roughnessMap!]) textures.add(texture);
  }
  for (const texture of textures) texture.addEventListener('dispose', () => disposed++);
  assets.dispose();
  expect(disposed).toBe(textures.size);
});

test('enclosed slides carry contained flowing water into their runouts without a position or flow-phase break', () => {
  const assets = new ThreeAssets(), models = new WaterslideModels(assets);
  try {
    for (const connected of [false, true]) {
      const root = new THREE.Group(); models.build(root, connected);
      for (const lane of [0, 1]) {
        const tube = root.getObjectByName(`waterslide-${PARK_SLIDES[lane].id}-water`) as THREE.Mesh;
        const runout = root.getObjectByName(`waterslide-runout-${lane}${connected ? '-pool' : ''}-water`) as THREE.Mesh;
        expect(tube).toBeInstanceOf(THREE.Mesh);
        expect(runout).toBeInstanceOf(THREE.Mesh);
        expect(tube.material).toBe(runout.material);
        const vertices = tube.geometry.getAttribute('position'), uv = tube.geometry.getAttribute('uv');
        const outVertices = runout.geometry.getAttribute('position'), outUv = runout.geometry.getAttribute('uv');
        const curve = parkSlideCurve(lane), ringSize = 7, rings = vertices.count / ringSize;
        let largestRadius = 0, largestPlaneError = 0, highestWater = -Infinity;
        for (let i = 0; i < rings; i++) {
          const center = curve.getPointAt(i / (rings - 1)), tangent = curve.getTangentAt(i / (rings - 1));
          for (let j = 0; j < ringSize; j++) {
            const relative = new THREE.Vector3().fromBufferAttribute(vertices, i * ringSize + j).sub(center);
            largestRadius = Math.max(largestRadius, relative.length());
            largestPlaneError = Math.max(largestPlaneError, Math.abs(relative.dot(tangent)));
            highestWater = Math.max(highestWater, relative.y);
          }
        }
        expect(largestRadius).toBeLessThan(0.13 * Math.cos(Math.PI / 24));
        expect(largestPlaneError).toBeLessThan(1e-6);
        expect(highestWater).toBeLessThan(0);
        for (let j = 0; j < ringSize; j++) {
          const last = vertices.count - ringSize + j;
          expect(new THREE.Vector3().fromBufferAttribute(vertices, last)
            .distanceTo(new THREE.Vector3().fromBufferAttribute(outVertices, j))).toBeLessThan(1e-6);
          expect(outUv.getX(j)).toBeCloseTo(uv.getX(last), 5);
          expect(outUv.getY(j)).toBe(uv.getY(last));
        }
        expect(uv.getX(0)).toBe(0);
        expect(uv.getX(vertices.count - 1)).toBeCloseTo(curve.getLength(), 5);
      }
      assets.clear(root);
    }
  } finally { assets.dispose(); }
});

test('every outlet keeps its independent foam, breaking sheets and varied spray after batching', () => {
  const assets = new ThreeAssets(), root = new THREE.Group();
  try {
    new WaterslideModels(assets).build(root);
    assets.batch(root);
    assets.batch(root); // An already batched fleet/preview mesh retains the effect data too.
    for (const name of ['foam', 'splash-sheet', 'spray']) {
      const effect = root.children.find(object => object instanceof THREE.Mesh &&
        (object.material as THREE.Material).name === `waterslide/${name}`) as THREE.Mesh;
      const data = effect.geometry.getAttribute('aSplash');
      expect(data.count).toBe(effect.geometry.getAttribute('position').count);
      const emitters = new Set<number>(), phases = new Set<number>(), kinds = new Set<number>();
      for (let i = 0; i < data.count; i++) {
        emitters.add(data.getW(i)); phases.add(data.getX(i)); kinds.add(data.getZ(i));
      }
      expect([...emitters].sort()).toEqual([0, 1, 2, 3]);
      expect(phases.size).toBeGreaterThanOrEqual(4);
      if (name === 'spray') expect([...kinds].sort()).toEqual([0, 1, 2]);
    }
  } finally { assets.clear(root); assets.dispose(); }
});

type ProbeWindow = Window & { __THREE_DEVTOOLS__?: EventTarget; __parkProbe?: { scene: THREE.Object3D; camera: THREE.Camera; renderer: THREE.WebGLRenderer } };
const storageKey = 'mega_cruise_save_v2';

async function point(page: Page, x: number, y: number, deck: number): Promise<{ x: number; y: number }> {
  return page.evaluate(({ x, y, elevation, offset }) => {
    const { scene, camera } = (window as ProbeWindow).__parkProbe!;
    const point = scene.position.clone().set(x + offset, elevation, y);
    scene.getObjectByName('ship-renderer')!.localToWorld(point);
    point.project(camera);
    return { x: (point.x + 1) * innerWidth / 2, y: (1 - point.y) * innerHeight / 2 };
  }, { x, y, elevation: deckElevation(deck), offset: deckOffsetX(deck) });
}

async function seedPark(page: Page, sim = simulation()): Promise<void> {
  await page.addInitScript(({ key, save }) => {
    const scope = window as ProbeWindow;
    const hook = new EventTarget();
    hook.addEventListener('observe', event => {
      const renderer = (event as CustomEvent).detail as THREE.WebGLRenderer;
      if (typeof renderer.render !== 'function') return;
      const render = renderer.render;
      renderer.render = function(scene, camera) {
        if (scene.getObjectByName('ship-renderer')) scope.__parkProbe = { scene, camera, renderer };
        render.call(this, scene, camera);
      };
    });
    scope.__THREE_DEVTOOLS__ = hook;
    if (!sessionStorage.getItem('park-seeded')) {
      localStorage.setItem(key, JSON.stringify({ sim: save, walls: [], doors: [], stairs: [], bowGlazingVersion: 1, deckGrowthVersion: 1 }));
      sessionStorage.setItem('park-seeded', 'yes');
    }
  }, { key: storageKey, save: sim.exportSaveData() });
}

test('players build, inspect, rotate, copy, save and demolish a top-deck park through the actual game controls', async ({ page }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await seedPark(page);
  const rooms = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).sim.rooms as RoomInstance[], storageKey);
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as ProbeWindow).__parkProbe));
  await page.locator('[data-bottom-menu="fun"]').click();
  await expect(page.locator('[data-build-room="waterslide"]')).toBeDisabled();
  await expect(page.locator('[data-build-room="waterslide"]')).toContainText('Switch to Deck 2');
  await page.locator('[data-close-drawer]').click();
  await page.locator('#dock-deck-up').click();
  await page.locator('[data-bottom-menu="fun"]').click();
  await expect(page.locator('[data-build-room="waterslide"]')).toBeEnabled();
  await page.locator('[data-build-room="waterslide"]').click();
  const start = await point(page, 1, 1, 1);
  await page.mouse.move(start.x, start.y);
  await page.screenshot({ path: 'test-results/waterslide-preview.png' });
  await page.mouse.click(start.x, start.y);
  await expect.poll(async () => (await rooms()).length).toBe(1);
  expect((await rooms())[0]).toMatchObject({ typeId: 'waterslide', z: 1 });
  expect((await rooms())[0].cells).toHaveLength(30);
  await page.locator('#dock-tool-select').click();
  await page.mouse.click(start.x, start.y);
  await expect(page.locator('#room-inspector')).toContainText('Waterslide Park');
  await page.keyboard.press('r');
  await expect.poll(async () => (await rooms())[0].rotation).toBe(1);
  await page.keyboard.press('Control+c');
  await page.mouse.click(start.x, start.y);
  const destination = await point(page, 7, 1, 1);
  await page.mouse.move(destination.x, destination.y);
  await page.keyboard.press('Control+v');
  await expect.poll(async () => (await rooms()).length).toBe(2);
  await page.keyboard.press('Escape');
  const before = await rooms();
  const fundsBefore = await page.locator('#top-funds').textContent();
  await page.locator('#dock-deck-down').click();
  const lowerDeck = await point(page, 1, 1, 0);
  await page.mouse.move(lowerDeck.x, lowerDeck.y);
  await page.keyboard.press('Control+v');
  await expect(page.locator('#hud-toast')).toContainText('only be built on the top deck');
  expect(await rooms()).toEqual(before);
  await expect(page.locator('#top-funds')).toHaveText(fundsBefore!);
  await page.locator('#dock-deck-up').click();
  await page.screenshot({ path: 'test-results/waterslide-top-deck.png' });
  await page.reload();
  await page.waitForFunction(() => Boolean((window as ProbeWindow).__parkProbe));
  expect(await rooms()).toEqual(before);
  await page.locator('#dock-deck-up').click();
  const deleteAt = await point(page, 1, 1, 1);
  await page.locator('#dock-tool-demolish').click();
  await page.mouse.click(deleteAt.x, deleteAt.y);
  await expect.poll(async () => (await rooms()).length).toBe(1);
  expect(errors).toEqual([]);
});

test('batched water and spray animate real pixels without rebuilding room geometry', async ({ page }) => {
  const sim = simulation();
  expect(sim.placeRoom('waterslide', 1, 1, 1).ok).toBe(true);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await seedPark(page, sim);
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as ProbeWindow).__parkProbe));
  await page.locator('#dock-deck-up').click();
  const capture = (kind: 'water' | 'spray' | 'foam' | 'splash-sheet') => page.evaluate(kind => {
    const { scene, camera, renderer } = (window as ProbeWindow).__parkProbe!;
    const water: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] = [];
    scene.traverse(object => {
      const mesh = object as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      if (mesh.isMesh) {
        const animated = Boolean(mesh.material?.userData?.waterslideTime);
        mesh.visible = animated && mesh.material.name === `waterslide/${kind}`;
        if (animated) water.push(mesh);
      }
      if ((object as THREE.Sprite).isSprite) object.visible = false;
    });
    renderer.render(scene, camera);
    return {
      image: renderer.domElement.toDataURL(),
      time: water[0].material.userData.waterslideTime.value as number,
      names: water.map(mesh => mesh.material.name).sort(),
      geometry: water.map(mesh => ({ id: mesh.geometry.uuid, positions: Array.from(mesh.geometry.getAttribute('position').array) })),
      memory: renderer.info.memory.geometries,
    };
  }, kind);
  const before = await capture('water');
  expect(before.names).toEqual(['waterslide/foam', 'waterslide/splash-sheet', 'waterslide/spray', 'waterslide/water']);
  await expect.poll(async () => (await capture('water')).time).toBeGreaterThan(before.time + 0.35);
  const after = await capture('water');
  expect(after.image).not.toBe(before.image);
  expect(after.geometry).toEqual(before.geometry);
  expect(after.memory).toBe(before.memory);
  const sprayBefore = await capture('spray');
  await expect.poll(async () => (await capture('spray')).time).toBeGreaterThan(sprayBefore.time + 0.35);
  expect((await capture('spray')).image).not.toBe(sprayBefore.image);
  for (const kind of ['foam', 'splash-sheet'] as const) {
    const first = await capture(kind);
    await expect.poll(async () => (await capture(kind)).time).toBeGreaterThan(first.time + 0.3);
    expect((await capture(kind)).image).not.toBe(first.image);
  }
  expect(errors).toEqual([]);
});

test('sailing passengers use the working park and crew hold their tower and runout stations', async ({ page }) => {
  test.setTimeout(150_000);
  const sim = simulation();
  expect(sim.placeRoom('waterslide', 1, 1, 1).ok).toBe(true);
  const park = structuredClone(sim.getRoomAt(1, 1, 1)!);
  const room = (id: string, typeId: RoomInstance['typeId'], x: number, y: number, width = 1, height = 1): RoomInstance =>
    ({ id, code: id, typeId, x, y, z: 0, cells: cells(x, y, width, height), cleanliness: 100, broken: false });
  const pool = { ...room('pool', 'swimming_pool', 1, 7, 5, 2), z: 1 };
  const rooms: RoomInstance[] = [park, pool,
    ...Array.from({ length: 12 }, (_, i) => room(`cabin-${i}`, 'bunk', i % 4 * 2, 1 + Math.floor(i / 4) * 2)),
    room('crew-bunks', 'staff_cabin', 0, 7, 4, 2), room('food', 'snack', 8, 2, 2, 2), room('toilets', 'toilet', 11, 2, 2, 2)];
  for (const z of [0, 1]) {
    const occupied = new Set(rooms.filter(r => r.z === z).flatMap(r => r.cells.map(c => `${c.x},${c.y}`)));
    const hallCells = cells(0, 0, z === 0 ? 15 : 14, 9).filter(c => !occupied.has(`${c.x},${c.y}`) && !(c.x === 7 && c.y === 0));
    rooms.push({ id: `hall-${z}`, code: `Hall ${z}`, typeId: 'hallway', x: hallCells[0].x, y: hallCells[0].y, z, cells: hallCells, cleanliness: 100, broken: false });
  }
  sim.importSaveData({ ...sim.exportSaveData(), rooms, voyageNumber: 10, selectedCruiseLength: 'perpetual',
    staff: [...Array.from({ length: 3 }, (_, i) => ({ id: `attendant-${i}`, name: `Park Attendant ${i + 1}`, role: 'entertainer' as const, wagePerLeg: 250,
      assignedRoomId: park.id, assignedRoomIds: [park.id], activeRoomId: park.id, tipsEarned: 0 })),
      { id: 'pool-worker', name: 'Pool Cleaner', role: 'janitor', wagePerLeg: 120, assignedRoomId: pool.id,
        assignedRoomIds: [pool.id], activeRoomId: pool.id, tipsEarned: 0 }] });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await seedPark(page, sim);
  await page.addInitScript(key => {
    const saved = JSON.parse(localStorage.getItem(key)!);
    saved.stairs = [{ x: 7, y: 0, z: 0, graphic: 'up' }, { x: 7, y: 0, z: 1, graphic: 'down' }];
    localStorage.setItem(key, JSON.stringify(saved));
  }, storageKey);
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as ProbeWindow).__parkProbe));
  await page.locator('#dock-deck-up').click();
  const read = () => page.evaluate(() => {
    const root = (window as ProbeWindow).__parkProbe!.scene.getObjectByName('ship-agents')!;
    return { riders: root.userData.waterslideRiders as { id: number; phase: string; lane: number; hidden: boolean; progress: number; position: number[] }[],
      outfits: root.userData.passengerOutfits as { id: number; z: number; swimwear: boolean; position: number[] }[],
      changing: root.userData.changingGuests as { phase: string; hidden: boolean; swimwear: boolean }[],
      workers: root.userData.workerPositions as { z: number; position: number[] }[],
      completed: root.userData.waterslideCompleted as number[], crew: root.userData.waterslideCrew as { position: number[] }[] };
  });
  await expect.poll(async () => (await read()).crew.length).toBe(3);
  const posts = (await read()).crew;
  expect(posts[0].position[1]).toBeGreaterThan(3.5);
  expect(posts.slice(1).every(c => c.position[1] < 0.2)).toBe(true);
  await page.locator('#btn-sail').click();
  await expect(page.locator('#btn-speed-2')).toBeVisible();
  await page.locator('#btn-speed-2').click();
  const seen = new Set<string>();
  let capturedViewingSection = false;
  let sawPrivateChange = false, sawSwimwearInPool = false;
  await expect.poll(async () => {
    const choice = page.locator('[data-choice-id]:enabled').first();
    if (await choice.isVisible()) await choice.click();
    const state = await read();
    sawPrivateChange ||= state.changing.some(c => c.phase === 'changing' && c.hidden);
    for (const guest of state.outfits) if (guest.z === 1 && pool.cells.some(c =>
      c.x === Math.round(guest.position[0]) && c.y === Math.round(guest.position[1]))) {
      expect(guest.swimwear).toBe(true); sawSwimwearInPool = true;
    }
    for (const worker of state.workers) if (worker.z === 1) expect(pool.cells.some(c =>
      c.x === Math.round(worker.position[0]) && c.y === Math.round(worker.position[1]))).toBe(false);
    for (const rider of state.riders) {
      seen.add(rider.phase);
      expect(state.outfits.find(p => p.id === rider.id)!.swimwear).toBe(true);
      if (rider.phase === 'slide') expect(rider.hidden).toBe(false);
    }
    if (!capturedViewingSection) {
      const rider = state.riders.find(r => r.phase === 'slide' && r.lane < 2 &&
        PARK_TUBE_WINDOWS.some(([start, end]) => r.progress > start + 0.015 && r.progress < end - 0.015));
      if (rider) {
        await page.locator('#btn-speed-0').click();
        await page.evaluate(position => {
          const { scene, camera } = (window as ProbeWindow).__parkProbe!;
          const point = camera.position.clone().set(position[0], position[1] + 0.15, position[2]);
          scene.getObjectByName('deck-rooms-1')!.localToWorld(point);
          camera.position.copy(point).add(point.clone().set(2, 1.6, 3)); camera.lookAt(point);
          (camera as THREE.OrthographicCamera).zoom = 12;
          (camera as THREE.OrthographicCamera).updateProjectionMatrix(); camera.updateMatrixWorld(true);
        }, rider.position);
        await page.screenshot({ path: 'test-results/waterslide-clear-tube-rider.png' });
        capturedViewingSection = true;
        await page.locator('#btn-speed-2').click();
      }
    }
    return state.completed.every(count => count > 0);
  }, { timeout: 110_000, intervals: [200, 300, 400] }).toBe(true);
  expect(seen.has('stairs')).toBe(true);
  expect(seen.has('slide')).toBe(true);
  expect(capturedViewingSection).toBe(true);
  expect(sawPrivateChange).toBe(true);
  expect(sawSwimwearInPool).toBe(true);
  expect((await read()).crew).toEqual(posts);
  await page.locator('#btn-speed-0').click();
  await page.waitForTimeout(250);
  const paused = await read();
  await page.waitForTimeout(400);
  expect(await read()).toEqual(paused);
  // Frame the real park while retaining the live people and crew for visual review.
  const target = parkPoint(park, [0, 1.2, 0]);
  await page.evaluate(({ x, y, z }) => {
    const { scene, camera } = (window as ProbeWindow).__parkProbe!;
    const point = camera.position.clone().set(x, y, z); scene.getObjectByName('deck-rooms-1')!.localToWorld(point);
    camera.position.copy(point).add(point.clone().set(4, 3.6, 5)); camera.lookAt(point);
    (camera as THREE.OrthographicCamera).zoom = 3.1; (camera as THREE.OrthographicCamera).updateProjectionMatrix(); camera.updateMatrixWorld(true);
  }, { x: target.x, y: target.y, z: target.z });
  await page.screenshot({ path: 'test-results/waterslide-working-park.png' });
  await page.locator('#btn-speed-1').click();
  await page.addStyleTag({ content: 'body *{visibility:hidden!important} #game-container,#game-container canvas{visibility:visible!important}' });
  const video = await page.evaluate(async () => {
    const renderer = (window as ProbeWindow).__parkProbe!.renderer, stream = renderer.domElement.captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 6_000_000 });
    const chunks: Blob[] = [];
    const choices = setInterval(() => document.querySelector<HTMLButtonElement>('[data-choice-id]:not([disabled])')?.click(), 250);
    return await new Promise<number[]>(resolve => {
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = async () => {
        clearInterval(choices); stream.getTracks().forEach(track => track.stop());
        resolve(Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer())));
      };
      recorder.start(); setTimeout(() => recorder.stop(), 8000);
    });
  });
  writeFileSync('test-results/waterslide-working-park.webm', Buffer.from(video));
  expect(errors).toEqual([]);
});
