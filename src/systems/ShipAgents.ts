import * as THREE from 'three';
import { ROOM_CATALOG } from '@/sim/data/catalog';
import {
  filterPassengerAccessibleRooms,
  getAssignedRoomIds,
  getEligibleRoomsForRole,
  isPassengerAccessibleRoom,
} from '@/sim/staffing';
import { RoomInstance, SimSnapshot, StaffMember, StaffRole } from '@/sim/types';
import { deckWidth, gangwayX } from '@/sim/DeckLayout';
import { deckElevation, deckOffsetX, ThreeAssets } from '@/systems/ThreeAssets';
import { PeopleRenderer, PersonAppearance, PersonPose, personAppearance } from '@/systems/PeopleRenderer';
import { PARK_DECK_Y, PARK_ENTRY, parkCrewPost, parkEntryCell, parkPathBlockers, parkPoint } from '@/systems/WaterslideLayout';
import { WaterslideRides } from '@/systems/WaterslideRides';
import { ChangingRoomVisits, changingEntry, isChangingFacility } from '@/systems/ChangingRooms';

export type TilePathFinder = (
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  z: number,
  inSwimwear?: boolean
) => { x: number; y: number }[];

interface AgentPresentation {
  appearance: PersonAppearance;
  facing: number;
  gait: number;
  stride: number;
}

interface PassengerAgent extends AgentPresentation {
  swimAppearance: PersonAppearance;
  swimwear: boolean;
  changingFacilityId: string | null;
  desiredSwimwear: boolean;
  active: boolean;
  /** Deck the passenger currently occupies (virtual world Z). */
  z: number;
  gx: number;
  gy: number;
  targetX: number;
  targetY: number;
  path: { x: number; y: number }[];
  targetRoomId: string | null;
  /** Remaining in-room wander steps before choosing a new destination room. */
  wanderLeft: number;
  waitSec: number;
  speed: number;
  phaseOffset: number;
}

interface CrewAgent extends AgentPresentation {
  parkPose?: PersonPose;
  staffId: string;
  role: StaffRole;
  /** Deck the crew member currently occupies (virtual world Z). */
  z: number;
  gx: number;
  gy: number;
  targetX: number;
  targetY: number;
  path: { x: number; y: number }[];
  lastTargetKey: string;
  /** Room id we're committed to until arrival + idle/wander finish. */
  commitRoomId: string | null;
  waitSec: number;
  wanderLeft: number;
  /** Housekeeping cycle index into assignedRoomIds when auto-cycling. */
  hkCycleIndex: number;
  phaseOffset: number;
}

const MAX_PASSENGERS = 44;
const CREW_SPEED = 1.9;
const PASSENGER_ROOM_WANDER_MIN = 2;
const PASSENGER_ROOM_WANDER_MAX = 4;
const CREW_ROOM_WANDER_MIN = 2;
const CREW_ROOM_WANDER_MAX = 5;

/** Wall-aware passenger and staff behavior retained from the simulation's original presentation. */
export class ShipAgents {
  readonly root = new THREE.Group();
  private passengers: PassengerAgent[] = [];
  private crewById = new Map<string, CrewAgent>();
  private timeSec = 0;
  private popCooldown = 0;
  private activeDeck = -1;
  private readonly people: PeopleRenderer;
  private readonly rides = new WaterslideRides();
  private readonly changing = new ChangingRoomVisits();
  private pops: { sprite: THREE.Sprite; age: number; x: number; y: number; z: number }[] = [];

  constructor(scene: THREE.Scene, private readonly assets: ThreeAssets) {
    this.root.name = 'ship-agents';
    this.people = new PeopleRenderer(this.root, assets);
    scene.add(this.root);
    this.resetAgents();
  }

  resetAgents(): void {
    this.rides.reset();
    this.changing.reset();
    this.root.userData.changingGuests = [];
    this.root.userData.changingCompleted = 0;
    this.root.userData.passengerOutfits = [];
    this.root.userData.workerPositions = [];
    this.root.userData.waterslideRiders = [];
    this.root.userData.waterslideCompleted = this.rides.completed;
    this.crewById.clear();
    this.passengers = Array.from({ length: MAX_PASSENGERS }, (_, i) => ({
      active: false,
      z: 0,
      gx: 0,
      gy: 0,
      targetX: 0,
      targetY: 0,
      path: [],
      targetRoomId: null,
      wanderLeft: 0,
      waitSec: 0,
      speed: 1.05 + (i % 5) * 0.14,
      appearance: personAppearance(`passenger-${i}`),
      swimAppearance: { ...personAppearance(`passenger-${i}`), swimwear: true },
      swimwear: false,
      changingFacilityId: null,
      desiredSwimwear: false,
      facing: 0,
      gait: i * 1.17,
      stride: 0,
      phaseOffset: i * 1.17,
    }));
    this.people.begin();
    this.people.end();
    this.pops.forEach((p) => {
      p.sprite.removeFromParent();
      p.sprite.material.map?.dispose();
      p.sprite.material.dispose();
    });
    this.pops = [];
  }

