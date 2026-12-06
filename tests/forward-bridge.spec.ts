import { expect, test } from '@playwright/test';
import * as THREE from 'three';
import { GameSim } from '@/sim/GameSim';
import { ACHIEVEMENT_CATALOG } from '@/sim/data/achievements';
import { VESSEL_CLASSES } from '@/sim/data/vessels';
import { buildForwardBridge, hasForwardBridge } from '@/systems/ForwardBridge';
import { DECK_CLEAR_HEIGHT, DECK_PLATE_THICKNESS, deckElevation, deckOffsetX, ThreeAssets } from '@/systems/ThreeAssets';

type ProbedWindow = Window & { __THREE_DEVTOOLS__?: EventTarget; __bridgeScene?: THREE.Scene;
  __bridgeCamera?: THREE.Camera; __bridgeRenderer?: THREE.WebGLRenderer };

test('forward wheelhouses fit both liners at every supported deck count and hull size', () => {
  const assets = new ThreeAssets();
  try {
    expect(Object.values(VESSEL_CLASSES).filter(v => hasForwardBridge(v.id)).map(v => v.id))
      .toEqual(['resort_liner', 'mega_leviathan']);
    for (const id of ['resort_liner', 'mega_leviathan'] as const) {
      const vessel = VESSEL_CLASSES[id];
      for (let count = vessel.baseDecks; count <= vessel.maxDecks; count++) {
        for (const [width, height] of [[vessel.baseWidth, vessel.baseHeight], [vessel.maxWidth, vessel.maxHeight]]) {
          const parent = new THREE.Group();
          const bridge = buildForwardBridge(parent, assets, width, height, count);
          parent.updateMatrixWorld(true);
          const frontEdge = deckOffsetX(count - 1) + width - 0.5;
          const cabin = new THREE.Box3().setFromObject(bridge.getObjectByName('forward-bridge-cabin')!);
          const support = new THREE.Box3().setFromObject(bridge.getObjectByName('forward-bridge-support')!);
          const bulkhead = new THREE.Box3().setFromObject(bridge.getObjectByName('bridge-bulkhead')!);
          expect(bulkhead.min.x).toBeGreaterThan(frontEdge);
          expect(cabin.min.y).toBeCloseTo(deckElevation(count));
          expect(cabin.max.z - cabin.min.z).toBeGreaterThan(height);
          expect(support.min.y).toBeGreaterThanOrEqual(deckElevation(count - 1) - DECK_PLATE_THICKNESS);
          expect(support.max.y).toBeCloseTo(cabin.min.y);
          const platform = new THREE.Box3().setFromObject(bridge.getObjectByName('bridge-wing-platform')!);
          expect(platform.min.y).toBeGreaterThan(deckElevation(count - 1) + DECK_CLEAR_HEIGHT);
          const pane = bridge.getObjectByName('bridge-wraparound-glazing')!;
          const cast = new THREE.Raycaster(new THREE.Vector3(cabin.max.x + 2, deckElevation(count) + 0.4, (height - 1) / 2), new THREE.Vector3(-1, 0, 0));
          expect(cast.intersectObject(pane).length).toBeGreaterThan(0);
          for (const name of ['bridge-radar-mast', 'bridge-weather-radome', 'bridge-anemometer-and-vane', 'bridge-roof-antennas']) {
            const apparatus = new THREE.Box3().setFromObject(bridge.getObjectByName(name)!);
            expect(apparatus.min.y).toBeGreaterThanOrEqual(cabin.max.y - 0.001);
            expect(apparatus.max.y).toBeGreaterThan(cabin.max.y + 0.5);
          }
          // No opaque bridge support enters the top deck's playable cells.
          const lastCell = new THREE.Raycaster(new THREE.Vector3(frontEdge - 0.02, deckElevation(count - 1) + 0.4, -2), new THREE.Vector3(0, 0, 1));
          expect(lastCell.intersectObject(bridge, true)).toHaveLength(0);
          assets.clear(parent);
        }
      }
    }
  } finally { assets.dispose(); }
});

