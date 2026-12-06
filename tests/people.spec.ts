import { test, expect } from '@playwright/test';
import * as THREE from 'three';
import { GameSim } from '@/sim/GameSim';
import type { RoomInstance, StaffRole } from '@/sim/types';
import { PeopleRenderer, personAppearance } from '@/systems/PeopleRenderer';
import { ShipAgents } from '@/systems/ShipAgents';
import { DECK_CLEAR_HEIGHT, deckElevation, deckOffsetX, ThreeAssets } from '@/systems/ThreeAssets';

const ROLES: (StaffRole | null)[] = [null, 'janitor', 'housekeeping', 'short_order_cook', 'bartender',
  'chef', 'waiter', 'dealer', 'medic', 'entertainer', 'builder', 'mechanic'];

function meshes(root: THREE.Object3D): THREE.InstancedMesh[] {
  return root.children.filter((node): node is THREE.InstancedMesh => node instanceof THREE.InstancedMesh);
}

function bounds(root: THREE.Object3D): THREE.Box3 {
  const result = new THREE.Box3(), matrix = new THREE.Matrix4();
  for (const mesh of meshes(root)) {
    mesh.geometry.computeBoundingBox();
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      result.union(mesh.geometry.boundingBox!.clone().applyMatrix4(matrix));
    }
  }
  return result;
}

test('all uniforms, hairstyles and walking poses fit the real deck clearance at every scale', () => {
  const assets = new ThreeAssets(), root = new THREE.Group(), people = new PeopleRenderer(root, assets);
  try {
    for (const role of ROLES) for (const phase of [0, Math.PI / 2, Math.PI * 1.5]) {
      for (let hairstyle = 0; hairstyle < 5; hairstyle++) {
        const appearance = { ...personAppearance('clearance'), hairstyle, glasses: true, height: 1.03, width: 1.09 };
        people.begin();
        people.person(appearance, role, 2, 3, 2, Math.PI / 4, phase, 1, 0);
        people.end();
        const box = bounds(root);
        expect(box.min.y, `${role} feet penetrate the deck`).toBeGreaterThan(deckElevation(2));
        expect(box.max.y, `${role} clips the ceiling`).toBeLessThan(deckElevation(2) + DECK_CLEAR_HEIGHT);
        expect(box.getSize(new THREE.Vector3()).x).toBeLessThan(0.4);
        for (const mesh of meshes(root)) {
          expect(mesh.count).toBeLessThanOrEqual(mesh.instanceMatrix.count);
          expect(mesh.instanceMatrix.array.slice(0, mesh.count * 16).every(Number.isFinite)).toBe(true);
        }
      }
    }
  } finally { people.dispose(); assets.dispose(); }
});

test('crowd buffers grow without dropping people, replacing their identities or adding draw calls', () => {
  const assets = new ThreeAssets(), root = new THREE.Group(), people = new PeopleRenderer(root, assets);
  try {
    const appearances = Array.from({ length: 193 }, (_, i) => personAppearance(`guest-${i}`));
    expect(new Set(appearances.map(a => a.skin)).size).toBeGreaterThan(4);
    expect(new Set(appearances.map(a => a.hairstyle)).size).toBe(5);
    expect(personAppearance('guest-7')).toEqual(appearances[7]);
    people.begin();
    people.person(appearances[0], null, 0, 0, 0, 0, 0, 0, 0);
    people.end();
    const original = root.getObjectByName('ship-agent-heads') as THREE.InstancedMesh;
    const firstMatrix = original.instanceMatrix.array.slice(0, 16);
    const firstColor = original.instanceColor!.array.slice(0, 3);
    people.begin();
    appearances.forEach((a, i) => people.person(a, ROLES[i % ROLES.length], i, 0, 0, 0, 0, 0, 0));
    people.end();
    const heads = root.getObjectByName('ship-agent-heads') as THREE.InstancedMesh;
    expect(heads.count).toBe(193);
    expect(heads.instanceMatrix.array.slice(0, 16)).toEqual(firstMatrix);
    expect(heads.instanceColor!.array.slice(0, 3)).toEqual(firstColor);
    expect(meshes(root)).toHaveLength(5);
    const matrix = new THREE.Matrix4();
    for (let i = 0; i < heads.count; i++) {
      heads.getMatrixAt(i, matrix);
      expect(matrix.elements[12]).toBeCloseTo(i);
      expect(matrix.determinant()).toBeGreaterThan(0);
    }
    people.begin(); people.end();
    expect(meshes(root).every(mesh => mesh.count === 0)).toBe(true);
  } finally { people.dispose(); assets.dispose(); }
});