  update(dt: number, snap: SimSnapshot, activeDeck: number, _width: number, height: number, findPath: TilePathFinder): void {
    // Draw every visible deck at its real elevation, preserving virtual positions across deck flips.
    if (this.activeDeck !== activeDeck) this.activeDeck = activeDeck;
    const speed = snap.phase === 'sailing' ? (snap.activeEvent ? 0 : snap.speed) : 1;
    const step = dt * speed;
    this.timeSec += step;
    this.updatePassengers(step, snap, height, findPath);
    this.updateCrew(step, snap, height, findPath);
    this.people.begin();
    for (let i = 0; i < this.passengers.length; i++) {
      const passenger = this.passengers[i];
      if (!passenger.active || passenger.z > activeDeck) continue;
      const change = this.changing.get(i);
      if (change) {
        if (change.hidden) continue;
        if (step > 0) passenger.gait += change.stepDistance * 10.5;
        this.people.person(change.swimwear ? passenger.swimAppearance : passenger.appearance, null,
          change.position.x, change.position.z, passenger.z, Math.atan2(change.direction.x, change.direction.z),
          passenger.gait, change.walking ? 1 : 0, this.timeSec + passenger.phaseOffset, { elevation: change.position.y });
        continue;
      }
      const ride = this.rides.get(i);
      if (ride) {
        if (ride.hidden) continue;
        if (step > 0) passenger.gait += ride.stepDistance * 10.5;
        const facing = Math.atan2(ride.direction.x, ride.direction.z);
        const slope = Math.atan2(-ride.direction.y, Math.hypot(ride.direction.x, ride.direction.z));
        const pitch = ride.seated * (ride.recline > 0 ? slope : Math.max(-0.3, Math.min(0.9, slope))) - ride.recline;
        this.people.person(passenger.swimwear ? passenger.swimAppearance : passenger.appearance, null, ride.position.x, ride.position.z, passenger.z,
          facing, passenger.gait, ride.walking ? 1 : 0, this.timeSec + passenger.phaseOffset,
          { elevation: ride.position.y, seated: ride.seated, pitch });
      } else this.drawPerson(passenger, null, step, this.parkGroundPose(passenger, snap.rooms),
        passenger.swimwear ? passenger.swimAppearance : passenger.appearance);
    }
    for (const agent of this.crewById.values()) {
      if (agent.z > activeDeck) continue;
      this.drawPerson(agent, agent.role, step, agent.parkPose ?? this.parkGroundPose(agent, snap.rooms));
    }
    this.people.end();
    this.root.userData.waterslideRiders = this.rides.diagnostics();
    this.root.userData.changingGuests = this.changing.diagnostics();
    this.root.userData.changingCompleted = this.changing.completed;
    this.root.userData.passengerOutfits = this.passengers.flatMap((p, id) => p.active
      ? [{ id, swimwear: p.swimwear, z: p.z, position: [p.gx, p.gy], targetRoomId: p.targetRoomId, changingFacilityId: p.changingFacilityId }] : []);
    this.root.userData.waterslideCrew = [...this.crewById.values()].filter(c => c.parkPose).map(c => ({ id: c.staffId, roomId: c.commitRoomId,
      position: [c.gx, c.parkPose!.elevation, c.gy] }));
    this.root.userData.workerPositions = [...this.crewById.values()].map(c => ({ id: c.staffId, z: c.z,
      position: [c.gx, c.gy], target: [c.targetX, c.targetY], roomId: c.commitRoomId }));
    for (let i = this.pops.length - 1; i >= 0; i--) {
      const pop = this.pops[i];
      pop.age += dt;
      if (pop.age >= 1.6) {
        pop.sprite.removeFromParent();
        pop.sprite.material.map?.dispose();
        pop.sprite.material.dispose();
        this.pops.splice(i, 1);
      } else {
        pop.sprite.position.set(pop.x, pop.y + pop.age * 0.5, pop.z);
        pop.sprite.material.opacity = Math.min(1, (1.6 - pop.age) * 2);
      }
    }
  }

  private drawPerson(agent: PassengerAgent | CrewAgent, role: StaffRole | null, dt: number, pose?: PersonPose,
    appearance = agent.appearance): void {
    const moving = agent.waitSec <= 0 && agent.path.length > 0;
    if (moving) {
      const target = agent.path[0];
      const desired = Math.atan2(target.x - agent.gx, target.y - agent.gy);
      const turn = Math.atan2(Math.sin(desired - agent.facing), Math.cos(desired - agent.facing));
      agent.facing += turn * (1 - Math.exp(-dt * 14));
    }
    agent.stride += ((moving ? 1 : 0) - agent.stride) * (1 - Math.exp(-dt * 16));
    this.people.person(appearance, role, agent.gx, agent.gy, agent.z,
      agent.facing, agent.gait, agent.stride, this.timeSec + agent.phaseOffset, pose);
  }

  private parkGroundPose(agent: { gx: number; gy: number; z: number }, rooms: readonly RoomInstance[]): PersonPose | undefined {
    const pool = rooms.find(room => room.typeId === 'swimming_pool' && room.z === agent.z &&
      room.cells.some(c => c.x === Math.round(agent.gx) && c.y === Math.round(agent.gy)));
    if (pool) return { elevation: 0.04 };
    const park = rooms.find(room => room.typeId === 'waterslide' && room.z === agent.z && room.cells.some(c => c.x === Math.round(agent.gx) && c.y === Math.round(agent.gy)));
    return park ? { elevation: parkPoint(park, [0, PARK_DECK_Y, 0]).y } : undefined;
  }

