/**
 * Staff eligibility, housekeeping weight budget, janitor cell budget,
 * and cabin size-fit helpers.
 */

import {
  CABIN_IDEAL_CELLS,
  CABIN_SIZE_PENALTY,
  HOUSEKEEPING_BUDGET,
  HOUSEKEEPING_CABIN_WEIGHT,
  JANITOR_CELL_BUDGET,
  ROOM_CATALOG,
  STAFF_ROLE_INFO,
} from '@/sim/data/catalog';
import {
  CabinSizeFit,
  LegacyStaffRole,
  RoomCategory,
  RoomInstance,
  RoomTypeId,
  StaffMember,
  StaffRole,
} from '@/sim/types';

export type CabinSizeFitInfo = {
  fit: CabinSizeFit;
  ideal: number;
  cells: number;
  /** cells − ideal (negative = cramped, positive = oversized). */
  delta: number;
  cellsOff: number;
  /** Happiness target drag from this cabin while occupied (0 when ideal). */
  happyDrag: number;
  /** Ticket fare quality mult for this cabin's berths (1 when ideal). */
  fareMult: number;
  /** Onboard cabin spend mult (1 when ideal / no cabin spend). */
  spendMult: number;
  /** Player-facing sailing penalty copy (null when ideal). */
  hint: string | null;
};

const PASSENGER_CABIN_IDS: RoomTypeId[] = ['bunk', 'cabin', 'deluxe_cabin'];

/** Categories janitors may cover (food / entertainment / utility; toilets included). */
const JANITOR_CATEGORIES: ReadonlySet<RoomCategory> = new Set(['food', 'fun', 'utility']);

/**
 * Canonical role → room-type assignment matrix (chips + smart dispatch).
 * Keep in sync with ROOM_CATALOG preferredRole / operatingRoles.
 * Janitor eligibility is category-based via `isJanitorEligibleRoom` (not this list alone).
 */
export const ROLE_ELIGIBLE_ROOM_TYPES: Record<StaffRole, readonly RoomTypeId[]> = {
  housekeeping: ['bunk', 'cabin', 'deluxe_cabin'],
  janitor: ['toilet'],
  short_order_cook: ['snack', 'buffet'],
  bartender: ['cocktail_bar', 'pool'],
  chef: ['restaurant'],
  waiter: ['restaurant'],
  dealer: ['slots', 'blackjack'],
  medic: ['medbay'],
  entertainer: ['show_lounge', 'theater', 'waterslide'],
  builder: [],
  mechanic: [],
};

export function isPassengerCabin(typeId: RoomTypeId): boolean {
  return PASSENGER_CABIN_IDS.includes(typeId);
}

/**
 * Rooms guests may walk into / idle in. Crew Cabins and the Brig are crew-only;
 * Medical Bay stays guest-accessible.
 */
export function isPassengerAccessibleRoom(typeId: RoomTypeId): boolean {
  if (typeId === 'staff_cabin' || typeId === 'brig') return false;
  const category = ROOM_CATALOG[typeId]?.category;
  if (category === 'ops' && typeId !== 'medbay') return false;
  return true;
}

export function filterPassengerAccessibleRooms(
  rooms: readonly RoomInstance[]
): RoomInstance[] {
  return rooms.filter((room) => isPassengerAccessibleRoom(room.typeId));
}

/** Crew cabins never generate dirt / cleanliness decay. */
export function isCrewCabin(typeId: RoomTypeId): boolean {
  return typeId === 'staff_cabin';
}

/** Food, entertainment (fun), and utility rooms — including toilets. Not passenger/crew cabins. */
export function isJanitorEligibleRoom(room: Pick<RoomInstance, 'typeId'>): boolean {
  if (isPassengerCabin(room.typeId) || isCrewCabin(room.typeId)) return false;
  return JANITOR_CATEGORIES.has(ROOM_CATALOG[room.typeId].category);
}

export function housekeepingWeightForRoom(typeId: RoomTypeId): number {
  return HOUSEKEEPING_CABIN_WEIGHT[typeId] ?? 0;
}

/** Janitor coverage cost = room footprint in cells. */
export function janitorCellCostForRoom(room: Pick<RoomInstance, 'cells'>): number {
  return Math.max(1, room.cells.length);
}

export function getCabinIdealCells(typeId: RoomTypeId): number | null {
  return CABIN_IDEAL_CELLS[typeId] ?? null;
}

/**
 * Cabin size-fit vs catalog ideal. Placement stays allowed when off;
 * sailing applies happyDrag / fareMult / spendMult while passengers occupy the cabin.
 */
