import { expect, test } from '@playwright/test';
import * as THREE from 'three';
import { DeckManager } from '@/core/DeckManager';
import { GameSim } from '@/sim/GameSim';
import { PlacementRotation, RoomInstance, SimSnapshot } from '@/sim/types';
import { ChangingRoomVisits, changingBooths } from '@/systems/ChangingRooms';
import { RoomModels } from '@/systems/RoomModels';
import { WaterslideModels } from '@/systems/WaterslideModels';
import { PeopleRenderer, personAppearance } from '@/systems/PeopleRenderer';
import { ShipAgents } from '@/systems/ShipAgents';
import { DECK_CLEAR_HEIGHT, ThreeAssets, deckElevation } from '@/systems/ThreeAssets';
import { PARK_CHANGING_ROOMS, PARK_SCALE, parkPathBlockers } from '@/systems/WaterslideLayout';

const rectangle = (x: number, y: number, w: number, h: number) =>
  Array.from({ length: w * h }, (_, i) => ({ x: x + i % w, y: y + Math.floor(i / w) }));
function room(typeId: RoomInstance['typeId'], id: string, cells: RoomInstance['cells'], rotation: PlacementRotation = 0): RoomInstance {
  return { typeId, id, code: id, x: cells[0].x, y: cells[0].y, z: 0, cells, rotation, cleanliness: 100, broken: false };
}
const park = (rotation: PlacementRotation = 0) => room('waterslide', 'park', rectangle(1, 1, rotation % 2 ? 6 : 5, rotation % 2 ? 5 : 6), rotation);

test('exactly two modeled cubicles match their entrances in all park orientations and fit the marked strip', () => {
  const assets = new ThreeAssets(), models = new WaterslideModels(assets);
  try {
    expect(PARK_CHANGING_ROOMS).toHaveLength(2);
    for (const rotation of [0, 1, 2, 3] as const) {
      const root = new THREE.Group(), attraction = park(rotation);
      models.buildZone(root, attraction.cells, rotation);
      root.updateMatrixWorld(true);
      const cubicles = root.getObjectsByProperty('name', 'changing-room');
      expect(cubicles).toHaveLength(2);
      expect(root.getObjectsByProperty('name', 'changing-room-privacy-curtain')).toHaveLength(2);
      const booths = changingBooths(attraction);
      for (let i = 0; i < 2; i++) {
        const bounds = new THREE.Box3().setFromObject(cubicles[i]);
        expect(bounds.containsPoint(booths[i].inside.clone().add(new THREE.Vector3(0, 0.3, 0)))).toBe(true);
        expect(bounds.containsPoint(booths[i].approach)).toBe(false);
        expect(bounds.getSize(new THREE.Vector3()).y).toBeGreaterThan(0.62);
        expect(booths[i].inside.distanceTo(booths[i].doorway)).toBeLessThan(0.25 * PARK_SCALE);
      }
      assets.clear(root);
    }
  } finally { assets.dispose(); }
});

test('the two changing rooms serve one guest each, preserve privacy, change clothing, pause and release reservations', () => {
  const visits = new ChangingRoomVisits(), attraction = park();
  for (let id = 0; id < 12; id++) expect(visits.join(id, attraction, false, true)).toBe(true);
  const used = new Set<number>();
  let queued = false, privateChange = false;
  for (let frame = 0; frame < 1600; frame++) {
    visits.update(0.05, [attraction]);
    const busy = Array.from({ length: 12 }, (_, id) => visits.get(id)!).filter(v => v.phase !== 'queue' && v.phase !== 'done');
    expect(busy.length).toBeLessThanOrEqual(2);
    expect(new Set(busy.map(v => v.booth)).size).toBe(busy.length);
    for (let id = 0; id < 12; id++) {
      const visit = visits.get(id)!;
      queued ||= visit.phase === 'queue'; privateChange ||= visit.phase === 'changing' && visit.hidden;
      if (visit.booth >= 0) used.add(visit.booth);
      if (visit.phase === 'changing') expect(visit.swimwear).toBe(false);
    }
  }
  expect({ queued, privateChange }).toEqual({ queued: true, privateChange: true });
  expect([...used].sort()).toEqual([0, 1]);
  expect(visits.completed).toBe(12);
  for (let id = 0; id < 12; id++) expect(visits.get(id)).toMatchObject({ phase: 'done', swimwear: true, hidden: false });
  visits.remove(0); expect(visits.join(0, attraction, true, false)).toBe(true);
  visits.update(1, [attraction]);
  const frozen = JSON.stringify(visits.diagnostics());
  visits.update(0, [attraction]); expect(JSON.stringify(visits.diagnostics())).toBe(frozen);
  for (let frame = 0; frame < 200; frame++) visits.update(0.05, [attraction]);
  expect(visits.get(0)).toMatchObject({ phase: 'done', swimwear: false });
  visits.update(0, []); expect(visits.diagnostics()).toEqual([]);
});