  private spawnPop(x: number, z: number, text: string, color: string): void {
    if (typeof document === 'undefined' || this.pops.length >= 14) return;
    const sprite = this.assets.label(text, color, 0.95);
    const y = deckElevation(this.activeDeck) + 1.0;
    x += deckOffsetX(this.activeDeck);
    sprite.position.set(x, y, z);
    this.root.add(sprite);
    this.pops.push({ sprite, age: 0, x, y, z });
  }

  dispose(): void {
    this.root.removeFromParent();
    this.resetAgents();
    this.people.dispose();
  }

  private updatePassengers(
    dt: number,
    snap: SimSnapshot,
    height: number,
    findPath?: TilePathFinder
  ): void {
    const targetCount =
      snap.phase === 'sailing' && snap.passengers > 0
        ? Math.min(MAX_PASSENGERS, snap.passengers)
        : 0;
    this.rides.update(dt, snap.rooms);
    this.changing.update(dt, snap.rooms);

    this.popCooldown = Math.max(0, this.popCooldown - dt);
    const accessibleByDeck = new Map<number, RoomInstance[]>();
    const accessibleFor = (z: number): RoomInstance[] => {
      let list = accessibleByDeck.get(z);
      if (!list) {
        list = filterPassengerAccessibleRooms(snap.rooms.filter((room) => room.z === z));
        accessibleByDeck.set(z, list);
      }
      return list;
    };

    for (let i = 0; i < MAX_PASSENGERS; i++) {
      const p = this.passengers[i];
      if (i >= targetCount) {
        this.rides.remove(i);
        this.changing.remove(i);
        p.swimwear = false; p.changingFacilityId = null;
        p.active = false;
        p.path.length = 0;
        p.waitSec = 0;
        p.wanderLeft = 0;
        continue;
      }
      const change = this.changing.get(i);
      if (change) {
        p.gx = change.position.x; p.gy = change.position.z; p.swimwear = change.swimwear;
        if (change.phase !== 'done') continue;
        this.changing.remove(i); p.changingFacilityId = null;
        p.path = []; p.waitSec = 0;
        const destination = snap.rooms.find(r => r.id === p.targetRoomId);
        if (destination?.typeId === 'waterslide') {
          if (p.swimwear && this.rides.join(i, destination)) continue;
          p.targetX = p.gx; p.targetY = p.gy; p.waitSec = 0.8; p.wanderLeft = 0; continue;
        }
        if (destination) {
          p.wanderLeft = PASSENGER_ROOM_WANDER_MIN;
          this.setAgentPathToRoomCell(p, destination, deckWidth(snap.hullWidth, snap.deckCount, p.z), height, findPath);
        } else { p.targetX = p.gx; p.targetY = p.gy; p.waitSec = 1; }
        continue;
      }
      if (p.changingFacilityId && !snap.rooms.some(r => r.id === p.changingFacilityId && isChangingFacility(r))) {
        p.changingFacilityId = null; p.targetRoomId = null; p.path = []; p.waitSec = 1;
      }
      const visit = this.rides.get(i);
      if (visit) {
        p.gx = visit.position.x; p.gy = visit.position.z;
        if (visit.phase !== 'done') continue;
        this.rides.remove(i); p.path = []; p.targetX = p.gx; p.targetY = p.gy; p.waitSec = 1.6; p.wanderLeft = 0;
        continue;
      }

      if (!p.active) {
        p.active = true;
        const decksWithAccess = [
          ...new Set(
            snap.rooms
              .filter((room) => isPassengerAccessibleRoom(room.typeId) && room.typeId !== 'changing_room' && room.cells.length > 0)
              .map((room) => room.z)
          ),
        ].sort((a, b) => a - b);
        const preferredDeck =
          decksWithAccess.length > 0
            ? decksWithAccess[i % decksWithAccess.length]
            : this.activeDeck >= 0
              ? this.activeDeck
              : 0;
        const roomsOnDeck = accessibleFor(preferredDeck).filter(r => r.typeId !== 'changing_room');
        p.z = preferredDeck;
        if (roomsOnDeck.length === 0 || i % 2 === 0) {
          // Prefer boarding/stairs access; fall back to a room on upper decks without stairs.
          if (preferredDeck === 0 || roomsOnDeck.length === 0) {
            const access = accessCellForDeck(snap, preferredDeck === 0 ? 0 : preferredDeck);
            p.gx = access.x;
            p.gy = access.y;
            p.z = access.z;
          } else {
            const startRoom = roomsOnDeck[i % roomsOnDeck.length];
            const startCell = startRoom.cells[Math.floor(Math.random() * startRoom.cells.length)];
            const access = startRoom.typeId === 'waterslide' || startRoom.typeId === 'swimming_pool' ? accessCellForDeck(snap, preferredDeck) : null;
            p.gx = access?.x ?? startCell.x + 0.5;
            p.gy = access?.y ?? startCell.y + 0.5;
            p.targetRoomId = startRoom.id;
          }
        } else {
          const startRoom = roomsOnDeck[i % roomsOnDeck.length];
          const startCell = startRoom.cells[Math.floor(Math.random() * startRoom.cells.length)];
          const access = startRoom.typeId === 'waterslide' || startRoom.typeId === 'swimming_pool' ? accessCellForDeck(snap, preferredDeck) : null;
          p.gx = access?.x ?? startCell.x + 0.5;
          p.gy = access?.y ?? startCell.y + 0.5;
          p.targetRoomId = startRoom.id;
        }
        this.assignNextPassengerTarget(p, accessibleFor(p.z), deckWidth(snap.hullWidth, snap.deckCount, p.z), height, findPath, true);
      }

      if (p.waitSec > 0) {
        p.waitSec -= dt;
        if (p.waitSec <= 0) {
          if (snap.phase === 'sailing' && this.popCooldown <= 0 && p.targetRoomId && p.z === this.activeDeck) {
            const room = snap.rooms.find((r) => r.id === p.targetRoomId);
            if (room && isPassengerAccessibleRoom(room.typeId)) {
              const def = ROOM_CATALOG[room.typeId];
              const st = snap.roomStaffing[room.id];
              if (snap.stats.health < 40 && Math.random() < 0.45) {
                this.spawnPop(p.gx, p.gy, '🤢', '#ff8a80');
              } else if (def.spendPerGuest > 0 && !room.broken && (st?.multiplier ?? 1) > 0) {
                const amt = Math.max(8, Math.round(def.spendPerGuest * 0.55 * (st?.multiplier ?? 1)));
                this.spawnPop(p.gx, p.gy, `+$${amt}`, '#6bcf8e');
              } else if (def.category === 'food') {
                this.spawnPop(p.gx, p.gy, '🌭', '#ffd54f');
              } else if (def.category === 'fun') {
                this.spawnPop(p.gx, p.gy, '🎰', '#e68ae0');
              }
              this.popCooldown = 1.1;
            }
          }
          this.assignNextPassengerTarget(p, accessibleFor(p.z), deckWidth(snap.hullWidth, snap.deckCount, p.z), height, findPath, false);
        }
        continue;
      }

      this.stepAlongPath(p, p.speed * dt, () => {
        if (p.changingFacilityId) {
          const facility = snap.rooms.find(r => r.id === p.changingFacilityId);
          if (facility && this.changing.join(i, facility, p.swimwear, p.desiredSwimwear)) {
            p.path = []; p.waitSec = 0; return;
          }
          p.changingFacilityId = null; p.waitSec = 1; return;
        }
        const park = snap.rooms.find(room => room.id === p.targetRoomId && room.typeId === 'waterslide');
        if (park && p.swimwear && this.rides.join(i, park)) { p.path = []; p.waitSec = 0; p.wanderLeft = 0; return; }
        p.waitSec = 1.2 + (i % 4) * 0.65;
      });
    }
  }

