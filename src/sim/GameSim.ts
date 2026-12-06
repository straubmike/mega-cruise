import { ACHIEVEMENT_CATALOG } from '@/sim/data/achievements';
import { computeDeckOverlayData } from '@/sim/DeckOverlays';
import {
  CABIN_SIZE_PENALTY,
  CRUISE_LENGTHS,
  HOUSEKEEPING_BUDGET,
  JANITOR_CELL_BUDGET,
  PROGRESSION_TIERS,
  ROOM_CATALOG,
  SHIP_CLASSES,
  STAFF_NAME_POOL,
  STAFF_ROLE_INFO,
  isRoomTooSmall,
  staffBunksForRoom,
  TECH_CATALOG,
} from '@/sim/data/catalog';
import { FLAG_CATALOG } from '@/sim/data/flags';
import { EVENT_CATALOG } from '@/sim/data/events';
import { getPortById, PORT_CATALOG } from '@/sim/data/ports';
import { LOAN_OFFERS, resolveSavedHullWidth, VESSEL_CLASSES } from '@/sim/data/vessels';
import { computeOpsSatisfaction } from '@/sim/opsSatisfaction';
import {
  getAssignedRoomIds,
  getCabinSizeFit,
  getEligibleRoomsForRole,
  getUncoveredCabinIds,
  getUncoveredJanitorRoomIds,
  housekeepingBudgetRemaining,
  housekeepingWeightForRoom,
  isCrewCabin,
  isJanitorEligibleRoom,
  isPassengerCabin,
  isStaffAssignedToRoom,
  janitorBudgetRemaining,
  janitorCellCostForRoom,
  normalizeStaffMember,
  sumCabinSizeHappyDrag,
} from '@/sim/staffing';
import {
  ActiveEvent,
  CruiseLengthId,
  EventChoiceDef,
  EventDef,
  FlagId,
  HallwayReport,
  LogEntry,
  MilestoneProgress,
  OwnedShip,
  PassengerStats,
  PlacementRotation,
  PortDef,
  ProgressionTier,
  ProjectedVoyagePL,
  RoomEnvInfo,
  RoomInstance,
  RoomStaffingInfo,
  RoomTypeId,
  SimSnapshot,
  StaffMember,
  StaffRole,
  TechId,
  VesselClassId,
  VoyagePhase,
  VoyageSummary,
} from '@/sim/types';

export interface DeckSyncCallbacks {
  onResizeFootprint: (width: number, height: number) => void;
  onAddDeck: () => void;
  onRoomsChanged?: () => void;
  /** True when any wall sits between two cells inside the rect (perimeter/border walls OK). */
  hasInteriorWallInRect?: (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    z: number
  ) => boolean;
  /** Wall checker used by Noise / Hygiene / Ocean View field solver. */
  hasWall?: (x: number, y: number, edge: 0 | 1 | 2 | 3, z: number) => boolean;
  /** True when neighboring cells are separated by a wall (blocks room merge). */
  hasWallBetween?: (x: number, y: number, nx: number, ny: number, z: number) => boolean;
  /** Wall-aware BFS from Boarding Gangway / player stairs across empty hallway tiles. */
  evaluateHallwayConnectivity?: (
    roomsOnDeck: { id: string; cells: { x: number; y: number }[] }[],
    z: number
  ) => {
    gangway: { x: number; y: number };
    reachableHallwayKeys: Set<string>;
    connectedRoomIds: string[];
    disconnectedRoomIds: string[];
  };
  /** Player stairs + boarding gangway reserved cells (rooms cannot occupy). */
  isReservedAccessCell?: (x: number, y: number, z: number) => boolean;
  /** All player stair cells for hallway / spawn reporting. */
  listStairCells?: () => { x: number; y: number; z: number }[];
  /** Optional persistence hook triggered after state-changing Drydock/Voyage actions. */
  onSaveRequested?: () => void;
  /**
   * Wipe walls/doors/stairs (and deck cell room tags) after commissioning a new vessel
   * so old layout cannot sit on the new gangway/footprint.
   */
  onClearLayout?: () => void;
  /** Archive the outgoing layout before changing the active ship. */
  onShipChanging?: (shipId: string) => void;
  /** Restore the incoming layout and move rendering/input to its berth. */
  onShipChanged?: (ship: OwnedShip) => void;
}

type Listener = (snapshot: SimSnapshot) => void;

export class GameSim {
  private phase: VoyagePhase = 'drydock';
  private voyageNumber = 0;
  private funds = 10000;
  private debtBalance = 0;
  private debtPaymentPerDay = 0;
  private reputation = 5;
  /** Completed voyages. Builders only earn their drydock discount after one. */
  private sailedVoyages = 0;
  private vesselClassId: VesselClassId = 'coastal_bucket';
  private activeShipId = 'ship-1';
  private activeBerth = 0;
  private nextShipSeq = 2;
  private inactiveShips = new Map<string, OwnedShip>();
  private hullWidth = VESSEL_CLASSES.coastal_bucket.baseWidth;
  private hullHeight = VESSEL_CLASSES.coastal_bucket.baseHeight;
  private deckCount = VESSEL_CLASSES.coastal_bucket.baseDecks;
  private completedMilestones = new Set<string>();
  private unlockedAchievements = new Set<string>();
  private latestAchievement: { id: string; title: string; icon: string; rewardFunds: number; seq: number } | null = null;
  private achievementSeq = 0;
  private totalLoansTaken = 0;
  private survivedOutbreak = false;
  private passengers = 0;
  private stats: PassengerStats = {
    happiness: 78,
    hunger: 82,
    boredom: 76,
    health: 88,
  };

  private rooms: RoomInstance[] = [];
  private staff: StaffMember[] = [];
  private unlockedTech = new Set<TechId>();
  /** Retained for fleet save compatibility; legacy hull-refit menu removed by economy v2. */
  private completedRefits = new Set<string>();
  private smartManagerEnabled = false;
  /**
   * Best-fit auto stations locked at voyage start for unassigned crew.
   * Prevents per-tick retarget thrash (1–2 frame "cleaning" teleports).
   */
  private voyageDispatchLock = new Map<string, string>();

  private selectedRoute: string[] = ['bait_bay'];
  private currentLegIndex = 0;
  private legElapsedSec = 0;
  private cruiseDay = 1;
  private selectedCruiseLength: CruiseLengthId = 'day_trip';
  private unlockedCruiseLengths = new Set<CruiseLengthId>(['day_trip']);
  private isPerpetualVoyage = false;
  private speed: 0 | 1 | 2 = 1;

  private activeFlag: FlagId = 'domestic';
  private ownedFlags = new Set<FlagId>(['domestic']);
  private maritimeHeat = 0;
  private wasInIntlWaters = false;

  private activeEvent: ActiveEvent | null = null;
  private lastSummary: VoyageSummary | null = null;
  private voyageHistory: VoyageSummary[] = [];
  private logs: LogEntry[] = [];
  private nextLogId = 1;
  private nextRoomSeq = 1;
  private nextStaffSeq = 1;

  private flags = new Set<string>();
  private queuedEventIds: string[] = [];
  private firedEventIdsThisVoyage = new Set<string>();
  private firedOneTimeEvents = new Set<string>();
  private legEventCheckpoints: number[] = [];

  // Running tallies for the current voyage debrief
  private voyageTicketRev = 0;
  private voyageOnboardRev = 0;
  private voyageMicroTips = 0;
  private voyageEventFunds = 0;
  private voyagePortFees = 0;
  private voyageRoomUpkeep = 0;
  private voyageStaffWages = 0;
  private voyageLoanPayments = 0;
  private voyageEventsFaced: string[] = [];
  private voyageStatSamples = 0;
  private voyageHappySum = 0;
  private voyageHungerSum = 0;
  private voyageBoredomSum = 0;
  private voyageHealthSum = 0;
  private voyageClogsCount = 0;
  private drydockTickAccumSec = 0;

  private listeners = new Set<Listener>();

  constructor(private readonly deckCallbacks: DeckSyncCallbacks) {
    this.syncTierUnlocks(false);
    this.seedStarterShip();
  }

  /** Call whenever walls change on the deck so hallway connectivity & overlays refresh live. */
  notifyLayoutChanged(): void {
    this.deckCallbacks.onSaveRequested?.();
    this.emit();
  }

  /** Computes Ocean View fare bonus, Noise dB, and Hygiene/Smell across every deck. */
  computeAllRoomEnv(): Record<string, RoomEnvInfo> {
    const out: Record<string, RoomEnvInfo> = {};
    const wallFn = this.deckCallbacks.hasWall ?? (() => false);
    const stairs = this.deckCallbacks.listStairCells?.() ?? [];
    for (let z = 0; z < this.deckCount; z++) {
      const roomsOnDeck = this.rooms.filter((r) => r.z === z);
      const accessCells = stairs.filter((s) => s.z === z).map((s) => ({ x: s.x, y: s.y }));
      if (z === 0) {
        const gw = this.getGangwayCell();
        if (!accessCells.some((c) => c.x === gw.x && c.y === gw.y)) accessCells.push(gw);
      }
      const data = computeDeckOverlayData(
        this.getDeckWidth(z),
        this.hullHeight,
        z,
        roomsOnDeck,
        wallFn,
        accessCells
      );
      Object.assign(out, data.roomEnv);
    }
    return out;
  }

  exportSaveData(): Record<string, unknown> {
    return {
      v: 1,
      activeShipId: this.activeShipId,
      activeBerth: this.activeBerth,
      nextShipSeq: this.nextShipSeq,
      inactiveShips: structuredClone([...this.inactiveShips.values()]),
      completedRefits: [...this.completedRefits],
      unlockedTech: [...this.unlockedTech],
      stats: { ...this.stats },
      voyageNumber: this.voyageNumber,
      sailedVoyages: this.sailedVoyages,
      funds: Math.round(this.funds),
      debtBalance: Math.round(this.debtBalance),
      debtPaymentPerDay: Math.round(this.debtPaymentPerDay),
      reputation: Math.round(this.reputation),
      vesselClassId: this.vesselClassId,
      hullWidth: this.hullWidth,
      hullHeight: this.hullHeight,
      deckCount: this.deckCount,
      completedMilestones: [...this.completedMilestones],
      unlockedAchievements: [...this.unlockedAchievements],
      totalLoansTaken: this.totalLoansTaken,
      survivedOutbreak: this.survivedOutbreak,
      rooms: this.rooms.map((r) => ({ ...r, cells: r.cells.map((c) => ({ ...c })) })),
      staff: this.staff.map((s) => ({ ...s })),
      smartManagerEnabled: this.smartManagerEnabled,
      selectedRoute: [...this.selectedRoute],
      selectedCruiseLength: this.selectedCruiseLength,
      activeFlag: this.activeFlag,
      ownedFlags: [...this.ownedFlags],
      maritimeHeat: Math.round(this.maritimeHeat),
      nextRoomSeq: this.nextRoomSeq,
      nextStaffSeq: this.nextStaffSeq,
      voyageHistory: this.voyageHistory.slice(-10),
    };
  }

  importSaveData(raw: Record<string, unknown>): boolean {
    if (!raw || raw.v !== 1 || typeof raw.funds !== 'number') return false;
    this.phase = 'drydock';
    this.voyageNumber = Number(raw.voyageNumber ?? 0);
    this.sailedVoyages = Math.max(
      0,
      Number(raw.sailedVoyages ?? raw.voyageNumber ?? 0)
    );
    this.funds = Number(raw.funds ?? 2200);
    this.debtBalance = Number(raw.debtBalance ?? 0);
    this.debtPaymentPerDay = Number(
      raw.debtPaymentPerDay ?? raw.debtPaymentPerLeg ?? 0
    );
    this.reputation = Number(raw.reputation ?? 5);
    this.vesselClassId = (raw.vesselClassId as VesselClassId) ?? 'coastal_bucket';
    this.activeShipId = typeof raw.activeShipId === 'string' ? raw.activeShipId : 'ship-1';
    this.activeBerth = Number(raw.activeBerth ?? 0);
    this.inactiveShips.clear();
    const berths = new Set([this.activeBerth]);
    if (Array.isArray(raw.inactiveShips)) {
      for (const ship of raw.inactiveShips as OwnedShip[]) {
        if (!ship || typeof ship.id !== 'string' || ship.id === this.activeShipId ||
          this.inactiveShips.has(ship.id) || !Number.isInteger(ship.berth) || ship.berth < 0 ||
          berths.has(ship.berth) || !VESSEL_CLASSES[ship.vesselClassId] ||
          !Number.isInteger(ship.hullWidth) || ship.hullWidth < 1 ||
          !Number.isInteger(ship.hullHeight) || ship.hullHeight < 1 ||
          !Number.isInteger(ship.deckCount) || ship.deckCount < 1 ||
          !Array.isArray(ship.rooms) || !Array.isArray(ship.staff)) continue;
        this.inactiveShips.set(ship.id, structuredClone({ ...ship,
          hullWidth: resolveSavedHullWidth(ship.vesselClassId, ship.hullWidth),
          staff: ship.staff.map(normalizeStaffMember), completedRefits: ship.completedRefits ?? [],
        }));
        berths.add(ship.berth);
      }
    }
    this.nextShipSeq = Math.max(Number(raw.nextShipSeq ?? 2),
      ...[this.activeShipId, ...this.inactiveShips.keys()].map((id) => (Number(id.replace('ship-', '')) || 1) + 1));
    this.completedRefits = new Set((raw.completedRefits as string[]) ?? []);
    this.unlockedTech = new Set((raw.unlockedTech as TechId[]) ?? []);
    this.hullWidth = resolveSavedHullWidth(this.vesselClassId, Number(raw.hullWidth ?? 6));
    this.hullHeight = Number(raw.hullHeight ?? 4);
    this.deckCount = Number(raw.deckCount ?? 1);
    this.completedMilestones = new Set((raw.completedMilestones as string[]) ?? []);
    this.unlockedAchievements = new Set((raw.unlockedAchievements as string[]) ?? []);
    this.totalLoansTaken = Number(raw.totalLoansTaken ?? 0);
    this.survivedOutbreak = Boolean(raw.survivedOutbreak);
    this.rooms = Array.isArray(raw.rooms) ? structuredClone(raw.rooms as RoomInstance[]) : [];
    this.staff = Array.isArray(raw.staff)
      ? (raw.staff as StaffMember[]).map((s) => normalizeStaffMember(s))
      : [];
    this.smartManagerEnabled = Boolean(raw.smartManagerEnabled);
    if (Array.isArray(raw.unlockedTech)) {
      this.unlockedTech = new Set(raw.unlockedTech as TechId[]);
    } else {
      // Legacy saves predate purchased licenses: they auto-granted tech by
      // star/voyage progress. Re-grant what they already qualified for so a
      // reload never locks rooms or crew the player was using.
      this.unlockedTech = new Set(
        TECH_CATALOG.filter(
          (t) => this.getStars() >= t.minStars && this.voyageNumber >= t.minVoyages
        ).map((t) => t.id)
      );
    }
    this.selectedRoute = Array.isArray(raw.selectedRoute) && raw.selectedRoute.length > 0
      ? (raw.selectedRoute as string[])
      : ['bait_bay'];
    this.selectedCruiseLength = (raw.selectedCruiseLength as CruiseLengthId) ?? 'day_trip';
    this.activeFlag = (raw.activeFlag as FlagId) ?? 'domestic';
    this.ownedFlags = new Set((raw.ownedFlags as FlagId[]) ?? ['domestic']);
    this.maritimeHeat = Number(raw.maritimeHeat ?? 0);
    this.nextRoomSeq = Number(raw.nextRoomSeq ?? this.rooms.length + 1);
    this.nextStaffSeq = Number(raw.nextStaffSeq ?? this.staff.length + 1);
    this.voyageHistory = Array.isArray(raw.voyageHistory) ? (raw.voyageHistory as VoyageSummary[]) : [];
    this.passengers = 0;
    this.stats = { happiness: 78, hunger: 82, boredom: 76, health: 88, ...(raw.stats as PassengerStats | undefined) };
    this.rooms = this.normalizeFixedAttractions(this.rooms, this.hullWidth, this.hullHeight, this.deckCount, true, this.staff);
    for (const ship of this.inactiveShips.values()) ship.rooms = this.normalizeFixedAttractions(ship.rooms, ship.hullWidth, ship.hullHeight, ship.deckCount, false, ship.staff);
    this.activeEvent = null;
    this.lastSummary = null;
    this.syncTierUnlocks(false);
    this.pushLog(`Loaded saved ${VESSEL_CLASSES[this.vesselClassId].name} (Voyage #${this.voyageNumber}, $${Math.round(this.funds).toLocaleString()}).`, 'info');
    this.emit();
    return true;
  }