test('radar and wind instruments remain animated through repeated hull batching and release callbacks on rebuild', () => {
  const assets = new ThreeAssets(), parent = new THREE.Group();
  let disposed = false;
  try {
    buildForwardBridge(parent, assets, 30, 12, 4);
    const names = ['bridge-radar-rotor', 'bridge-anemometer-rotor', 'bridge-wind-vane'];
    const rotors = names.map(name => parent.getObjectByName(name)!);
    const platform = new THREE.Box3().setFromObject(parent.getObjectByName('radar-service-platform')!);
    const scanner = new THREE.Box3().setFromObject(rotors[0]);
    expect(scanner.min.y).toBeGreaterThan(platform.max.y);
    expect(scanner.max.z - scanner.min.z).toBeGreaterThan(8 * (scanner.max.x - scanner.min.x));
    assets.batch(parent);
    assets.batch(parent);
    const before = rotors.map(rotor => {
      expect(rotor.children.some(child => child instanceof THREE.Mesh)).toBe(true);
      return { angle: rotor.rotation.y, point: rotor.localToWorld(new THREE.Vector3(0.2, 0, 0.1)) };
    });
    assets.animate(0.5);
    rotors.forEach((rotor, i) => {
      expect(Math.abs(rotor.rotation.y - before[i].angle)).toBeGreaterThan(0.001);
      expect(rotor.localToWorld(new THREE.Vector3(0.2, 0, 0.1)).distanceTo(before[i].point)).toBeGreaterThan(0.001);
    });
    assets.clear(parent);
    const clearedAngles = rotors.map(rotor => rotor.rotation.y);
    assets.animate(1);
    expect(rotors.map(rotor => rotor.rotation.y)).toEqual(clearedAngles);
    buildForwardBridge(parent, assets, 33, 13, 6);
    expect(parent.getObjectByName(names[0])!.rotation.y).not.toBe(0);
    const rebuilt = parent.getObjectByName(names[0])!;
    assets.dispose();
    disposed = true;
    const lastAngle = rebuilt.rotation.y;
    assets.animate(1);
    expect(rebuilt.rotation.y).toBe(lastAngle);
  } finally { assets.clear(parent); if (!disposed) assets.dispose(); }
});