  /**
   * After arriving: wander inside the current guest room a few times, then pick
   * another passenger-accessible room. Never targets crew-only spaces.
   */
  private assignNextPassengerTarget(
    p: PassengerAgent,
    roomsOnDeck: RoomInstance[],
    width: number,
    height: number,
    findPath: TilePathFinder | undefined,
    forceNewRoom: boolean
  ): void {
    const currentRoom =
      p.targetRoomId != null ? roomsOnDeck.find((r) => r.id === p.targetRoomId) : undefined;

    // Prefer in-room wander while we still have steps left.
    if (!forceNewRoom && currentRoom && currentRoom.typeId !== 'waterslide' && currentRoom.cells.length > 0 && p.wanderLeft > 0) {
      p.wanderLeft -= 1;
      this.setAgentPathToRoomCell(p, currentRoom, width, height, findPath);
      return;
    }

    let tx = Math.floor(Math.random() * Math.max(1, width));
    let ty = Math.floor(Math.random() * Math.max(1, height));
    const destinations = roomsOnDeck.filter(r => r.typeId !== 'changing_room');
    if (destinations.length > 0 && Math.random() < 0.9) {
      const room = destinations[Math.floor(Math.random() * destinations.length)];
      if (this.routeThroughChanging(p, room, roomsOnDeck, findPath)) return;
      if (room.typeId === 'waterslide') {
        const gate = parkEntryCell(room), entry = parkPoint(room, PARK_ENTRY);
        p.targetRoomId = room.id; p.wanderLeft = 0; p.targetX = entry.x; p.targetY = entry.z;
        this.applyPath(p, gate.x, gate.y, findPath); return;
      }
      const cell = room.cells[Math.floor(Math.random() * room.cells.length)];
      p.targetRoomId = room.id;
      p.wanderLeft =
        PASSENGER_ROOM_WANDER_MIN +
        Math.floor(Math.random() * (PASSENGER_ROOM_WANDER_MAX - PASSENGER_ROOM_WANDER_MIN + 1));
      tx = cell.x;
      ty = cell.y;
    } else {
      // Random hallway-ish tile — still never a crew cabin cell.
      p.targetRoomId = null;
      p.wanderLeft = 0;
      if (roomsOnDeck.some(room => ['waterslide', 'swimming_pool', 'changing_room'].includes(room.typeId) && room.cells.some(c => c.x === tx && c.y === ty))) {
        p.waitSec = 1; p.path = []; return;
      }
    }
    p.targetX = clamp(tx + (Math.random() - 0.5) * 0.36, 0.1, width - 0.9);
    p.targetY = clamp(ty + (Math.random() - 0.5) * 0.36, 0.1, height - 0.9);
    this.applyPath(p, tx, ty, findPath);
  }