test('standalone changing-room furniture fits a single tile and stays below an upper deck', () => {
  const assets = new ThreeAssets(), root = new THREE.Group(), models = new RoomModels(assets);
  try {
    models.build('changing_room', root, 0, 0);
    const bounds = new THREE.Box3().setFromObject(root);
    expect(bounds.min.x).toBeGreaterThan(-0.5); expect(bounds.max.x).toBeLessThan(0.5);
    expect(bounds.min.z).toBeGreaterThan(-0.5); expect(bounds.max.z).toBeLessThan(0.5);
    expect(bounds.max.y).toBeLessThan(DECK_CLEAR_HEIGHT);
    expect(root.getObjectsByProperty('name', 'changing-room')).toHaveLength(1);
  } finally { assets.clear(root); assets.dispose(); }
});

test('swimwear replaces street clothes and shoes while preserving faces, hair and crew uniforms', () => {
  const assets = new ThreeAssets(), root = new THREE.Group(), people = new PeopleRenderer(root, assets);
  const matrices = (name: string) => Array.from((root.getObjectByName(name) as THREE.InstancedMesh).instanceMatrix.array.slice(0, 16));
  const color = (name: string) => Array.from((root.getObjectByName(name) as THREE.InstancedMesh).instanceColor!.array.slice(0, 3));
  try {
    const appearance = { ...personAppearance('swim-change'), outfit: 1 };
    people.begin(); people.person(appearance, null, 0, 0, 0, 0, 0, 0, 0); people.end();
    const head = matrices('ship-agent-heads'), shirt = color('ship-agent-bodies');
    const dressedParts = (root.getObjectByName('ship-agent-details') as THREE.InstancedMesh).count;
    people.begin(); people.person({ ...appearance, swimwear: true }, null, 0, 0, 0, 0, 0, 0, 0); people.end();
    expect(matrices('ship-agent-heads')).toEqual(head);
    expect(color('ship-agent-bodies')).not.toEqual(shirt);
    expect(color('ship-agent-bodies')).toEqual(Array.from(new Float32Array(new THREE.Color(appearance.skin).toArray())));
    expect((root.getObjectByName('ship-agent-details') as THREE.InstancedMesh).count).toBe(dressedParts - 2);
    people.begin(); people.person({ ...appearance, swimwear: true }, 'bartender', 0, 0, 0, 0, 0, 0, 0); people.end();
    expect(color('ship-agent-bodies')).not.toEqual(new THREE.Color(appearance.skin).toArray());
  } finally { people.dispose(); assets.dispose(); }
});

function runGuests(rooms: RoomInstance[], frames: number, check: (agents: ShipAgents) => void): void {
  const assets = new ThreeAssets(), agents = new ShipAgents(new THREE.Scene(), assets), deck = new DeckManager(14, 9, 1);
  const sim = new GameSim({ onResizeFootprint: () => {}, onAddDeck: () => {} });
  sim.importSaveData({ ...sim.exportSaveData(), hullWidth: 14, hullHeight: 9, deckCount: 1,
    vesselClassId: 'party_ferry', rooms, reputation: 100 });
  const snap: SimSnapshot = { ...sim.getSnapshot(), phase: 'sailing', passengers: 12, speed: 1, activeEvent: null };
  const wet = parkPathBlockers(snap.rooms), dry = parkPathBlockers(snap.rooms, true);
  const random = Math.random;
  let seed = 173;
  Math.random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  try {
    for (let frame = 0; frame < frames; frame++) {
      agents.update(0.05, snap, 0, 14, 9, (sx, sy, tx, ty, z, swimwear) => deck.findTilePath(sx, sy, tx, ty, z, (swimwear ? wet : dry).get(z)));
      check(agents);
    }
  } finally { Math.random = random; agents.dispose(); assets.dispose(); }
}