  private seedStarterShip(): void {
    // Clean empty 10×6 Coastal Bucket with $10,000 startup capital — build every room, wall, and hire from scratch!
    this.pushLog(
      'Welcome aboard your 10×6 Coastal Bucket ($10,000 capital)! Leave a Hallway from the ⚓ Gangway, zone Cabins along the hull windows for +15%+ Ocean View fares, add Food & Heads, and Set Sail!',
      'info'
    );
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const fn of this.listeners) fn(snap);
    if (this.phase === 'drydock') {
      this.deckCallbacks.onSaveRequested?.();
    }
  }

  getRooms(): readonly RoomInstance[] {
    return this.rooms;
  }

  private captureActiveShip(): OwnedShip {
    return {
      id: this.activeShipId, berth: this.activeBerth, vesselClassId: this.vesselClassId,
      hullWidth: this.hullWidth, hullHeight: this.hullHeight, deckCount: this.deckCount,
      rooms: this.rooms, staff: this.staff, stats: this.stats, completedRefits: [...this.completedRefits],
      smartManagerEnabled: this.smartManagerEnabled, selectedRoute: this.selectedRoute,
      selectedCruiseLength: this.selectedCruiseLength, activeFlag: this.activeFlag,
      maritimeHeat: this.maritimeHeat, nextRoomSeq: this.nextRoomSeq, nextStaffSeq: this.nextStaffSeq,
    };
  }

  getOwnedShips(): readonly OwnedShip[] {
    return [...this.inactiveShips.values(), this.captureActiveShip()].sort((a, b) => a.berth - b.berth);
  }

  private restoreShip(ship: OwnedShip): void {
    this.activeShipId = ship.id;
    this.activeBerth = ship.berth;
    this.vesselClassId = ship.vesselClassId;
    this.hullWidth = ship.hullWidth;
    this.hullHeight = ship.hullHeight;
    this.deckCount = ship.deckCount;
    this.rooms = ship.rooms;
    this.staff = ship.staff;
    this.stats = ship.stats ?? { happiness: 78, hunger: 82, boredom: 76, health: 88 };
    this.completedRefits = new Set(ship.completedRefits);
    this.smartManagerEnabled = ship.smartManagerEnabled;
    this.selectedRoute = ship.selectedRoute;
    this.selectedCruiseLength = ship.selectedCruiseLength;
    this.activeFlag = ship.activeFlag;
    this.maritimeHeat = ship.maritimeHeat;
    this.nextRoomSeq = ship.nextRoomSeq;
    this.nextStaffSeq = ship.nextStaffSeq;
    this.passengers = 0;
    this.activeEvent = null;
    this.lastSummary = null;
    this.voyageDispatchLock.clear();
    this.syncTierUnlocks(false);
    this.deckCallbacks.onShipChanged?.(ship);
  }

  selectShip(shipId: string): { ok: boolean; message?: string } {
    if (this.phase !== 'drydock') return { ok: false, message: 'Return to Drydock to switch ships.' };
    if (shipId === this.activeShipId) return { ok: true };
    const ship = this.inactiveShips.get(shipId);
    if (!ship) return { ok: false, message: 'Ship not found in your fleet.' };
    this.deckCallbacks.onShipChanging?.(this.activeShipId);
    this.inactiveShips.set(this.activeShipId, this.captureActiveShip());
    this.inactiveShips.delete(shipId);
    this.restoreShip(ship);
    this.pushLog(`${VESSEL_CLASSES[ship.vesselClassId].name} is now active in Berth ${ship.berth + 1}.`, 'info');
    this.emit();
    return { ok: true };
  }

  purchaseVessel(targetId: VesselClassId): { ok: boolean; message?: string } {
    if (this.phase !== 'drydock') return { ok: false, message: 'Purchase ships in Drydock.' };
    const target = VESSEL_CLASSES[targetId];
    if (!target) return { ok: false, message: 'This ship is not for sale.' };
    if (this.getStars() < target.minStars || this.voyageNumber < target.minVoyages) {
      return { ok: false, message: `Requires ${target.minStars} stars & ${target.minVoyages} voyage(s).` };
    }
    const cost = this.getDrydockCost(target.purchaseCost);
    if (this.funds < cost) return { ok: false, message: `Need $${cost.toLocaleString()} to buy this ship.` };
    const berth = Math.max(...this.getOwnedShips().map((ship) => ship.berth)) + 1;
    this.deckCallbacks.onShipChanging?.(this.activeShipId);
    this.inactiveShips.set(this.activeShipId, this.captureActiveShip());
    this.funds -= cost;
    this.restoreShip({
      id: `ship-${this.nextShipSeq++}`, berth, vesselClassId: targetId,
      hullWidth: target.baseWidth, hullHeight: target.baseHeight, deckCount: target.baseDecks,
      rooms: [], staff: [], stats: { happiness: 78, hunger: 82, boredom: 76, health: 88 },
      completedRefits: [], smartManagerEnabled: false,
      selectedRoute: ['bait_bay'], selectedCruiseLength: 'day_trip', activeFlag: 'domestic',
      maritimeHeat: 0, nextRoomSeq: 1, nextStaffSeq: 1,
    });
    this.pushLog(`Purchased ${target.name} (-$${cost.toLocaleString()}). Active in Berth ${berth + 1}; Berth ${berth + 2} is empty and ready for another ship.`, 'good');
    this.checkMilestones();
    this.emit();
    return { ok: true };
  }

  getRoomAt(x: number, y: number, z: number): RoomInstance | undefined {
    return this.rooms.find(
      (r) => r.z === z && r.cells.some((c) => c.x === x && c.y === y)
    );
  }

  /**
   * Smart Staffing <-> Throughput <-> Revenue engine:
   * Computes real staffing coverage per room based on required specialist roles,
   * room footprint (cellsPerStaff), manual stationing (+30% Hands-On), and combo roles (Chef+Waiter).
   */
  computeRoomStaffingMap(): Record<string, RoomStaffingInfo> {
    const result: Record<string, RoomStaffingInfo> = {};

    // Count unassigned (roaming / Smart Manager) staff by role
    const unassignedByRole = new Map<StaffRole, number>();
    const totalByRole = new Map<StaffRole, number>();
    for (const st of this.staff) {
      totalByRole.set(st.role, (totalByRole.get(st.role) ?? 0) + 1);
      if (getAssignedRoomIds(st).length === 0) {
        unassignedByRole.set(st.role, (unassignedByRole.get(st.role) ?? 0) + 1);
      }
    }

    // Track total demanded cells per role across rooms without manual coverage so floating staff split cleanly
    const floatingDemandCells = new Map<StaffRole, number>();
    for (const r of this.rooms) {
      const def = ROOM_CATALOG[r.typeId];
      if (!def.operatingRoles || def.operatingRoles.length === 0) continue;
      for (const role of def.operatingRoles) {
        floatingDemandCells.set(role, (floatingDemandCells.get(role) ?? 0) + r.cells.length);
      }
    }

    const autoEfficiency = this.smartManagerEnabled ? 1.0 : 0.75;

    for (const r of this.rooms) {
      const def = ROOM_CATALOG[r.typeId];
      const rawCap =
        def.countMode === 'per_cell' ? r.cells.length * def.servePerCell : def.capacity;
      const roles = def.operatingRoles;
      const unstaffedMult = def.unstaffedMultiplier ?? 1;

      if (!roles || roles.length === 0) {
        // Self-serve rooms (Cabins, Crew Cabins, Heads)
        const manualHere = this.staff.some((s) => isStaffAssignedToRoom(s, r.id));
        const hkCovered =
          isPassengerCabin(r.typeId) &&
          this.staff.some((s) => s.role === 'housekeeping' && isStaffAssignedToRoom(s, r.id));
        const janitorCovered =
          isJanitorEligibleRoom(r) &&
          this.staff.some((s) => s.role === 'janitor' && isStaffAssignedToRoom(s, r.id));
        const sizeFit = getCabinSizeFit(r);
        let label = manualHere || hkCovered || janitorCovered ? '★ Boosted' : 'Self-Serve';
        if (isPassengerCabin(r.typeId) && !hkCovered) {
          label = 'Needs Housekeeping';
        } else if (isJanitorEligibleRoom(r) && !janitorCovered && !isCrewCabin(r.typeId)) {
          label = 'Needs Janitor';
        }
        if (isCrewCabin(r.typeId)) {
          label = 'Crew Quarters';
        }
        if (sizeFit?.fit === 'off') {
          label = `${label} · Odd size`;
        }
        const boosted = manualHere || hkCovered || janitorCovered;
        const mult = r.broken ? 0 : boosted ? 1.15 : 1;
        result[r.id] = {
          roomId: r.id,
          status:
            isPassengerCabin(r.typeId) && !hkCovered
              ? 'understaffed'
              : isJanitorEligibleRoom(r) && !janitorCovered
                ? 'understaffed'
                : boosted
                  ? 'boosted'
                  : 'staffed',
          multiplier: mult,
          rawCapacity: rawCap,
          effectiveCapacity: Math.round(rawCap * mult),
          requiredStaffCount:
            isPassengerCabin(r.typeId) || isJanitorEligibleRoom(r) ? 1 : 0,
          coveringStaffCount: hkCovered || janitorCovered || manualHere ? 1 : 0,
          primaryRole: isPassengerCabin(r.typeId)
            ? 'housekeeping'
            : isJanitorEligibleRoom(r)
              ? 'janitor'
              : def.preferredRole,
          label,
        };
        continue;
      }

      const cellsPer = def.cellsPerStaff ?? 4;
      const requiredStaffCount = Math.max(1, Math.ceil(r.cells.length / cellsPer));

      // 1. Manually stationed staff directly in this room (1.0 coverage each + Hands-On boost!)
      const manualMatching = this.staff.filter(
        (s) => isStaffAssignedToRoom(s, r.id) && roles.includes(s.role)
      ).length;

      // 2. Share of unassigned (auto-dispatched / roaming) staff matching this room's roles
      let floatingCoverage = 0;
      for (const role of roles) {
        const freeCount = unassignedByRole.get(role) ?? 0;
        const demand = floatingDemandCells.get(role) ?? 0;
        if (freeCount > 0 && demand > 0) {
          floatingCoverage += freeCount * (r.cells.length / demand) * autoEfficiency;
        }
      }

      const coveringStaffCount = manualMatching + floatingCoverage;
      const primaryRole = roles[0];
      const roleLabel = STAFF_ROLE_INFO[primaryRole].label;

      let multiplier = 0;
      if (r.broken) {
        multiplier = 0;
      } else if (coveringStaffCount <= 0.01) {
        multiplier = unstaffedMult;
      } else {
        const ratio = Math.min(1, coveringStaffCount / requiredStaffCount);
        multiplier = unstaffedMult + (1 - unstaffedMult) * ratio;
        if (manualMatching > 0) multiplier += 0.3;
        if (def.comboRole && (totalByRole.get(def.comboRole) ?? 0) > 0) {
          multiplier += 0.15;
        }
      }

      multiplier = Math.round(multiplier * 100) / 100;
      const status: RoomStaffingInfo['status'] =
        multiplier <= 0
          ? 'closed'
          : multiplier < 0.96
            ? 'understaffed'
            : multiplier > 1.05
              ? 'boosted'
              : 'staffed';

      const pct = Math.round(multiplier * 100);
      const label =
        status === 'closed'
          ? `CLOSED · Needs ${roleLabel}`
          : status === 'understaffed'
            ? coveringStaffCount <= 0.01
              ? `No crew (${pct}%) · Hire ${roleLabel}`
              : `Under-crewed (${pct}%) · Need ${requiredStaffCount} ${roleLabel}`
            : status === 'boosted'
              ? `★ Boosted (${pct}%)`
              : `Crewed (${pct}%)`;

      result[r.id] = {
        roomId: r.id,
        status,
        multiplier,
        rawCapacity: rawCap,
        effectiveCapacity: Math.round(rawCap * multiplier),
        requiredStaffCount,
        coveringStaffCount: Math.round(coveringStaffCount * 10) / 10,
        primaryRole,
        label,
      };
    }

    return result;
  }

  getServiceCapacity(): { food: number; fun: number; utility: number; medical: number } {
    const staffing = this.computeRoomStaffingMap();
    let food = 0;
    let fun = 0;
    let utility = 0;
    let medical = 0;
    for (const r of this.rooms) {
      if (r.broken) continue;
      const def = ROOM_CATALOG[r.typeId];
      const cap = staffing[r.id]?.effectiveCapacity ?? r.cells.length * def.servePerCell;
      if (def.category === 'food') food += cap;
      else if (def.category === 'fun') fun += cap;
      else if (def.category === 'utility') utility += cap;
      else if (r.typeId === 'medbay') medical += cap;
    }
    return { food, fun, utility, medical };
  }

  getStars(): number {
    let stars = 1;
    for (const cls of SHIP_CLASSES) {
      if (this.reputation >= cls.minReputation) stars = cls.stars;
    }
    return stars;
  }

  getNextStarRep(): number | null {
    const cur = this.getStars();
    const next = SHIP_CLASSES.find((c) => c.stars === cur + 1);
    return next ? next.minReputation : null;
  }

  /**
   * Unified SimTower Progression Tier (1..4):
   * Reaching either the Star Rating OR buying the Vessel Class unlocks that entire Tier automatically!
   */
  getProgressionTier(): ProgressionTier {
    const vesselTier = Math.max(...this.getOwnedShips().map((ship) => VESSEL_CLASSES[ship.vesselClassId].tier));
    const starTier = Math.min(4, this.getStars());
    return Math.max(1, Math.min(4, Math.max(vesselTier, starTier))) as ProgressionTier;
  }

  /**
   * Synchronizes cruise lengths to the player's current SimTower Progression Tier.
   * Room, crew, and ability licenses stay real cash purchases in TECH_CATALOG.
   */
  private syncTierUnlocks(announce = true): string[] {
    const tier = this.getProgressionTier();
    const newlyUnlocked: string[] = [];
    const tierLengths: Record<ProgressionTier, CruiseLengthId[]> = {
      1: ['day_trip'],
      2: ['weekend'],
      3: ['week_liner'],
      4: ['perpetual'],
    };

    // Stars/tier unlock cruise lengths. Tech cards stay real cash purchases:
    // `syncTierUnlocks` must not hand out TECH_CATALOG items for free.
    for (let t = 1 as ProgressionTier; t <= tier; t = (t + 1) as ProgressionTier) {
      for (const len of tierLengths[t]) {
        if (!this.unlockedCruiseLengths.has(len)) {
          this.unlockedCruiseLengths.add(len);
        }
      }
    }

    if (announce) {
      const def = PROGRESSION_TIERS.find((p) => p.tier === tier);
      if (def) {
        newlyUnlocked.push(...def.unlocks);
      }
    }
    return newlyUnlocked;
  }

  getGangwayCell(): { x: number; y: number } {
    return { x: Math.floor(this.hullWidth / 2), y: 0 };
  }

  /** Shared X footprint for every deck (optional z kept for call-site compat). */
  getDeckWidth(_z?: number): number {
    void _z;
    return this.hullWidth;
  }

  getHallwayReport(): HallwayReport {
    const gangwayCell = this.getGangwayCell();
    const connectedRoomIds: string[] = [];
    const disconnectedRoomIds: string[] = [];
    let hallwayTileCount = 0;

    for (let z = 0; z < this.deckCount; z++) {
      const roomsOnDeck = this.rooms.filter((r) => r.z === z);
      if (this.deckCallbacks.evaluateHallwayConnectivity) {
        const res = this.deckCallbacks.evaluateHallwayConnectivity(roomsOnDeck, z);
        connectedRoomIds.push(...res.connectedRoomIds);
        disconnectedRoomIds.push(...res.disconnectedRoomIds);
        hallwayTileCount += res.reachableHallwayKeys.size;
      } else {
        connectedRoomIds.push(...roomsOnDeck.map((r) => r.id));
        const usedCells = roomsOnDeck.reduce((s, r) => s + r.cells.length, 0);
        hallwayTileCount += Math.max(0, this.getDeckWidth(z) * this.hullHeight - usedCells);
      }
    }

    const disconnectedRoomCodes = disconnectedRoomIds
      .map((id) => this.rooms.find((r) => r.id === id)?.code ?? id);

    return {
      gangwayCell,
      stairCells: this.deckCallbacks.listStairCells?.() ?? [],
      connectedRoomIds,
      disconnectedRoomIds,
      disconnectedRoomCodes,
      hallwayTileCount,
    };
  }

  /** Boarding gangway (deck 0) or a player stair — keep clear of rooms. */
  private isAccessReserved(x: number, y: number, z: number): boolean {
    if (this.deckCallbacks.isReservedAccessCell) {
      return this.deckCallbacks.isReservedAccessCell(x, y, z);
    }
    const gangway = this.getGangwayCell();
    return z === 0 && x === gangway.x && y === gangway.y;
  }

  private accessBlockMessage(z: number, forHallway: boolean): string {
    if (forHallway) {
      return z === 0
        ? 'Boarding Gangway / stairs already serve as entrance walkway — paint Hall beyond them.'
        : 'Deck Stairs already serve as the entrance walkway — paint Hall beyond them.';
    }
    // Prefer #24 drydock wording for the reserved gangway tile.
    return z === 0
      ? 'The Gangway is reserved and cannot be built on.'
      : 'Keep the Deck Stairs tile clear so passengers can reach this deck!';
  }

  /**
   * Live Drydock Projected Profit & Loss + Readiness Check:
   * Uses the exact voyage revenue/expense formulas so players see Sink-or-Float math BEFORE sailing!
   */
  getProjectedVoyagePL(): ProjectedVoyagePL {
    const cap = this.getCapacity();
    const estPassengers = this.computePassengerDemand(cap);
    const lengthDef = CRUISE_LENGTHS[this.selectedCruiseLength];
    const routePorts = this.selectedRoute.map((id) => getPortById(id)!).filter(Boolean);
    const legs = Math.max(1, routePorts.length);
    const totalDays = this.getVoyageDayCount();
    const isPerpetual = lengthDef.days === null;
    const flagDef = FLAG_CATALOG[this.activeFlag];
    const avgCabinFare = this.computeAverageCabinFare();

    let estTickets = 0;
    let estPortFees = 0;
    let avgSpendMult = 1;
    if (routePorts.length > 0) {
      let spendSum = 0;
      for (const port of routePorts) {
        spendSum += port.spendMultiplier;
      }
      avgSpendMult = spendSum / routePorts.length;
      // Perpetual bills one port cycle; timed cruises bill once per voyage.
      const billedPorts = isPerpetual ? routePorts.slice(0, 1) : routePorts;
      for (const port of billedPorts) {
        estPortFees += Math.round(port.portFee * flagDef.portFeeMultiplier);
      }
      if (isPerpetual) {
        const port = billedPorts[0];
        if (port) {
          estTickets = Math.round(
            estPassengers * avgCabinFare * port.ticketMultiplier * lengthDef.fareMultiplier
          );
        }
      } else {
        const avgPortTicketMult =
          routePorts.reduce((sum, p) => sum + p.ticketMultiplier, 0) / routePorts.length;
        const stopBonus = 1 + Math.max(0, routePorts.length - 1) * 0.12;
        estTickets = Math.round(
          estPassengers *
            avgCabinFare *
            avgPortTicketMult *
            lengthDef.fareMultiplier *
            stopBonus
        );
      }
    }

    const staffing = this.computeRoomStaffingMap();
    const legSec = this.getCurrentLegDurationSec();
    const totalSec = legSec * legs;
    let estOnboardSpend = 0;
    const closedNotes: string[] = [];
    const understaffedNotes: string[] = [];
    const softFitNotes: string[] = [];
    const uncovered = getUncoveredCabinIds(this.rooms, this.staff);
    const uncoveredJanitor = getUncoveredJanitorRoomIds(this.rooms, this.staff);

    // Global per-category demand pool: a room split cannot create extra guests.
    const categoryCapacity: Record<string, number> = {};
    for (const room of this.rooms) {
      const def = ROOM_CATALOG[room.typeId];
      const staffMult = staffing[room.id]?.multiplier ?? 1;
      if (def.countMode !== 'per_cell' || def.servePerCell <= 0 || room.broken || staffMult <= 0) {
        continue;
      }
      categoryCapacity[def.category] =
        (categoryCapacity[def.category] ?? 0) + room.cells.length * def.servePerCell;
    }

    if (estPassengers > 0) {
      for (const room of this.rooms) {
        const def = ROOM_CATALOG[room.typeId];
        const stInfo = staffing[room.id];
        const staffMult = stInfo?.multiplier ?? 1;
        const sizeFit = getCabinSizeFit(room);
        if (sizeFit?.fit === 'off' && sizeFit.hint) {
          softFitNotes.push(`Room ${room.code}: ${sizeFit.hint}`);
        }
        if (uncovered.has(room.id)) {
          understaffedNotes.push(
            `Room ${room.code} (${def.shortLabel}) under-covered — assign Housekeeping or cabins get dirty!`
          );
        }
        if (uncoveredJanitor.has(room.id)) {
          understaffedNotes.push(
            `Room ${room.code} (${def.shortLabel}) under-covered — assign Janitor (${room.cells.length} cell${room.cells.length === 1 ? '' : 's'}) or it gets dirty!`
          );
        }
        if (stInfo?.status === 'closed') {
          closedNotes.push(`Room ${room.code} (${def.shortLabel}) CLOSED — hire ${STAFF_ROLE_INFO[stInfo.primaryRole ?? 'janitor'].label}!`);
          continue;
        }
        if (stInfo?.status === 'understaffed' && def.spendPerGuest > 0) {
          understaffedNotes.push(`Room ${room.code} (${def.shortLabel}) at ${Math.round(staffMult * 100)}% — hire ${STAFF_ROLE_INFO[stInfo.primaryRole ?? 'short_order_cook'].label} for full $!`);
        }
        if (def.spendPerGuest <= 0) continue;
        const sizeSpendMult = sizeFit?.spendMult ?? 1;
        const totalCatCap = categoryCapacity[def.category] ?? 0;
        const shareRatio =
          def.countMode === 'per_cell' && totalCatCap > 0
            ? Math.min(1, estPassengers / totalCatCap)
            : 0;
        const served =
          def.countMode === 'per_cell'
            ? room.cells.length * def.servePerCell * shareRatio
            : Math.min(estPassengers, def.capacity);
        estOnboardSpend +=
          (def.spendPerGuest *
            served *
            avgSpendMult *
            0.9 *
            sizeSpendMult *
            Math.min(1.45, Math.max(0, staffMult)) *
            totalSec) /
          26;
      }
    }
    estOnboardSpend = Math.round(estOnboardSpend);

    const estRoomUpkeep =
      this.rooms.reduce((s, r) => s + ROOM_CATALOG[r.typeId].upkeepPerDay, 0) * totalDays;
    const estStaffWages =
      Math.round(this.staff.reduce((s, st) => s + st.wagePerDay, 0) * flagDef.wageMultiplier) *
      totalDays;
    const estLoanPayments =
      this.debtBalance > 0
        ? Math.min(this.debtBalance, this.debtPaymentPerDay * totalDays)
        : 0;

    const estGrossRevenue = estTickets + estOnboardSpend;
    const estTotalExpenses = estPortFees + estRoomUpkeep + estStaffWages + estLoanPayments;
    const estNetProfit = estGrossRevenue - estTotalExpenses;

    const blockers: string[] = [];
    const warnings: string[] = [];
    const hallway = this.getHallwayReport();
    const sc = this.getServiceCapacity();

    if (cap <= 0) blockers.push('Zone at least 1 Passenger Cabin so guests can board.');
    if (hallway.disconnectedRoomCodes.length > 0) {
      blockers.push(
        `Room ${hallway.disconnectedRoomCodes.join(', ')} blocked from Gangway — leave an open Hallway or doorway gap!`
      );
    }
    if (closedNotes.length > 0) warnings.push(closedNotes[0]);
    if (cap > 0 && sc.food < estPassengers) {
      warnings.push(
        sc.food === 0
          ? 'No open Food Area — zone or crew Food so guests don’t starve!'
          : `Food handles ${sc.food} of ${estPassengers} guests — expand zone or hire Short Order Cook/Chef.`
      );
    }
    if (cap > 0 && sc.utility < estPassengers) {
      warnings.push(
        sc.utility === 0
          ? 'No Ship Head (Toilet) built — high risk of Poop Cruise meltdown!'
          : `Heads serve ${sc.utility} of ${estPassengers} guests — add toilet tiles.`
      );
    }
    if (understaffedNotes.length > 0 && warnings.length < 3) warnings.push(understaffedNotes[0]);
    if (softFitNotes.length > 0 && warnings.length < 3) warnings.push(softFitNotes[0]);
    if (cap > 0 && sc.fun === 0) {
      warnings.push('No Entertainment yet — add a Slot Floor for extra onboard spend!');
    }
    if (cap > 0 && estNetProfit < 0) {
      warnings.push(
        `Projected to lose $${Math.abs(estNetProfit)} — add more Cabins so fares cover $${estPortFees} port fee + upkeep!`
      );
    }

    return {
      estPassengers,
      estTickets,
      estOnboardSpend,
      estPortFees,
      estRoomUpkeep,
      estStaffWages,
      estLoanPayments,
      estGrossRevenue,
      estTotalExpenses,
      estNetProfit,
      floats: estNetProfit >= 0 && blockers.length === 0,
      blockers,
      warnings,
    };
  }

  getShipClassName(): string {
    return VESSEL_CLASSES[this.vesselClassId].name;
  }

  getCapacity(): number {
    return this.rooms.reduce((sum, r) => sum + ROOM_CATALOG[r.typeId].capacity, 0);
  }

  /**
   * RCT-style soft demand: non-cabin venues draw guests, reputation weights
   * how many actually book, and cabin berths remain the hard ceiling.
   */
  private computePassengerDemand(berthCapacity = this.getCapacity()): number {
    if (berthCapacity <= 0) return 0;
    const venueAppeal = this.rooms.reduce((sum, room) => {
      const def = ROOM_CATALOG[room.typeId];
      if (def.category === 'cabin' || def.category === 'hallway') return sum;
      return sum + (def.appeal ?? 0) * room.cells.length;
    }, 0);
    const repMult = clamp(0.55 + this.reputation * 0.005, 0.55, 1.25);
    const effectiveDemand = Math.round(venueAppeal * repMult);
    return Math.min(berthCapacity, Math.max(2, effectiveDemand));
  }

  /** Days billed for the current cruise (perpetual bills one day per cycle). */
  private getVoyageDayCount(): number {
    const lengthDef = CRUISE_LENGTHS[this.selectedCruiseLength];
    return lengthDef.days === null ? 1 : lengthDef.days;
  }

  getStaffCapacity(): number {
    return this.rooms.reduce((sum, r) => sum + staffBunksForRoom(r.typeId, r.cells.length), 0);
  }

  isHullAtMaxStats(): boolean {
    const v = VESSEL_CLASSES[this.vesselClassId];
    return this.hullWidth >= v.maxWidth && this.hullHeight >= v.maxHeight && this.deckCount >= v.maxDecks;
  }

  getNetEquity(): number {
    const vesselVal = this.getOwnedShips().reduce((sum, ship) => sum + VESSEL_CLASSES[ship.vesselClassId].tradeInValue, 0);
    const roomAssetVal = this.getOwnedShips().reduce((sum, ship) => sum + ship.rooms.reduce((s, r) => s + Math.round(ROOM_CATALOG[r.typeId].cost * 0.5), 0), 0);
    return Math.round(this.funds + vesselVal + roomAssetVal - this.debtBalance);
  }

  private buildMilestones(): MilestoneProgress[] {
    const v = VESSEL_CLASSES[this.vesselClassId];
    return [
      {
        id: 'ms_first_build',
        title: 'Fit Out the Deck',
        detail: 'Zone your first Passenger Cabin & Food Area on the blank deck.',
        rewardFunds: 500,
        completed: this.completedMilestones.has('ms_first_build'),
      },
      {
        id: 'ms_first_voyage',
        title: 'Maiden Voyage',
        detail: 'Hit Set Sail! and complete your first cruise loop.',
        rewardFunds: 750,
        completed: this.completedMilestones.has('ms_first_voyage'),
      },
      {
        id: 'ms_expand_vessel',
        title: 'Push the Hull',
        detail: `Widen your ${v.name} hull or stamp an extra deck (up to hull cap!).`,
        rewardFunds: 1000,
        completed: this.completedMilestones.has('ms_expand_vessel'),
      },
      {
        id: 'ms_crew_up',
        title: 'Build Your Crew',
        detail: 'Hire 2 crew members, then buy the Smart Manager license in Unlocks.',
        rewardFunds: 1000,
        completed: this.completedMilestones.has('ms_crew_up'),
      },
      {
        id: 'ms_upgrade_vessel',
        title: 'Commission a Bigger Vessel',
        detail: 'Outgrow the Coastal Bucket (use a Bank Loan if needed!) & buy a Regional Party Ferry+.',
        rewardFunds: 2000,
        completed: this.completedMilestones.has('ms_upgrade_vessel'),
      },
      {
        id: 'ms_food_evolution',
        title: 'Snack Bar → Michelin',
        detail: 'Upgrade a Food zone to Michelin Restaurant and hire an Executive Chef.',
        rewardFunds: 3000,
        completed: this.completedMilestones.has('ms_food_evolution'),
      },
      {
        id: 'ms_perpetual_casino',
        title: 'Endless Floating Casino',
        detail: 'Reach Tier 4 for Perpetual Casino Cruise (∞) and sail endlessly!',
        rewardFunds: 5000,
        completed: this.completedMilestones.has('ms_perpetual_casino'),
      },
    ];
  }

  private checkMilestones(): void {
    const hasCabin = this.rooms.some((r) => ROOM_CATALOG[r.typeId].category === 'cabin');
    const hasFood = this.rooms.some((r) => ROOM_CATALOG[r.typeId].category === 'food');
    const checks: { id: string; met: boolean; reward: number; title: string }[] = [
      { id: 'ms_first_build', met: hasCabin && hasFood, reward: 500, title: 'Fit Out the Deck' },
      { id: 'ms_first_voyage', met: this.voyageNumber >= 1 && this.phase !== 'sailing', reward: 750, title: 'Maiden Voyage' },
      {
        id: 'ms_expand_vessel',
        met: this.hullWidth > VESSEL_CLASSES.coastal_bucket.baseWidth || this.deckCount > 1,
        reward: 1000,
        title: 'Push the Hull',
      },
      {
        id: 'ms_crew_up',
        met: this.staff.length >= 2 || this.unlockedTech.has('smart_manager'),
        reward: 1000,
        title: 'Build Your Crew',
      },
      {
        id: 'ms_upgrade_vessel',
        met: this.vesselClassId !== 'coastal_bucket',
        reward: 2000,
        title: 'Commission a Bigger Vessel',
      },
      {
        id: 'ms_food_evolution',
        met:
          this.unlockedTech.has('unlock_restaurant') &&
          this.staff.some((s) => s.role === 'chef' || s.role === 'waiter'),
        reward: 3000,
        title: 'Snack Bar → Michelin',
      },
      {
        id: 'ms_perpetual_casino',
        met: this.unlockedCruiseLengths.has('perpetual'),
        reward: 5000,
        title: 'Endless Floating Casino',
      },
    ];
    for (const c of checks) {
      if (c.met && !this.completedMilestones.has(c.id)) {
        this.completedMilestones.add(c.id);
        this.funds += c.reward;
        this.reputation += 4;
        this.pushLog(`MILESTONE: ${c.title}! Bonus +$${c.reward} & +4 Rep.`, 'good');
      }
    }
    this.checkAchievements();
  }

  private checkAchievements(): void {
    const totalTips = this.staff.reduce((s, m) => s + m.tipsEarned, 0);
    const rules: Record<string, boolean> = {
      maiden_voyage: this.voyageNumber >= 1 && this.phase !== 'sailing',
      hull_refit: this.hullWidth > VESSEL_CLASSES.coastal_bucket.baseWidth || this.deckCount > 1,
      debt_captain: this.totalLoansTaken >= 1,
      hands_on_boss: totalTips >= 150,
      smart_purser: this.unlockedTech.has('smart_manager'),
      bigger_boat: this.vesselClassId !== 'coastal_bucket',
      hotdog_to_michelin:
        this.unlockedTech.has('unlock_restaurant') && this.staff.some((s) => s.role === 'chef'),
      false_flag_bandit: this.ownedFlags.size >= 2,
      poop_cruise_survivor: this.survivedOutbreak,
      perpetual_casino: this.isPerpetualVoyage || this.unlockedCruiseLengths.has('perpetual'),
    };
    for (const ach of ACHIEVEMENT_CATALOG) {
      if (rules[ach.id] && !this.unlockedAchievements.has(ach.id)) {
        this.unlockedAchievements.add(ach.id);
        this.funds += ach.rewardFunds;
        this.reputation += 3;
        this.achievementSeq += 1;
        this.latestAchievement = {
          id: ach.id,
          title: ach.title,
          icon: ach.icon,
          rewardFunds: ach.rewardFunds,
          seq: this.achievementSeq,
        };
        this.pushLog(`ACHIEVEMENT: ${ach.icon} ${ach.title} (+$${ach.rewardFunds})!`, 'good');
        if (typeof window !== 'undefined') {
          (
            window as unknown as {
              og?: { achievements?: { unlock?: (id: string) => void } };
            }
          ).og?.achievements?.unlock?.(ach.id);
        }
      }
    }
  }

  /** Ports of call cap by selected cruise duration. */
  getMaxRouteStops(): number {
    return CRUISE_LENGTHS[this.selectedCruiseLength].maxStops;
  }

  /** Drop trailing ports when the selected duration allows fewer stops. */
  private trimRouteToMaxStops(): void {
    const maxStops = this.getMaxRouteStops();
    if (this.selectedRoute.length > maxStops) {
      this.selectedRoute = this.selectedRoute.slice(0, maxStops);
    }
  }

  isRoomUnlocked(typeId: RoomTypeId): boolean {
    const def = ROOM_CATALOG[typeId];
    const reqTier = def.requiredTier ?? 1;
    if (this.getProgressionTier() < reqTier) return false;
    return !def.requiredTech || this.unlockedTech.has(def.requiredTech);
  }

  /** Human-readable reason a room or staff role is still locked. */
  private roomUnlockMessage(typeId: RoomTypeId): string {
    const def = ROOM_CATALOG[typeId];
    const reqTier = def.requiredTier ?? 1;
    if (this.getProgressionTier() < reqTier) {
      const tierDef = PROGRESSION_TIERS.find((t) => t.tier === reqTier);
      return `${def.name} unlocks at ${tierDef?.requirementLabel ?? `Tier ${reqTier}`}.`;
    }
    if (def.requiredTech) {
      const tech = TECH_CATALOG.find((t) => t.id === def.requiredTech);
      return `${def.name} requires the ${tech?.name ?? 'required license'} license (buy it in Unlocks).`;
    }
    return `${def.name} is locked.`;
  }

  /** Shared by construction, blueprint preflight and placement previews. */
  getRoomPlacementError(typeId: RoomTypeId, cells: readonly { x: number; y: number }[], z: number, rotation: PlacementRotation = 0): string | null {
    const def = ROOM_CATALOG[typeId];
    if (def.topDeckOnly && z !== this.deckCount - 1) {
      return `${def.name} can only be built on the top deck (Deck ${this.deckCount}).`;
    }
    if (def.fixedFootprint) {
      const width = rotation % 2 ? def.fixedFootprint.height : def.fixedFootprint.width;
      const height = rotation % 2 ? def.fixedFootprint.width : def.fixedFootprint.height;
      const actualWidth = Math.max(...cells.map(c => c.x)) - Math.min(...cells.map(c => c.x)) + 1;
      const actualHeight = Math.max(...cells.map(c => c.y)) - Math.min(...cells.map(c => c.y)) + 1;
      if (actualWidth !== width || actualHeight !== height || cells.length !== width * height ||
        new Set(cells.map(c => `${c.x},${c.y}`)).size !== width * height || cells.some(c => !Number.isInteger(c.x) || !Number.isInteger(c.y))) {
        return `${def.name} has a fixed ${def.fixedFootprint.width} × ${def.fixedFootprint.height} footprint; it cannot be resized.`;
      }
    }
    if (def.minFootprint) {
      const width = Math.max(...cells.map(c => c.x)) - Math.min(...cells.map(c => c.x)) + 1;
      const height = Math.max(...cells.map(c => c.y)) - Math.min(...cells.map(c => c.y)) + 1;
      const { width: minWidth, height: minHeight } = def.minFootprint;
      if (!cells.length || width < minWidth || height < minHeight || new Set(cells.map(c => `${c.x},${c.y}`)).size !== width * height) {
        return `${def.name} needs a clear rectangle of at least ${minWidth} × ${minHeight} cells.`;
      }
    }
    return null;
  }

  private getDeckAdditionError(): string | null {
    const outdoor = this.rooms.find(room => ROOM_CATALOG[room.typeId].topDeckOnly);
    return outdoor ? `Remove ${ROOM_CATALOG[outdoor.typeId].name} before adding a deck; its launch tower needs open sky.` : null;
  }

  private normalizeFixedAttractions(rooms: RoomInstance[], width: number, height: number, decks: number, active: boolean, staff: StaffMember[]): RoomInstance[] {
    let result = [...rooms];
    for (const room of rooms) {
      const def = ROOM_CATALOG[room.typeId], fixed = def.fixedFootprint;
      if (!fixed) continue;
      const w = (room.rotation ?? 0) % 2 ? fixed.height : fixed.width;
      const h = (room.rotation ?? 0) % 2 ? fixed.width : fixed.height;
      // Shared X/Y footprint: every deck uses the same width.
      const deckW = width;
      const x = Math.max(0, Math.min(deckW - w, Math.min(...room.cells.map(c => c.x))));
      const y = Math.max(0, Math.min(height - h, Math.min(...room.cells.map(c => c.y))));
      const cells = Array.from({ length: w * h }, (_, i) => ({ x: x + i % w, y: y + Math.floor(i / w) }));
      const blocked = w > deckW || h > height || room.z !== decks - 1 || cells.some(c =>
        (active ? this.isAccessReserved(c.x, c.y, room.z) : room.z === 0 && c.x === Math.floor(width / 2) && c.y === 0) ||
        result.some(other => other.id !== room.id && other.z === room.z && other.cells.some(p => p.x === c.x && p.y === c.y))) ||
        (active && this.deckCallbacks.hasInteriorWallInRect?.(x, y, x + w - 1, y + h - 1, room.z));
      if (blocked) {
        const refund = def.cost + Math.max(0, room.cells.length - 1) * def.costPerCell;
        this.funds += refund; result = result.filter(r => r.id !== room.id);
        for (const member of staff) {
          member.assignedRoomIds = member.assignedRoomIds.filter(id => id !== room.id);
          if (member.assignedRoomId === room.id) member.assignedRoomId = member.assignedRoomIds[0] ?? null;
          if (member.activeRoomId === room.id) member.activeRoomId = null;
        }
        this.pushLog(`Refunded ${def.name} (${room.code}, $${refund.toLocaleString()}): its fixed 5 × 6 footprint needs clear top-deck space.`, 'info');
      } else if (room.cells.length !== 30 || room.cells.some(c => !cells.some(p => p.x === c.x && p.y === c.y))) {
        room.cells = cells; room.x = x; room.y = y;
        this.pushLog(`Updated ${def.name} (${room.code}) to its fixed 5 × 6 footprint.`, 'info');
      }
    }
    return result;
  }

  isPortUnlocked(portId: string): boolean {
    const port = getPortById(portId);
    if (!port) return false;
    return this.getStars() >= port.minStars && this.voyageNumber >= port.minVoyages;
  }

  isStaffRoleUnlocked(role: StaffRole): boolean {
    const info = STAFF_ROLE_INFO[role];
    if (this.getProgressionTier() < info.requiredTier) return false;
    return !info.requiredTech || this.unlockedTech.has(info.requiredTech);
  }

  private staffRoleUnlockMessage(role: StaffRole): string {
    const info = STAFF_ROLE_INFO[role];
    if (this.getProgressionTier() < info.requiredTier) {
      return `${info.label} unlocks at Tier ${info.requiredTier}.`;
    }
    if (info.requiredTech) {
      const tech = TECH_CATALOG.find((t) => t.id === info.requiredTech);
      return `${info.label} requires the ${tech?.name ?? 'required license'} license (buy it in Unlocks).`;
    }
    return `${info.label} is locked.`;
  }

  getBuilderDiscountPct(): number {
    // Builders only earn their discount after one completed voyage; this blocks
    // hire-for-one-build-then-fire arbitrage.
    return Math.min(
      24,
      this.staff.filter((member) => member.role === 'builder' && this.sailedVoyages >= 1).length *
        8
    );
  }

  getDrydockCost(baseCost: number): number {
    return Math.round(baseCost * (1 - this.getBuilderDiscountPct() / 100));
  }

  isInInternationalWaters(): boolean {
    if (this.phase !== 'sailing') return false;
    if (this.isPerpetualVoyage) return this.cruiseDay >= 1 && this.legElapsedSec >= 4;
    const legDuration = this.getCurrentLegDurationSec();
    const progress = clamp(this.legElapsedSec / legDuration, 0, 1);
    return progress >= 0.22 && progress <= 0.78;
  }

  private getCurrentLegDurationSec(): number {
    const lengthDef = CRUISE_LENGTHS[this.selectedCruiseLength];
    if (this.isPerpetualVoyage || lengthDef.days === null) {
      return lengthDef.secondsPerDay;
    }
    const stops = Math.max(1, this.selectedRoute.length);
    return Math.max(22, Math.round((lengthDef.days * lengthDef.secondsPerDay) / stops));
  }

  buyCruiseLength(id: CruiseLengthId): { ok: boolean; message?: string } {
    if (this.unlockedCruiseLengths.has(id)) return { ok: false, message: 'Already unlocked.' };
    const def = CRUISE_LENGTHS[id];
    if (this.voyageNumber < def.minVoyages) {
      return { ok: false, message: `Complete ${def.minVoyages} voyage(s) first.` };
    }
    if (this.getStars() < def.minStars) {
      return { ok: false, message: `Reach ${def.minStars}★ rating first.` };
    }
    if (this.funds < def.unlockCost) {
      return { ok: false, message: `Need $${def.unlockCost.toLocaleString()}.` };
    }
    this.funds -= def.unlockCost;
    this.unlockedCruiseLengths.add(id);
    if (this.phase === 'drydock') this.selectedCruiseLength = id;
    this.pushLog(
      id === 'perpetual'
        ? 'ENDGAME UNLOCKED: Perpetual Casino Cruise! Guests are trapped aboard until YOU click Return to Dock!'
        : `Unlocked Cruise Duration: ${def.name}!`,
      'good'
    );
    this.checkMilestones();
    this.emit();
    return { ok: true };
  }

  selectCruiseLength(id: CruiseLengthId): { ok: boolean; message?: string } {
    if (this.phase !== 'drydock') {
      return { ok: false, message: 'Change cruise duration while in Drydock.' };
    }
    if (!this.unlockedCruiseLengths.has(id)) {
      return { ok: false, message: 'Unlock this cruise duration first.' };
    }
    this.selectedCruiseLength = id;
    this.trimRouteToMaxStops();
    this.emit();
    return { ok: true };
  }

  /**
   * "Return to Dock" button during any voyage:
   * - On Perpetual Cruise: cashes out your endless floating casino run cleanly!
   * - On Timed Cruise: returns early (e.g., to escape a Poop Cruise meltdown).
   */
  returnToDockNow(): void {
    if (this.phase !== 'sailing') return;
    const returnedEarly = !this.isPerpetualVoyage;
    this.activeEvent = null;
    this.pushLog(
      this.isPerpetualVoyage
        ? `Captain ordered Return to Dock after ${this.cruiseDay} day(s) of Perpetual Casino Cruise!`
        : 'Captain ordered an early Return to Dock!',
      'warn'
    );
    this.finishVoyage(returnedEarly);
  }

  buyFlag(flagId: FlagId): { ok: boolean; message?: string } {
    if (this.ownedFlags.has(flagId)) return { ok: false, message: 'Flag already in your locker.' };
    const def = FLAG_CATALOG[flagId];
    if (this.funds < def.unlockCost) {
      return { ok: false, message: `Need $${def.unlockCost} to register under ${def.name}.` };
    }
    this.funds -= def.unlockCost;
    this.ownedFlags.add(flagId);
    if (this.phase === 'drydock' || this.unlockedTech.has('flag_locker')) {
      this.activeFlag = flagId;
    }
    this.pushLog(`Acquired ${def.emoji} ${def.name}!`, 'good');
    this.checkMilestones();
    this.emit();
    return { ok: true };
  }

  hoistFlag(flagId: FlagId): { ok: boolean; message?: string } {
    if (!this.ownedFlags.has(flagId)) {
      return { ok: false, message: 'Purchase this flag registration first.' };
    }
    if (this.phase === 'sailing' && !this.unlockedTech.has('flag_locker')) {
      return {
        ok: false,
        message: 'Unlock Velcro Multi-Flag Locker to hot-swap flags mid-voyage!',
      };
    }
    if (this.activeFlag === flagId) return { ok: true };
    this.activeFlag = flagId;
    const def = FLAG_CATALOG[flagId];
    if (this.phase === 'sailing') {
      this.maritimeHeat = clamp(this.maritimeHeat + 6, 0, 100);
      this.pushLog(
        `Hot-swapped mast to ${def.emoji} ${def.name} mid-voyage! (+6 Maritime Heat)`,
        'warn'
      );
    } else {
      this.pushLog(`Hoisted ${def.emoji} ${def.name} at Home Pier.`, 'info');
    }
    this.emit();
    return { ok: true };
  }

  getSnapshot(): SimSnapshot {
    const legDuration = this.getCurrentLegDurationSec();
    const legProgress = this.phase === 'sailing' ? clamp(this.legElapsedSec / legDuration, 0, 1) : 0;
    const vessel = VESSEL_CLASSES[this.vesselClassId];
    const roomStaffing = this.computeRoomStaffingMap();
    const roomEnv = this.computeAllRoomEnv();
    const capacity = this.getCapacity();
    const demandPassengers = this.phase === 'sailing' ? this.passengers : capacity;
    const routeChaos = this.selectedRoute.reduce((max, id) => {
      const port = getPortById(id);
      return port ? Math.max(max, port.chaosRating) : max;
    }, 1);
    const opsSatisfaction = computeOpsSatisfaction({
      rooms: this.rooms,
      staffing: roomStaffing,
      roomEnv,
      staff: this.staff,
      smartManagerEnabled: this.smartManagerEnabled,
      demandPassengers,
      chaosRating: routeChaos,
      cruiseLengthId: this.selectedCruiseLength,
    });
    return {
      phase: this.phase,
      activeShipId: this.activeShipId,
      fleet: this.getOwnedShips().map(({ id, berth, vesselClassId, hullWidth, hullHeight, deckCount }) =>
        ({ id, berth, vesselClassId, hullWidth, hullHeight, deckCount })),
      voyageNumber: this.voyageNumber,
      funds: Math.round(this.funds),
      debtBalance: Math.round(this.debtBalance),
      debtPaymentPerDay: Math.round(this.debtPaymentPerDay),
      netEquity: this.getNetEquity(),
      reputation: Math.round(this.reputation),
      stars: this.getStars(),
      progressionTier: this.getProgressionTier(),
      nextStarRep: this.getNextStarRep(),
      hallwayReport: this.getHallwayReport(),
      roomStaffing,
      roomEnv,
      projectedPL: this.getProjectedVoyagePL(),
      vesselClassId: this.vesselClassId,
      shipClassName: vessel.name,
      hullWidth: this.hullWidth,
      hullHeight: this.hullHeight,
      deckCount: this.deckCount,
      maxCapacity: vessel.maxCapacity,
      hullAtMaxStats: this.isHullAtMaxStats(),
      passengers: this.passengers,
      capacity,
      staffCapacity: this.getStaffCapacity(),
      serviceCapacity: this.getServiceCapacity(),
      opsSatisfaction,
      milestones: this.buildMilestones(),
      unlockedAchievements: [...this.unlockedAchievements],
      latestAchievement: this.latestAchievement ? { ...this.latestAchievement } : null,
      stats: {
        happiness: Math.round(this.stats.happiness),
        hunger: Math.round(this.stats.hunger),
        boredom: Math.round(this.stats.boredom),
        health: Math.round(this.stats.health),
      },
      smartManagerUnlocked: this.unlockedTech.has('smart_manager'),
      smartManagerEnabled: this.smartManagerEnabled,
      maxRouteStops: this.getMaxRouteStops(),
      selectedRoute: [...this.selectedRoute],
      currentLegIndex: this.currentLegIndex,
      legProgress,
      cruiseDay: this.cruiseDay,
      selectedCruiseLength: this.selectedCruiseLength,
      unlockedCruiseLengths: [...this.unlockedCruiseLengths],
      isPerpetualVoyage: this.isPerpetualVoyage,
      inInternationalWaters: this.isInInternationalWaters(),
      activeFlag: this.activeFlag,
      ownedFlags: [...this.ownedFlags],
      canHotSwapFlags: this.unlockedTech.has('flag_locker'),
      maritimeHeat: Math.round(this.maritimeHeat),
      speed: this.speed,
      drydockLaborCostPerMinute: Math.round(
        this.staff
          .filter((member) => ['janitor', 'housekeeping', 'mechanic'].includes(member.role))
          .reduce((sum, member) => sum + member.wagePerDay / 2, 0)
      ),
      builderDiscountPct: this.getBuilderDiscountPct(),
      rooms: this.rooms.map((r) => ({ ...r, cells: r.cells.map((c) => ({ ...c })) })),
      staff: this.staff.map((s) => ({ ...s })),
      unlockedTech: [...this.unlockedTech],
      activeEvent: this.activeEvent ? { ...this.activeEvent } : null,
      lastSummary: this.lastSummary ? { ...this.lastSummary } : null,
      voyageHistory: [...this.voyageHistory],
      logs: this.logs.slice(0, 18),
      activeFlags: [...this.flags],
    };
  }

  // ── BUILDING & DRYDOCK ──────────────────────────────────────────────────────────────────

  /**
   * Drag-and-drop rectangular zone placement (Cities: Skylines / SimTower style):
   * - Single click = 1x1; drag across tiles = WxH room/zone!
   * - A drag that starts inside an existing zone of the same type extends that zone
   *   with the new tiles instead of failing on the overlap.
   * - Per-room cabins (Single/Double/Deluxe/Staff) create ONE room with fixed capacity regardless of WxH.
   * - Per-cell zones (Food/Casino/Pool/Theater/Head/MedBay) merge with adjacent same-type zones or create a new multi-cell zone.
   */
  placeZoneRect(
    typeId: RoomTypeId,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    z: number,
    expandCabin = false,
    origin?: { x: number; y: number },
    rotation: PlacementRotation = 0
  ): { ok: boolean; message?: string } {
    const minX = Math.min(x0, x1);
    const maxX = Math.max(x0, x1);
    const minY = Math.min(y0, y1);
    const maxY = Math.max(y0, y1);
    if (z < 0 || z >= this.deckCount || minX < 0 || minY < 0 || maxX >= this.getDeckWidth(z) || maxY >= this.hullHeight) {
      return { ok: false, message: 'The rotated room must fit entirely on the deck.' };
    }
    if (minX === maxX && minY === maxY) {
      return this.placeRoom(typeId, minX, minY, z, expandCabin, rotation);
    }

    if (this.phase !== 'drydock') {
      return { ok: false, message: 'Return to Drydock before zoning rooms.' };
    }
    if (!this.isRoomUnlocked(typeId)) {
      return { ok: false, message: this.roomUnlockMessage(typeId) };
    }

    const def = ROOM_CATALOG[typeId];
    const cells: { x: number; y: number }[] = [];
    const isHallway = typeId === 'hallway';

    // Starting a drag inside an existing zone of the same type extends it,
    // instead of rejecting the whole drag as an overlap.
    const originRoom = origin ? this.getRoomAt(origin.x, origin.y, z) : undefined;
    const extendTarget =
      originRoom && originRoom.typeId === typeId ? originRoom : undefined;
    if (extendTarget && def.fixedFootprint) return { ok: false, message: `${def.name} cannot be resized. Place a separate park on empty floor.` };

    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        if (this.isAccessReserved(x, y, z)) {
          // Hallways may brush reserved entrance/stairs — skip those tiles so corridors
          // can connect continuously from the Gangway/Stairs for Set Sail pathing.
          if (isHallway) continue;
          return { ok: false, message: this.accessBlockMessage(z, false) };
        }
        const occupant = this.getRoomAt(x, y, z);
        if (occupant && occupant !== extendTarget) {
          return { ok: false, message: `Tile (${x}, ${y}) is already occupied — drag over empty floor.` };
        }
        if (!occupant) cells.push({ x, y });
      }
    }

    if (isHallway && cells.length === 0) {
      return { ok: false, message: this.accessBlockMessage(z, true) };
    }

    const placementError = this.getRoomPlacementError(typeId, [...(extendTarget?.cells ?? []), ...cells], z, rotation);
    if (placementError) return { ok: false, message: placementError };

    if (this.deckCallbacks.hasInteriorWallInRect?.(minX, minY, maxX, maxY, z)) {
      return {
        ok: false,
        message: 'Room cannot contain interior walls — walls may only border the zone.',
      };
    }

    if (extendTarget) {
      if (cells.length === 0) {
        return {
          ok: false,
          message: `Drag beyond ${def.name} (${extendTarget.code}) to add cells.`,
        };
      }
      const totalCost = this.getDrydockCost(cells.length * def.costPerCell);
      if (this.funds < totalCost) {
        return {
          ok: false,
          message: `Need $${totalCost.toLocaleString()} for ${cells.length} new tiles (Loans always available!).`,
        };
      }
      this.funds -= totalCost;
      extendTarget.cells.push(...cells.map((cell) => rotation === (extendTarget.rotation ?? 0) ? cell : { ...cell, rotation }));
      const serveCap = extendTarget.cells.length * def.servePerCell;
      const bunks = staffBunksForRoom(typeId, extendTarget.cells.length);
      this.pushLog(
        typeId === 'hallway'
          ? `Extended ${def.name} (${extendTarget.code}) by +${cells.length} cells → ${extendTarget.cells.length} cells of free walkway.`
          : def.countMode === 'per_room'
            ? `Enlarged ${def.name} (${extendTarget.code}) by +${cells.length} cells → ${extendTarget.cells.length} cells (still ${def.capacity} passenger${def.capacity === 1 ? '' : 's'}/room${bunks > 0 ? `, ${bunks} bunk${bunks === 1 ? '' : 's'}` : ''}, -$${totalCost}).`
            : `Expanded ${def.name} (${extendTarget.code}) by +${cells.length} cells → ${extendTarget.cells.length} cells (serves ${serveCap} passengers, -$${totalCost}).`,
        'good'
      );
      this.checkMilestones();
      this.deckCallbacks.onRoomsChanged?.();
      this.emit();
      return { ok: true };
    }

    if (isRoomTooSmall(typeId, cells.length)) {
      return {
        ok: false,
        message: `${def.name} requires at least ${def.minCells} cells.`,
      };
    }
    // If service zone touches an existing zone of same type, expand that zone
    let adjacentSame: RoomInstance | undefined;
    if (def.countMode === 'per_cell' && !def.minFootprint && !def.fixedFootprint) {
      for (const c of cells) {
        adjacentSame = this.findAdjacentRoomOfType(typeId, c.x, c.y, z);
        if (adjacentSame) break;
      }
    }

    if (adjacentSame) {
      const totalCost = this.getDrydockCost(cells.length * def.costPerCell);
      if (this.funds < totalCost) {
        return { ok: false, message: `Need $${totalCost.toLocaleString()} for ${cells.length} tiles (Loans always available!).` };
      }
      this.funds -= totalCost;
      adjacentSame.cells.push(...cells.map((cell) => rotation === (adjacentSame!.rotation ?? 0) ? cell : { ...cell, rotation }));
      const serveCap = adjacentSame.cells.length * def.servePerCell;
      this.pushLog(
        typeId === 'hallway'
          ? `Extended ${def.name} (${adjacentSame.code}) by +${cells.length} cells → ${adjacentSame.cells.length} cells of free walkway.`
          : `Expanded ${def.name} (${adjacentSame.code}) by +${cells.length} cells → ${adjacentSame.cells.length} cells (serves ${serveCap} passengers, -$${totalCost}).`,
        'good'
      );
      this.checkMilestones();
      this.deckCallbacks.onRoomsChanged?.();
      this.emit();
      return { ok: true };
    }

    const vessel = VESSEL_CLASSES[this.vesselClassId];
    if (def.capacity > 0 && this.getCapacity() + def.capacity > vessel.maxCapacity) {
      return {
        ok: false,
        message: `${vessel.name} maxed out at ${vessel.maxCapacity} berths! Commission a bigger Vessel Class.`,
      };
    }

    const totalCost = this.getDrydockCost(def.cost + Math.max(0, cells.length - 1) * def.costPerCell);
    if (this.funds < totalCost) {
      return { ok: false, message: `Need $${totalCost.toLocaleString()} (take a Bank Loan anytime!).` };
    }

    this.funds -= totalCost;
    const room = this.createRoomInternal(typeId, cells[0].x, cells[0].y, z, rotation);
    room.cells = cells;
    const w = maxX - minX + 1;
    const h = maxY - minY + 1;
    const bunks = staffBunksForRoom(typeId, cells.length);
    this.pushLog(
      typeId === 'hallway'
        ? `Zoned ${w}×${h} ${def.name} (${room.code}) — ${cells.length} cells of free walkway.`
        : def.countMode === 'per_room'
          ? `Zoned ${w}×${h} ${def.name} (${room.code}) — ${bunks > 0 ? `+${bunks} crew bunk${bunks === 1 ? '' : 's'}` : `+${def.capacity} passenger${def.capacity === 1 ? '' : 's'}/room`} (-$${totalCost}).`
          : `Zoned ${w}×${h} ${def.name} (${room.code}) — ${cells.length} cells, serves ${cells.length * def.servePerCell} passengers (-$${totalCost}).`,
      'good'
    );
    this.checkMilestones();
    this.deckCallbacks.onRoomsChanged?.();
    this.emit();
    return { ok: true };
  }

  placeRoom(
    typeId: RoomTypeId,
    x: number,
    y: number,
    z: number,
    expandCabin = false,
    rotation: PlacementRotation = 0
  ): { ok: boolean; message?: string } {
    const footprint = ROOM_CATALOG[typeId].fixedFootprint;
    if (footprint) {
      const width = rotation % 2 ? footprint.height : footprint.width;
      const height = rotation % 2 ? footprint.width : footprint.height;
      return this.placeZoneRect(typeId, x, y, x + width - 1, y + height - 1, z, false, undefined, rotation);
    }
    if (z < 0 || z >= this.deckCount || x < 0 || y < 0 || x >= this.getDeckWidth(z) || y >= this.hullHeight) {
      return { ok: false, message: 'The room must fit entirely on the deck.' };
    }
    if (this.phase !== 'drydock') {
      return { ok: false, message: 'Return to Drydock before building rooms.' };
    }
    const placementError = this.getRoomPlacementError(typeId, [{ x, y }], z);
    if (placementError) return { ok: false, message: placementError };
    if (!this.isRoomUnlocked(typeId)) {
      return { ok: false, message: this.roomUnlockMessage(typeId) };
    }
    if (this.isAccessReserved(x, y, z)) {
      return { ok: false, message: this.accessBlockMessage(z, typeId === 'hallway') };
    }
    if (this.getRoomAt(x, y, z)) {
      return { ok: false, message: 'Tile already occupied. Use Demolish or pick an empty tile.' };
    }
    const def = ROOM_CATALOG[typeId];
    const adjacentSame = this.findAdjacentRoomOfType(typeId, x, y, z);

    // Per-cell service zones automatically expand when painted adjacent to the same room type!
    // Per-room cabins stay separate rooms unless Shift-clicked (expandCabin) to enlarge a room without adding berths.
    if (adjacentSame && (def.countMode === 'per_cell' || expandCabin)) {
      const tileCost = this.getDrydockCost(def.costPerCell);
      if (this.funds < tileCost) {
        return { ok: false, message: `Need $${tileCost} to expand ${def.name} (Loans always available!).` };
      }
      this.funds -= tileCost;
      adjacentSame.cells.push(rotation === (adjacentSame.rotation ?? 0) ? { x, y } : { x, y, rotation });
      const newCap = adjacentSame.cells.length * def.servePerCell;
      this.pushLog(
        def.countMode === 'per_cell'
          ? `Expanded ${def.name} (${adjacentSame.code}) to ${adjacentSame.cells.length} cells (serves ${newCap} passengers, -$${tileCost}).`
          : `Enlarged ${def.name} (${adjacentSame.code}) to ${adjacentSame.cells.length} cells (still ${def.capacity} passengers/room, -$${tileCost}).`,
        'good'
      );
      this.checkMilestones();
      this.deckCallbacks.onRoomsChanged?.();
      this.emit();
      return { ok: true };
    }

    if (isRoomTooSmall(typeId, 1)) {
      return {
        ok: false,
        message: `${def.name} requires at least ${def.minCells} cells.`,
      };
    }

    const vessel = VESSEL_CLASSES[this.vesselClassId];
    if (def.capacity > 0 && this.getCapacity() + def.capacity > vessel.maxCapacity) {
      return {
        ok: false,
        message: `${vessel.name} maxed out at ${vessel.maxCapacity} berths! Commission a bigger Vessel Class in Shipyard.`,
      };
    }
    const buildCost = this.getDrydockCost(def.cost);
    if (this.funds < buildCost) {
      return { ok: false, message: `Need $${buildCost} (have $${Math.round(this.funds)} — take a Bank Loan anytime!).` };
    }
    this.funds -= buildCost;
    const room = this.createRoomInternal(typeId, x, y, z, rotation);
    this.pushLog(
      typeId === 'hallway'
        ? `Zoned 1×1 ${def.name} (${room.code}) on Deck ${z + 1} — free walkway.`
        : def.countMode === 'per_room'
          ? `Built ${def.name} (${room.code}) on Deck ${z + 1} (+${def.capacity} passengers/room, -$${buildCost}).`
          : `Zoned ${def.name} (${room.code}) on Deck ${z + 1} (serves ${def.servePerCell}/cell, -$${buildCost}).`,
      'good'
    );
    this.checkMilestones();
    this.deckCallbacks.onRoomsChanged?.();
    this.emit();
    return { ok: true };
  }

  /**
   * Paste a copied room footprint with an exact cell shape (box-copy clipboard).
   * Charges the same as a fresh room of this type so cloning isn't a free-money glitch.
   */
  placeRoomCells(
    typeId: RoomTypeId,
    cells: { x: number; y: number; rotation?: PlacementRotation }[],
    z: number,
    rotation: PlacementRotation = 0
  ): { ok: boolean; message?: string; roomId?: string } {
    if (this.phase !== 'drydock') {
      return { ok: false, message: 'Return to Drydock before pasting rooms.' };
    }
    if (cells.length === 0) {
      return { ok: false, message: 'Copied room has no cells.' };
    }
    const placementError = this.getRoomPlacementError(typeId, cells, z, rotation);
    if (placementError) return { ok: false, message: placementError };
    if (!this.isRoomUnlocked(typeId)) {
      return { ok: false, message: this.roomUnlockMessage(typeId) };
    }
    const def = ROOM_CATALOG[typeId];
    const isHallway = typeId === 'hallway';
    // Hall paste may overlap reserved entrance/stairs — drop those tiles, keep the corridor.
    const placeCells = isHallway
      ? cells.filter((c) => !this.isAccessReserved(c.x, c.y, z))
      : cells;
    if (isHallway && placeCells.length === 0) {
      return { ok: false, message: this.accessBlockMessage(z, true) };
    }
    for (const c of placeCells) {
      if (z < 0 || z >= this.deckCount || c.x < 0 || c.y < 0 || c.x >= this.getDeckWidth(z) || c.y >= this.hullHeight) {
        return { ok: false, message: 'Copied rooms must fit entirely on the deck.' };
      }
      if (this.isAccessReserved(c.x, c.y, z)) {
        return { ok: false, message: this.accessBlockMessage(z, false) };
      }
      if (this.getRoomAt(c.x, c.y, z)) {
        return {
          ok: false,
          message: `Tile (${c.x}, ${c.y}) is already occupied — paste over empty floor.`,
        };
      }
    }
    if (isRoomTooSmall(typeId, placeCells.length)) {
      return {
        ok: false,
        message: `${def.name} requires at least ${def.minCells} cells.`,
      };
    }
    const vessel = VESSEL_CLASSES[this.vesselClassId];
    if (def.capacity > 0 && this.getCapacity() + def.capacity > vessel.maxCapacity) {
      return {
        ok: false,
        message: `${vessel.name} maxed out at ${vessel.maxCapacity} berths! Commission a bigger Vessel Class.`,
      };
    }
    const totalCost = this.getDrydockCost(def.cost + Math.max(0, placeCells.length - 1) * def.costPerCell);
    if (this.funds < totalCost) {
      return { ok: false, message: `Need $${totalCost.toLocaleString()} to paste (take a Bank Loan anytime!).` };
    }

    this.funds -= totalCost;
    const anchor = placeCells[0];
    const room = this.createRoomInternal(typeId, anchor.x, anchor.y, z, rotation);
    room.cells = placeCells.map((c) => ({ ...c }));
    this.pushLog(
      typeId === 'hallway'
        ? `Pasted ${def.name} (${room.code}) on Deck ${z + 1} — ${room.cells.length} cells of free walkway.`
        : def.countMode === 'per_room'
          ? `Pasted ${def.name} (${room.code}) on Deck ${z + 1} (+${def.capacity} passengers/room, -$${totalCost}).`
          : `Pasted ${def.name} (${room.code}) on Deck ${z + 1} (${room.cells.length} cells, -$${totalCost}).`,
      'good'
    );
    this.checkMilestones();
    this.deckCallbacks.onRoomsChanged?.();
    this.emit();
    return { ok: true, roomId: room.id };
  }

  /** Turn the furnishings in an existing zone without rebuilding or charging for it. */
  rotateRoom(roomId: string): { ok: boolean; message?: string } {
    if (this.phase !== 'drydock') return { ok: false, message: 'Return to Drydock to rotate rooms.' };
    const room = this.rooms.find((candidate) => candidate.id === roomId);
    if (!room) return { ok: false, message: 'Room not found.' };
    const fixed = ROOM_CATALOG[room.typeId].fixedFootprint;
    if (fixed) {
      const rotation = (((room.rotation ?? 0) + 1) % 4) as PlacementRotation;
      const width = rotation % 2 ? fixed.height : fixed.width, height = rotation % 2 ? fixed.width : fixed.height;
      const x = Math.min(...room.cells.map(c => c.x)), y = Math.min(...room.cells.map(c => c.y));
      if (x + width > this.getDeckWidth(room.z) || y + height > this.hullHeight) return { ok: false, message: 'The rotated park must fit entirely on the deck.' };
      const cells = Array.from({ length: width * height }, (_, i) => ({ x: x + i % width, y: y + Math.floor(i / width) }));
      if (cells.some(c => this.isAccessReserved(c.x, c.y, room.z) || (this.getRoomAt(c.x, c.y, room.z)?.id ?? room.id) !== room.id))
        return { ok: false, message: `Clear the full ${width} × ${height} footprint before rotating the park.` };
      if (this.deckCallbacks.hasInteriorWallInRect?.(x, y, x + width - 1, y + height - 1, room.z))
        return { ok: false, message: 'The rotated park cannot contain interior walls.' };
      room.cells = cells; room.x = x; room.y = y;
    }
    room.rotation = (((room.rotation ?? 0) + 1) % 4) as PlacementRotation;
    for (const cell of room.cells) {
      if (cell.rotation !== undefined) cell.rotation = ((cell.rotation + 1) % 4) as PlacementRotation;
    }
    this.deckCallbacks.onRoomsChanged?.();
    this.emit();
    return { ok: true };
  }

  private findAdjacentRoomOfType(
    typeId: RoomTypeId,
    x: number,
    y: number,
    z: number
  ): RoomInstance | undefined {
    const dirs = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];
    for (const [dx, dy] of dirs) {
      const nx = x + dx;
      const ny = y + dy;
      // Walls fully separate rooms — no bleed-through merge across a shared edge.
      if (this.deckCallbacks.hasWallBetween?.(x, y, nx, ny, z)) continue;
      const neighbor = this.getRoomAt(nx, ny, z);
      if (neighbor && neighbor.typeId === typeId) return neighbor;
    }
    return undefined;
  }

  /**
   * Upgrade an existing dragged zone in-place to the next tier
   * (e.g. Single Cabin → Double Cabin → Deluxe Suite; Snack Bar → Cocktail Bar → Buffet → Michelin;
   *  Slot Floor → Blackjack Tables → Grand Theater).
   */
  upgradeRoomZone(roomId: string, targetTypeId?: RoomTypeId): { ok: boolean; message?: string } {
    if (this.phase !== 'drydock') {
      return { ok: false, message: 'Return to Drydock to upgrade rooms.' };
    }
    const room = this.rooms.find((r) => r.id === roomId);
    if (!room) return { ok: false, message: 'Room not found.' };

    const curDef = ROOM_CATALOG[room.typeId];
    const choices = curDef.upgradeOptions ?? (curDef.upgradesTo ? [curDef.upgradesTo] : []);
    const nextTypeId = targetTypeId ?? choices[0];
    if (!nextTypeId || !choices.includes(nextTypeId)) {
      return { ok: false, message: `${curDef.name} is already at max tier!` };
    }
    const nextDef = ROOM_CATALOG[nextTypeId];
    if (isRoomTooSmall(nextTypeId, room.cells.length)) {
      return {
        ok: false,
        message: `${nextDef.name} requires at least ${nextDef.minCells} cells.`,
      };
    }
    if (!this.isRoomUnlocked(nextTypeId)) {
      return { ok: false, message: this.roomUnlockMessage(nextTypeId) };
    }

    const extraCap = Math.max(0, nextDef.capacity - curDef.capacity);
    const vessel = VESSEL_CLASSES[this.vesselClassId];
    if (extraCap > 0 && this.getCapacity() + extraCap > vessel.maxCapacity) {
      return {
        ok: false,
        message: `${vessel.name} maxed at ${vessel.maxCapacity} berths! Commission a bigger Vessel Class first.`,
      };
    }

    const cost = this.getDrydockCost(curDef.upgradeCosts?.[nextTypeId] ?? curDef.upgradeCost ?? 0);
    if (this.funds < cost) {
      return { ok: false, message: `Need $${cost.toLocaleString()} (Quick Loan always available!).` };
    }

    this.funds -= cost;
    room.typeId = nextDef.id;
    room.cleanliness = 100;
    room.broken = false;
    // Drop stations that no longer match the new room type (e.g. Bartender on Buffet).
    for (const s of this.staff) {
      if (!isStaffAssignedToRoom(s, room.id)) continue;
      const stillOk = getEligibleRoomsForRole(s.role, this.rooms).some((r) => r.id === room.id);
      if (stillOk) continue;
      if (s.role === 'housekeeping' || s.role === 'janitor') {
        s.assignedRoomIds = getAssignedRoomIds(s).filter((id) => id !== room.id);
        s.assignedRoomId = s.assignedRoomIds[0] ?? null;
      } else {
        s.assignedRoomId = null;
        s.assignedRoomIds = [];
      }
      if (s.activeRoomId === room.id) s.activeRoomId = null;
    }
    this.pushLog(
      `Upgraded Room ${room.code}: ${curDef.shortLabel} → ${nextDef.name} (-$${cost.toLocaleString()})!`,
      'good'
    );
    this.checkMilestones();
    this.deckCallbacks.onRoomsChanged?.();
    this.emit();
    return { ok: true };
  }

  /**
   * Clear tool: hitting any cell of a room removes the entire room
   * (not a single cell). Returns the removed room id when successful.
   */
  removeRoom(x: number, y: number, z: number): { ok: boolean; message?: string; roomId?: string } {
    if (this.phase !== 'drydock') {
      return { ok: false, message: 'Can only remodel in Drydock.' };
    }
    const room = this.getRoomAt(x, y, z);
    if (!room) return { ok: false, message: 'No room on that tile.' };
    const def = ROOM_CATALOG[room.typeId];

    const idx = this.rooms.indexOf(room);
    if (idx !== -1) this.rooms.splice(idx, 1);
    const cellCount = Math.max(1, room.cells.length);
    const refund = Math.round(
      (def.cost + Math.max(0, cellCount - 1) * def.costPerCell) * 0.5
    );
    this.funds += refund;
    for (const s of this.staff) {
      if (s.assignedRoomId === room.id) s.assignedRoomId = null;
      s.assignedRoomIds = (s.assignedRoomIds ?? []).filter((id) => id !== room.id);
      if (s.role === 'housekeeping' || s.role === 'janitor') {
        s.assignedRoomId = s.assignedRoomIds[0] ?? null;
      }
      if (s.activeRoomId === room.id) s.activeRoomId = null;
    }
    this.invalidateVoyageLocksForRoom(room.id);
    this.pushLog(
      `Cleared ${def.name} (${room.code}, ${cellCount} cell${cellCount === 1 ? '' : 's'}) — salvaged $${refund}.`,
      'info'
    );
    this.deckCallbacks.onRoomsChanged?.();
    this.emit();
    return { ok: true, roomId: room.id };
  }

  private createRoomInternal(typeId: RoomTypeId, x: number, y: number, z: number, rotation: PlacementRotation = 0): RoomInstance {
    const code = this.nextCodeForDeck(z);
    const room: RoomInstance = {
      id: `room-${this.nextRoomSeq++}`,
      code,
      typeId,
      rotation,
      x,
      y,
      z,
      cells: [{ x, y }],
      cleanliness: 100,
      broken: false,
    };
    this.rooms.push(room);
    return room;
  }

  private nextCodeForDeck(z: number): string {
    const used = new Set(this.rooms.filter((r) => r.z === z).map((r) => r.code));
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    for (let i = 0; i < 60; i++) {
      const suffix = i < 26 ? letters[i] : `${letters[Math.floor(i / 26) - 1]}${letters[i % 26]}`;
      const candidate = `${z + 1}${suffix}`;
      if (!used.has(candidate)) return candidate;
    }
    return `${z + 1}X${this.nextRoomSeq}`;
  }

  unlockTech(techId: TechId): { ok: boolean; message?: string } {
    if (this.unlockedTech.has(techId)) return { ok: false, message: 'Already unlocked.' };
    const def = TECH_CATALOG.find((t) => t.id === techId);
    if (!def) return { ok: false, message: 'Unknown unlock.' };
    if (this.voyageNumber < def.minVoyages) {
      return { ok: false, message: `Complete ${def.minVoyages} voyage(s) first.` };
    }
    if (this.getStars() < def.minStars) {
      return { ok: false, message: `Reach ${def.minStars}★ ship rating first.` };
    }
    if (this.funds < def.cost) {
      return { ok: false, message: `Need $${def.cost}.` };
    }

    this.funds -= def.cost;
    this.unlockedTech.add(techId);
    if (techId === 'smart_manager') {
      this.smartManagerEnabled = true;
      this.pushLog(
        'Smart Manager (Chief Purser AI) unlocked & active! Unassigned crew now auto-dispatch.',
        'good'
      );
    } else {
      this.pushLog(`Unlocked ${def.name}! (${def.unlocksText})`, 'good');
    }
    this.checkMilestones();
    this.emit();
    return { ok: true };
  }

  // ── VESSEL DESIGN UPGRADES (STRUCTURAL CAPS) & BANK LOANS ───────────────────────────────

  widenVesselHull(): { ok: boolean; message?: string } {
    if (this.phase !== 'drydock') return { ok: false, message: 'Return to Drydock to modify hull.' };
    const v = VESSEL_CLASSES[this.vesselClassId];
    if (this.hullWidth >= v.maxWidth && this.hullHeight >= v.maxHeight) {
      return {
        ok: false,
        message: `${v.name} hull footprint maxed at ${v.maxWidth}×${v.maxHeight}! Commission a bigger Vessel Class.`,
      };
    }
    const widenCost = this.getDrydockCost(v.widenHullCost);
    if (this.funds < widenCost) {
      return { ok: false, message: `Need $${widenCost.toLocaleString()} (take a Bank Loan if short!).` };
    }
    this.funds -= widenCost;
    const lengthGain = this.vesselClassId === 'mega_leviathan' ? 3 : 2;
    this.hullWidth = Math.min(v.maxWidth, this.hullWidth + lengthGain);
    this.hullHeight = Math.min(v.maxHeight, this.hullHeight + 1);
    this.deckCallbacks.onResizeFootprint(this.hullWidth, this.hullHeight);
    this.pushLog(`Widened ${v.name} hull to ${this.hullWidth}×${this.hullHeight} (-$${widenCost}).`, 'good');
    this.checkMilestones();
    this.emit();
    return { ok: true };
  }

  stampVesselDeck(): { ok: boolean; message?: string } {
    if (this.phase !== 'drydock') return { ok: false, message: 'Return to Drydock to stamp decks.' };
    const error = this.getDeckAdditionError();
    if (error) return { ok: false, message: error };
    const v = VESSEL_CLASSES[this.vesselClassId];
    if (this.deckCount >= v.maxDecks) {
      return {
        ok: false,
        message: `${v.name} maxed out at ${v.maxDecks} decks! Commission a larger Vessel Class.`,
      };
    }
    const deckCost = this.getDrydockCost(v.stampDeckCost);
    if (this.funds < deckCost) {
      return { ok: false, message: `Need $${deckCost.toLocaleString()} to stamp a new deck.` };
    }
    this.funds -= deckCost;
    this.deckCount += 1;
    this.deckCallbacks.onAddDeck();
    this.pushLog(`Added Deck ${this.deckCount} with an open shared footprint (-$${deckCost})!`, 'good');
    this.checkMilestones();
    this.emit();
    return { ok: true };
  }

  upgradeVesselClass(targetId: VesselClassId): { ok: boolean; message?: string } {
    if (this.phase !== 'drydock') return { ok: false, message: 'Commission new vessels in Drydock.' };
    const current = VESSEL_CLASSES[this.vesselClassId];
    const target = VESSEL_CLASSES[targetId];
    if (target.tier <= current.tier) {
      return { ok: false, message: 'Already sailing this vessel class or larger.' };
    }
    if (this.getStars() < target.minStars || this.voyageNumber < target.minVoyages) {
      return {
        ok: false,
        message: `Requires ${target.minStars}★ rating & ${target.minVoyages} voyage(s).`,
      };
    }
    const netCost = this.getDrydockCost(Math.max(0, target.purchaseCost - current.tradeInValue));
    if (this.funds < netCost) {
      return {
        ok: false,
        message: `Need $${netCost.toLocaleString()} after $${current.tradeInValue.toLocaleString()} trade-in (take a Shipyard Loan!).`,
      };
    }

    this.funds -= netCost;
    this.vesselClassId = targetId;
    this.hullWidth = Math.max(this.hullWidth, target.baseWidth);
    this.hullHeight = Math.max(this.hullHeight, target.baseHeight);

    // New boat = empty decks + no crew. Staff cabins (hiring capacity) are wiped with rooms.
    const clearedRooms = this.rooms.length;
    const clearedCrew = this.staff.length;
    this.rooms = [];
    this.staff = [];

    this.deckCallbacks.onResizeFootprint(this.hullWidth, this.hullHeight);
    while (this.deckCount < target.baseDecks) {
      this.deckCount += 1;
      this.deckCallbacks.onAddDeck();
    }
    this.deckCallbacks.onClearLayout?.();
    this.deckCallbacks.onRoomsChanged?.();

    this.pushLog(
      `COMMISSIONED ${target.name}! Traded in ${current.name} for $${current.tradeInValue.toLocaleString()} (net -$${netCost.toLocaleString()}). Hull now ${this.hullWidth}×${this.hullHeight}, ${this.deckCount} decks — cleared ${clearedRooms} room${clearedRooms === 1 ? '' : 's'} and ${clearedCrew} crew for a fresh redesign.`,
      'good'
    );
    const tierBefore = current.tier;
    const tierAfter = this.getProgressionTier();
    if (tierAfter > tierBefore) {
      const unlocked = this.syncTierUnlocks(true);
      this.pushLog(`TIER ${tierAfter} UNLOCKED! New tier: ${unlocked[0] ?? 'upgrades'} — buy licenses in Unlocks.`, 'good');
    } else {
      this.syncTierUnlocks(false);
    }
    this.checkMilestones();
    this.emit();
    return { ok: true };
  }

  takeLoan(loanId: string): { ok: boolean; message?: string } {
    const offer = LOAN_OFFERS.find((l) => l.id === loanId);
    if (!offer) return { ok: false, message: 'Unknown loan.' };
    // Players can ALWAYS take out another loan — sink or float!
    const totalOwed = Math.round(offer.principal * (1 + offer.interestRate));
    this.funds += offer.principal;
    this.debtBalance += totalOwed;
    this.debtPaymentPerDay += offer.paymentPerDay;
    this.totalLoansTaken += 1;
    this.pushLog(
      `Bank Loan Approved: +$${offer.principal.toLocaleString()} cash (owe $${totalOwed.toLocaleString()} @ $${offer.paymentPerDay}/day).`,
      'warn'
    );
    this.checkMilestones();
    this.emit();
    return { ok: true };
  }

  payDownDebt(amount: number): { ok: boolean; message?: string } {
    if (this.debtBalance <= 0) return { ok: false, message: 'You are debt-free!' };
    const pay = Math.min(amount, this.debtBalance);
    if (this.funds < pay) return { ok: false, message: `Need $${pay.toLocaleString()} cash to pay down.` };
    this.funds -= pay;
    this.debtBalance -= pay;
    if (this.debtBalance <= 0) {
      this.debtBalance = 0;
      this.debtPaymentPerDay = 0;
      this.pushLog('Paid off all maritime loans — 100% debt-free!', 'good');
    } else {
      this.debtPaymentPerDay = Math.min(this.debtPaymentPerDay, Math.max(120, Math.round(this.debtBalance * 0.14)));
      this.pushLog(`Paid down $${pay.toLocaleString()} debt (remaining: $${this.debtBalance.toLocaleString()}).`, 'good');
    }
    this.emit();
    return { ok: true };
  }

  // ── STAFF & TWO-GEAR MANAGEMENT (SMART MANAGER + MICRO PERK) ────────────────────────────

  hireStaff(role: StaffRole): { ok: boolean; message?: string; staffId?: string } {
    if (!this.isStaffRoleUnlocked(role)) {
      return { ok: false, message: this.staffRoleUnlockMessage(role) };
    }
    const staffCap = this.getStaffCapacity();
    if (this.staff.length >= staffCap) {
      return {
        ok: false,
        message: `Crew quarters full (${this.staff.length}/${staffCap})! Zone or enlarge a Crew Cabin (1 bunk per cell) first.`,
      };
    }
    const info = STAFF_ROLE_INFO[role];
    if (this.funds < info.hireCost) {
      return { ok: false, message: `Need $${info.hireCost} signing bonus.` };
    }
    this.funds -= info.hireCost;
    const usedNames = new Set(this.staff.map((s) => s.name));
    const pool = STAFF_NAME_POOL[role];
    const name =
      pool.find((n) => !usedNames.has(n)) ?? `${info.label} #${this.nextStaffSeq}`;

    const member: StaffMember = {
      id: `staff-${this.nextStaffSeq++}`,
      name,
      role,
      wagePerDay: info.wagePerDay,
      assignedRoomId: null,
      assignedRoomIds: [],
      activeRoomId: null,
      tipsEarned: 0,
    };
    this.staff.push(member);
    if (this.phase === 'sailing') this.lockStaffVoyageDispatch(member);
    this.pushLog(`Hired ${info.label} ${name} ($${info.wagePerDay}/day).`, 'good');
    this.checkMilestones();
    this.deckCallbacks.onRoomsChanged?.();
    this.emit();
    return { ok: true, staffId: member.id };
  }

  fireStaff(staffId: string): void {
    const idx = this.staff.findIndex((s) => s.id === staffId);
    if (idx === -1) return;
    const [removed] = this.staff.splice(idx, 1);
    this.voyageDispatchLock.delete(removed.id);
    // A builder who has not yet sailed earns no discount, but still costs one
    // day's wage in severance if released before their first voyage.
    if (removed.role === 'builder' && this.sailedVoyages < 1) {
      this.funds -= removed.wagePerDay;
      this.pushLog(
        `Released ${removed.name} before their first voyage (-$${removed.wagePerDay} severance).`,
        'info'
      );
    } else {
      this.pushLog(`Released ${removed.name} from crew roster.`, 'info');
    }
    this.deckCallbacks.onRoomsChanged?.();
    this.emit();
  }

  /** Single-room station (or clear). Housekeeping / Janitor use multi-select toggles. */
  assignStaffToRoom(staffId: string, roomId: string | null): void {
    const member = this.staff.find((s) => s.id === staffId);
    if (!member) return;

    if (member.role === 'housekeeping') {
      if (roomId === null) {
        member.assignedRoomIds = [];
        member.assignedRoomId = null;
        member.activeRoomId = null;
        if (this.phase === 'sailing') this.lockStaffVoyageDispatch(member);
        else this.voyageDispatchLock.delete(member.id);
        this.pushLog(
          `${member.name} set to ${this.smartManagerEnabled ? 'Smart Manager Auto-Dispatch' : 'Unassigned'}.`,
          'info'
        );
      } else {
        this.toggleHousekeepingRoom(staffId, roomId);
        return;
      }
      this.deckCallbacks.onRoomsChanged?.();
      this.emit();
      return;
    }

    if (member.role === 'janitor') {
      if (roomId === null) {
        member.assignedRoomIds = [];
        member.assignedRoomId = null;
        member.activeRoomId = null;
        this.pushLog(
          `${member.name} set to ${this.smartManagerEnabled ? 'Smart Manager Auto-Dispatch' : 'Unassigned'}.`,
          'info'
        );
      } else {
        this.toggleJanitorRoom(staffId, roomId);
        return;
      }
      this.deckCallbacks.onRoomsChanged?.();
      this.emit();
      return;
    }

    if (roomId) {
      const eligible = getEligibleRoomsForRole(member.role, this.rooms);
      if (!eligible.some((r) => r.id === roomId)) {
        this.pushLog(
          `${STAFF_ROLE_INFO[member.role].label} ${member.name} can’t station in that room type.`,
          'warn'
        );
        this.emit();
        return;
      }
    }

    member.assignedRoomId = roomId;
    member.assignedRoomIds = roomId ? [roomId] : [];
    member.activeRoomId = roomId;
    if (roomId) {
      this.voyageDispatchLock.delete(member.id);
      const room = this.rooms.find((r) => r.id === roomId);
      if (room) {
        this.pushLog(
          `Assigned ${member.name} → Room ${room.code} (${ROOM_CATALOG[room.typeId].name}) — Hands-On +30% active!`,
          'info'
        );
      }
    } else {
      if (this.phase === 'sailing') this.lockStaffVoyageDispatch(member);
      else this.voyageDispatchLock.delete(member.id);
      this.pushLog(
        `${member.name} set to ${this.smartManagerEnabled ? 'Smart Manager Auto-Dispatch' : 'Unassigned'}.`,
        'info'
      );
    }
    this.deckCallbacks.onRoomsChanged?.();
    this.emit();
  }

  /**
   * Housekeeping multi-select: toggle a cabin on/off while weight budget remains.
   * Returns false when the cabin won’t fit in the remaining budget.
   */
  toggleHousekeepingRoom(
    staffId: string,
    roomId: string
  ): { ok: boolean; message?: string } {
    const member = this.staff.find((s) => s.id === staffId);
    if (!member || member.role !== 'housekeeping') {
      return { ok: false, message: 'Only Housekeeping can multi-cover cabins.' };
    }
    const room = this.rooms.find((r) => r.id === roomId);
    if (!room || !isPassengerCabin(room.typeId)) {
      return { ok: false, message: 'Housekeeping only covers passenger cabins.' };
    }
    const ids = [...getAssignedRoomIds(member)];
    const idx = ids.indexOf(roomId);
    if (idx >= 0) {
      ids.splice(idx, 1);
    } else {
      const weight = housekeepingWeightForRoom(room.typeId);
      const remaining = housekeepingBudgetRemaining(member, this.rooms);
      if (weight > remaining) {
        return {
          ok: false,
          message: `Need ${weight} weight (have ${remaining} left). Deselect a cabin or hire another housekeeper.`,
        };
      }
      ids.push(roomId);
    }
    member.assignedRoomIds = ids;
    member.assignedRoomId = ids[0] ?? null;
    member.activeRoomId = ids[0] ?? null;
    if (ids.length > 0) this.voyageDispatchLock.delete(member.id);
    else if (this.phase === 'sailing') this.lockStaffVoyageDispatch(member);
    else this.voyageDispatchLock.delete(member.id);
    const used = ids.reduce((s, id) => {
      const r = this.rooms.find((x) => x.id === id);
      return s + (r ? housekeepingWeightForRoom(r.typeId) : 0);
    }, 0);
    this.pushLog(
      ids.length === 0
        ? `${member.name} cleared cabin coverage.`
        : `${member.name} covers ${ids.length} cabin(s) · weight ${used}/${HOUSEKEEPING_BUDGET}.`,
      'info'
    );
    this.deckCallbacks.onRoomsChanged?.();
    this.emit();
    return { ok: true };
  }

  /**
   * Janitor multi-select: toggle food / entertainment / utility rooms on/off
   * while the cell budget remains. Cost = room footprint (cells).
   */
  toggleJanitorRoom(
    staffId: string,
    roomId: string
  ): { ok: boolean; message?: string } {
    const member = this.staff.find((s) => s.id === staffId);
    if (!member || member.role !== 'janitor') {
      return { ok: false, message: 'Only Janitors can multi-cover service rooms.' };
    }
    const room = this.rooms.find((r) => r.id === roomId);
    if (!room || !isJanitorEligibleRoom(room)) {
      return {
        ok: false,
        message: 'Janitors cover food, entertainment, and utility rooms (not cabins).',
      };
    }
    const ids = [...getAssignedRoomIds(member)];
    const idx = ids.indexOf(roomId);
    if (idx >= 0) {
      ids.splice(idx, 1);
    } else {
      const cells = janitorCellCostForRoom(room);
      const remaining = janitorBudgetRemaining(member, this.rooms);
      if (cells > remaining) {
        return {
          ok: false,
          message: `Need ${cells} cells (have ${remaining} left). Deselect a room or hire another janitor.`,
        };
      }
      ids.push(roomId);
    }
    member.assignedRoomIds = ids;
    member.assignedRoomId = ids[0] ?? null;
    member.activeRoomId = ids[0] ?? null;
    const used = ids.reduce((s, id) => {
      const r = this.rooms.find((x) => x.id === id);
      return s + (r ? janitorCellCostForRoom(r) : 0);
    }, 0);
    this.pushLog(
      ids.length === 0
        ? `${member.name} cleared janitor coverage.`
        : `${member.name} covers ${ids.length} room(s) · ${used}/${JANITOR_CELL_BUDGET} cells.`,
      'info'
    );
    this.deckCallbacks.onRoomsChanged?.();
    this.emit();
    return { ok: true };
  }

  toggleSmartManager(): void {
    if (!this.unlockedTech.has('smart_manager')) return;
    this.smartManagerEnabled = !this.smartManagerEnabled;
    this.pushLog(
      `Smart Manager ${this.smartManagerEnabled ? 'ENABLED — auto-dispatching unassigned crew' : 'PAUSED — full manual control'}.`,
      'info'
    );
    this.deckCallbacks.onRoomsChanged?.();
    this.emit();
  }

  // ── PORT ITINERARY & VOYAGE LIFECYCLE ───────────────────────────────────────────────────

  toggleRoutePort(portId: string): { ok: boolean; message?: string } {
    if (this.phase !== 'drydock') {
      return { ok: false, message: 'Change itinerary while docked at Home Pier.' };
    }
    if (!this.isPortUnlocked(portId)) {
      return { ok: false, message: 'Port not unlocked yet.' };
    }
    const existingIdx = this.selectedRoute.indexOf(portId);
    if (existingIdx >= 0) {
      if (this.selectedRoute.length === 1) {
        return { ok: false, message: 'Keep at least 1 port on your itinerary.' };
      }
      this.selectedRoute.splice(existingIdx, 1);
      this.emit();
      return { ok: true };
    }

    const maxStops = this.getMaxRouteStops();
    if (this.selectedRoute.length >= maxStops) {
      if (maxStops === 1) {
        // Smooth UX early game: clicking another port swaps your single stop.
        this.selectedRoute = [portId];
      } else {
        this.selectedRoute.shift();
        this.selectedRoute.push(portId);
      }
    } else {
      this.selectedRoute.push(portId);
    }
    this.emit();
    return { ok: true };
  }

  setSpeed(speed: 0 | 1 | 2): void {
    this.speed = speed;
    this.emit();
  }

  startVoyage(): { ok: boolean; message?: string } {
    if (this.phase !== 'drydock') return { ok: false, message: 'Already underway!' };
    const cap = this.getCapacity();
    if (cap <= 0) {
      return { ok: false, message: 'Zone at least one Passenger Cabin before setting sail!' };
    }
    const hallway = this.getHallwayReport();
    if (hallway.disconnectedRoomCodes.length > 0) {
      return {
        ok: false,
        message: `Room ${hallway.disconnectedRoomCodes.join(', ')} has no Hallway path from the Gangway! Leave empty floor tiles or delete a blocking wall.`,
      };
    }
    if (this.selectedRoute.length === 0) {
      return { ok: false, message: 'Select at least one Port of Call.' };
    }
    this.trimRouteToMaxStops();

    this.voyageNumber += 1;
    this.phase = 'sailing';
    this.currentLegIndex = 0;
    this.legElapsedSec = 0;
    this.cruiseDay = 1;
    const lengthDef = CRUISE_LENGTHS[this.selectedCruiseLength];
    this.isPerpetualVoyage = lengthDef.days === null;
    this.speed = 1;
    this.activeEvent = null;
    this.lastSummary = null;
    this.firedEventIdsThisVoyage.clear();

    // Soft demand: reputation + venue appeal fill the berths (never exceeds capacity).
    this.passengers = this.computePassengerDemand(cap);

    // Reset tallies
    this.voyageTicketRev = 0;
    this.voyageOnboardRev = 0;
    this.voyageMicroTips = 0;
    this.voyageEventFunds = 0;
    this.voyagePortFees = 0;
    this.voyageRoomUpkeep = 0;
    this.voyageStaffWages = 0;
    this.voyageLoanPayments = 0;
    this.voyageEventsFaced = [];
    this.voyageStatSamples = 0;
    this.voyageHappySum = 0;
    this.voyageHungerSum = 0;
    this.voyageBoredomSum = 0;
    this.voyageHealthSum = 0;
    this.voyageClogsCount = 0;

    // Slight fresh start on passenger hunger/boredom as new guests board
    this.stats.happiness = clamp(this.stats.happiness * 0.4 + 48, 45, 92);
    this.stats.hunger = 84;
    this.stats.boredom = 80;
    this.stats.health = clamp(this.stats.health * 0.5 + 46, 55, 96);

    // Tickets are billed once per voyage using the average itinerary multiplier
    // plus a small stop bonus. Perpetual cruises bill each port cycle instead.
    const routePorts = this.selectedRoute.map((id) => getPortById(id)!).filter(Boolean);
    const cabinQualityBonus = this.computeAverageCabinFare();
    const flagDef = FLAG_CATALOG[this.activeFlag];
    let totalTickets = 0;
    if (!this.isPerpetualVoyage && routePorts.length > 0) {
      const avgPortTicketMult =
        routePorts.reduce((sum, p) => sum + p.ticketMultiplier, 0) / routePorts.length;
      const stopBonus = 1 + Math.max(0, routePorts.length - 1) * 0.12;
      totalTickets = Math.round(
        this.passengers *
          cabinQualityBonus *
          avgPortTicketMult *
          lengthDef.fareMultiplier *
          stopBonus
      );
      for (const port of routePorts) {
        this.voyagePortFees += Math.round(port.portFee * flagDef.portFeeMultiplier);
      }
    }
    this.voyageTicketRev = totalTickets;
    this.funds += totalTickets - this.voyagePortFees;
    this.wasInIntlWaters = false;

    this.lockVoyageDispatch();
    this.scheduleLegEvents(routePorts[0]?.chaosRating ?? 1);
    this.pushLog(
      this.isPerpetualVoyage
        ? `ENDLESS CASINO CRUISE #${this.voyageNumber} departed with ${this.passengers} trapped guests! Fares and port fees settle each cycle — hit Return to Dock to cash out.`
        : `Voyage #${this.voyageNumber} (${lengthDef.shortLabel}) departed with ${this.passengers} guests → ${routePorts.map((p) => p.name).join(' → ')}! (+$${totalTickets} fares, -$${this.voyagePortFees} fees)`,
      'good'
    );
    this.emit();
    return { ok: true };
  }

  private computeAverageCabinFare(): number {
    const envMap = this.computeAllRoomEnv();
    let weighted = 0;
    let totalCap = 0;
    for (const r of this.rooms) {
      const def = ROOM_CATALOG[r.typeId];
      const cap = def.capacity;
      if (cap <= 0) continue;
      const baseFare = def.baseFare ?? 180;
      const viewMult = 1 + (envMap[r.id]?.fareViewBonusPct ?? 0) / 100;
      const sizeFit = getCabinSizeFit(r);
      const sizeMult = sizeFit?.fareMult ?? 1;
      weighted += cap * baseFare * viewMult * sizeMult;
      totalCap += cap;
    }
    return totalCap > 0 ? weighted / totalCap : 300;
  }

  private scheduleLegEvents(chaosRating: number): void {
    // 1–2 events per leg; higher chaos ports lean toward 2 events
    if (chaosRating >= 3 || this.queuedEventIds.length > 0 || Math.random() < 0.65) {
      this.legEventCheckpoints = [0.34, 0.72];
    } else {
      this.legEventCheckpoints = [0.52];
    }
  }

  tick(rawDtSec: number): void {
    if (this.speed === 0 || this.activeEvent) return;

    const dt = Math.min(rawDtSec, 0.25) * this.speed;
    if (this.phase === 'drydock') {
      this.simulateDrydockWork(dt);
      return;
    }
    if (this.phase !== 'sailing') return;
    const currentPort = getPortById(this.selectedRoute[this.currentLegIndex] ?? '');
    if (!currentPort) {
      this.finishVoyage();
      return;
    }

    this.legElapsedSec += dt;
    const legDuration = this.getCurrentLegDurationSec();
    const progress = this.legElapsedSec / legDuration;
    const nowIntl = this.isInInternationalWaters();
    if (nowIntl && !this.wasInIntlWaters) {
      this.wasInIntlWaters = true;
      const flag = FLAG_CATALOG[this.activeFlag];
      this.pushLog(
        `Crossed 12 nautical miles — INTERNATIONAL WATERS! (${flag.emoji} ${flag.shortName}${flag.intlSpendBonus > 0 ? ` +${Math.round(flag.intlSpendBonus * 100)}% offshore spend` : ''})`,
        'info'
      );
    } else if (!nowIntl && this.wasInIntlWaters) {
      this.wasInIntlWaters = false;
    }

    // Update visible day counter on multi-day timed runs
    if (!this.isPerpetualVoyage) {
      const lengthDef = CRUISE_LENGTHS[this.selectedCruiseLength];
      const totalDays = lengthDef.days ?? 1;
      const totalProgress = (this.currentLegIndex + clamp(progress, 0, 1)) / Math.max(1, this.selectedRoute.length);
      this.cruiseDay = Math.min(totalDays, Math.max(1, Math.floor(totalProgress * totalDays) + 1));
    }

    // 1. Update rooms & staff dispatch
    const flag = FLAG_CATALOG[this.activeFlag];
    const intlBonus = nowIntl ? 1 + flag.intlSpendBonus : 1;
    const perpetualCasinoBoost = this.isPerpetualVoyage ? 1.25 : 1;
    this.simulateRoomsAndStaff(dt, currentPort.spendMultiplier * intlBonus * perpetualCasinoBoost);

    // 2. Update passenger needs
    this.simulatePassengerStats(dt, currentPort.chaosRating);

    // 3. Trigger scheduled story events
    while (this.legEventCheckpoints.length > 0 && progress >= this.legEventCheckpoints[0]) {
      this.legEventCheckpoints.shift();
      const evt = this.pickNextEvent(currentPort.id);
      if (evt) {
        this.activeEvent = {
          def: evt,
          triggeredAtLeg: this.isPerpetualVoyage ? this.cruiseDay : this.currentLegIndex,
          portName: this.isPerpetualVoyage
            ? `${currentPort.name} · Perpetual Day ${this.cruiseDay}`
            : currentPort.name,
        };
        this.firedEventIdsThisVoyage.add(evt.id);
        if (evt.oneTime) this.firedOneTimeEvents.add(evt.id);
        this.voyageEventsFaced.push(evt.title);
        this.pushLog(`EVENT: ${evt.title}`, evt.severity === 'catastrophe' ? 'chaos' : 'warn');
        this.emit();
        return;
      }
    }

    // 4. Leg / Day completion
    if (this.legElapsedSec >= legDuration) {
      if (this.isPerpetualVoyage) {
        this.settleLegCosts(currentPort.name);
        this.settlePerpetualPortCycle(currentPort);
        this.cruiseDay += 1;
        this.legElapsedSec = 0;
        // Cycle every port of call — not home→first only.
        if (this.selectedRoute.length > 1) {
          this.currentLegIndex = (this.currentLegIndex + 1) % this.selectedRoute.length;
        }
        const nextPort = getPortById(this.selectedRoute[this.currentLegIndex] ?? '');
        // Refresh event pool every 3 days so endless casino voyages stay chaotic!
        if (this.cruiseDay % 3 === 1) this.firedEventIdsThisVoyage.clear();
        this.scheduleLegEvents(Math.min(5, (nextPort?.chaosRating ?? currentPort.chaosRating) + 1));
        this.pushLog(
          `Perpetual Day ${this.cruiseDay}: steaming toward ${nextPort?.name ?? currentPort.name} — guests still trapped happily at the tables!`,
          'good'
        );
      } else {
        this.settleLegCosts(currentPort.name);
        if (this.currentLegIndex + 1 < this.selectedRoute.length) {
          this.currentLegIndex += 1;
          this.legElapsedSec = 0;
          const nextPort = getPortById(this.selectedRoute[this.currentLegIndex] ?? '');
          this.scheduleLegEvents(nextPort?.chaosRating ?? 2);
          this.pushLog(
            `Docked at ${currentPort.name} — next leg underway to ${nextPort?.name ?? 'Home Pier'}!`,
            'good'
          );
        } else {
          this.finishVoyage(false);
          return;
        }
      }
    }

    this.emit();
  }

  /**
   * Drydock is a real paid work shift, not frozen menu time. Cleaners keep the
   * ship ready between voyages; pausing the clock stops both work and wages.
   */
  private simulateDrydockWork(dt: number): void {
    const cleaners = this.staff.filter(
      (member) => member.role === 'janitor' || member.role === 'housekeeping' || member.role === 'mechanic'
    );
    if (cleaners.length === 0 || this.funds <= 0) return;

    let changed = false;
    for (const member of cleaners) {
      const assignedIds = getAssignedRoomIds(member);
      const assigned = assignedIds
        .map((id) => this.rooms.find((room) => room.id === id))
        .filter((room): room is RoomInstance => Boolean(room));
      const pool =
        member.role === 'housekeeping'
          ? this.rooms.filter((room) => ROOM_CATALOG[room.typeId].category === 'cabin')
          : member.role === 'janitor'
            ? this.rooms.filter((room) => isJanitorEligibleRoom(room))
            : member.role === 'mechanic'
              ? this.rooms.filter((room) => {
                  const category = ROOM_CATALOG[room.typeId].category;
                  return (
                    category !== 'cabin' &&
                    category !== 'hallway' &&
                    room.typeId !== 'staff_cabin'
                  );
                })
              : this.rooms.filter((room) => room.typeId !== 'hallway' && !isCrewCabin(room.typeId));
      // Prefer sticky multi-room coverage when manually assigned; otherwise roam the role pool.
      const candidatePool =
        (member.role === 'housekeeping' || member.role === 'janitor') && assigned.length > 0
          ? assigned
          : [...assigned, ...pool].filter(
              (room, index, all) => all.findIndex((item) => item.id === room.id) === index
            );
      const needsWork = candidatePool.filter((room) => room.broken || room.cleanliness < 100);
      const target =
        member.role === 'housekeeping' || member.role === 'janitor'
          ? this.pickStickyDirtTarget(needsWork, member.activeRoomId)
          : needsWork.sort(
              (a, b) => Number(b.broken) - Number(a.broken) || a.cleanliness - b.cleanliness
            )[0];
      if (!target) {
        member.activeRoomId = null;
        continue;
      }

      member.activeRoomId = target.id;
      const before = target.cleanliness;
      const workRate = member.role === 'mechanic' ? 11 : member.role === 'janitor' ? 7 : 5;
      target.cleanliness = clamp(target.cleanliness + workRate * dt, 0, 100);
      if (target.broken && target.cleanliness >= (member.role === 'mechanic' ? 45 : 75)) {
        target.broken = false;
        this.pushLog(`${member.name} repaired Room ${target.code} during the Drydock shift.`, 'good');
      }
      changed ||= target.cleanliness !== before;
    }

    if (!changed) return;
    const wagePerSecond = cleaners.reduce((sum, member) => sum + member.wagePerDay / 120, 0);
    this.funds = Math.max(0, this.funds - wagePerSecond * dt);
    this.drydockTickAccumSec += dt;
    if (this.drydockTickAccumSec >= 0.5) {
      this.drydockTickAccumSec = 0;
      this.emit();
    }
  }

  private simulateRoomsAndStaff(dt: number, portSpendMult: number): void {
    const guestScale = Math.max(0.6, this.passengers / 10);
    const uncoveredCabins = getUncoveredCabinIds(this.rooms, this.staff);
    const uncoveredJanitor = getUncoveredJanitorRoomIds(this.rooms, this.staff);

    // Cleanliness decay — under-covered cabins / janitor rooms get dirtier faster.
    // Crew cabins generate no dirt.
    for (const room of this.rooms) {
      if (isCrewCabin(room.typeId)) {
        room.cleanliness = 100;
        room.broken = false;
        continue;
      }
      const def = ROOM_CATALOG[room.typeId];
      const hasManualStaff = this.staff.some((s) => isStaffAssignedToRoom(s, room.id));
      const uncovered =
        uncoveredCabins.has(room.id) || uncoveredJanitor.has(room.id);
      const decayMult = (hasManualStaff ? 0.72 : 1) * (uncovered ? 1.55 : 1);
      const decay = def.messRate * guestScale * 0.48 * dt * decayMult;
      room.cleanliness = clamp(room.cleanliness - decay, 0, 100);
      if (
        room.cleanliness <= 4 &&
        !hasManualStaff &&
        (room.typeId === 'toilet' || room.typeId === 'buffet')
      ) {
        if (!room.broken) {
          room.broken = true;
          this.voyageClogsCount += 1;
          this.pushLog(`Room ${room.code} (${def.name}) clogged/overwhelmed! Needs a Janitor!`, 'warn');
        }
      }
    }

    // Staff servicing (Manual Hands-On +30% vs Smart Manager Auto vs Idle)
    for (const member of this.staff) {
      let target: RoomInstance | undefined;
      let efficiency = 1.0;
      const assignedIds = getAssignedRoomIds(member);

      if (
        (member.role === 'housekeeping' || member.role === 'janitor') &&
        assignedIds.length > 0
      ) {
        // Multi-room coverage: stick to one room until clean enough (avoids NPC path thrash).
        const covered = assignedIds
          .map((id) => this.rooms.find((r) => r.id === id))
          .filter((r): r is RoomInstance => Boolean(r));
        target = this.pickStickyDirtTarget(covered, member.activeRoomId);
        efficiency = 1.3;
      } else if (assignedIds.length > 0) {
        target = this.rooms.find((r) => r.id === assignedIds[0]);
        efficiency = 1.3;
      } else {
        // Voyage-locked auto station — no per-tick retarget thrash.
        const lockedId = this.voyageDispatchLock.get(member.id);
        const locked = lockedId ? this.rooms.find((r) => r.id === lockedId) : undefined;
        if (locked) {
          target = locked;
        } else {
          target = this.pickSmartTarget(member.role, member.activeRoomId);
          if (target) this.voyageDispatchLock.set(member.id, target.id);
        }
        efficiency = this.smartManagerEnabled ? 1.0 : 0.35;
      }

      member.activeRoomId = target?.id ?? null;
      if (!target) continue;

      if (member.role === 'janitor') {
        target.cleanliness = clamp(target.cleanliness + 9.5 * efficiency * dt, 0, 100);
        if (target.broken && target.cleanliness >= 38) {
          target.broken = false;
          this.pushLog(`${member.name} fixed & unclogged Room ${target.code}!`, 'good');
        }
      } else if (member.role === 'housekeeping') {
        target.cleanliness = clamp(target.cleanliness + 10.5 * efficiency * dt, 0, 100);
      } else if (member.role === 'short_order_cook') {
        const foodBoost = target.typeId === 'buffet' ? 1.55 : target.typeId === 'snack' ? 1.25 : 1.0;
        target.cleanliness = clamp(target.cleanliness + 11.0 * efficiency * foodBoost * dt, 0, 100);
        const cookRev = (target.typeId === 'buffet' ? 6 : 3.5) * efficiency * portSpendMult * dt;
        this.funds += cookRev;
        this.voyageOnboardRev += cookRev;
        this.stats.hunger = clamp(this.stats.hunger + 1.2 * efficiency * dt, 0, 100);
        if (target.broken && target.cleanliness >= 35) {
          target.broken = false;
          this.pushLog(`Short Order Cook ${member.name} cleared the mess in Room ${target.code}!`, 'good');
        }
      } else if (member.role === 'bartender') {
        const barBoost =
          target.typeId === 'cocktail_bar'
            ? 10
            : target.typeId === 'theater'
              ? 12
              : target.typeId === 'pool'
                ? 8
                : 5;
        const barRev = barBoost * efficiency * portSpendMult * dt;
        this.funds += barRev;
        this.voyageOnboardRev += barRev;
        this.stats.boredom = clamp(this.stats.boredom + 1.2 * efficiency * dt, 0, 100);
        this.stats.happiness = clamp(this.stats.happiness + 0.8 * efficiency * dt, 0, 100);
        if (target.typeId === 'cocktail_bar') {
          this.stats.hunger = clamp(this.stats.hunger + 0.5 * efficiency * dt, 0, 100);
        }
        target.cleanliness = clamp(target.cleanliness + 2.5 * efficiency * dt, 0, 100);
      } else if (member.role === 'chef') {
        const culinaryBoost = target.typeId === 'restaurant' ? 15 : 4;
        const chefRev = culinaryBoost * efficiency * portSpendMult * dt;
        this.funds += chefRev;
        this.voyageOnboardRev += chefRev;
        this.stats.hunger = clamp(this.stats.hunger + 1.9 * efficiency * dt, 0, 100);
        this.stats.happiness = clamp(this.stats.happiness + 0.9 * efficiency * dt, 0, 100);
      } else if (member.role === 'waiter') {
        const serviceRev = (target.typeId === 'restaurant' ? 10 : 5) * efficiency * portSpendMult * dt;
        this.funds += serviceRev;
        this.voyageOnboardRev += serviceRev;
        this.stats.happiness = clamp(this.stats.happiness + 1.1 * efficiency * dt, 0, 100);
        target.cleanliness = clamp(target.cleanliness + 3.0 * efficiency * dt, 0, 100);
      } else if (member.role === 'medic') {
        this.stats.health = clamp(this.stats.health + 1.8 * efficiency * dt, 0, 100);
        target.cleanliness = clamp(target.cleanliness + 3.5 * efficiency * dt, 0, 100);
      } else if (member.role === 'dealer') {
        const dealerBonus = (target.typeId === 'blackjack' ? 14 : 7) * efficiency * portSpendMult * dt;
        this.funds += dealerBonus;
        this.voyageOnboardRev += dealerBonus;
        this.stats.boredom = clamp(this.stats.boredom + 0.9 * efficiency * dt, 0, 100);
      } else if (member.role === 'entertainer') {
        const showRevenue = (target.typeId === 'theater' ? 16 : 9) * efficiency * portSpendMult * dt;
        this.funds += showRevenue;
        this.voyageOnboardRev += showRevenue;
        this.stats.boredom = clamp(this.stats.boredom + 1.8 * efficiency * dt, 0, 100);
        this.stats.happiness = clamp(this.stats.happiness + 1.15 * efficiency * dt, 0, 100);
      } else if (member.role === 'mechanic') {
        target.cleanliness = clamp(target.cleanliness + 5.5 * efficiency * dt, 0, 100);
        if (target.broken && target.cleanliness >= 24) {
          target.broken = false;
          this.pushLog(`Mechanic ${member.name} restored Room ${target.code} while underway!`, 'good');
        }
      }

    }

    // Onboard room revenue: one shared demand pool per category, then a single
    // staffing multiplier. Manual stations add revenue-linked tips on top.
    const staffing = this.computeRoomStaffingMap();
    const categoryCapacity: Record<string, number> = {};
    for (const room of this.rooms) {
      const def = ROOM_CATALOG[room.typeId];
      const staffMult = staffing[room.id]?.multiplier ?? 1;
      if (def.countMode !== 'per_cell' || def.servePerCell <= 0 || room.broken || staffMult <= 0) {
        continue;
      }
      categoryCapacity[def.category] =
        (categoryCapacity[def.category] ?? 0) + room.cells.length * def.servePerCell;
    }
    const tipRate = 0.08 + this.getStars() * 0.012;

    for (const room of this.rooms) {
      const def = ROOM_CATALOG[room.typeId];
      if (def.spendPerGuest <= 0 || room.broken) continue;
      const staffMult = staffing[room.id]?.multiplier ?? 1;
      if (staffMult <= 0) continue; // CLOSED room (e.g. Michelin w/o Chef, Blackjack w/o Dealer) earns $0!
      const cleanFactor = 0.45 + (room.cleanliness / 100) * 0.55;
      const sizeFit = getCabinSizeFit(room);
      const sizeSpendMult = this.passengers > 0 ? (sizeFit?.spendMult ?? 1) : 1;
      const totalCatCap = categoryCapacity[def.category] ?? 0;
      const shareRatio =
        def.countMode === 'per_cell' && totalCatCap > 0
          ? Math.min(1, this.passengers / totalCatCap)
          : 0;
      const servedGuests =
        def.countMode === 'per_cell'
          ? room.cells.length * def.servePerCell * shareRatio
          : Math.min(this.passengers, def.capacity);
      const rev =
        (def.spendPerGuest *
          servedGuests *
          portSpendMult *
          cleanFactor *
          sizeSpendMult *
          Math.min(1.45, Math.max(0, staffMult)) *
          dt) /
        26;
      this.funds += rev;
      this.voyageOnboardRev += rev;

      // Revenue-linked Hands-On tip: 8% + 1.2% per star, only for manually
      // staffed rooms. No more flat timer printing money from empty rooms.
      const manualMember = this.staff.find((member) => isStaffAssignedToRoom(member, room.id));
      if (manualMember) {
        const tip = rev * tipRate;
        this.funds += tip;
        this.voyageMicroTips += tip;
        manualMember.tipsEarned += tip;
      }
    }
  }

  /**
   * Sticky dirt target for multi-room cleaners (esp. housekeeping).
   * Stay on the current room until it's mostly clean, unless another is clearly dirtier
   * (hysteresis) — prevents activeRoomId flip-flops that make NPCs vibrate mid-path.
   */
  private pickStickyDirtTarget(
    rooms: RoomInstance[],
    stickyRoomId: string | null | undefined
  ): RoomInstance | undefined {
    if (rooms.length === 0) return undefined;
    const STICK_UNTIL = 82;
    const HYSTERESIS = 15;
    const ranked = [...rooms].sort((a, b) => {
      if (a.broken !== b.broken) return a.broken ? -1 : 1;
      if (a.cleanliness !== b.cleanliness) return a.cleanliness - b.cleanliness;
      return a.id.localeCompare(b.id);
    });
    const dirtiest = ranked[0];
    const current = stickyRoomId ? rooms.find((r) => r.id === stickyRoomId) : undefined;
    if (!current) return dirtiest;
    if (current.broken) return current;
    if (dirtiest.broken && !current.broken) return dirtiest;
    if (current.cleanliness >= STICK_UNTIL) {
      return ranked.find((r) => r.cleanliness < STICK_UNTIL || r.broken) ?? current;
    }
    if (
      dirtiest.id !== current.id &&
      dirtiest.cleanliness < current.cleanliness - HYSTERESIS
    ) {
      return dirtiest;
    }
    return current;
  }

  /** Snapshot best-fit auto stations for every unassigned crew member at cast-off. */
  private lockVoyageDispatch(): void {
    this.voyageDispatchLock.clear();
    const claimed = new Set<string>();
    // Honor manual stations first so auto picks don't collide with them.
    for (const member of this.staff) {
      const assigned = getAssignedRoomIds(member);
      for (const id of assigned) claimed.add(id);
    }
    for (const member of this.staff) {
      if (getAssignedRoomIds(member).length > 0) continue;
      this.lockStaffVoyageDispatch(member, claimed);
    }
  }

  private lockStaffVoyageDispatch(member: StaffMember, claimed?: Set<string>): void {
    if (getAssignedRoomIds(member).length > 0) {
      this.voyageDispatchLock.delete(member.id);
      return;
    }
    const used = claimed ?? new Set<string>(this.voyageDispatchLock.values());
    const eligible = getEligibleRoomsForRole(member.role, this.rooms).filter(
      (room) => room.cells.length > 0
    );
    if (eligible.length === 0) {
      this.voyageDispatchLock.delete(member.id);
      return;
    }
    // Prefer unclaimed eligible rooms; cleaners bias toward dirtier rooms.
    const ranked = [...eligible].sort((a, b) => {
      const aClaimed = used.has(a.id) ? 1 : 0;
      const bClaimed = used.has(b.id) ? 1 : 0;
      if (aClaimed !== bClaimed) return aClaimed - bClaimed;
      if (a.broken !== b.broken) return a.broken ? -1 : 1;
      if (a.cleanliness !== b.cleanliness) return a.cleanliness - b.cleanliness;
      return a.id.localeCompare(b.id);
    });
    const pick = ranked[0];
    if (!pick) {
      this.voyageDispatchLock.delete(member.id);
      return;
    }
    this.voyageDispatchLock.set(member.id, pick.id);
    used.add(pick.id);
    member.activeRoomId = pick.id;
  }

  private invalidateVoyageLocksForRoom(roomId: string): void {
    for (const [staffId, lockedRoomId] of [...this.voyageDispatchLock.entries()]) {
      if (lockedRoomId !== roomId) continue;
      this.voyageDispatchLock.delete(staffId);
      if (this.phase !== 'sailing') continue;
      const member = this.staff.find((s) => s.id === staffId);
      if (member) this.lockStaffVoyageDispatch(member);
    }
  }

  private pickSmartTarget(
    role: StaffRole,
    stickyRoomId?: string | null
  ): RoomInstance | undefined {
    if (this.rooms.length === 0) return undefined;
    const eligible = getEligibleRoomsForRole(role, this.rooms);
    if (eligible.length === 0) return undefined;

    if (
      role === 'housekeeping' ||
      role === 'janitor' ||
      role === 'short_order_cook'
    ) {
      return this.pickStickyDirtTarget(eligible, stickyRoomId);
    }
    if (role === 'bartender') {
      return (
        eligible.find((r) => r.typeId === 'cocktail_bar') ??
        eligible.find((r) => r.typeId === 'theater') ??
        eligible.find((r) => r.typeId === 'pool') ??
        eligible[0]
      );
    }
    if (role === 'entertainer') {
      return (
        eligible.find((r) => r.typeId === 'theater') ??
        eligible.find((r) => r.typeId === 'show_lounge') ??
        eligible[0]
      );
    }
    if (role === 'mechanic') {
      const broken = eligible.find((room) => room.broken);
      if (broken) return broken;
      return this.pickStickyDirtTarget(eligible, stickyRoomId);
    }
    if (role === 'dealer') {
      return (
        eligible.find((r) => r.typeId === 'blackjack') ??
        eligible.find((r) => r.typeId === 'slots') ??
        eligible[0]
      );
    }
    if (role === 'chef' || role === 'waiter') {
      return eligible.find((r) => r.typeId === 'restaurant') ?? eligible[0];
    }
    if (role === 'medic') {
      return eligible.find((r) => r.typeId === 'medbay') ?? eligible[0];
    }
    return eligible[0];
  }

  private simulatePassengerStats(dt: number, chaosRating: number): void {
    let happyBonus = 0;
    let brokenCount = 0;
    let cleanSum = 0;
    let foodServe = 0;
    let funServe = 0;
    let utilServe = 0;
    let medServe = 0;
    let habitableRoomCount = 0;

    const staffing = this.computeRoomStaffingMap();
    for (const room of this.rooms) {
      const def = ROOM_CATALOG[room.typeId];
      if (room.typeId === 'hallway') continue;
      habitableRoomCount += 1;
      cleanSum += room.cleanliness;
      if (room.broken) {
        brokenCount += 1;
        continue;
      }
      const staffMult = staffing[room.id]?.multiplier ?? 1;
      const eff = (0.45 + (room.cleanliness / 100) * 0.55) * staffMult;
      const areaCap = room.cells.length * def.servePerCell * eff;
      if (def.category === 'food') foodServe += areaCap * (def.id === 'restaurant' ? 1.3 : def.id === 'buffet' ? 1.1 : 0.9);
      if (def.category === 'fun') funServe += areaCap;
      if (def.category === 'utility') utilServe += areaCap;
      if (room.typeId === 'medbay') medServe += areaCap;
      // Ideal footprint earns a comfort bonus; odd sizes drag happiness via sumCabinSizeHappyDrag.
      const sizeFit = getCabinSizeFit(room);
      const comfortExtra =
        this.passengers > 0 && sizeFit?.fit === 'ideal' ? CABIN_SIZE_PENALTY.idealComfortBonus : 0;
      happyBonus += (def.happinessBonus + comfortExtra) * (0.45 + (room.cleanliness / 100) * 0.55);
    }

    const sizeFitHappyDrag = sumCabinSizeHappyDrag(this.rooms, this.passengers);

    const avgClean = habitableRoomCount > 0 ? cleanSum / habitableRoomCount : 100;
    const pax = Math.max(1, this.passengers);
    const envMap = this.computeAllRoomEnv();
    let noisyCabins = 0;
    let smellyRooms = 0;
    for (const r of this.rooms) {
      if (envMap[r.id]?.isNoisy) noisyCabins += 1;
      if (envMap[r.id]?.isSmelly) smellyRooms += 1;
    }

    // "Sink or float" coverage ratios: does your zoned area actually cover the guests aboard?
    const foodRatio = foodServe / pax;
    const funRatio = funServe / pax;
    const utilRatio = (utilServe + medServe * 0.8) / pax;

    const hungerDelta = (foodRatio >= 0.85 ? (foodRatio - 0.7) * 1.9 : (foodRatio - 0.9) * 3.1) * dt;
    const boredomDelta =
      (funRatio >= 0.65 ? (funRatio - 0.55) * 1.8 : (funRatio - 0.7 - chaosRating * 0.05) * 2.2) * dt;
    const filthPenalty = avgClean < 55 ? (55 - avgClean) * 0.065 : 0;
    const healthDelta =
      ((utilRatio >= 0.8 ? (utilRatio - 0.7) * 1.4 : (utilRatio - 0.85) * 2.6) -
        filthPenalty -
        brokenCount * 1.6 -
        smellyRooms * 0.35) *
      dt;

    this.stats.hunger = clamp(this.stats.hunger + hungerDelta, 0, 100);
    this.stats.boredom = clamp(this.stats.boredom + boredomDelta, 0, 100);
    this.stats.health = clamp(this.stats.health + healthDelta, 0, 100);

    const targetHappy = clamp(
      this.stats.hunger * 0.3 +
        this.stats.boredom * 0.3 +
        this.stats.health * 0.32 +
        happyBonus * 3.2 -
        brokenCount * 12 -
        noisyCabins * 5.5 -
        smellyRooms * 3.5 -
        sizeFitHappyDrag,
      5,
      100
    );
    this.stats.happiness = clamp(
      this.stats.happiness + (targetHappy - this.stats.happiness) * 0.14 * dt,
      0,
      100
    );

    this.voyageStatSamples += 1;
    this.voyageHappySum += this.stats.happiness;
    this.voyageHungerSum += this.stats.hunger;
    this.voyageBoredomSum += this.stats.boredom;
    this.voyageHealthSum += this.stats.health;
  }

  private settleLegCosts(portName: string): void {
    const flag = FLAG_CATALOG[this.activeFlag];
    const lengthDef = CRUISE_LENGTHS[this.selectedCruiseLength];
    const legDays =
      this.isPerpetualVoyage || lengthDef.days === null
        ? 1
        : lengthDef.days / Math.max(1, this.selectedRoute.length);
    const roomUpkeep = Math.round(
      this.rooms.reduce((s, r) => s + ROOM_CATALOG[r.typeId].upkeepPerDay, 0) * legDays
    );
    const staffWages = Math.round(
      this.staff.reduce((s, st) => s + st.wagePerDay, 0) * flag.wageMultiplier * legDays
    );
    const loanPay =
      this.debtBalance > 0
        ? Math.min(this.debtBalance, Math.round(this.debtPaymentPerDay * legDays))
        : 0;
    this.voyageRoomUpkeep += roomUpkeep;
    this.voyageStaffWages += staffWages;
    this.voyageLoanPayments += loanPay;
    this.funds -= roomUpkeep + staffWages + loanPay;
    if (loanPay > 0) {
      this.debtBalance = Math.max(0, this.debtBalance - loanPay);
      if (this.debtBalance === 0) {
        this.debtPaymentPerDay = 0;
        this.pushLog('Final loan payment cleared! Your cruise line is debt-free!', 'good');
      }
    }
    this.maritimeHeat = clamp(this.maritimeHeat + flag.heatPerLeg, 0, 100);
    if (flag.repBonusPerVoyage !== 0) {
      this.reputation = Math.max(0, this.reputation + flag.repBonusPerVoyage);
    }
    this.pushLog(
      `Leg at ${portName} (${flag.emoji} ${flag.shortName}): -$${roomUpkeep} upkeep, -$${staffWages} wages${loanPay > 0 ? `, -$${loanPay} loan` : ''}${flag.heatPerLeg !== 0 ? `, Heat ${flag.heatPerLeg > 0 ? '+' : ''}${flag.heatPerLeg}` : ''}.`,
      'info'
    );
  }

  /** Perpetual cruises bill one discounted fare + port fee per completed cycle. */
  private settlePerpetualPortCycle(port: PortDef): void {
    const flag = FLAG_CATALOG[this.activeFlag];
    const lengthDef = CRUISE_LENGTHS.perpetual;
    const tickets = Math.round(
      this.passengers *
        this.computeAverageCabinFare() *
        port.ticketMultiplier *
        lengthDef.fareMultiplier
    );
    const fees = Math.round(port.portFee * flag.portFeeMultiplier);
    this.voyageTicketRev += tickets;
    this.voyagePortFees += fees;
    this.funds += tickets - fees;
    this.pushLog(
      `Port cycle at ${port.name}: +$${tickets} fares, -$${fees} fees.`,
      'info'
    );
  }

  private finishVoyage(returnedEarly = false): void {
    this.phase = 'docked';
    this.activeEvent = null;
    this.voyageDispatchLock.clear();
    this.sailedVoyages += 1;

    const avgHappiness =
      this.voyageStatSamples > 0
        ? Math.round(this.voyageHappySum / this.voyageStatSamples)
        : Math.round(this.stats.happiness);
    const avgHunger =
      this.voyageStatSamples > 0
        ? Math.round(this.voyageHungerSum / this.voyageStatSamples)
        : Math.round(this.stats.hunger);
    const avgBoredom =
      this.voyageStatSamples > 0
        ? Math.round(this.voyageBoredomSum / this.voyageStatSamples)
        : Math.round(this.stats.boredom);
    const avgHealth =
      this.voyageStatSamples > 0
        ? Math.round(this.voyageHealthSum / this.voyageStatSamples)
        : Math.round(this.stats.health);

    // Emergency Port Lien: keeps the player afloat but adds debt and costs reputation.
    if (this.funds < 500) {
      const bailout = 1500;
      this.funds += bailout;
      this.debtBalance += 2000;
      this.debtPaymentPerDay += Math.max(120, Math.round(2000 * 0.14));
      this.reputation = Math.max(0, this.reputation - 5);
      this.pushLog(
        `Emergency Port Lien: +$${bailout.toLocaleString()} cash, +$2,000 debt, -5 reputation.`,
        'warn'
      );
    }

    const earlyPenalty = returnedEarly ? -4 : 0;
    const perpetualBonus = this.isPerpetualVoyage ? Math.min(18, this.cruiseDay * 2) : 0;
    const days = CRUISE_LENGTHS[this.selectedCruiseLength].days;
    const lengthScale = days === null ? 1 : Math.min(1, days / 3);
    const repFromVibe = Math.round(
      ((avgHappiness - 52) * 0.28 + (avgHealth - 55) * 0.2 + 7) * lengthScale +
        earlyPenalty +
        perpetualBonus
    );
    const prevStars = this.getStars();
    const prevTier = this.getProgressionTier();
    this.reputation = Math.max(0, this.reputation + repFromVibe);
    const newStars = this.getStars();
    const newTier = this.getProgressionTier();

    const newlyUnlockedHints: string[] = [];
    if (newStars > prevStars) {
      newlyUnlockedHints.push(`PROMOTED to ${newStars}★ ${this.getShipClassName()}!`);
    }
    if (newTier > prevTier) {
      const unlockedList = this.syncTierUnlocks(true);
      const tierDef = PROGRESSION_TIERS.find((t) => t.tier === newTier);
      newlyUnlockedHints.push(
        `TIER ${newTier} UNLOCKED (${tierDef?.name ?? ''}): ${unlockedList.slice(0, 2).join(' · ')}`
      );
    } else {
      this.syncTierUnlocks(false);
    }
    for (const p of PORT_CATALOG) {
      if (
        p.minVoyages === this.voyageNumber ||
        (newStars > prevStars && p.minStars === newStars)
      ) {
        newlyUnlockedHints.push(`New Port unlocked on Itinerary Map: ${p.name}!`);
      }
    }

    const ticketRevenue = Math.round(this.voyageTicketRev);
    const onboardRevenue = Math.round(this.voyageOnboardRev);
    const microTips = Math.round(this.voyageMicroTips);
    const eventFundsDelta = Math.round(this.voyageEventFunds);
    const grossRevenue = ticketRevenue + onboardRevenue + microTips + Math.max(0, eventFundsDelta);
    const portFees = Math.round(this.voyagePortFees);
    const roomUpkeep = Math.round(this.voyageRoomUpkeep);
    const staffWages = Math.round(this.voyageStaffWages);
    const loanPayments = Math.round(this.voyageLoanPayments);
    const totalExpenses = portFees + roomUpkeep + staffWages + loanPayments + Math.max(0, -eventFundsDelta);
    const netProfit = Math.round(
      ticketRevenue +
        onboardRevenue +
        microTips +
        eventFundsDelta -
        portFees -
        roomUpkeep -
        staffWages -
        loanPayments
    );

    const vesselAssetValue = this.getOwnedShips().reduce((sum, ship) => sum + VESSEL_CLASSES[ship.vesselClassId].tradeInValue, 0);
    const roomsAssetValue = this.getOwnedShips().reduce((sum, ship) => sum + ship.rooms.reduce((s, r) => s + Math.round(ROOM_CATALOG[r.typeId].cost * 0.5), 0), 0);
    const cashAfter = Math.round(this.funds);
    const debtAfter = Math.round(this.debtBalance);
    const netWorth = Math.round(cashAfter + vesselAssetValue + roomsAssetValue - debtAfter);

    const score = (netProfit > 0 ? 30 : 0) + Math.min(30, Math.max(0, netProfit / 50)) + avgHappiness * 0.25 + avgHealth * 0.15;
    const profitMargin = grossRevenue > 0 ? netProfit / grossRevenue : 0;
    const grade: 'S' | 'A' | 'B' | 'C' | 'D' =
      score >= 90 && profitMargin >= 0.28 && avgHappiness >= 85 && avgHealth >= 85
        ? 'S'
        : score >= 68 && netProfit > 0
          ? 'A'
          : score >= 52 && netProfit >= 0
            ? 'B'
            : score >= 35
              ? 'C'
              : 'D';

    // Captain's Diagnostics — explain WHY the ship floated or sank (including Staffing bottlenecks!)
    const diagnosis: string[] = [];
    const sc = this.getServiceCapacity();
    const staffing = this.computeRoomStaffingMap();
    const closedRooms = this.rooms.filter((r) => staffing[r.id]?.status === 'closed');
    const understaffedRooms = this.rooms.filter((r) => staffing[r.id]?.status === 'understaffed');

    if (netProfit >= 0) {
      diagnosis.push(`✅ Ship FLOATED with +$${netProfit.toLocaleString()} net profit from ${this.passengers} paying guest(s).`);
    } else {
      diagnosis.push(`❌ Ship SANK by -$${Math.abs(netProfit).toLocaleString()} — build more Passenger Cabins so ticket fares beat $${portFees} port fees + upkeep!`);
    }
    if (closedRooms.length > 0) {
      const r0 = closedRooms[0];
      const st = staffing[r0.id];
      const roleName = STAFF_ROLE_INFO[st.primaryRole ?? 'janitor'].label;
      diagnosis.push(`❌ Room ${r0.code} (${ROOM_CATALOG[r0.typeId].name}) was CLOSED & earned $0 — hire a ${roleName} in 👷 Crew!`);
    } else if (understaffedRooms.length > 0) {
      const r0 = understaffedRooms[0];
      const st = staffing[r0.id];
      const roleName = STAFF_ROLE_INFO[st.primaryRole ?? 'short_order_cook'].label;
      diagnosis.push(`⚠ Room ${r0.code} (${ROOM_CATALOG[r0.typeId].shortLabel}) ran at ${Math.round(st.multiplier * 100)}% without full crew — hire a ${roleName} for full capacity & spend!`);
    }
    if (sc.food === 0) {
      diagnosis.push('⚠ No open Food Area onboard — zone & crew Food to feed guests & boost onboard spend.');
    } else if (sc.food < this.passengers) {
      diagnosis.push(`⚠ Crewed Food capacity (${sc.food}) fell short of ${this.passengers} guests — expand zone or hire Short Order Cook/Chef.`);
    } else {
      diagnosis.push(`✅ Crewed Food capacity (${sc.food}) comfortably served all ${this.passengers} guests.`);
    }
    if (sc.utility === 0) {
      diagnosis.push('⚠ No Ship Head (Toilet) — health dropped! Zone a Restroom before your next voyage.');
    } else if (this.voyageClogsCount > 0) {
      diagnosis.push(`⚠ ${this.voyageClogsCount} room clog(s) occurred — zone a Crew Cabin & hire a Janitor!`);
    }
    if (sc.fun === 0) {
      diagnosis.push('💡 Tip: Add an Entertainment zone (Slot Floor) for high-margin onboard gambling spend.');
    }
    const envMap = this.computeAllRoomEnv();
    const noisyCabin = this.rooms.find((r) => envMap[r.id]?.isNoisy);
    const oceanCabins = this.rooms.filter((r) => ROOM_CATALOG[r.typeId].category === 'cabin' && envMap[r.id]?.hasOceanView).length;
    if (noisyCabin) {
      diagnosis.push(`🔊 Cabin ${noisyCabin.code} suffered ${envMap[noisyCabin.id].noiseDb} dB noise — build sound-blocking walls or check the 🔊 Noise overlay!`);
    } else if (oceanCabins > 0) {
      diagnosis.push(`🌊 ${oceanCabins} Ocean View cabin(s) earned +15%..+35% bonus fares on exterior hull windows!`);
    }
    if (this.staff.length > 0 && microTips === 0) {
      diagnosis.push('💡 Tip: Click any room and station a crew member there for +30% speed & VIP cash tips!');
    }

    this.lastSummary = {
      voyageNumber: this.voyageNumber,
      routeNames: this.selectedRoute.map((id) => getPortById(id)?.name ?? id),
      daysAtSea: this.cruiseDay,
      returnedEarly,
      wasPerpetual: this.isPerpetualVoyage,
      passengers: this.passengers,
      ticketRevenue,
      onboardRevenue,
      microTips,
      eventFundsDelta,
      grossRevenue,
      portFees,
      roomUpkeep,
      staffWages,
      loanPayments,
      totalExpenses,
      netProfit,
      cashAfter,
      vesselAssetValue,
      roomsAssetValue,
      debtAfter,
      netWorth,
      avgHappiness,
      avgHunger,
      avgBoredom,
      avgHealth,
      grade,
      diagnosis,
      starBefore: prevStars,
      starAfter: newStars,
      tierBefore: prevTier,
      tierAfter: newTier,
      reputationDelta: repFromVibe,
      eventsFaced: [...this.voyageEventsFaced],
      newlyUnlockedHints,
    };
    this.voyageHistory.push({ ...this.lastSummary });
    if (this.voyageHistory.length > 10) this.voyageHistory.shift();

    this.pushLog(
      `Voyage #${this.voyageNumber} docked! Grade ${grade} · Net ${netProfit >= 0 ? '+' : ''}$${netProfit}, Rep ${repFromVibe >= 0 ? '+' : ''}${repFromVibe}.`,
      netProfit >= 0 ? 'good' : 'warn'
    );
    this.checkMilestones();
    this.deckCallbacks.onSaveRequested?.();
    this.emit();
  }

  returnToDrydock(): void {
    if (this.phase !== 'docked') return;
    this.phase = 'drydock';
    this.passengers = 0;
    // Crew tidies up slightly at Drydock, though badly trashed rooms carry some grime
    for (const r of this.rooms) {
      r.cleanliness = clamp(r.cleanliness + 25, 35, 100);
      r.broken = false;
    }
    this.deckCallbacks.onSaveRequested?.();
    this.emit();
  }

  // ── CHAOTIC EVENT DIRECTOR ──────────────────────────────────────────────────────────────

  private pickNextEvent(currentPortId: string): EventDef | null {
    // 1. Prioritize explicitly queued chain events (e.g., Discount Shrimp → Norovirus → Red Bags!)
    while (this.queuedEventIds.length > 0) {
      const nextId = this.queuedEventIds.shift()!;
      const queued = EVENT_CATALOG.find((e) => e.id === nextId);
      if (queued && !this.firedEventIdsThisVoyage.has(queued.id)) {
        return queued;
      }
    }

    // 2. Filter eligible tag-gated events
    const roomTypes = new Set(this.rooms.map((r) => r.typeId));
    const habitableRooms = this.rooms.filter((r) => r.typeId !== 'hallway');
    const avgClean =
      habitableRooms.length > 0
        ? habitableRooms.reduce((s, r) => s + r.cleanliness, 0) / habitableRooms.length
        : 100;
    const stars = this.getStars();

    const eligible = EVENT_CATALOG.filter((evt) => {
      if (this.firedEventIdsThisVoyage.has(evt.id)) return false;
      if (evt.oneTime && this.firedOneTimeEvents.has(evt.id)) return false;
      const req = evt.requirements;
      if (req.minTier && stars < req.minTier) return false;
      if (req.requiredRooms && !req.requiredRooms.some((rt) => roomTypes.has(rt))) return false;
      if (req.requiredPorts && !req.requiredPorts.includes(currentPortId)) return false;
      if (req.requiredFlag && !this.flags.has(req.requiredFlag)) return false;
      if (req.forbiddenFlag && this.flags.has(req.forbiddenFlag)) return false;
      if (req.maxCleanlinessBelow !== undefined && avgClean >= req.maxCleanlinessBelow) return false;
      if (req.internationalWatersOnly && !this.isInInternationalWaters()) return false;
      if (req.requiredShipFlags && !req.requiredShipFlags.includes(this.activeFlag)) return false;
      if (req.minHeat !== undefined && this.maritimeHeat < req.minHeat) return false;
      if (req.perpetualOnly && !this.isPerpetualVoyage) return false;
      return true;
    });

    if (eligible.length === 0) return null;
    const totalWeight = eligible.reduce((sum, e) => sum + e.weight, 0);
    let roll = Math.random() * totalWeight;
    for (const evt of eligible) {
      roll -= evt.weight;
      if (roll <= 0) return evt;
    }
    return eligible[eligible.length - 1];
  }

  isChoiceAvailable(choice: EventChoiceDef): boolean {
    if (choice.requiresRoom && !this.rooms.some((r) => r.typeId === choice.requiresRoom)) {
      return false;
    }
    if (choice.requiresTech && !this.unlockedTech.has(choice.requiresTech)) {
      return false;
    }
    if (choice.requiresRole && !this.staff.some((s) => s.role === choice.requiresRole)) {
      return false;
    }
    if (choice.requiresOwnedFlag && !this.ownedFlags.has(choice.requiresOwnedFlag)) {
      return false;
    }
    return true;
  }

  resolveEventChoice(choiceId: string): void {
    if (!this.activeEvent) return;
    const choice = this.activeEvent.def.choices.find((c) => c.id === choiceId);
    if (!choice || !this.isChoiceAvailable(choice)) return;

    const eff = choice.effect;
    if (eff.funds) {
      this.funds += eff.funds;
      this.voyageEventFunds += eff.funds;
    }
    if (eff.happiness) this.stats.happiness = clamp(this.stats.happiness + eff.happiness, 0, 100);
    if (eff.hunger) this.stats.hunger = clamp(this.stats.hunger + eff.hunger, 0, 100);
    if (eff.boredom) this.stats.boredom = clamp(this.stats.boredom + eff.boredom, 0, 100);
    if (eff.health) this.stats.health = clamp(this.stats.health + eff.health, 0, 100);
    if (eff.reputation) this.reputation = Math.max(0, this.reputation + eff.reputation);
    if (eff.heatDelta) this.maritimeHeat = clamp(this.maritimeHeat + eff.heatDelta, 0, 100);

    if (eff.cleanlinessDelta) {
      for (const r of this.rooms) {
        r.cleanliness = clamp(r.cleanliness + eff.cleanlinessDelta, 0, 100);
      }
    }
    if (eff.breakRandomToilet) {
      const toilet = this.rooms.find((r) => r.typeId === 'toilet') ?? this.rooms[0];
      if (toilet) {
        toilet.broken = true;
        toilet.cleanliness = Math.min(toilet.cleanliness, 10);
      }
    }
    if (eff.setFlag) this.flags.add(eff.setFlag);
    if (eff.clearFlag) this.flags.delete(eff.clearFlag);
    if (eff.queueEventId) this.queuedEventIds.push(eff.queueEventId);

    if (
      this.activeEvent.def.id === 'poop_cruise_norovirus' ||
      this.activeEvent.def.id === 'poop_cruise_red_bags' ||
      this.activeEvent.def.id === 'spontaneous_norovirus'
    ) {
      this.survivedOutbreak = true;
    }
    this.pushLog(eff.logText, eff.queueEventId ? 'chaos' : 'info');
    this.activeEvent = null;
    this.checkMilestones();
    this.deckCallbacks.onRoomsChanged?.();
    this.emit();
  }

  private pushLog(text: string, tone: LogEntry['tone']): void {
    this.logs.unshift({ id: this.nextLogId++, text, tone });
    if (this.logs.length > 40) this.logs.length = 40;
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