  private routeThroughChanging(p: PassengerAgent, destination: RoomInstance, rooms: RoomInstance[], findPath?: TilePathFinder): boolean {
    const desired = destination.typeId === 'waterslide' || destination.typeId === 'swimming_pool'
      ? true : destination.typeId === 'pool' || destination.typeId === 'hallway' ? p.swimwear : false;
    if (p.swimwear === desired) return false;
    const facilities = rooms.filter(isChangingFacility);
    const facility = destination.typeId === 'waterslide' ? destination : facilities.sort((a, b) =>
      changingEntry(a).distanceToSquared(new THREE.Vector3(p.gx, 0, p.gy)) -
      changingEntry(b).distanceToSquared(new THREE.Vector3(p.gx, 0, p.gy)))[0];
    if (!facility) {
      // A standalone pool needs a nearby changing room before dressed guests may enter.
      p.targetRoomId = null; p.path = []; p.waitSec = 2; p.wanderLeft = 0; return true;
    }
    const entry = changingEntry(facility);
    const cell = facility.typeId === 'waterslide' ? parkEntryCell(facility) : { x: Math.round(entry.x), y: Math.round(entry.z) };
    p.changingFacilityId = facility.id; p.desiredSwimwear = desired; p.targetRoomId = destination.id;
    p.wanderLeft = 0; p.targetX = entry.x; p.targetY = entry.z;
    this.applyPath(p, cell.x, cell.y, findPath);
    if (!p.path.length && Math.hypot(p.gx - entry.x, p.gy - entry.z) > 0.08) {
      p.changingFacilityId = null; p.targetRoomId = null; p.waitSec = 2;
    }
    return true;
  }

  private updateCrew(
    dt: number,
    snap: SimSnapshot,
    height: number,
    findPath?: TilePathFinder
  ): void {
    const activeIds = new Set<string>();
    const parkCrew = new Map<string, number>();

    for (const member of snap.staff) {
      const targetRoom = this.resolveCrewStation(member, snap);
      if (!targetRoom || targetRoom.cells.length === 0) continue;
      const width = deckWidth(snap.hullWidth, snap.deckCount, targetRoom.z);

      activeIds.add(member.id);
      let agent = this.crewById.get(member.id);
      const poolPosts = targetRoom.typeId === 'swimming_pool' ? poolEdgeCells(targetRoom, snap) : [];
      if (targetRoom.typeId === 'swimming_pool' && !poolPosts.length) { activeIds.delete(member.id); continue; }
      const cell = targetRoom.typeId === 'waterslide' ? parkEntryCell(targetRoom)
        : targetRoom.typeId === 'swimming_pool' ? poolPosts.reduce((best, p) =>
          Math.hypot(p.x - (agent?.gx ?? 0), p.y - (agent?.gy ?? 0)) <
          Math.hypot(best.x - (agent?.gx ?? 0), best.y - (agent?.gy ?? 0)) ? p : best)
        : pickRoomCell(targetRoom, agent?.gx, agent?.gy);
      const tx = clamp(cell.x + (Math.random() - 0.5) * 0.4, 0.1, width - 0.9);
      const ty = clamp(cell.y + (Math.random() - 0.5) * 0.4, 0.1, height - 0.9);
      const tKey = `${targetRoom.z}:${targetRoom.id}`;

      if (!agent) {
        // Spawn at boarding/stairs on the station deck (or a soft offset) — never parked on cells[0].
        const access = accessCellForDeck(snap, targetRoom.z);
        const spawnX = clamp(access.x + ((this.crewById.size % 3) - 1) * 0.35, 0.1, width - 0.9);
        const spawnY = clamp(access.y + ((this.crewById.size % 5) - 2) * 0.2, 0.1, height - 0.9);
        agent = {
          staffId: member.id,
          role: member.role,
          z: targetRoom.z,
          gx: spawnX,
          gy: spawnY,
          targetX: tx,
          targetY: ty,
          path: [],
          lastTargetKey: '',
          commitRoomId: null,
          waitSec: 0,
          wanderLeft: 0,
          hkCycleIndex: 0,
          phaseOffset: this.crewById.size * 1.7,
          appearance: personAppearance(member.id),
          facing: 0,
          gait: this.crewById.size * 1.7,
          stride: 0,
        };
        this.crewById.set(member.id, agent);
        this.commitCrewToRoom(agent, targetRoom, cell.x, cell.y, tx, ty, tKey, findPath, true);
      } else {
        agent.parkPose = undefined;
        agent.role = member.role;
        if (agent.waitSec > 0) agent.waitSec -= dt;

        const enRoute = agent.path.length > 0;
        const atDest =
          !enRoute && Math.hypot(agent.targetX - agent.gx, agent.targetY - agent.gy) <= 0.08;
        const roomChanged = agent.commitRoomId !== targetRoom.id;

        if (agent.waitSec <= 0 && canRepathCrew(agent, tKey, enRoute, atDest, roomChanged)) {
          // New station (or first commit) — path there before any wander.
          this.commitCrewToRoom(agent, targetRoom, cell.x, cell.y, tx, ty, tKey, findPath, true);
        } else if (agent.waitSec <= 0 && atDest && agent.path.length === 0) {
          // Dwelling finished (or just arrived with wait already consumed) — wander / HK cycle.
          this.continueCrewIdleOrWander(agent, member, targetRoom, snap, width, height, findPath);
        }
      }

      if (targetRoom.typeId === 'waterslide') {
        const index = parkCrew.get(targetRoom.id) ?? 0;
        parkCrew.set(targetRoom.id, index + 1);
        const post = parkCrewPost(targetRoom, index);
        agent.gx = agent.targetX = post.position.x; agent.gy = agent.targetY = post.position.z;
        agent.z = targetRoom.z; agent.path = []; agent.waitSec = 1;
        agent.commitRoomId = targetRoom.id; agent.facing = post.facing; agent.stride = 0;
        agent.parkPose = { elevation: post.position.y };
        continue;
      }
      if (isPoolCell(snap, agent.gx, agent.gy, agent.z)) {
        const dry = nearestDryCell(snap, agent.gx, agent.gy, agent.z);
        if (!dry) { activeIds.delete(member.id); continue; }
        agent.gx = agent.targetX = dry.x; agent.gy = agent.targetY = dry.y;
        agent.path = []; agent.lastTargetKey = '';
      }
      if (!dryWorkerPath(agent, snap)) {
        agent.path = []; agent.targetX = agent.gx; agent.targetY = agent.gy;
        agent.lastTargetKey = ''; agent.waitSec = 0.75;
      }

      if (agent.waitSec > 0) continue;

      this.stepAlongPath(agent, CREW_SPEED * dt, () => {
        agent!.waitSec = crewIdleSeconds(member.role);
        if (agent!.wanderLeft <= 0) {
          agent!.wanderLeft =
            CREW_ROOM_WANDER_MIN +
            Math.floor(Math.random() * (CREW_ROOM_WANDER_MAX - CREW_ROOM_WANDER_MIN + 1));
        }
      });
    }

    for (const id of [...this.crewById.keys()]) {
      if (!activeIds.has(id)) this.crewById.delete(id);
    }
  }

