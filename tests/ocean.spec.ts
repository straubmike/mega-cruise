import { expect, test, type Page } from '@playwright/test';
import type * as THREE from 'three';
import { GameSim } from '@/sim/GameSim';
import type { RoomInstance } from '@/sim/types';

type OceanWindow = Window & {
  __THREE_DEVTOOLS__?: EventTarget;
  __oceanTargets?: Record<string, THREE.WebGLRenderTarget>;
  __oceanProbe?: { renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.OrthographicCamera };
};

async function state(page: Page) {
  return page.evaluate(() => {
    const { scene } = (window as OceanWindow).__oceanProbe!;
    const water = scene.getObjectByName('ocean-surface') as THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
    const u = water.material.uniforms;
    return { time: u.uTime.value as number, travel: u.uTravel.value as number,
      sailing: u.uSailing.value as number, drydock: u.uDrydock.value as number,
      metrics: water.userData.ocean };
  });
}

async function start(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const sim = new GameSim({ onResizeFootprint: () => {}, onAddDeck: () => {} });
  const room = (id: number, typeId: RoomInstance['typeId'], x: number, y: number, width = 2, height = 2): RoomInstance => ({
    id: `room-${id}`, code: `1${String.fromCharCode(64 + id)}`, typeId, x, y, z: 0,
    cells: Array.from({ length: width }, (_, dx) => Array.from({ length: height }, (_, dy) => ({ x: x + dx, y: y + dy }))).flat(),
    cleanliness: 100, broken: false,
  });
  const initial = { sim: { ...sim.exportSaveData(), funds: 100_000, nextRoomSeq: 10,
    rooms: [room(1, 'bunk', 0, 1), room(2, 'staff_cabin', 3, 4), room(3, 'snack', 4, 1), room(4, 'toilet', 8, 1, 1, 2)] },
    walls: [], doors: [], stairs: [], bowGlazingVersion: 1 };
  await page.addInitScript(data => {
    localStorage.setItem('mega_cruise_save_v2', JSON.stringify(data));
    const scope = window as OceanWindow;
    scope.__oceanTargets = {};
    const hook = new EventTarget();
    hook.addEventListener('observe', event => {
      const renderer = (event as CustomEvent).detail as THREE.WebGLRenderer;
      if (typeof renderer.render !== 'function') return;
      const setTarget = renderer.setRenderTarget;
      renderer.setRenderTarget = function (target, ...args) {
        const oceanTarget = target as THREE.WebGLRenderTarget | null;
        const name = oceanTarget?.textures[0].name;
        if (name?.startsWith('ocean-')) scope.__oceanTargets![name] = oceanTarget!;
        return setTarget.call(this, target, ...args);
      };
      const render = renderer.render;
      renderer.render = function (scene, camera) {
        if (scene.getObjectByName('ocean-surface') && this.getRenderTarget() === null) {
          scope.__oceanProbe = { renderer, scene: scene as THREE.Scene, camera: camera as THREE.OrthographicCamera };
        }
        return render.call(this, scene, camera);
      };
    });
    scope.__THREE_DEVTOOLS__ = hook;
  }, initial);
  await page.goto('/');
  await expect(page.locator('canvas[data-renderer="three"]')).toBeVisible();
  await page.waitForFunction(() => (window as OceanWindow).__oceanProbe);
  return errors;
}

/** Read floating point simulation output, rather than inferring simulation from a shader string. */
async function field(page: Page, name: string, attachment = 0, region?: { x: number; z: number; size: number }) {
  return page.evaluate(({ name, attachment, region }) => {
    const scope = window as OceanWindow;
    const { renderer, scene } = scope.__oceanProbe!;
    const target = scope.__oceanTargets![name];
    const half = (v: number) => {
      const sign = v & 0x8000 ? -1 : 1, exponent = v >> 10 & 31, mantissa = v & 1023;
      return sign * (exponent ? Math.pow(2, exponent - 15) * (1 + mantissa / 1024) : Math.pow(2, -14) * mantissa / 1024);
    };
    const size = region?.size ?? 24;
    let x = Math.floor((target.width - size) / 2), y = Math.floor((target.height - size) / 2);
    if (region) {
      const water = scene.getObjectByName('ocean-surface') as THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
      const bounds = water.material.uniforms.uWakeBounds.value as THREE.Vector4;
      x = Math.floor((region.x - bounds.x) / (bounds.z - bounds.x) * target.width - size / 2);
      y = Math.floor((region.z - bounds.y) / (bounds.w - bounds.y) * target.height - size / 2);
    }
    const data = new Uint16Array(size * size * 4);
    renderer.readRenderTargetPixels(target, x, y, size, size, data, undefined, attachment);
    const values = Array.from(data, half);
    return { values, size: [target.width, target.height],
      mean: [0, 1, 2, 3].map(c => values.filter((_, i) => i % 4 === c).reduce((sum, value) => sum + value, 0) / (size * size)),
      max: [0, 1, 2, 3].map(c => Math.max(...values.filter((_, i) => i % 4 === c))) };
  }, { name, attachment, region });
}