test('live park guests change before admission and change back before visiting ordinary rooms', () => {
  let changedBack = false, sawRider = false, completed = 0, wrongOutfit = false;
  runGuests([park(), room('snack', 'snack', rectangle(9, 3, 2, 2))], 4000, agents => {
    const outfits = agents.root.userData.passengerOutfits as { id: number; swimwear: boolean }[];
    const changes = agents.root.userData.changingGuests as { desiredSwimwear: boolean }[];
    changedBack ||= changes.some(c => !c.desiredSwimwear);
    const riders = agents.root.userData.waterslideRiders as { id: number }[];
    for (const rider of riders) { sawRider = true; wrongOutfit ||= !outfits.find(p => p.id === rider.id)!.swimwear; }
    completed = agents.root.userData.changingCompleted;
  });
  expect({ changedBack, sawRider }).toEqual({ changedBack: true, sawRider: true });
  expect(completed).toBeGreaterThan(12);
  expect(wrongOutfit).toBe(false);
});

test('standalone pool guests use changing rooms first and clothed paths avoid pool water', () => {
  const pool = room('swimming_pool', 'pool', rectangle(2, 3, 5, 2));
  const cabins = room('changing_room', 'changing', rectangle(0, 6, 2, 1));
  const water = new Set(pool.cells.map(c => `${c.x},${c.y}`));
  let usedPool = false, changed = 0, wrongOutfit = false;
  runGuests([pool, cabins], 2000, agents => {
    const guests = agents.root.userData.passengerOutfits as { swimwear: boolean; position: number[] }[];
    for (const guest of guests) if (water.has(`${Math.round(guest.position[0])},${Math.round(guest.position[1])}`)) {
      wrongOutfit ||= !guest.swimwear; usedPool = true;
    }
    changed = agents.root.userData.changingCompleted;
  });
  expect(usedPool).toBe(true); expect(changed).toBeGreaterThan(0);
  expect(wrongOutfit).toBe(false);
});

test('pools without changing facilities do not admit clothed guests', () => {
  const pool = room('swimming_pool', 'pool', rectangle(2, 3, 5, 2));
  const water = new Set(pool.cells.map(c => `${c.x},${c.y}`));
  runGuests([pool], 400, agents => {
    const guests = agents.root.userData.passengerOutfits as { swimwear: boolean; position: number[] }[];
    expect(guests.some(g => water.has(`${Math.round(g.position[0])},${Math.round(g.position[1])}`))).toBe(false);
    expect((agents.root.getObjectByName('ship-agent-heads') as THREE.InstancedMesh).count).toBe(12);
  });
});

test('workers service pools from dry edges and never teleport or take shortcuts through water', () => {
  for (const mode of ['bfs', 'unreachable', 'straight'] as const) {
    const assets = new ThreeAssets(), agents = new ShipAgents(new THREE.Scene(), assets), deck = new DeckManager(14, 9, 1);
    const sim = new GameSim({ onResizeFootprint: () => {}, onAddDeck: () => {} });
    const pool = room('swimming_pool', 'pool', rectangle(5, 2, 4, 6));
    const food = room('snack', 'food', rectangle(7, 8, 2, 1));
    sim.importSaveData({ ...sim.exportSaveData(), hullWidth: 14, hullHeight: 9, deckCount: 1,
      vesselClassId: 'party_ferry', reputation: 100, rooms: [pool, food], staff: Array.from({ length: 3 }, (_, i) => ({
        id: `worker-${i}`, name: `Worker ${i}`, role: 'janitor' as const, wagePerLeg: 100,
        assignedRoomId: i === 2 ? food.id : pool.id, assignedRoomIds: [i === 2 ? food.id : pool.id],
        activeRoomId: i === 2 ? food.id : pool.id, tipsEarned: 0,
      })) });
    const snap = sim.getSnapshot(), actualPool = snap.rooms.find(r => r.id === pool.id)!;
    let violation = false, servicedEdge = false;
    try {
      for (let frame = 0; frame < 800; frame++) {
        const blocked = parkPathBlockers(snap.rooms, true).get(0);
        agents.update(0.05, snap, 0, 14, 9, (sx, sy, tx, ty, z) => mode === 'unreachable' ? []
          : mode === 'straight' ? [{ x: tx, y: ty }] : deck.findTilePath(sx, sy, tx, ty, z, blocked));
        const workers = agents.root.userData.workerPositions as { position: number[]; target: number[]; roomId: string }[];
        for (const worker of workers) {
          const inside = ([x, y]: number[]) => actualPool.cells.some(c => c.x === Math.round(x) && c.y === Math.round(y));
          violation ||= inside(worker.position) || inside(worker.target);
          if (worker.roomId === pool.id && actualPool.cells.some(c =>
            Math.hypot(c.x - worker.position[0], c.y - worker.position[1]) < 1.25)) servicedEdge = true;
        }
        if (frame === 400 && mode === 'bfs') {
          const worker = workers.find(w => Math.round(w.position[1]) > 0)!;
          actualPool.cells.push({ x: Math.round(worker.position[0]), y: Math.round(worker.position[1]) });
        }
      }
      expect(violation, mode).toBe(false);
      if (mode === 'bfs') expect(servicedEdge).toBe(true);
    } finally { agents.dispose(); assets.dispose(); }
  }
});