  /**
   * Resolve the room a crew NPC should occupy for draw + pathing.
   * Prefer sim activeRoomId, then manual assignments (HK cycles the list),
   * then eligible stations / crew cabin so cooks & dealers still appear in drydock.
   */
  private resolveCrewStation(member: StaffMember, snap: SimSnapshot): RoomInstance | undefined {
    if (member.activeRoomId) {
      const active = snap.rooms.find((r) => r.id === member.activeRoomId);
      if (active && active.cells.length > 0) return active;
    }

    const assigned = getAssignedRoomIds(member)
      .map((id) => snap.rooms.find((r) => r.id === id))
      .filter((r): r is RoomInstance => Boolean(r && r.cells.length > 0));

    if (
      (member.role === 'housekeeping' || member.role === 'janitor') &&
      assigned.length > 0
    ) {
      const agent = this.crewById.get(member.id);
      const idx = agent ? agent.hkCycleIndex % assigned.length : 0;
      return assigned[idx] ?? assigned[0];
    }
    if (assigned.length > 0) return assigned[0];

    const eligible = getEligibleRoomsForRole(member.role, snap.rooms).filter((r) => r.cells.length > 0);
    if (eligible.length > 0) {
      // Prefer rooms on the currently viewed deck so drydock staff are visible.
      const onView = eligible.filter((r) => r.z === this.activeDeck);
      return (onView[0] ?? eligible[0])!;
    }

    const cabins = snap.rooms.filter((r) => r.typeId === 'staff_cabin' && r.cells.length > 0);
    if (cabins.length > 0) {
      const onView = cabins.filter((r) => r.z === this.activeDeck);
      return onView[0] ?? cabins[0];
    }
    return undefined;
  }

  private commitCrewToRoom(
    agent: CrewAgent,
    room: RoomInstance,
    cellX: number,
    cellY: number,
    tx: number,
    ty: number,
    tKey: string,
    findPath: TilePathFinder | undefined,
    resetWander: boolean
  ): void {
    agent.lastTargetKey = tKey;
    agent.commitRoomId = room.id;
    agent.z = room.z;
    agent.targetX = tx;
    agent.targetY = ty;
    agent.waitSec = 0;
    if (resetWander) {
      agent.wanderLeft =
        CREW_ROOM_WANDER_MIN +
        Math.floor(Math.random() * (CREW_ROOM_WANDER_MAX - CREW_ROOM_WANDER_MIN + 1));
    }
    agent.path = findPath
      ? findPath(agent.gx, agent.gy, cellX, cellY, room.z).map((pt, idx, arr) =>
          idx === arr.length - 1 ? { x: tx, y: ty } : { x: pt.x, y: pt.y }
        )
      : [{ x: tx, y: ty }];
    // An unreachable path must never teleport a worker through walls or into water.
    if (agent.path.length === 0) {
      if (Math.hypot(agent.gx - tx, agent.gy - ty) <= 0.08) agent.waitSec = crewIdleSeconds(agent.role);
      else { agent.lastTargetKey = ''; agent.waitSec = 0.75; }
    }
  }

