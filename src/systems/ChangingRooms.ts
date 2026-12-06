import * as THREE from 'three';
import { RoomInstance } from '@/sim/types';
import { PARK_CHANGING_ROOMS, PARK_DECK_Y, PARK_ENTRY, parkPoint } from '@/systems/WaterslideLayout';

export interface ChangingBooth {
  index: number;
  inside: THREE.Vector3;
  doorway: THREE.Vector3;
  approach: THREE.Vector3;
}

export function isChangingFacility(room: RoomInstance): boolean {
  return !room.broken && room.cells.length > 0 && (room.typeId === 'waterslide' || room.typeId === 'changing_room');
}

export function changingBooths(room: RoomInstance): ChangingBooth[] {
  if (room.typeId === 'waterslide') return PARK_CHANGING_ROOMS.map((p, index) => ({ index,
    inside: parkPoint(room, [p.x, PARK_DECK_Y, p.z]),
    doorway: parkPoint(room, [p.x, PARK_DECK_Y, -1.52]),
    approach: parkPoint(room, [p.x, PARK_DECK_Y, -1.61]),
  }));
  return room.cells.map((cell, index) => {
    const angle = -(cell.rotation ?? room.rotation ?? 0) * Math.PI / 2;
    const point = (z: number) => new THREE.Vector3(0, 0.025, z)
      .applyAxisAngle(new THREE.Vector3(0, 1, 0), angle).add(new THREE.Vector3(cell.x, 0, cell.y));
    return { index, inside: point(0), doorway: point(-0.37), approach: point(-0.44) };
  });
}

export function changingEntry(room: RoomInstance): THREE.Vector3 {
  return room.typeId === 'waterslide' ? parkPoint(room, PARK_ENTRY) : changingBooths(room)[0].approach;
}

export type ChangingPhase = 'queue' | 'enter' | 'changing' | 'exit' | 'done';
export interface ChangingVisit {
  id: number;
  facilityId: string;
  booth: number;
  phase: ChangingPhase;
  swimwear: boolean;
  desiredSwimwear: boolean;
  hidden: boolean;
  position: THREE.Vector3;
  direction: THREE.Vector3;
  elapsed: number;
  ticket: number;
  walking: boolean;
  stepDistance: number;
  route: THREE.Vector3[];
  nextPoint: number;
}

/** Shared cubicle reservations and a private, timed clothing change before admission. */
export class ChangingRoomVisits {
  private readonly visits = new Map<number, ChangingVisit>();
  private ticket = 0;
  completed = 0;

  get(id: number): ChangingVisit | undefined { return this.visits.get(id); }
  remove(id: number): void { this.visits.delete(id); }
  reset(): void { this.visits.clear(); this.ticket = 0; this.completed = 0; }

  join(id: number, room: RoomInstance, swimwear: boolean, desiredSwimwear: boolean): boolean {
    if (!isChangingFacility(room) || !room.cells.length || this.visits.has(id)) return false;
    this.visits.set(id, { id, facilityId: room.id, booth: -1, phase: 'queue', swimwear, desiredSwimwear,
      hidden: false, position: changingEntry(room), direction: new THREE.Vector3(1, 0, 0),
      elapsed: 0, ticket: this.ticket++, walking: false, stepDistance: 0, route: [], nextPoint: 0 });
    return true;
  }

  update(dt: number, rooms: readonly RoomInstance[]): void {
    const facilities = new Map(rooms.filter(isChangingFacility).map(r => [r.id, r]));
    for (const [id, visit] of this.visits) if (!facilities.has(visit.facilityId)) this.visits.delete(id);
    if (dt <= 0) return;
    for (const room of facilities.values()) {
      const booths = changingBooths(room);
      const guests = [...this.visits.values()].filter(v => v.facilityId === room.id);
      const busy = new Set(guests.filter(v => v.phase !== 'queue' && v.phase !== 'done').map(v => v.booth));
      const queue = guests.filter(v => v.phase === 'queue').sort((a, b) => a.ticket - b.ticket);
      queue.forEach((visit, slot) => {
        const booth = booths.find(b => !busy.has(b.index));
        if (!booth) {
          const before = visit.position.clone();
          const entry = changingEntry(room);
          if (room.typeId === 'waterslide') entry.copy(parkPoint(room, [0.65 + Math.min(slot, 6) * 0.20, PARK_DECK_Y, -1.52]));
          this.move(visit, entry, dt * 1.1);
          visit.stepDistance = before.distanceTo(visit.position); visit.walking = visit.stepDistance > 1e-6;
          return;
        }
        busy.add(booth.index); visit.booth = booth.index; visit.phase = 'enter';
        visit.route = [booth.approach, booth.doorway, booth.inside]; visit.nextPoint = 0;
      });
    }
    for (const visit of this.visits.values()) {
      if (visit.phase === 'queue') continue;
      const before = visit.position.clone(); visit.walking = false;
      if (visit.phase === 'enter' || visit.phase === 'exit') {
        if (this.follow(visit, dt * 1.1)) {
          if (visit.phase === 'enter') { visit.phase = 'changing'; visit.hidden = true; visit.elapsed = 0; }
          else { visit.phase = 'done'; this.completed++; }
        }
      } else if (visit.phase === 'changing') {
        visit.elapsed += dt;
        if (visit.elapsed >= 1.8) {
          visit.swimwear = visit.desiredSwimwear; visit.hidden = false; visit.phase = 'exit';
          const room = facilities.get(visit.facilityId)!, booth = changingBooths(room)[visit.booth];
          visit.route = [booth.doorway, booth.approach, changingEntry(room)]; visit.nextPoint = 0;
        }
      }
      visit.stepDistance = before.distanceTo(visit.position);
      visit.walking = visit.stepDistance > 1e-6;
    }
  }

  diagnostics() {
    return [...this.visits.values()].map(v => ({ id: v.id, facilityId: v.facilityId, booth: v.booth,
      phase: v.phase, hidden: v.hidden, swimwear: v.swimwear, desiredSwimwear: v.desiredSwimwear, position: v.position.toArray() }));
  }

  private follow(visit: ChangingVisit, budget: number): boolean {
    while (visit.nextPoint < visit.route.length && budget > 0) {
      const target = visit.route[visit.nextPoint], distance = target.distanceTo(visit.position);
      this.move(visit, target, budget); budget -= distance;
      if (visit.position.distanceTo(target) > 1e-6) return false;
      visit.nextPoint++;
    }
    return visit.nextPoint === visit.route.length;
  }

  private move(visit: ChangingVisit, target: THREE.Vector3, budget: number): void {
    const delta = target.clone().sub(visit.position), distance = delta.length();
    if (distance < 1e-6) return;
    visit.direction.copy(delta).normalize(); visit.position.addScaledVector(delta, Math.min(1, budget / distance));
  }
}

