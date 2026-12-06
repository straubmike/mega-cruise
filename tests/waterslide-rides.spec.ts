import { expect, test } from '@playwright/test';
import * as THREE from 'three';
import { DeckManager } from '@/core/DeckManager';
import { GameSim } from '@/sim/GameSim';
import { RoomInstance, SimSnapshot } from '@/sim/types';
import { ShipAgents } from '@/systems/ShipAgents';
import { WaterslideModels } from '@/systems/WaterslideModels';
import { WaterslideRides } from '@/systems/WaterslideRides';
import { PARK_ENTRY, PARK_RIDER_RECLINE, PARK_SCALE, PARK_SLIDES, PARK_STAIRS, PARK_TUBE_WINDOWS, parkEntryCell, parkPathBlockers, parkPoint, parkSlideCurve } from '@/systems/WaterslideLayout';
import { PeopleRenderer, personAppearance } from '@/systems/PeopleRenderer';
import { deckElevation, deckOffsetX, ThreeAssets } from '@/systems/ThreeAssets';

function park(rotation = 0): RoomInstance {
  const width = rotation % 2 ? 6 : 5;
  return { id: 'park', code: '2A', typeId: 'waterslide', x: 1, y: 1, z: 1, rotation: rotation as 0 | 1 | 2 | 3,
    cells: Array.from({ length: 30 }, (_, i) => ({ x: 1 + i % width, y: 1 + Math.floor(i / width) })), cleanliness: 100, broken: false };
}

test('all four real slide visits climb, ride, clear the tube mouth and walk back to the gate', () => {
  for (const rotation of [0, 1, 2, 3]) {
    const rides = new WaterslideRides(), room = park(rotation);
    for (let i = 0; i < 8; i++) expect(rides.join(i, room)).toBe(true);
    expect(rides.join(9, room)).toBe(false);
    const climbed = new Set<number>(), ridden = new Set<number>(), visibleOpen = new Set<number>(), visibleRunouts = new Set<number>(), visibleTube = new Set<number>();
    let invalidPosition = false, hiddenRider = false;
    for (let frame = 0; frame < 1800; frame++) {
      rides.update(0.05, [room]);
      for (let i = 0; i < 8; i++) {
        const visit = rides.get(i)!;
        invalidPosition ||= !visit.position.toArray().every(Number.isFinite);
        if (visit.phase === 'stairs' && visit.position.y > 1) climbed.add(visit.lane);
        if (visit.phase === 'slide') {
          ridden.add(visit.lane);
          hiddenRider ||= visit.hidden;
          if (PARK_SLIDES[visit.lane].enclosed) visibleTube.add(visit.lane);
          else visibleOpen.add(visit.lane);
        }
        if (visit.phase === 'runout' && !visit.hidden) visibleRunouts.add(visit.lane);
      }
    }
    expect([...climbed].sort()).toEqual([0, 1, 2, 3]);
    expect({ invalidPosition, hiddenRider }).toEqual({ invalidPosition: false, hiddenRider: false });
    expect([...visibleTube].sort()).toEqual([0, 1]);
    expect([...ridden].sort()).toEqual([0, 1, 2, 3]);
    expect([...visibleOpen].sort()).toEqual([2, 3]);
    expect([...visibleRunouts].sort()).toEqual([0, 1, 2, 3]);
    expect(rides.completed.every(count => count === 2)).toBe(true);
    for (let i = 0; i < 8; i++) expect(rides.get(i)!.position.distanceTo(parkPoint(room, PARK_ENTRY))).toBeLessThan(1e-8);
  }
});