  private continueCrewIdleOrWander(
    agent: CrewAgent,
    member: StaffMember,
    targetRoom: RoomInstance,
    snap: SimSnapshot,
    width: number,
    height: number,
    findPath: TilePathFinder | undefined
  ): void {
    if (targetRoom.typeId === 'swimming_pool') {
      const posts = poolEdgeCells(targetRoom, snap);
      if (!posts.length) return;
      const post = pickRoomCell({ ...targetRoom, cells: posts }, agent.gx, agent.gy);
      agent.targetX = post.x; agent.targetY = post.y;
      this.applyPath(agent, post.x, post.y, findPath);
      agent.waitSec = agent.path.length ? 0 : crewIdleSeconds(agent.role);
      return;
    }
    // Housekeeping with multi-room coverage and no sticky activeRoomId: after finishing
    // wanders in one cabin, advance to the next assigned cabin so they path between rooms.
    if (member.role === 'housekeeping' && !member.activeRoomId) {
      const ids = getAssignedRoomIds(member).filter((id) =>
        snap.rooms.some((r) => r.id === id && r.cells.length > 0)
      );
      if (ids.length > 1 && agent.wanderLeft <= 0) {
        agent.hkCycleIndex = (agent.hkCycleIndex + 1) % ids.length;
        agent.lastTargetKey = '';
        agent.commitRoomId = null;
        agent.wanderLeft =
          CREW_ROOM_WANDER_MIN +
          Math.floor(Math.random() * (CREW_ROOM_WANDER_MAX - CREW_ROOM_WANDER_MIN + 1));
        return;
      }
    }

    if (agent.wanderLeft > 0 && targetRoom.cells.length > 0) {
      agent.wanderLeft -= 1;
      this.setAgentPathToRoomCell(agent, targetRoom, width, height, findPath);
      return;
    }

    // Restart wander loop inside the committed room (cleaning feel / pacing).
    agent.wanderLeft =
      CREW_ROOM_WANDER_MIN +
      Math.floor(Math.random() * (CREW_ROOM_WANDER_MAX - CREW_ROOM_WANDER_MIN + 1));
    this.setAgentPathToRoomCell(agent, targetRoom, width, height, findPath);
  }

  private setAgentPathToRoomCell(
    agent: { gx: number; gy: number; z: number; targetX: number; targetY: number; path: { x: number; y: number }[] },
    room: RoomInstance,
    width: number,
    height: number,
    findPath: TilePathFinder | undefined
  ): void {
    const cell = pickRoomCell(room, agent.gx, agent.gy);
    const tx = clamp(cell.x + (Math.random() - 0.5) * 0.45, 0.1, width - 0.9);
    const ty = clamp(cell.y + (Math.random() - 0.5) * 0.45, 0.1, height - 0.9);
    agent.targetX = tx;
    agent.targetY = ty;
    agent.z = room.z;
    this.applyPath(agent, cell.x, cell.y, findPath);
  }

  private applyPath(
    agent: { gx: number; gy: number; z: number; targetX: number; targetY: number; path: { x: number; y: number }[]; swimwear?: boolean },
    tileX: number,
    tileY: number,
    findPath: TilePathFinder | undefined
  ): void {
    if (findPath) {
      const tiles = findPath(agent.gx, agent.gy, tileX, tileY, agent.z, agent.swimwear ?? false);
      if (tiles.length === 0) {
        // Unreachable — stay put rather than clip through walls.
        agent.path = [];
        return;
      }
      agent.path = tiles.map((pt, idx) =>
        idx === tiles.length - 1 ? { x: agent.targetX, y: agent.targetY } : { x: pt.x, y: pt.y }
      );
    } else {
      agent.path = [{ x: agent.targetX, y: agent.targetY }];
    }
  }

  private stepAlongPath(
    agent: AgentPresentation & { gx: number; gy: number; targetX: number; targetY: number; path: { x: number; y: number }[] },
    stepBudget: number,
    onArrive: () => void
  ): void {
    if (stepBudget <= 0) return;
    if (!agent.path.length && Math.hypot(agent.targetX - agent.gx, agent.targetY - agent.gy) > 0.08) return;
    const wp = agent.path.length > 0 ? agent.path[0] : { x: agent.targetX, y: agent.targetY };
    const dx = wp.x - agent.gx;
    const dy = wp.y - agent.gy;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.08) {
      agent.gx = wp.x;
      agent.gy = wp.y;
      if (agent.path.length > 0) agent.path.shift();
      if (agent.path.length === 0) onArrive();
    } else {
      const step = Math.min(dist, stepBudget);
      agent.gx += (dx / dist) * step;
      agent.gy += (dy / dist) * step;
      agent.gait += step * 10.5;
    }
  }
}

function canRepathCrew(
  agent: CrewAgent,
  tKey: string,
  enRoute: boolean,
  atDest: boolean,
  roomChanged: boolean
): boolean {
  if (agent.lastTargetKey === tKey) return false;
  // Finish the current path / dwell before accepting a new room (kills vibrate/oscillate).
  if (enRoute && agent.commitRoomId && !roomChanged) return false;
  if (enRoute && !atDest && agent.commitRoomId && roomChanged) {
    // Allow room switch only when idle/arrived — commit blocks mid-path thrash.
    return false;
  }
  return !enRoute || atDest || !agent.commitRoomId;
}