export function getCabinSizeFit(room: RoomInstance): CabinSizeFitInfo | null {
  if (!isPassengerCabin(room.typeId)) return null;
  const ideal = getCabinIdealCells(room.typeId) ?? ROOM_CATALOG[room.typeId].minCells;
  const cells = room.cells.length;
  const delta = cells - ideal;
  if (delta === 0) {
    return {
      fit: 'ideal',
      ideal,
      cells,
      delta: 0,
      cellsOff: 0,
      happyDrag: 0,
      fareMult: 1,
      spendMult: 1,
      hint: null,
    };
  }

  const cellsOff = Math.abs(delta);
  const p = CABIN_SIZE_PENALTY;
  const perHappy = delta < 0 ? p.undersizeHappyPerCell : p.oversizeHappyPerCell;
  const happyDrag = Math.min(p.happyDragPerCabinCap, cellsOff * perHappy);
  const fareMult = Math.max(p.fareMultFloor, 1 - cellsOff * p.fareMultPerCellOff);
  const spendMult = Math.max(p.spendMultFloor, 1 - cellsOff * p.spendMultPerCellOff);
  const label = ROOM_CATALOG[room.typeId].shortLabel;
  const shape = delta < 0 ? 'cramped' : 'oversized';
  const farePct = Math.round((1 - fareMult) * 100);
  const spendPct = Math.round((1 - spendMult) * 100);
  const spendNote =
    ROOM_CATALOG[room.typeId].spendPerGuest > 0
      ? ` · cabin spend −${spendPct}%`
      : '';

  return {
    fit: 'off',
    ideal,
    cells,
    delta,
    cellsOff,
    happyDrag,
    fareMult,
    spendMult,
    hint: `Odd size (${shape}): ${cells} cell${cells === 1 ? '' : 's'} vs ideal ${ideal} for ${label}. While sailing: fare −${farePct}%${spendNote}, happiness drag.`,
  };
}

/** Ship-wide happiness target drag from occupied oddly sized cabins (capped). */
export function sumCabinSizeHappyDrag(
  rooms: readonly RoomInstance[],
  passengersAboard: number
): number {
  if (passengersAboard <= 0) return 0;
  let sum = 0;
  for (const room of rooms) {
    const fit = getCabinSizeFit(room);
    if (fit?.fit === 'off') sum += fit.happyDrag;
  }
  return Math.min(CABIN_SIZE_PENALTY.shipHappyCap, sum);
}

export function getAssignedRoomIds(member: StaffMember): string[] {
  if (member.role === 'housekeeping' || member.role === 'janitor') {
    return member.assignedRoomIds?.length ? [...member.assignedRoomIds] : [];
  }
  if (member.assignedRoomId) return [member.assignedRoomId];
  return member.assignedRoomIds?.length ? [...member.assignedRoomIds] : [];
}

export function isStaffAssignedToRoom(member: StaffMember, roomId: string): boolean {
  return getAssignedRoomIds(member).includes(roomId);
}

export function housekeepingWeightUsed(
  member: StaffMember,
  rooms: readonly RoomInstance[]
): number {
  let used = 0;
  for (const id of getAssignedRoomIds(member)) {
    const room = rooms.find((r) => r.id === id);
    if (room) used += housekeepingWeightForRoom(room.typeId);
  }
  return used;
}

export function housekeepingBudgetRemaining(
  member: StaffMember,
  rooms: readonly RoomInstance[]
): number {
  return Math.max(0, HOUSEKEEPING_BUDGET - housekeepingWeightUsed(member, rooms));
}

export function janitorCellsUsed(
  member: StaffMember,
  rooms: readonly RoomInstance[]
): number {
  let used = 0;
  for (const id of getAssignedRoomIds(member)) {
    const room = rooms.find((r) => r.id === id);
    if (room) used += janitorCellCostForRoom(room);
  }
  return used;
}

export function janitorBudgetRemaining(
  member: StaffMember,
  rooms: readonly RoomInstance[]
): number {
  return Math.max(0, JANITOR_CELL_BUDGET - janitorCellsUsed(member, rooms));
}

/** Map legacy save role ids onto current StaffRole values. */
export function normalizeStaffRole(raw: string | undefined | null): StaffRole {
  if (raw === 'busboy') return 'short_order_cook';
  if (raw && raw in STAFF_ROLE_INFO) return raw as StaffRole;
  return 'janitor';
}

/** Rooms a role may be stationed to (chip list — no all-rooms dump). */
export function getEligibleRoomsForRole(
  role: StaffRole,
  rooms: readonly RoomInstance[]
): RoomInstance[] {
  if (role === 'janitor') {
    return rooms.filter((r) => isJanitorEligibleRoom(r));
  }
  if (role === 'mechanic') {
    return rooms.filter((r) => {
      const category = ROOM_CATALOG[r.typeId].category;
      return category !== 'cabin' && category !== 'hallway' && r.typeId !== 'staff_cabin';
    });
  }
  if (role === 'builder') return [];
  const allowed = new Set(ROLE_ELIGIBLE_ROOM_TYPES[role] ?? []);
  return rooms.filter((r) => allowed.has(r.typeId));
}