test('each modeled stair tread supports the route and leaves headroom for a full-height person', () => {
  const assets = new ThreeAssets(), root = new THREE.Group();
  try {
    new WaterslideModels(assets).build(root); root.updateMatrixWorld(true);
    for (let flight = 0; flight < 5; flight++) for (let step = 0; step < 6; step++) {
      const reverse = flight % 2 === 1, x = reverse ? PARK_STAIRS.right : PARK_STAIRS.left;
      const z = reverse ? -0.49 - step * 0.1 : -1.02 + step * 0.1;
      const y = 0.1375 + flight * 0.48 + step * 0.08;
      const foot = new THREE.Raycaster(new THREE.Vector3(x, y + 0.01, z), new THREE.Vector3(0, -1, 0), 0, 0.04).intersectObject(root, true);
      expect(foot.length, `missing tread ${flight}/${step}`).toBeGreaterThan(0);
      expect(foot[0].point.y).toBeCloseTo(y, 4);
      const ceiling = new THREE.Raycaster(new THREE.Vector3(x, y + 0.02, z), new THREE.Vector3(0, 1, 0), 0, 0.62 / PARK_SCALE).intersectObject(root, true);
      expect(ceiling, `blocked headroom ${flight}/${step}`).toHaveLength(0);
    }
  } finally { assets.clear(root); assets.dispose(); }
});

test('deck paths enter only the gate and never cut through the slide structure', () => {
  const room = park(), deck = new DeckManager(14, 9, 2), gate = parkEntryCell(room);
  const blocked = parkPathBlockers([room]).get(1)!;
  const path = deck.findTilePath(12, 4, gate.x, gate.y, 1, blocked);
  expect(path.length).toBeGreaterThan(0);
  expect(path.every(p => !blocked.has(`${p.x},${p.y}`))).toBe(true);
  const inside = room.cells.find(c => blocked.has(`${c.x},${c.y}`))!;
  expect(deck.findTilePath(12, 4, inside.x, inside.y, 1, blocked)).toEqual([]);
});

test('live tube riders stay in every crowd batch and crew keep tower/runout posts', () => {
  const assets = new ThreeAssets(), scene = new THREE.Scene(), agents = new ShipAgents(scene, assets);
  const sim = new GameSim({ onResizeFootprint: () => {}, onAddDeck: () => {} }), room = park();
  sim.importSaveData({ ...sim.exportSaveData(), funds: 100000, reputation: 100, hullWidth: 14, hullHeight: 9, deckCount: 2,
    vesselClassId: 'party_ferry', rooms: [room], staff: Array.from({ length: 3 }, (_, i) => ({ id: `staff-${i}`, name: `Attendant ${i}`,
      role: 'entertainer', wagePerLeg: 250, assignedRoomId: room.id, assignedRoomIds: [room.id], activeRoomId: room.id, tipsEarned: 0 })) });
  const snap: SimSnapshot = { ...sim.getSnapshot(), phase: 'sailing', speed: 1, activeEvent: null, passengers: 12 };
  const deck = new DeckManager(14, 9, 2), blocked = parkPathBlockers([room]).get(1);
  const path = (sx: number, sy: number, tx: number, ty: number, z: number) => deck.findTilePath(sx, sy, tx, ty, z, blocked);
  const heads = () => agents.root.getObjectByName('ship-agent-heads') as THREE.InstancedMesh;
  const matrices = () => agents.root.children.filter((p): p is THREE.InstancedMesh => p instanceof THREE.InstancedMesh)
    .map(p => Array.from(p.instanceMatrix.array.slice(0, p.count * 16)));
  let viewingFrames = 0;
  let wrongCrowdCount = false;
  try {
    for (let frame = 0; frame < 2200; frame++) {
      agents.update(0.05, snap, 1, 14, 9, path);
      const riders = agents.root.userData.waterslideRiders as { hidden: boolean; phase: string; lane: number; progress: number }[];
      const hidden = riders.filter(r => r.hidden).length;
      const changingHidden = (agents.root.userData.changingGuests as { hidden: boolean }[]).filter(c => c.hidden).length;
      wrongCrowdCount ||= heads().count !== 15 - hidden - changingHidden;
      if (riders.some(r => r.phase === 'slide' && r.lane < 2 && !r.hidden &&
        PARK_TUBE_WINDOWS.some(([start, end]) => r.progress > start && r.progress < end))) viewingFrames++;
    }
    expect(viewingFrames).toBeGreaterThan(20);
    expect(wrongCrowdCount).toBe(false);
    expect((agents.root.userData.waterslideCompleted as number[]).every(count => count > 0)).toBe(true);
    const crew = agents.root.userData.waterslideCrew as { position: number[] }[];
    expect(crew).toHaveLength(3);
    expect(crew[0].position[1]).toBeGreaterThan(3.5);
    expect(crew.slice(1).every(c => c.position[1] < 0.2)).toBe(true);
    const before = matrices(), visits = JSON.stringify(agents.root.userData.waterslideRiders);
    for (let i = 0; i < 5; i++) agents.update(0.1, { ...snap, speed: 0 }, 1, 14, 9, path);
    expect(matrices()).toEqual(before);
    expect(JSON.stringify(agents.root.userData.waterslideRiders)).toBe(visits);
    agents.update(0, snap, 0, 14, 9, path);
    expect(heads().count).toBe(0);
    agents.update(0, snap, 1, 14, 9, path);
    expect(heads().count).toBe(15 - (agents.root.userData.waterslideRiders as { hidden: boolean }[]).filter(r => r.hidden).length
      - (agents.root.userData.changingGuests as { hidden: boolean }[]).filter(r => r.hidden).length);
    agents.update(0, { ...snap, phase: 'drydock' }, 1, 14, 9, path);
    expect(agents.root.userData.waterslideRiders).toEqual([]);
    expect(heads().count).toBe(3);
    const matrix = new THREE.Matrix4(); heads().getMatrixAt(0, matrix);
    expect(matrix.elements[13]).toBeGreaterThan(deckElevation(1) + 3.5);
    agents.resetAgents(); expect(heads().count).toBe(0);
  } finally { agents.dispose(); assets.dispose(); }
});