function crewIdleSeconds(role: StaffRole): number {
  if (role === 'housekeeping') return 2.4 + Math.random() * 1.8;
  if (role === 'janitor') return 1.8 + Math.random() * 1.4;
  if (role === 'mechanic') return 1.6 + Math.random() * 1.2;
  return 1.3 + Math.random() * 1.6;
}

/** Prefer a cell away from the agent's current tile so wander is visible. */
function pickRoomCell(
  room: RoomInstance,
  fromX?: number,
  fromY?: number
): { x: number; y: number } {
  const cells = room.cells;
  if (cells.length === 1) return cells[0];
  if (fromX == null || fromY == null) {
    return cells[Math.floor(Math.random() * cells.length)];
  }
  let best = cells[0];
  let bestScore = -1;
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    const dist = Math.hypot(c.x + 0.5 - fromX, c.y + 0.5 - fromY);
    const score = dist + Math.random() * 0.35;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  // Occasionally still pick purely random for variety.
  if (Math.random() < 0.25) return cells[Math.floor(Math.random() * cells.length)];
  return best;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function isPoolCell(snap: SimSnapshot, x: number, y: number, z: number): boolean {
  const gx = Math.round(x), gy = Math.round(y);
  return snap.rooms.some(r => r.z === z && r.typeId === 'swimming_pool' && r.cells.some(c => c.x === gx && c.y === gy));
}

function poolEdgeCells(pool: RoomInstance, snap: SimSnapshot): { x: number; y: number }[] {
  const blocked = parkPathBlockers(snap.rooms, true).get(pool.z), width = deckWidth(snap.hullWidth, snap.deckCount, pool.z);
  const cells = new Map<string, { x: number; y: number }>();
  for (const cell of pool.cells) for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
    const x = cell.x + dx, y = cell.y + dy, key = `${x},${y}`;
    if (x >= 0 && x < width && y >= 0 && y < snap.hullHeight && !blocked?.has(key)) cells.set(key, { x, y });
  }
  return [...cells.values()];
}

function nearestDryCell(snap: SimSnapshot, fromX: number, fromY: number, z: number): { x: number; y: number } | undefined {
  const blocked = parkPathBlockers(snap.rooms, true).get(z);
  let best: { x: number; y: number } | undefined, distance = Infinity;
  for (let x = 0; x < deckWidth(snap.hullWidth, snap.deckCount, z); x++) for (let y = 0; y < snap.hullHeight; y++) {
    const score = Math.hypot(x - fromX, y - fromY);
    if (!blocked?.has(`${x},${y}`) && score < distance) { best = { x, y }; distance = score; }
  }
  return best;
}

function dryWorkerPath(agent: CrewAgent, snap: SimSnapshot): boolean {
  let x = agent.gx, y = agent.gy;
  for (const point of agent.path) {
    const steps = Math.max(1, Math.ceil(Math.hypot(point.x - x, point.y - y) / 0.2));
    for (let step = 1; step <= steps; step++) {
      if (isPoolCell(snap, x + (point.x - x) * step / steps, y + (point.y - y) * step / steps, agent.z)) return false;
    }
    x = point.x; y = point.y;
  }
  return true;
}

/** Boarding gangway on deck 0; otherwise a player stair on that deck, else fall back to gangway/deck 0. */
function accessCellForDeck(
  snap: SimSnapshot,
  z: number
): { x: number; y: number; z: number } {
  const gw = { x: gangwayX(snap.hullWidth, snap.deckCount, z), y: 0 };
  if (z === 0) return { x: gw.x, y: gw.y, z: 0 };
  const stairs = snap.hallwayReport.stairCells.filter((s) => s.z === z);
  if (stairs.length > 0) {
    const pick = stairs[Math.floor(Math.random() * stairs.length)];
    return { x: pick.x, y: pick.y, z };
  }
  // Empty upper deck mid-bow shaft (legacy walkable seed) before stairs are placed.
  const parks = snap.rooms.filter(r => r.z === z && r.typeId === 'waterslide');
  const occupied = new Set(snap.rooms.filter(r => r.z === z && (r.typeId === 'waterslide' || r.typeId === 'swimming_pool'))
    .flatMap(r => r.cells.map(c => `${c.x},${c.y}`)));
  if (occupied.has(`${gw.x},${gw.y}`)) {
    const park = parks.find(r => r.cells.some(c => c.x === gw.x && c.y === gw.y));
    const gate = park ? parkEntryCell(park) : gw;
    let best = { x: gw.x, y: gw.y, z }, distance = Infinity;
    for (let x = 0; x < deckWidth(snap.hullWidth, snap.deckCount, z); x++) for (let y = 0; y < snap.hullHeight; y++) {
      const score = Math.abs(x - gate.x) + Math.abs(y - gate.y);
      if (!occupied.has(`${x},${y}`) && score < distance) { best = { x, y, z }; distance = score; }
    }
    return best;
  }
  return { x: gw.x, y: gw.y, z };
}
