import * as THREE from 'three';
import { RoomInstance } from '@/sim/types';
import { PARK_DECK_Y, PARK_ENTRY, PARK_RIDER_RECLINE, PARK_SCALE, PARK_SLIDES, PARK_STAIRS, ParkPoint, parkExitRoute, parkPoint, parkPoolConnection, parkRunoutStop, parkSlideCurve, parkStairRoute, parkTransform } from '@/systems/WaterslideLayout';

type Phase = 'queue' | 'stairs' | 'boarding' | 'slide' | 'runout' | 'exit' | 'done';
export interface WaterslideVisit {
  id: number;
  roomId: string;
  lane: number;
  phase: Phase;
  position: THREE.Vector3;
  direction: THREE.Vector3;
  hidden: boolean;
  seated: number;
  recline: number;
  walking: boolean;
  stepDistance: number;
  elapsed: number;
  distance: number;
  ticket: number;
  route: THREE.Vector3[];
  lengths: number[];
  from: THREE.Vector3;
}

/** Real passenger visits: one-way stairs, per-lane dispatch and safe visible runout exits. */
export class WaterslideRides {
  private readonly visits = new Map<number, WaterslideVisit>();
  private readonly admissions = new Map<string, number>();
  private readonly nextLane = new Map<string, number>();
  private time = 0;
  private ticket = 0;
  readonly completed = [0, 0, 0, 0];

  get(id: number): WaterslideVisit | undefined { return this.visits.get(id); }
  remove(id: number): void { this.visits.delete(id); }
  reset(): void {
    this.visits.clear(); this.admissions.clear(); this.nextLane.clear();
    this.time = this.ticket = 0; this.completed.fill(0);
  }

  join(id: number, room: RoomInstance): boolean {
    if (room.broken || room.typeId !== 'waterslide' || room.cells.length !== 30 || this.visits.has(id) ||
      [...this.visits.values()].filter(v => v.roomId === room.id && v.phase !== 'done').length >= 8) return false;
    const position = parkPoint(room, PARK_ENTRY);
    this.visits.set(id, { id, roomId: room.id, lane: -1, phase: 'queue', position, direction: new THREE.Vector3(1, 0, 0),
      hidden: false, seated: 0, recline: 0, walking: false, stepDistance: 0, elapsed: 0, distance: 0, ticket: this.ticket++,
      route: [], lengths: [], from: position.clone() });
    return true;
  }

  update(dt: number, rooms: readonly RoomInstance[]): void {
    this.time += dt;
    const parks = new Map(rooms.filter(r => r.typeId === 'waterslide').map(r => [r.id, r]));
    for (const [id, visit] of this.visits) if (!parks.has(visit.roomId)) this.visits.delete(id);
    if (dt <= 0) return;
    const connected = new Set([...parks.values()].filter(r => parkPoolConnection(r, rooms)).map(r => r.id));
    for (const room of parks.values()) {
      const queued = [...this.visits.values()].filter(v => v.roomId === room.id && v.phase === 'queue').sort((a, b) => a.ticket - b.ticket);
      queued.forEach((visit, slot) => {
        const target = parkPoint(room, [PARK_STAIRS.left + slot * 0.24, PARK_DECK_Y, -1.30]);
        const before = visit.position.clone();
        this.move(visit, target, dt * 1.1);
        visit.stepDistance = before.distanceTo(visit.position); visit.walking = visit.stepDistance > 1e-6;
        if (slot || dt <= 0 || room.broken || visit.position.distanceTo(target) > 0.015 || this.time < (this.admissions.get(room.id) ?? 0)) return;
        const lane = this.freeLane(room.id);
        if (lane < 0) return;
        visit.lane = lane; visit.phase = 'stairs'; visit.elapsed = visit.distance = 0;
        this.setRoute(visit, room, parkStairRoute(lane));
        this.admissions.set(room.id, this.time + 1.15); this.nextLane.set(room.id, (lane + 1) % 4);
      });
    }
    for (const visit of this.visits.values()) {
      if (visit.phase === 'queue' || visit.phase === 'done') continue;
      const room = parks.get(visit.roomId)!;
      const slide = PARK_SLIDES[visit.lane], curve = parkSlideCurve(visit.lane);
      const before = visit.position.clone();
      visit.elapsed += dt;
      visit.walking = false;
      if (visit.phase === 'stairs') {
        visit.walking = dt > 0;
        if (this.follow(visit, dt * 1.15)) {
          visit.phase = 'boarding'; visit.elapsed = 0; visit.from.copy(visit.position);
        }
      } else if (visit.phase === 'boarding') {
        const t = Math.min(1, visit.elapsed / 0.6);
        visit.position.lerpVectors(visit.from, this.seatPoint(room, curve.getPointAt(0), slide.enclosed ? curve.getTangentAt(0) : undefined), t);
        visit.seated = t; visit.hidden = false; visit.recline = slide.enclosed ? t * PARK_RIDER_RECLINE : 0;
        this.face(visit, parkPoint(room, curve.getPointAt(0.015)).sub(parkPoint(room, curve.getPointAt(0))));
        if (t === 1) { visit.phase = 'slide'; visit.distance = visit.elapsed = 0; }
      } else if (visit.phase === 'slide') {
        const length = curve.getLength() * PARK_SCALE;
        visit.distance = Math.min(length, visit.distance + dt * (2.3 + visit.distance / length * 1.7));
        const t = visit.distance / length;
        const tangent = curve.getTangentAt(t);
        visit.position.copy(this.seatPoint(room, curve.getPointAt(t), slide.enclosed ? tangent : undefined));
        this.face(visit, parkPoint(room, tangent).sub(parkPoint(room, [0, 0, 0])));
        visit.seated = 1; visit.hidden = false; visit.recline = slide.enclosed ? PARK_RIDER_RECLINE : 0;
        if (t === 1) { visit.phase = 'runout'; visit.elapsed = 0; }
      } else if (visit.phase === 'runout') {
        const t = Math.min(1, visit.elapsed / 1.8), travel = 1 - (1 - t) * (1 - t);
        const mouth = slide.points[slide.points.length - 1][0];
        const x = THREE.MathUtils.lerp(mouth, parkRunoutStop(visit.lane, connected.has(room.id)), travel);
        const blend = THREE.MathUtils.smoothstep(x - mouth, 0, 0.25);
        const tangent = curve.getTangentAt(1).lerp(new THREE.Vector3(1, 0, 0), blend).normalize();
        visit.position.copy(this.seatPoint(room, new THREE.Vector3(x, 0.22, slide.exitZ), slide.enclosed ? tangent : undefined));
        this.face(visit, parkPoint(room, tangent).sub(parkPoint(room, [0, 0, 0])));
        visit.hidden = false; visit.seated = 1; visit.recline = slide.enclosed ? (1 - blend) * PARK_RIDER_RECLINE : 0;
        if (t === 1) {
          visit.phase = 'exit'; visit.elapsed = 0; visit.from.copy(visit.position);
          this.setRoute(visit, room, parkExitRoute(visit.lane, connected.has(room.id)));
        }
      } else if (visit.phase === 'exit') {
        visit.hidden = false;
        if (visit.elapsed < 0.55) {
          const t = visit.elapsed / 0.55;
          visit.position.lerpVectors(visit.from, visit.route[0], t); visit.seated = 1 - t;
        } else {
          visit.seated = 0; visit.walking = dt > 0;
          if (this.follow(visit, dt * 1.25)) { visit.phase = 'done'; visit.walking = false; this.completed[visit.lane]++; }
        }
      }
      visit.stepDistance = before.distanceTo(visit.position);
    }
  }