test('three independent GPU wave bands evolve and scene reflections retain transparent sky coverage', async ({ page }) => {
  const errors = await start(page);
  expect(await state(page)).toMatchObject({ sailing: 0, drydock: 1, travel: 0, metrics: { bands: 3, resolution: 256, persistentWake: true } });
  const before = await Promise.all([0, 1, 2].map(band => field(page, `ocean-displacement-${band}`)));
  for (const band of before) {
    expect(band.size).toEqual([256, 256]);
    expect(band.values.every(Number.isFinite)).toBe(true);
    expect(band.max[1]).toBeGreaterThan(0.001);
    expect(band.max[1]).toBeLessThan(20);
  }
  expect(before[0].values).not.toEqual(before[1].values);
  expect(before[1].values).not.toEqual(before[2].values);
  const time = (await state(page)).time;
  await expect.poll(async () => (await state(page)).time).toBeGreaterThan(time + 0.4);
  const after = await field(page, 'ocean-displacement-0');
  const delta = after.values.reduce((sum, value, i) => sum + Math.abs(value - before[0].values[i]), 0) / after.values.length;
  expect(delta).toBeGreaterThan(0.005);
  await page.locator('#btn-sail').click();
  await expect.poll(async () => (await state(page)).sailing).toBeGreaterThan(0.8);
  const reflection = await field(page, 'ocean-planar-reflection');
  expect(reflection.max[3]).toBeGreaterThan(0.5);
  const clearCoverage = await page.evaluate(() => {
    const scope = window as OceanWindow, target = scope.__oceanTargets!['ocean-planar-reflection'];
    const data = new Uint16Array(4);
    scope.__oceanProbe!.renderer.readRenderTargetPixels(target, 1, 1, 1, 1, data);
    return data[3];
  });
  expect(clearCoverage).toBe(0);
  const openSea = await page.evaluate(() => {
    const { renderer, scene, camera } = (window as OceanWindow).__oceanProbe!;
    renderer.render(scene, camera);
    const gl = renderer.getContext(), pixels = new Uint8Array(200 * 80 * 4);
    gl.readPixels(900, 100, 200, 80, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let glare = 0, green = 0, red = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] > 190 && pixels[i+1] > 190 && pixels[i+2] > 190) glare++;
      red += pixels[i]; green += pixels[i+1];
    }
    return { glare: glare / 16000, red: red / 16000, green: green / 16000, error: gl.getError() };
  });
  expect(openSea.error).toBe(0);
  expect(openSea.glare).toBeLessThan(0.01);
  expect(openSea.green).toBeGreaterThan(openSea.red * 1.5);
  expect(await page.evaluate(() => {
    const scene = (window as OceanWindow).__oceanProbe!.scene;
    return ['ship-rooms', 'ship-floors', 'ship-walls', 'ship-agents'].every(name => scene.getObjectByName(name)?.visible);
  })).toBe(true);
  expect(errors).toEqual([]);
});

test('cruise wake advects astern, persists after stopping, and dissipates without new emission', async ({ page }) => {
  const errors = await start(page);
  const center = { x: -7, z: 2.5, size: 6 };
  const stopped = await field(page, 'ocean-wake-water', 1, center);
  expect(stopped.mean[0]).toBe(0);
  await page.locator('#btn-sail').click();
  await expect.poll(async () => (await field(page, 'ocean-wake-water', 1, center)).mean[0]).toBeGreaterThan(0.12);
  const active = await field(page, 'ocean-wake-water', 1, center);
  expect(active.mean[1]).toBeGreaterThan(0.1);
  const side = await field(page, 'ocean-wake-water', 1, { x: -7, z: 12, size: 6 });
  expect(side.mean[0]).toBeLessThan(0.01);
  await page.keyboard.press('2');
  await expect.poll(async () => (await state(page)).sailing).toBeGreaterThan(1.1);
  await page.keyboard.press('Space');
  await expect.poll(async () => (await state(page)).sailing).toBeLessThan(0.1);
  const paused = await field(page, 'ocean-wake-water', 1, center);
  expect(paused.mean[0]).toBeGreaterThan(0.02);
  const pausedState = await state(page);
  await expect.poll(async () => (await state(page)).time).toBeGreaterThan(pausedState.time + 0.4);
  expect((await state(page)).travel).toBe(pausedState.travel);
  await expect.poll(async () => (await field(page, 'ocean-wake-water', 1, center)).mean[0], { timeout: 15_000 }).toBeLessThan(paused.mean[0] * 0.65);
  await page.keyboard.press('1');
  await expect.poll(async () => (await state(page)).sailing).toBeGreaterThan(0.8);
  await page.locator('#btn-return-now').click();
  await expect.poll(async () => (await state(page)).sailing).toBeLessThan(0.03);
  await page.locator('#btn-return-drydock').click();
  await expect.poll(async () => (await state(page)).drydock).toBe(1);
  expect(errors).toEqual([]);
});

test('water captures resize and GPU fields recover after WebGL context restoration', async ({ page }) => {
  const errors = await start(page);
  await page.locator('#btn-sail').click();
  await page.setViewportSize({ width: 800, height: 600 });
  await expect.poll(async () => (await state(page)).metrics.reflectionSize).toEqual([480, 360]);
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas[data-renderer="three"]')!;
    (window as Window & { restored?: boolean }).restored = false;
    canvas.addEventListener('webglcontextrestored', () => { (window as Window & { restored?: boolean }).restored = true; }, { once: true });
    const extension = (window as OceanWindow).__oceanProbe!.renderer.getContext().getExtension('WEBGL_lose_context')!;
    extension.loseContext();
    setTimeout(() => extension.restoreContext(), 150);
  });
  await page.waitForFunction(() => (window as Window & { restored?: boolean }).restored);
  const time = (await state(page)).time;
  await expect.poll(async () => (await state(page)).time).toBeGreaterThan(time + 0.3);
  const recovered = await field(page, 'ocean-displacement-0');
  expect(recovered.max[1]).toBeGreaterThan(0.001);
  expect(recovered.values.every(Number.isFinite)).toBe(true);
  await expect(page.locator('canvas')).toHaveCount(1);
  expect(errors).toEqual([]);
});
