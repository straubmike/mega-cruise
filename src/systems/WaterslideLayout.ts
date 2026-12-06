import * as THREE from 'three';
import { RoomInstance } from '@/sim/types';

export type SlideId = 'magenta' | 'green' | 'blue' | 'yellow';
export type ParkPoint = [number, number, number];
export const PARK_SCALE = 1.45;
export const PARK_DECK_Y = 0.08;
export const PARK_STAIRS = { left: -1.44, right: -1.10, front: -0.40, back: -1.12, leftWalk: -1.69, rightWalk: -0.86 };
export const PARK_ENTRY: ParkPoint = [0.2, PARK_DECK_Y, -1.61];
export const PARK_CHANGING_ROOMS = [{ x: -0.45, z: -1.37 }, { x: 0.075, z: -1.37 }] as const;
/** Two clear acrylic spans along each enclosed slide, measured by path distance. */
export const PARK_TUBE_WINDOWS: readonly (readonly [number, number])[] = [[0.22, 0.34], [0.58, 0.70]];
export const PARK_RIDER_RECLINE = 0.9;

export const PARK_SLIDES: { id: SlideId; enclosed: boolean; flights: number; color: number; collar: number; points: ParkPoint[]; exitZ: number; endX: number }[] = [
  { id: 'magenta', enclosed: true, flights: 5, color: 0xe836a6, collar: 0x9b2376, exitZ: 1, endX: 1.8, points: [
    [-0.72, 2.49, -0.91], [-0.5, 2.42, -0.98], [0.25, 2.27, -0.9], [0.78, 2.1, -0.5],
    [0.6, 1.93, 0.05], [-0.15, 1.77, 0.22], [-0.7, 1.6, -0.05], [-0.5, 1.43, -0.62],
    [0.35, 1.25, -0.65], [0.98, 1.07, -0.2], [0.75, 0.83, 0.45], [0.1, 0.6, 0.57],
    [-0.12, 0.36, 0.9], [0.48, 0.23, 1], [1.35, 0.22, 1],
  ] },
  { id: 'green', enclosed: true, flights: 4, color: 0x71ce30, collar: 0x249c58, exitZ: 0.3, endX: 1.8, points: [
    [-0.72, 2.01, -0.55], [-0.40, 1.98, -0.55], [-0.88, 1.94, 0.4], [0.02, 1.8, 1.06], [0.75, 1.63, 1.04],
    [1.38, 1.42, 0.3], [1.35, 1.2, -0.52], [0.8, 0.98, -0.85], [0.35, 0.77, -0.45],
    [0.65, 0.5, 0.06], [1.35, 0.22, 0.3],
  ] },
  { id: 'blue', enclosed: false, flights: 3, color: 0x169ee4, collar: 0x0877bb, exitZ: -1, endX: 1.8, points: [
    [-1.10, 1.52, -0.28], [-1.22, 1.36, -0.05], [-1.35, 1.12, 0.44], [-1.1, 0.88, 0.86],
    [-0.55, 0.67, 0.45], [-0.5, 0.45, -0.25], [0.05, 0.25, -1], [1.35, 0.22, -1],
  ] },
  { id: 'yellow', enclosed: false, flights: 2, color: 0xffcf29, collar: 0xf1a31c, exitZ: 0.83, endX: -0.4, points: [
    [-1.44, 1.04, -0.28], [-1.57, 0.9, -0.05], [-1.57, 0.53, 0.27], [-1.3, 0.25, 0.62], [-0.7, 0.22, 0.83],
  ] },
];

const curves = PARK_SLIDES.map(slide => new THREE.CatmullRomCurve3(slide.points.map(p => new THREE.Vector3(...p)), false, 'centripetal'));
export const parkSlideCurve = (index: number): THREE.CatmullRomCurve3 => curves[index];

/** Fixed dimensions and transform shared by meshes, navigation, riders and crew posts. */
export function parkTransform(room: Pick<RoomInstance, 'cells' | 'rotation'>): { x: number; z: number; angle: number } {
  const xs = room.cells.map(c => c.x), ys = room.cells.map(c => c.y);
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, z: (Math.min(...ys) + Math.max(...ys)) / 2,
    angle: -((room.rotation ?? 0) + 1) * Math.PI / 2 };
}

export function parkPoint(room: Pick<RoomInstance, 'cells' | 'rotation'>, point: ParkPoint | THREE.Vector3): THREE.Vector3 {
  const transform = parkTransform(room);
  const p = Array.isArray(point) ? new THREE.Vector3(...point) : point.clone();
  p.multiplyScalar(PARK_SCALE).applyAxisAngle(new THREE.Vector3(0, 1, 0), transform.angle);
  return p.add(new THREE.Vector3(transform.x, 0.03, transform.z));
}

export type ParkRoomLayout = Pick<RoomInstance, 'typeId' | 'z' | 'cells' | 'rotation'>;
export interface ParkPoolConnection {
  park: ParkRoomLayout;
  cells: { x: number; y: number }[];
  /** Pool edge facing the three outlets, in deck-grid edge order. */
  edge: number;
  mouths: THREE.Vector3[];
}