  diagnostics(): { id: number; roomId: string; lane: number; phase: Phase; hidden: boolean; seated: number; recline: number; progress: number; position: number[] }[] {
    return [...this.visits.values()].map(v => ({ id: v.id, roomId: v.roomId, lane: v.lane, phase: v.phase,
      hidden: v.hidden, seated: v.seated, recline: v.recline,
      progress: v.phase === 'slide' ? v.distance / (parkSlideCurve(v.lane).getLength() * PARK_SCALE) : 0, position: v.position.toArray() }));
  }

  private freeLane(roomId: string): number {
    const occupied = new Set([...this.visits.values()].filter(v => v.roomId === roomId && ['stairs', 'boarding', 'slide', 'runout'].includes(v.phase)).map(v => v.lane));
    for (let offset = 0; offset < 4; offset++) {
      const lane = ((this.nextLane.get(roomId) ?? 0) + offset) % 4;
      if (!occupied.has(lane)) return lane;
    }
    return -1;
  }

  private seatPoint(room: RoomInstance, point: THREE.Vector3, tangent?: THREE.Vector3): THREE.Vector3 {
    const result = parkPoint(room, point), offset = 0.13 * PARK_SCALE - 0.025;
    if (tangent) {
      const side = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();
      const down = new THREE.Vector3().crossVectors(tangent, side).normalize();
      result.add(down.multiplyScalar(offset).applyAxisAngle(new THREE.Vector3(0, 1, 0), parkTransform(room).angle));
    } else result.y -= offset;
    return result;
  }

  private setRoute(visit: WaterslideVisit, room: RoomInstance, points: ParkPoint[]): void {
    visit.route = points.map(p => parkPoint(room, p)); visit.lengths = [0]; visit.distance = 0;
    for (let i = 1; i < visit.route.length; i++) visit.lengths.push(visit.lengths[i - 1] + visit.route[i].distanceTo(visit.route[i - 1]));
  }

  private follow(visit: WaterslideVisit, budget: number): boolean {
    const length = visit.lengths[visit.lengths.length - 1];
    visit.distance = Math.min(length, visit.distance + budget);
    for (let i = 1; i < visit.route.length; i++) {
      if (visit.distance > visit.lengths[i]) continue;
      const span = visit.lengths[i] - visit.lengths[i - 1];
      visit.position.lerpVectors(visit.route[i - 1], visit.route[i], span ? (visit.distance - visit.lengths[i - 1]) / span : 1);
      this.face(visit, visit.route[i].clone().sub(visit.route[i - 1])); break;
    }
    return visit.distance >= length;
  }

  private move(visit: WaterslideVisit, target: THREE.Vector3, budget: number): void {
    const delta = target.clone().sub(visit.position), length = delta.length();
    if (length > 1e-6 && budget > 0) { this.face(visit, delta); visit.position.addScaledVector(delta, Math.min(1, budget / length)); }
  }
  private face(visit: WaterslideVisit, direction: THREE.Vector3): void {
    if (Math.hypot(direction.x, direction.z) > 1e-6) visit.direction.copy(direction).normalize();
  }
}
