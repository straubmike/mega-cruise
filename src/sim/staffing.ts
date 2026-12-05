/**
 * Staff eligibility, housekeeping weight budget, and soft cabin size-fit helpers.
 */

import {
  CABIN_IDEAL_CELLS,
  HOUSEKEEPING_BUDGET,
  HOUSEKEEPING_CABIN_WEIGHT,
  ROOM_CATALOG,
  STAFF_ROLE_INFO,
} from '@/sim/data/catalog';
import {
  CabinSizeFit,
  LegacyStaffRole,
  RoomInstance,
  RoomTypeId,
  StaffMember,
  StaffRole,
} from '@/sim/types';

const PASSENGER_CABIN_IDS: RoomTypeId[] = ['bunk', 'cabin', 'deluxe_cabin'];

/**
 * Canonical role → room-type assignment matrix (chips + smart dispatch).
 * Keep in sync with ROOM_CATALOG preferredRole / operatingRoles.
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
  entertainer: ['show_lounge', 'theater'],
  builder: [],
  mechanic: [],
};

export function isPassengerCabin(typeId: RoomTypeId): boolean {
  return PASSENGER_CABIN_IDS.includes(typeId);
}

export function housekeepingWeightForRoom(typeId: RoomTypeId): number {
  return HOUSEKEEPING_CABIN_WEIGHT[typeId] ?? 0;
}

export function getCabinIdealCells(typeId: RoomTypeId): number | null {
  return CABIN_IDEAL_CELLS[typeId] ?? null;
}

/** Soft size-fit: ideal when footprint matches catalog ideal; otherwise off (hint only). */
export function getCabinSizeFit(room: RoomInstance): {
  fit: CabinSizeFit;
  ideal: number;
  cells: number;
  hint: string | null;
} | null {
  if (!isPassengerCabin(room.typeId)) return null;
  const ideal = getCabinIdealCells(room.typeId) ?? ROOM_CATALOG[room.typeId].minCells;
  const cells = room.cells.length;
  if (cells === ideal) {
    return { fit: 'ideal', ideal, cells, hint: null };
  }
  const label = ROOM_CATALOG[room.typeId].shortLabel;
  return {
    fit: 'off',
    ideal,
    cells,
    hint: `Size soft-fit: ${cells} cell${cells === 1 ? '' : 's'} (ideal ${ideal} for ${label}). Guests notice — resize when you can.`,
  };
}

export function getAssignedRoomIds(member: StaffMember): string[] {
  if (member.role === 'housekeeping') {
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
    // Toilets + any future utility rooms
    return rooms.filter((r) => {
      const cat = ROOM_CATALOG[r.typeId].category;
      return r.typeId === 'toilet' || cat === 'utility';
    });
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
        return `${label}: zone Toilets / utility to assign.`;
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
    return `Can be assigned to ${eligibleCount} toilet/utility room${eligibleCount === 1 ? '' : 's'}.`;
  }
  if (role === 'short_order_cook') {
    return `Can be assigned to ${eligibleCount} snack/buffet room${eligibleCount === 1 ? '' : 's'}.`;
  }
  if (role === 'bartender') {
    return `Can be assigned to ${eligibleCount} cocktail bar or pool${eligibleCount === 1 ? '' : 's'}.`;
  }
  if (role === 'entertainer') {
    return `Can perform in ${eligibleCount} show room${eligibleCount === 1 ? '' : 's'}.`;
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

export function normalizeStaffMember(
  raw: StaffMember & { role?: LegacyStaffRole | string }
): StaffMember {
  const role = normalizeStaffRole(raw.role);
  const ids = Array.isArray(raw.assignedRoomIds) ? [...raw.assignedRoomIds] : [];
  if (raw.assignedRoomId && !ids.includes(raw.assignedRoomId)) {
    ids.unshift(raw.assignedRoomId);
  }
  const assignedRoomId =
    role === 'housekeeping' ? ids[0] ?? null : raw.assignedRoomId ?? ids[0] ?? null;
  return {
    ...raw,
    role,
    assignedRoomId,
    assignedRoomIds: role === 'housekeeping' ? ids : assignedRoomId ? [assignedRoomId] : [],
  };
}
