import { test, expect } from '@playwright/test';
import * as THREE from 'three';
import { VESSEL_CLASSES } from '@/sim/data/vessels';
import { ThreeAssets } from '@/systems/ThreeAssets';
import { createDrydockLayout } from '@/systems/DrydockLayout';
import { buildPier9Hangar } from '@/systems/Pier9Hangar';

function fixture(width = 10, height = 6) {
  const assets = new ThreeAssets(), root = new THREE.Group();
  const materials = {
    concrete: new THREE.MeshStandardMaterial(), wall: new THREE.MeshStandardMaterial(),
    hangarCladding: new THREE.MeshStandardMaterial(), hangarRoof: new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }),
    glazing: new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }), hangarSigns: new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }),
    sign: new THREE.MeshStandardMaterial(), lamp: new THREE.MeshStandardMaterial(), glow: new THREE.MeshBasicMaterial(),
  };
  const layout = createDrydockLayout(width, height), front = layout.back + 3.1;
  // Test the complete authored model; the yard renderer fits it to the compact quay.
  const authoredRight = Math.max(32, width + 20);
  buildPier9Hangar(root, assets, materials, layout.yardStartX, authoredRight, front, 2.35);
  root.updateMatrixWorld(true);
  return { root, materials, layout, authoredRight, front, dispose: () => {
    assets.clear(root); assets.dispose(); Object.values(materials).forEach(m => m.dispose());
  } };
}

function hit(root: THREE.Object3D, origin: number[], direction: number[], far: number) {
  return new THREE.Raycaster(new THREE.Vector3(...origin), new THREE.Vector3(...direction), 0, far)
    .intersectObject(root, true)[0];
}

test('hangar encloses both curved ends and the rear, with unobstructed clerestory glazing', () => {
  const { root, materials, layout, authoredRight, front, dispose } = fixture();
  try {
    for (const [side, direction] of [[layout.yardStartX, 1], [authoredRight, -1]]) {
      for (const y of [3.5, 5.4, 6.1, 6.8, 7.5, 8.1]) {
        expect(hit(root, [side - direction * 1.5, y, front + 4.4], [direction, 0, 0], 1.8), `Missing side at ${side}, ${y}`).toBeTruthy();
      }
    }
    for (const x of [-6, 0.4, 16.4, 26]) {
      for (const y of [3.5, 5.2, 5.8, 6.2, 6.8]) {
        const intersection = hit(root, [x, y, front + 10.5], [0, 0, -1], 1.9);
        expect(intersection, `Missing rear at ${x}, ${y}`).toBeTruthy();
        if (y === 5.8 || y === 6.2) expect((intersection!.object as THREE.Mesh).material, `Rear glazing at ${x}, ${y}`).toBe(materials.glazing);
      }
    }
    for (const x of [-3.2, 25.6]) for (const y of [3.5, 5.8, 6.2]) {
      expect(hit(root, [x, y, front + 10.5], [0, 0, -1], 1.9), 'Panel seams need continuous backing or mullions').toBeTruthy();
    }
  } finally { dispose(); }
});

test('workshop entrances open into a real interior while service doors and roof stay closed', () => {
  const { root, layout, authoredRight, front, dispose } = fixture();
  try {
    for (const x of [-5.5, -1.5, 2.5]) {
      expect(hit(root, [x, 4.8, front - 0.5], [0, 0, 1], 1)).toBeUndefined();
      expect(hit(root, [x, 5.84, front - 0.5], [0, 0, 1], 1)).toBeTruthy();
      expect(hit(root, [x, 10, front + 4.4], [0, -1, 0], 2)).toBeTruthy();
      expect(hit(root, [x, 3.8, front + 0.6], [0, 0, 1], 8)).toBeTruthy();
    }
    expect(hit(root, [27, 4.2, front - 0.5], [0, 0, 1], 1)).toBeTruthy();
    expect(hit(root, [22.7, 4.2, front - 0.5], [0, 0, 1], 1)).toBeTruthy();
    for (let x = layout.yardStartX + 0.5; x < authoredRight; x += 2) {
      for (const dz of [0.5, 3.5, 4.8, 7.8]) expect(hit(root, [x, 10, front + dz], [0, -1, 0], 3.2)).toBeTruthy();
    }
  } finally { dispose(); }
});

test('steel has physical corrugations and consistent sheet scale while the original sign stays in place', () => {
  const { root, materials, front, dispose } = fixture();
  try {
    // Pick a clear wall panel, away from pipes, sign, doorways and panel flashings.
    const wall = [13, 13.1].map(x => hit(root, [x, 5.1, front - 0.5], [0, 0, 1], 1)!);
    wall.forEach(intersection => expect((intersection.object as THREE.Mesh).material).toBe(materials.hangarCladding));
    expect(wall[0].point.z - wall[1].point.z).toBeGreaterThan(0.03);
    expect(wall[1].uv!.x - wall[0].uv!.x).toBeCloseTo(0.1 / 1.6, 4);
    const roof = [13, 13.1].map(x => hit(root, [x, 10, front + 2.55], [0, -1, 0], 3)!);
    roof.forEach(intersection => expect((intersection.object as THREE.Mesh).material).toBe(materials.hangarRoof));
    expect(roof[0].point.y - roof[1].point.y).toBeGreaterThan(0.03);

    const sign = root.getObjectsByProperty('material', materials.sign)[0] as THREE.Mesh;
    const bounds = new THREE.Box3().setFromObject(sign);
    const center = bounds.getCenter(new THREE.Vector3()), size = bounds.getSize(new THREE.Vector3());
    expect(center.x).toBeCloseTo(7.6); expect(center.y).toBeCloseTo(4.9); expect(center.z).toBeCloseTo(front - 0.25);
    expect(size.x).toBeCloseTo(4.7); expect(size.y).toBeCloseTo(2.94);
    expect(hit(root, [7.6, 4.9, front - 0.5], [0, 0, 1], 1)!.object).toBe(sign);
  } finally { dispose(); }
});

test('every vessel gets finite, batched hangar geometry behind the basin and releases it on rebuild', () => {
  for (const vessel of Object.values(VESSEL_CLASSES)) for (const [w, h] of [
    [vessel.baseWidth, vessel.baseHeight], [vessel.maxWidth, vessel.maxHeight],
  ]) {
    const { root, layout, authoredRight, dispose } = fixture(w, h);
    try {
      const bounds = new THREE.Box3().setFromObject(root);
      expect(bounds.min.z).toBeGreaterThan(layout.back);
      expect(bounds.max.x).toBeGreaterThanOrEqual(authoredRight);
      const geometries: THREE.BufferGeometry[] = [];
      let triangles = 0;
      root.traverse(object => {
        if (!(object instanceof THREE.Mesh)) return;
        const geometry = object.geometry;
        geometries.push(geometry);
        triangles += (geometry.index?.count ?? geometry.getAttribute('position').count) / 3;
        geometry.computeBoundingBox();
        for (const v of [...geometry.boundingBox!.min.toArray(), ...geometry.boundingBox!.max.toArray()]) expect(Number.isFinite(v)).toBe(true);
      });
      expect(geometries.length).toBeLessThanOrEqual(55);
      expect(triangles).toBeLessThan(100_000);
      const released = new Set<THREE.BufferGeometry>();
      geometries.forEach(g => g.addEventListener('dispose', () => released.add(g)));
      dispose();
      expect(released.size).toBe(geometries.length);
      expect(root.children).toHaveLength(0);
    } catch (error) { dispose(); throw error; }
  }
});