export function eligibleAssignmentHint(role: StaffRole, eligibleCount: number): string {
  const label = STAFF_ROLE_INFO[role].label;
  if (eligibleCount <= 0) {
    switch (role) {
      case 'housekeeping':
        return `${label}: zone Passenger Cabins to assign coverage.`;
      case 'janitor':
        return `${label}: zone food, entertainment, or toilets/utility to assign.`;
      case 'short_order_cook':
        return `${label}: zone Snack Bar / Buffet to assign.`;
      case 'bartender':
        return `${label}: zone a Cocktail Bar or Pool to assign.`;
      case 'entertainer':
        return `${label}: zone a Show Lounge or Grand Theater to assign.`;
      case 'mechanic':
        return `${label}: build a service room to maintain.`;
      case 'builder':
        return `${label}: global Drydock role — no room station needed.`;
      case 'chef':
      case 'waiter':
        return `${label}: zone a Michelin Restaurant to assign.`;
      case 'dealer':
        return `${label}: zone Slots / Blackjack to assign.`;
      case 'medic':
        return `${label}: zone a Medical Bay to assign.`;
      default:
        return `${label}: no eligible rooms yet.`;
    }
  }
  if (role === 'housekeeping') {
    return `Can cover passenger cabins (budget ${HOUSEKEEPING_BUDGET}: Single ${HOUSEKEEPING_CABIN_WEIGHT.bunk} · Double ${HOUSEKEEPING_CABIN_WEIGHT.cabin} · Deluxe ${HOUSEKEEPING_CABIN_WEIGHT.deluxe_cabin}). ${eligibleCount} cabin${eligibleCount === 1 ? '' : 's'} available.`;
  }
  if (role === 'janitor') {
    return `Can cover food / entertainment / utility (budget ${JANITOR_CELL_BUDGET} cells by room size). ${eligibleCount} room${eligibleCount === 1 ? '' : 's'} available.`;
  }
  if (role === 'short_order_cook') {
    return `Can be assigned to ${eligibleCount} snack/buffet room${eligibleCount === 1 ? '' : 's'}.`;
  }
  if (role === 'bartender') {
    return `Can be assigned to ${eligibleCount} cocktail bar or pool${eligibleCount === 1 ? '' : 's'}.`;
  }
  if (role === 'entertainer') {
    return `Can cover ${eligibleCount} show room${eligibleCount === 1 ? '' : 's'} or waterslide parks. The first park crew member takes the tower; others cover the runouts.`;
  }
  if (role === 'mechanic') {
    return `Can maintain ${eligibleCount} service room${eligibleCount === 1 ? '' : 's'} and auto-prioritizes breakdowns.`;
  }
  return `Can be assigned to ${eligibleCount} eligible room${eligibleCount === 1 ? '' : 's'}.`;
}

/** Passenger cabins with no housekeeping weight covering them. */
export function getUncoveredCabinIds(
  rooms: readonly RoomInstance[],
  staff: readonly StaffMember[]
): Set<string> {
  const covered = new Set<string>();
  for (const m of staff) {
    if (m.role !== 'housekeeping') continue;
    for (const id of getAssignedRoomIds(m)) covered.add(id);
  }
  const uncovered = new Set<string>();
  for (const r of rooms) {
    if (!isPassengerCabin(r.typeId)) continue;
    if (!covered.has(r.id)) uncovered.add(r.id);
  }
  return uncovered;
}

/** Janitor-eligible rooms with no janitor cell coverage assigned. */
export function getUncoveredJanitorRoomIds(
  rooms: readonly RoomInstance[],
  staff: readonly StaffMember[]
): Set<string> {
  const covered = new Set<string>();
  for (const m of staff) {
    if (m.role !== 'janitor') continue;
    for (const id of getAssignedRoomIds(m)) covered.add(id);
  }
  const uncovered = new Set<string>();
  for (const r of rooms) {
    if (!isJanitorEligibleRoom(r)) continue;
    if (!covered.has(r.id)) uncovered.add(r.id);
  }
  return uncovered;
}

export function normalizeStaffMember(
  raw: StaffMember & { role?: LegacyStaffRole | string }
): StaffMember {
  const role = normalizeStaffRole(raw.role);
  const ids = Array.isArray(raw.assignedRoomIds) ? [...raw.assignedRoomIds] : [];
  if (raw.assignedRoomId && !ids.includes(raw.assignedRoomId)) {
    ids.unshift(raw.assignedRoomId);
  }
  const multiCover = role === 'housekeeping' || role === 'janitor';
  const assignedRoomId = multiCover
    ? ids[0] ?? null
    : raw.assignedRoomId ?? ids[0] ?? null;
  const wagePerDay =
    typeof raw.wagePerDay === 'number' && Number.isFinite(raw.wagePerDay)
      ? raw.wagePerDay
      : typeof raw.wagePerLeg === 'number'
        ? raw.wagePerLeg
        : STAFF_ROLE_INFO[role].wagePerDay;
  return {
    ...raw,
    role,
    wagePerDay,
    assignedRoomId,
    assignedRoomIds: multiCover ? ids : assignedRoomId ? [assignedRoomId] : [],
  };
}