type ChangingWindow = Window & { __THREE_DEVTOOLS__?: EventTarget;
  __changingProbe?: { scene: THREE.Object3D; camera: THREE.Camera } };

test('players place, rotate and reload a standalone changing room beside a pool', async ({ page }) => {
  const sim = new GameSim({ onResizeFootprint: () => {}, onAddDeck: () => {} });
  sim.importSaveData({ ...sim.exportSaveData(), funds: 100000, reputation: 100, hullWidth: 14, hullHeight: 9,
    vesselClassId: 'party_ferry', rooms: [room('swimming_pool', 'pool', rectangle(1, 5, 5, 2))] });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.addInitScript(save => {
    const scope = window as ChangingWindow, hook = new EventTarget();
    hook.addEventListener('observe', event => {
      const renderer = (event as CustomEvent).detail as THREE.WebGLRenderer;
      if (typeof renderer.render !== 'function') return;
      const render = renderer.render;
      renderer.render = function(scene, camera) {
        if (scene.getObjectByName('ship-renderer')) scope.__changingProbe = { scene, camera };
        render.call(this, scene, camera);
      };
    });
    scope.__THREE_DEVTOOLS__ = hook;
    if (!sessionStorage.getItem('changing-room-seeded')) {
      localStorage.setItem('mega_cruise_save_v2', JSON.stringify({ sim: save, walls: [], doors: [], stairs: [], bowGlazingVersion: 1, deckGrowthVersion: 1 }));
      sessionStorage.setItem('changing-room-seeded', 'yes');
    }
  }, sim.exportSaveData());
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as ChangingWindow).__changingProbe));
  await page.locator('[data-bottom-menu="fun"]').click();
  await expect(page.locator('[data-build-room="changing_room"]')).toContainText('Changing Room');
  await page.locator('[data-build-room="changing_room"]').click();
  const point = await page.evaluate(elevation => {
    const { scene, camera } = (window as ChangingWindow).__changingProbe!;
    const p = scene.position.clone().set(7, elevation, 4);
    scene.getObjectByName('ship-renderer')!.localToWorld(p); p.project(camera);
    return { x: (p.x + 1) * innerWidth / 2, y: (1 - p.y) * innerHeight / 2 };
  }, deckElevation(0));
  const savedRooms = () => page.evaluate(() => JSON.parse(localStorage.getItem('mega_cruise_save_v2')!).sim.rooms as RoomInstance[]);
  await page.mouse.click(point.x, point.y);
  await expect.poll(async () => (await savedRooms()).filter(r => r.typeId === 'changing_room').length).toBe(1);
  await page.keyboard.press('Escape');
  await page.locator('#dock-tool-select').click();
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('#room-inspector')).toContainText('Changing Room');
  await page.keyboard.press('r');
  await expect.poll(async () => (await savedRooms()).find(r => r.typeId === 'changing_room')!.rotation).toBe(1);
  await page.reload();
  await page.waitForFunction(() => Boolean((window as ChangingWindow).__changingProbe));
  expect((await savedRooms()).find(r => r.typeId === 'changing_room')!.rotation).toBe(1);
  expect(await page.evaluate(() => (window as ChangingWindow).__changingProbe!.scene.getObjectByName('ship-rooms')!
    .getObjectsByProperty('name', 'changing-room').length)).toBe(1);
  await page.screenshot({ path: 'test-results/changing-room-standalone.png' });
  expect(errors).toEqual([]);
});