test('full-size reclined passengers fit inside the enclosed tube cross-section', () => {
  const assets = new ThreeAssets(), root = new THREE.Group(), people = new PeopleRenderer(root, assets), room = park();
  const rides = new WaterslideRides();
  try {
    expect(rides.join(0, room)).toBe(true);
    const matrix = new THREE.Matrix4(), vertex = new THREE.Vector3();
    for (const lane of [0, 1]) for (const progress of [0.04, 0.28, 0.64, 0.95]) for (let hairstyle = 0; hairstyle < 5; hairstyle++) {
      const curve = parkSlideCurve(lane), visit = rides.get(0)!;
      visit.phase = 'slide'; visit.lane = lane; visit.distance = curve.getLength() * PARK_SCALE * progress;
      rides.update(1e-9, [room]);
      const center = parkPoint(room, curve.getPointAt(visit.distance / (curve.getLength() * PARK_SCALE)));
      const direction = visit.direction, base = visit.position;
      people.begin();
      people.person({ ...personAppearance('tube-fit'), height: 1.03, width: 1.09, hairstyle, glasses: true }, null,
        base.x, base.z, 1, Math.atan2(direction.x, direction.z), 0, 0, 0,
        { elevation: base.y, seated: 1, pitch: Math.atan2(-direction.y, Math.hypot(direction.x, direction.z)) - PARK_RIDER_RECLINE });
      people.end();
      center.add(new THREE.Vector3(deckOffsetX(1), deckElevation(1), 0));
      let largestRadius = 0;
      for (const object of root.children) {
        const mesh = object as THREE.InstancedMesh, vertices = mesh.geometry.getAttribute('position');
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, matrix);
          for (let j = 0; j < vertices.count; j++) {
            vertex.fromBufferAttribute(vertices, j).applyMatrix4(matrix).sub(center);
            vertex.addScaledVector(direction, -vertex.dot(direction));
            largestRadius = Math.max(largestRadius, vertex.length());
          }
        }
      }
      expect(largestRadius, `tube fit ${lane}/${progress}/${hairstyle}`).toBeLessThan(0.13 * PARK_SCALE);
    }
  } finally { people.dispose(); assets.dispose(); }
});