test('people release their owned GPU resources while leaving shared ship geometry and materials alive', () => {
  const assets = new ThreeAssets(), root = new THREE.Group(), people = new PeopleRenderer(root, assets);
  const disposed: string[] = [];
  for (const mesh of meshes(root)) {
    mesh.addEventListener('dispose', () => disposed.push(mesh.name));
    mesh.geometry.addEventListener('dispose', () => disposed.push(`geometry:${mesh.name}`));
    (mesh.material as THREE.Material).addEventListener('dispose', () => disposed.push('shared-material'));
  }
  people.dispose();
  expect(root.children).toHaveLength(0);
  expect(disposed.filter(name => name.startsWith('ship-agent-'))).toHaveLength(5);
  expect(disposed.filter(name => name.startsWith('geometry:'))).toHaveLength(3);
  expect(disposed).not.toContain('shared-material');
  assets.dispose();
});

test('walking knees bend backward on either leg without hyperextending the forward leg', () => {
  const assets = new ThreeAssets(), root = new THREE.Group(), people = new PeopleRenderer(root, assets);
  try {
    for (const phase of [Math.PI / 2, Math.PI * 1.5]) {
      people.begin();
      people.person({ ...personAppearance('walk'), height: 1, width: 1 }, null, 0, 0, 0, 0, phase, 1, 0);
      people.end();
      const limbs = root.getObjectByName('ship-agent-limbs') as THREE.InstancedMesh;
      const thigh = new THREE.Matrix4(), shin = new THREE.Matrix4();
      for (const first of [0, 5]) {
        limbs.getMatrixAt(first, thigh); limbs.getMatrixAt(first + 1, shin);
        const hipAngle = Math.atan2(thigh.elements[6], thigh.elements[5]);
        const shinAngle = Math.atan2(shin.elements[6], shin.elements[5]);
        expect(shinAngle - hipAngle).toBeGreaterThanOrEqual(-1e-6);
      }
    }
  } finally { people.dispose(); assets.dispose(); }
});

test('live passengers animate, freeze when paused, respect deck cutaways and clear on reset', () => {
  const assets = new ThreeAssets(), scene = new THREE.Scene(), agents = new ShipAgents(scene, assets);
  const sim = new GameSim({ onResizeFootprint: () => {}, onAddDeck: () => {} });
  const room = (z: number): RoomInstance => ({ id: `room-${z}`, code: `${z}A`, typeId: 'bunk', x: 2, y: 2, z,
    cells: [{ x: 2, y: 2 }, { x: 3, y: 2 }], cleanliness: 100, broken: false });
  const snap = { ...sim.getSnapshot(), phase: 'sailing' as const, speed: 1 as const,
    passengers: 44, rooms: [room(0), room(1)], deckCount: 2 };
  const path = (_sx: number, _sy: number, x: number, y: number) => [{ x, y }];
  const matrices = () => meshes(agents.root).map(mesh => Array.from(mesh.instanceMatrix.array.slice(0, mesh.count * 16)));
  try {
    agents.update(0, snap, 1, 10, 6, path);
    const heads = agents.root.getObjectByName('ship-agent-heads') as THREE.InstancedMesh;
    expect(heads.count).toBe(44);
    const upper = new THREE.Matrix4();
    heads.getMatrixAt(1, upper);
    const roomX = upper.elements[12] - deckOffsetX(1);
    expect(Math.min(Math.abs(roomX - 2.5), Math.abs(roomX - 3.5))).toBeLessThan(1e-5);
    const before = matrices();
    agents.update(0.1, snap, 1, 10, 6, path);
    expect(matrices()).not.toEqual(before);
    const walking = matrices();
    for (let i = 0; i < 5; i++) agents.update(0.1, { ...snap, speed: 0 }, 1, 10, 6, path);
    expect(matrices()).toEqual(walking);
    agents.update(0, snap, 0, 10, 6, path);
    expect(heads.count).toBe(22);
    for (let i = 0; i < heads.count; i++) {
      expect(heads.instanceMatrix.array[i * 16 + 13]).toBeLessThan(deckElevation(1));
    }
    agents.update(0, snap, 1, 10, 6, path);
    expect(heads.count).toBe(44);
    const first = new THREE.Matrix4();
    heads.getMatrixAt(0, first); heads.getMatrixAt(1, upper);
    expect(upper.elements[13] - first.elements[13]).toBeCloseTo(deckElevation(1) - deckElevation(0), 1);
    agents.resetAgents();
    expect(meshes(agents.root).every(mesh => mesh.count === 0)).toBe(true);
  } finally { agents.dispose(); assets.dispose(); }
});