test('fleet renders liner bridges forward, keeps small bridges aft, and follows deck growth and cutaways', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const sim = new GameSim({ onResizeFootprint: () => {}, onAddDeck: () => {} });
  sim.importSaveData({ ...sim.exportSaveData(), funds: 1_000_000, reputation: 100, voyageNumber: 5,
    completedMilestones: sim.getSnapshot().milestones.map(m => m.id),
    unlockedAchievements: ACHIEVEMENT_CATALOG.map(a => a.id),
  });
  for (const id of ['party_ferry', 'resort_liner', 'mega_leviathan'] as const) expect(sim.purchaseVessel(id).ok).toBe(true);
  await page.addInitScript(data => {
    localStorage.setItem('mega_cruise_save_v2', JSON.stringify({ sim: data, walls: [], doors: [], stairs: [], bowGlazingVersion: 1 }));
    const scope = window as ProbedWindow, hook = new EventTarget();
    hook.addEventListener('observe', event => {
      const renderer = (event as CustomEvent).detail as THREE.WebGLRenderer;
      if (typeof renderer.render !== 'function') return;
      scope.__bridgeRenderer = renderer;
      const render = renderer.render;
      renderer.render = function (scene, camera) {
        if (scene.getObjectByName('ship-renderer')) { scope.__bridgeScene = scene as THREE.Scene; scope.__bridgeCamera = camera; }
        render.call(this, scene, camera);
      };
    });
    scope.__THREE_DEVTOOLS__ = hook;
  }, sim.exportSaveData());
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await page.locator('[data-mm-deck="3"]').click();
  const inspect = () => page.evaluate(() => {
    const scene = (window as ProbedWindow).__bridgeScene!;
    return scene.children.filter(o => o.userData.shipId).map(ship => {
      const bridge = ship.getObjectByName('forward-bridge') ?? ship.getObjectByName('stern-bridge');
      return { id: ship.userData.shipId as string, active: Boolean(ship.userData.active), name: bridge?.name,
        x: bridge?.position.x, y: bridge?.position.y, weather: Boolean(ship.getObjectByName('bridge-weather-apparatus')),
        instruments: ['bridge-radar-rotor', 'bridge-anemometer-rotor', 'bridge-wind-vane'].map(name => {
          const rotor = ship.getObjectByName(name);
          return rotor ? { angle: rotor.rotation.y, meshes: rotor.children.filter(child => (child as THREE.Mesh).isMesh).length } : null;
        }) };
    });
  });
  await expect.poll(async () => (await inspect()).find(s => s.id === 'ship-4')?.name).toBe('forward-bridge');
  const fleet = await inspect();
  for (const id of ['ship-1', 'ship-2']) expect(fleet.find(s => s.id === id)).toMatchObject({ name: 'stern-bridge', weather: false });
  for (const id of ['ship-3', 'ship-4']) expect(fleet.find(s => s.id === id)).toMatchObject({ name: 'forward-bridge', weather: true });
  const checkMotion = async () => {
    const before = await inspect();
    for (const id of ['ship-3', 'ship-4']) {
      const angles = before.find(ship => ship.id === id)!.instruments.map(rotor => rotor!.angle);
      await expect.poll(async () => (await inspect()).find(ship => ship.id === id)!.instruments.every((rotor, i) =>
        rotor && rotor.meshes > 0 && Math.abs(rotor.angle - angles[i]) > 0.001)).toBe(true);
    }
  };
  await checkMotion();
  await page.screenshot({ path: 'test-results/leviathan-forward-bridge.png' });
  await page.keyboard.press('q');
  await expect.poll(async () => (await inspect()).find(s => s.id === 'ship-4')?.name).toBeUndefined();
  await page.keyboard.press('e');
  await page.locator('#top-btn-shipyard').click();
  await page.locator('[data-widen-hull]').click();
  await page.locator('[data-stamp-deck]').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#dock-deck-num')).toHaveText('Deck 5/5');
  const grown = (await inspect()).find(s => s.id === 'ship-4')!;
  expect(grown.x).toBeCloseTo(deckOffsetX(4) + 33 + 0.35);
  expect(grown.y).toBeCloseTo(deckElevation(5));
  expect(grown.weather).toBe(true);
  await page.locator('[data-select-ship="ship-3"]').click();
  await page.locator('[data-mm-deck="2"]').click();
  await expect.poll(async () => (await inspect()).find(s => s.active)?.name).toBe('forward-bridge');
  expect((await inspect()).find(s => s.active)?.x).toBeCloseTo(deckOffsetX(2) + 16 + 0.35);
  await page.screenshot({ path: 'test-results/ocean-liner-forward-bridge.png' });
  await checkMotion();
  await page.evaluate(() => {
    const scope = window as ProbedWindow, scene = scope.__bridgeScene!;
    const renderer = scope.__bridgeRenderer!, camera = scope.__bridgeCamera! as THREE.OrthographicCamera;
    renderer.setAnimationLoop(null);
    const radar = scene.getObjectByName('ship-renderer')!.getObjectByName('bridge-radar-rotor')!;
    radar.rotation.y = 0;
    scene.updateMatrixWorld(true);
    const center = radar.getWorldPosition(radar.position.clone());
    center.y -= 0.6;
    camera.position.set(center.x + 5, center.y + 1.6, center.z + 3.2);
    camera.lookAt(center);
    camera.left = -2.4; camera.right = 2.4; camera.top = 1.5; camera.bottom = -1.5; camera.zoom = 1;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  });
  await page.screenshot({ path: 'test-results/bridge-radar-reference-closeup.png' });
  expect(errors).toEqual([]);
});
