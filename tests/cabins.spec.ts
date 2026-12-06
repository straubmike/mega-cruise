import { test, expect } from '@playwright/test';
import * as THREE from 'three';
import { CabinMaterials, CabinType } from '@/systems/CabinMaterials';
import { RoomModels } from '@/systems/RoomModels';
import { DECK_CLEAR_HEIGHT, deckElevation, ThreeAssets } from '@/systems/ThreeAssets';

const TYPES: CabinType[] = ['bunk', 'cabin', 'deluxe_cabin', 'staff_cabin'];
const meshes = (root: THREE.Object3D): THREE.Mesh[] => {
  const result: THREE.Mesh[] = [];
  root.traverse(node => { if (node instanceof THREE.Mesh) result.push(node); });
  return result;
};

test('beds remove only the brown support while retaining their mattress, blanket and original inset plinth', () => {
  const assets = new ThreeAssets(), models = new RoomModels(assets);
  try {
    for (const type of TYPES) {
      const root = new THREE.Group(); models.build(type, root, 0, 0);
      root.updateMatrixWorld(true);
      for (const bed of root.getObjectsByProperty('name', 'cabin-bed')) {
        const plinth = bed.getObjectByName('cabin-bed-plinth') as THREE.Mesh;
        const mattress = bed.getObjectByName('cabin-bed-mattress') as THREE.Mesh;
        const duvet = bed.getObjectByName('cabin-bed-duvet') as THREE.Mesh;
        for (const [mesh, height] of [[plinth, 0.075], [mattress, 0.08]] as const) {
          mesh.geometry.computeBoundingBox();
          expect(mesh.geometry.boundingBox!.getSize(new THREE.Vector3()).y).toBeCloseTo(height);
        }
        duvet.geometry.computeBoundingBox();
        expect(duvet.geometry.boundingBox!.getSize(new THREE.Vector3()).y).toBeGreaterThan(0.067);
        expect((plinth.material as THREE.MeshStandardMaterial).color.getHex()).toBe(0x263234);
        expect(meshes(bed).some(mesh => (mesh.material as THREE.Material).name.includes('/wood'))).toBe(false);
        expect(bed.children).toHaveLength(2);
        expect(bed.getObjectByName('cabin-bed-support')).toBeUndefined();
      }
      assets.clear(root);
    }
  } finally { assets.dispose(); }
});

test('cabin beds, vanities and lounges stay within one cell and below every ceiling after rotation', () => {
  const assets = new ThreeAssets(), models = new RoomModels(assets);
  try {
    for (const type of TYPES) for (const rotation of [0, 1, 2, 3] as const) for (const module of [0, 1, 2]) {
      const parent = new THREE.Group();
      parent.position.y = deckElevation(3);
      if (module === 0) models.build(type, parent, 2, 4, rotation);
      else models.buildCabinAnnex(type, parent, 2, 4, rotation, module);
      const bounds = new THREE.Box3().setFromObject(parent);
      expect(bounds.min.x).toBeGreaterThan(1.5);
      expect(bounds.max.x).toBeLessThan(2.5);
      expect(bounds.min.z).toBeGreaterThan(3.5);
      expect(bounds.max.z).toBeLessThan(4.5);
      expect(bounds.min.y).toBeGreaterThan(deckElevation(3) + 0.018);
      expect(bounds.max.y).toBeLessThan(deckElevation(3) + DECK_CLEAR_HEIGHT - 0.019);
      expect(parent.children[0].position.toArray()).toEqual([2, 0, 4]);
      assets.clear(parent);
    }
  } finally { assets.dispose(); }
});

test('cabin surface color is sRGB while relief and roughness stay linear and share across fleet instances', () => {
  const assets = new ThreeAssets(), first = new CabinMaterials(assets), second = new CabinMaterials(assets);
  try {
    for (const surface of ['wood', 'linen', 'stone', 'carpet', 'planks'] as const) {
      const material = first.finish(surface, 0x53776a);
      expect(second.finish(surface, 0x53776a)).toBe(material);
      expect(material.map!.colorSpace).toBe(THREE.SRGBColorSpace);
      expect(material.bumpMap!.colorSpace).toBe(THREE.NoColorSpace);
      expect(material.roughnessMap!.colorSpace).toBe(THREE.NoColorSpace);
      expect(material.map!.generateMipmaps).toBe(true);
      expect(material.map!.minFilter).toBe(THREE.LinearMipmapLinearFilter);
      const other = second.finish(surface, 0xb7ad95);
      expect(other.map).toBe(material.map);
      expect(other.bumpMap).toBe(material.bumpMap);
      expect(other.roughnessMap).toBe(material.roughnessMap);
    }
    for (const type of TYPES) expect(second.floor(type)).toBe(first.floor(type));
  } finally { assets.dispose(); }
});

test('a hundred detailed cabins batch into a fixed material budget and release only owned geometry on rebuild', () => {
  const assets = new ThreeAssets(), models = new RoomModels(assets), group = new THREE.Group();
  const materials = new Set<THREE.Material>(), geometry = new Set<THREE.BufferGeometry>(), textures = new Set<THREE.Texture>();
  let disposedMaterials = 0, disposedGeometry = 0, disposedTextures = 0;
  try {
    for (let i = 0; i < 100; i++) models.build(TYPES[i % TYPES.length], group, i % 10, Math.floor(i / 10));
    let triangles = 0;
    for (const mesh of meshes(group)) {
      geometry.add(mesh.geometry); materials.add(mesh.material as THREE.Material);
      triangles += (mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position').count) / 3;
    }
    expect(triangles).toBeLessThan(1_600_000);
    for (const material of materials) {
      material.addEventListener('dispose', () => disposedMaterials++);
      const pbr = material as THREE.MeshStandardMaterial;
      for (const texture of [pbr.map, pbr.bumpMap, pbr.roughnessMap]) if (texture) textures.add(texture);
    }
    for (const texture of textures) texture.addEventListener('dispose', () => disposedTextures++);
    for (const source of geometry) source.addEventListener('dispose', () => disposedGeometry++);
    assets.batch(group);
    expect(meshes(group).length).toBeLessThanOrEqual(32);
    let batchedTriangles = 0;
    for (const mesh of meshes(group)) {
      batchedTriangles += mesh.geometry.getAttribute('position').count / 3;
      expect(Array.from(mesh.geometry.getAttribute('normal').array).every(Number.isFinite)).toBe(true);
      expect(mesh.castShadow).toBe(!(mesh.material as THREE.Material).transparent);
    }
    expect(batchedTriangles).toBe(triangles);
    assets.clear(group);
    expect(disposedMaterials).toBe(0);
    expect(disposedGeometry).toBe(0);
    expect(disposedTextures).toBe(0);
  } finally { assets.clear(group); assets.dispose(); }
  expect(disposedMaterials).toBe(materials.size);
  expect(disposedGeometry).toBe(geometry.size);
  expect(disposedTextures).toBe(textures.size);
});