/** Require the full five-wide, two-deep landing area, even in a larger/irregular pool. */
export function parkPoolConnection(park: ParkRoomLayout, rooms: readonly ParkRoomLayout[]): ParkPoolConnection | null {
  if (park.typeId !== 'waterslide' || park.cells.length !== 30) return null;
  const water = new Set(rooms.filter(r => r.typeId === 'swimming_pool' && r.z === park.z)
    .flatMap(r => r.cells.map(c => `${c.x},${c.y}`)));
  const cells: { x: number; y: number }[] = [];
  for (let across = -2; across <= 2; across++) for (let depth = 0; depth < 2; depth++) {
    const p = parkPoint(park, [(3.5 + depth) / PARK_SCALE, 0, across / PARK_SCALE]);
    const cell = { x: Math.round(p.x), y: Math.round(p.z) };
    if (!water.has(`${cell.x},${cell.y}`)) return null;
    cells.push(cell);
  }
  return { park, cells, edge: park.rotation ?? 0,
    mouths: PARK_SLIDES.slice(0, 3).map(s => parkPoint(park, [3 / PARK_SCALE, 0, s.exitZ])) };
}

export function parkRunoutEnd(index: number, connected = false): number {
  return connected && index < 3 ? 3 / PARK_SCALE + 0.45 : PARK_SLIDES[index].endX;
}

/** Clear the whole flume before turning toward the pool ladder. */
export function parkRunoutStop(index: number, connected = false): number {
  return parkRunoutEnd(index, connected) + (connected && index < 3 ? 0.3 : -0.23);
}

export function parkEntryCell(room: Pick<RoomInstance, 'cells' | 'rotation'>): { x: number; y: number } {
  const p = parkPoint(room, PARK_ENTRY);
  return { x: Math.round(p.x), y: Math.round(p.z) };
}

export function parkPathBlockers(rooms: readonly RoomInstance[], includePools = false): Map<number, Set<string>> {
  const blocked = new Map<number, Set<string>>();
  for (const room of rooms) {
    if (room.typeId !== 'waterslide' && !(includePools && room.typeId === 'swimming_pool')) continue;
    let cells = blocked.get(room.z);
    if (!cells) blocked.set(room.z, cells = new Set());
    const gate = room.typeId === 'waterslide' ? parkEntryCell(room) : null;
    for (const cell of room.cells) if (!gate || cell.x !== gate.x || cell.y !== gate.y) cells.add(`${cell.x},${cell.y}`);
  }
  return blocked;
}

export function parkStairRoute(index: number): ParkPoint[] {
  const slide = PARK_SLIDES[index], s = PARK_STAIRS;
  const route: ParkPoint[] = [[s.left, PARK_DECK_Y, -1.61], [s.left, PARK_DECK_Y, -1.30]];
  for (let flight = 0; flight < slide.flights; flight++) {
    const reverse = flight % 2 === 1, x = reverse ? s.right : s.left;
    for (let step = 0; step < 6; step++) {
      const z = reverse ? -0.49 - step * 0.1 : -1.02 + step * 0.1;
      const y = 0.1375 + flight * 0.48 + step * 0.08;
      // Rise before advancing over the next riser; never walk a ramp through the steps.
      route.push([x, y, z + (reverse ? 0.075 : -0.075)], [x, y, z]);
    }
    const y = 0.5425 + flight * 0.48, z = reverse ? s.back : s.front;
    route.push([x, y, z]);
    if (flight < slide.flights - 1) route.push([reverse ? s.left : s.right, y, z]);
  }
  const height = 0.5425 + (slide.flights - 1) * 0.48;
  if (index === 0 || index === 1) {
    route.push([s.rightWalk, height, slide.flights % 2 ? s.front : s.back], [s.rightWalk, height, slide.points[0][2]]);
  } else if (index === 2) route.push([s.right, height, s.front]);
  else route.push([s.leftWalk, height, s.back], [s.leftWalk, height, s.front], [s.left, height, s.front]);
  return route;
}

export function parkExitRoute(index: number, connected = false): ParkPoint[] {
  const slide = PARK_SLIDES[index], x = parkRunoutStop(index, connected), z = slide.exitZ;
  if (connected && index < 3) return [[x, 0.02, z], [x, 0.02, 1.43],
    [3 / PARK_SCALE + 0.12, 0.14, 1.43], [1.96, PARK_DECK_Y, 1.43],
    [1.96, PARK_DECK_Y, 1.30], [-1.96, PARK_DECK_Y, 1.30], [-1.96, PARK_DECK_Y, -1.61], PARK_ENTRY];
  const direction = index === 2 ? -1 : 1;
  const route: ParkPoint[] = [[x, 0.12, z], [x, 0.28, z + direction * 0.15], [x, PARK_DECK_Y, z + direction * 0.29]];
  if (index !== 3) route.push([1.96, PARK_DECK_Y, z + direction * 0.29], [1.96, PARK_DECK_Y, 1.30]);
  else route.push([x, PARK_DECK_Y, 1.30]);
  route.push([-1.96, PARK_DECK_Y, 1.30], [-1.96, PARK_DECK_Y, -1.61], PARK_ENTRY);
  return route;
}

export function parkCrewPost(room: RoomInstance, index: number): { position: THREE.Vector3; facing: number } {
  const posts: ParkPoint[] = [[-1.66, 2.4625, -0.40], [1.30, PARK_DECK_Y, -1.34], [1.04, PARK_DECK_Y, -0.12],
    [1.05, PARK_DECK_Y, 0.66], [-0.90, PARK_DECK_Y, 0.49]];
  const point: ParkPoint = posts[index] ?? [-1.4 + ((index - 5) % 8) * 0.4, PARK_DECK_Y, (index - 5) % 16 < 8 ? 1.54 : -1.54];
  return { position: parkPoint(room, point), facing: parkTransform(room).angle + (index ? Math.PI : 0) };
}
