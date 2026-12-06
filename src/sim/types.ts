export type VoyagePhase = 'drydock' | 'sailing' | 'docked';
export type PlacementRotation = 0 | 1 | 2 | 3;

export type RoomCategory = 'cabin' | 'food' | 'fun' | 'utility' | 'ops' | 'hallway';

/**
 * How a room zone scales with its footprint:
 * - 'per_room': fixed capacity per room (e.g. Cabins hold 2 pax regardless of 2x2 or 5x5)
 * - 'per_cell': throughput scales by cell area (e.g. Restaurants serve 2 pax per cell)
 */
export type RoomCountMode = 'per_room' | 'per_cell';

export type RoomTypeId =
  | 'bunk'
  | 'staff_cabin'
  | 'snack'
  | 'cocktail_bar'
  | 'toilet'
  | 'slots'
  | 'cabin'
  | 'buffet'
  | 'restaurant'
  | 'blackjack'
  | 'medbay'
  | 'deluxe_cabin'
  | 'pool'
  | 'swimming_pool'
  | 'changing_room'
  | 'waterslide'
  | 'show_lounge'
  | 'theater'
  | 'brig'
  | 'hallway';

export type StaffRole =
  | 'janitor'
  | 'housekeeping'
  | 'short_order_cook'
  | 'bartender'
  | 'chef'
  | 'waiter'
  | 'dealer'
  | 'medic'
  | 'entertainer'
  | 'builder'
  | 'mechanic';

/** Legacy save-game role ids still accepted by `normalizeStaffMember`. */
export type LegacyStaffRole = StaffRole | 'busboy';

export type VesselClassId = 'coastal_bucket' | 'party_ferry' | 'resort_liner' | 'mega_leviathan';

/** Ship-local state. Money, debt, achievements and progression belong to the company. */
export interface OwnedShip {
  id: string;
  berth: number;
  vesselClassId: VesselClassId;
  hullWidth: number;
  hullHeight: number;
  deckCount: number;
  rooms: RoomInstance[];
  staff: StaffMember[];
  stats: PassengerStats;
  completedRefits: string[];
  smartManagerEnabled: boolean;
  selectedRoute: string[];
  selectedCruiseLength: CruiseLengthId;
  activeFlag: FlagId;
  maritimeHeat: number;
  nextRoomSeq: number;
  nextStaffSeq: number;
}

export type FleetShip = Pick<OwnedShip, 'id' | 'berth' | 'vesselClassId' | 'hullWidth' | 'hullHeight' | 'deckCount'>;

export type ProgressionTier = 1 | 2 | 3 | 4;

export interface TierUnlockDef {
  tier: ProgressionTier;
  name: string;
  requirementLabel: string;
  minStars: number;
  vesselClassId: VesselClassId;
  summary: string;
  unlocks: string[];
}

export type OverlayMode = 'normal' | 'view' | 'noise' | 'hygiene' | 'flow';

export interface RoomEnvInfo {
  roomId: string;
  hasOceanView: boolean;
  oceanViewScore: number;
  /** Extra % Cabin ticket fare earned from hull Ocean View (+15%..+35%). */
  fareViewBonusPct: number;
  /** Average Noise dB inside this room (44+ dB disturbs Passenger Cabins). */
  noiseDb: number;
  isNoisy: boolean;
  /** Average Hygiene/Freshness (0..100). */
  hygieneScore: number;
  isSmelly: boolean;
}

export interface HallwayReport {
  gangwayCell: { x: number; y: number };
  /** Player-placed stair cells across all decks (access seeds for pathing). */
  stairCells: { x: number; y: number; z: number }[];
  connectedRoomIds: string[];
  disconnectedRoomIds: string[];
  disconnectedRoomCodes: string[];
  hallwayTileCount: number;
}

export interface RoomStaffingInfo {
  roomId: string;
  status: 'closed' | 'understaffed' | 'staffed' | 'boosted';
  /** Effective guest throughput & revenue multiplier (0 = closed, 1 = full staffed, up to 1.45 boosted). */
  multiplier: number;
  rawCapacity: number;
  effectiveCapacity: number;
  requiredStaffCount: number;
  coveringStaffCount: number;
  primaryRole?: StaffRole;
  label: string;
}

export interface ProjectedVoyagePL {
  estPassengers: number;
  estTickets: number;
  estOnboardSpend: number;
  estPortFees: number;
  estRoomUpkeep: number;
  estStaffWages: number;
  estLoanPayments: number;
  estGrossRevenue: number;
  estTotalExpenses: number;
  estNetProfit: number;
  floats: boolean;
  blockers: string[];
  warnings: string[];
}

export interface VesselClassDef {
  id: VesselClassId;
  name: string;
  tier: number;
  tagline: string;
  baseWidth: number;
  baseHeight: number;
  baseDecks: number;
  maxWidth: number;
  maxHeight: number;
  maxDecks: number;
  /** Hard displacement/berth cap for this hull design. */
  maxCapacity: number;
  purchaseCost: number;
  tradeInValue: number;
  widenHullCost: number;
  stampDeckCost: number;
  minStars: number;
  minVoyages: number;
}

export interface LoanOfferDef {
  id: string;
  name: string;
  principal: number;
  interestRate: number;
  /** Fixed payment charged per day at sea (prorated across legs). */
  paymentPerDay: number;
  minStars: number;
  description: string;
}

export interface MilestoneProgress {
  id: string;
  title: string;
  detail: string;
  rewardFunds: number;
  completed: boolean;
}

export interface AchievementDef {
  id: string;
  title: string;
  description: string;
  icon: string;
  rewardFunds: number;
}

export type FlagId = 'domestic' | 'tax_haven' | 'sealand_offshore' | 'false_cargo';

export type CruiseLengthId = 'day_trip' | 'weekend' | 'week_liner' | 'perpetual';

export interface CruiseLengthDef {
  id: CruiseLengthId;
  name: string;
  shortLabel: string;
  /** Number of cruise days (null = ∞ Perpetual Cruise until player clicks Return to Dock!). */
  days: number | null;
  /** Real seconds per in-game day at 1x speed. */
  secondsPerDay: number;
  fareMultiplier: number;
  /** Maximum ports of call this cruise length may chain. */
  maxStops: number;
  unlockCost: number;
  minVoyages: number;
  minStars: number;
  description: string;
}

export type TechId =
  | 'smart_manager'
  | 'flag_locker'
  | 'unlock_cabin'
  | 'unlock_buffet'
  | 'unlock_restaurant'
  | 'unlock_blackjack'
  | 'unlock_medbay'
  | 'unlock_deluxe_cabin'
  | 'unlock_pool'
  | 'unlock_theater'
  | 'unlock_brig';

export interface FlagDef {
  id: FlagId;
  name: string;
  shortName: string;
  emoji: string;
  color: string;
  unlockCost: number;
  wageMultiplier: number;
  portFeeMultiplier: number;
  /** Extra onboard spend multiplier while in International Waters. */
  intlSpendBonus: number;
  /** Change to Maritime Heat per completed leg. */
  heatPerLeg: number;
  repBonusPerVoyage: number;
  description: string;
}

export interface RoomDef {
  id: RoomTypeId;
  name: string;
  shortLabel: string;
  category: RoomCategory;
  cost: number;
  /** Additional cost per extra cell painted into an existing zone (per-cell rooms). */
  costPerCell: number;
  /** Operating upkeep charged per day at sea (prorated across legs). */
  upkeepPerDay: number;
  color: number;
  accentColor: number;
  countMode: RoomCountMode;
  /** Fixed passenger berth capacity per room (for 'per_room' passenger cabins). */
  capacity: number;
  /** Base ticket fare per berth for passenger cabins. */
  baseFare?: number;
  /**
   * Soft guest draw per cell. Used by the ship-wide demand model to attract
   * passengers beyond the berth baseline (RCT-style appeal).
   */
  appeal?: number;
  /**
   * If > 0, this room type provides crew housing.
   * Actual bunks = 1 per cell — see `staffBunksForRoom`.
   */
  staffCapacity: number;
  /** Guests served per cell of zone area (for 'per_cell' service zones). */
  servePerCell: number;
  /** Minimum cells recommended/required for full room comfort/rating. */
  minCells: number;
  /** Outdoor attractions need open sky above the highest deck. */
  topDeckOnly?: boolean;
  /** Required clear rectangular footprint for a complete attraction. */
  minFootprint?: { width: number; height: number };
  /** A complete attraction with a fixed footprint; quarter turns swap its axes. */
  fixedFootprint?: { width: number; height: number };
  /** Per-second base need relief during sailing. */
  hungerRelief: number;
  boredomRelief: number;
  healthRelief: number;
  happinessBonus: number;
  /** Base onboard spend generated per passenger per day at sea. */
  spendPerGuest: number;
  /** How quickly cleanliness decays during sailing (0-100 scale per second). */
  messRate: number;
  /** SimTower Progression Tier (1..4) required to build or upgrade into this tier (1 = available Day 1). */
  requiredTier?: ProgressionTier;
  /** Paid license required to build/upgrade into this room (buy in Unlocks). */
  requiredTech?: TechId;
  /** Optional next tier this dragged zone can be upgraded into in-place! */
  upgradesTo?: RoomTypeId;
  /** Branching upgrade choices; when present, the player chooses one path. */
  upgradeOptions?: RoomTypeId[];
  /** Flat upgrade fee to evolve this existing zone to the next tier in-place. */
  upgradeCost?: number;
  /** Per-choice fee for branching upgrades. Falls back to `upgradeCost`. */
  upgradeCosts?: Partial<Record<RoomTypeId, number>>;
  /** True when this tier is obtained by upgrading an existing zone rather than placed fresh. */
  upgradeOnly?: boolean;
  /** Preferred staff role that boosts or services this room. */
  preferredRole?: StaffRole;
  /** Roles able to staff/operate this zone. */
  operatingRoles?: StaffRole[];
  /** Throughput & revenue multiplier when uncrewed (0 = CLOSED until crewed!). */
  unstaffedMultiplier?: number;
  /** Zone cells 1 crew member can handle at full 100% throughput (default 4). */
  cellsPerStaff?: number;
  /** Optional bonus combo role (e.g. Waiter alongside Chef in Michelin Restaurant). */
  comboRole?: StaffRole;
  description: string;
  /** Preview of chaos unlocked when you build this place. */
  chaosHint: string;
}

export interface RoomInstance {
  id: string;
  /** Human-readable SimTower-style code like "1A", "2B". */
  code: string;
  typeId: RoomTypeId;
  /** Clockwise quarter turns for this room's furnishings; omitted means zero. */
  rotation?: PlacementRotation;
  /** Anchor cell (first tile placed). */
  x: number;
  y: number;
  z: number;
  /** All grid tiles belonging to this room zone on deck z. */
  cells: { x: number; y: number; rotation?: PlacementRotation }[];
  /** 0 (filthy / biohazard) to 100 (sparkling). */
  cleanliness: number;
  /** True if clogged/broken and needs staff attention. */
  broken: boolean;
}

export interface StaffMember {
  id: string;
  name: string;
  role: StaffRole;
  /** Wage charged per day at sea (prorated across legs). */
  wagePerDay: number;
  /** Legacy save field; normalized into `wagePerDay` on load. */
  wagePerLeg?: number;
  /**
   * Primary manual station (single-room roles). Null = Auto / Unassigned.
   * Housekeeping / Janitor also mirror the first of `assignedRoomIds`.
   */
  assignedRoomId: string | null;
  /**
   * Multi-room stations for Housekeeping (cabin weight budget) and Janitor
   * (cell budget). Other roles keep at most one id here.
   */
  assignedRoomIds: string[];
  /** Current room being serviced (manual or auto-dispatched). */
  activeRoomId: string | null;
  /** Total VIP tips earned via manual assignment. */
  tipsEarned: number;
}

/** Cabin footprint fit vs ideal cell count (placement soft; sailing penalties when off). */
export type CabinSizeFit = 'ideal' | 'off';

export interface TechDef {
  id: TechId;
  name: string;
  cost: number;
  minVoyages: number;
  minStars: number;
  description: string;
  unlocksText: string;
}

export interface PortDef {
  id: string;
  name: string;
  subtitle: string;
  crowdType: string;
  /** Map coordinates in 0..100 SVG space. */
  mapX: number;
  mapY: number;
  /** Duration in real seconds at 1x speed for a leg to this port. */
  legDurationSec: number;
  portFee: number;
  ticketMultiplier: number;
  spendMultiplier: number;
  chaosRating: 1 | 2 | 3 | 4 | 5;
  minStars: number;
  minVoyages: number;
  tags: string[];
  description: string;
}

export interface EventRequirements {
  minTier?: number;
  requiredRooms?: RoomTypeId[];
  requiredPorts?: string[];
  requiredFlag?: string;
  forbiddenFlag?: string;
  maxCleanlinessBelow?: number;
  /** Event only triggers while cruising through International Waters (12+ miles out). */
  internationalWatersOnly?: boolean;
  /** Event requires flying one of these ship flags. */
  requiredShipFlags?: FlagId[];
  /** Event requires Maritime Heat at or above this value (0..100). */
  minHeat?: number;
  /** Event only triggers during Endgame Perpetual Cruise mode! */
  perpetualOnly?: boolean;
}

export interface EventChoiceEffect {
  funds?: number;
  happiness?: number;
  hunger?: number;
  boredom?: number;
  health?: number;
  reputation?: number;
  heatDelta?: number;
  cleanlinessDelta?: number;
  breakRandomToilet?: boolean;
  setFlag?: string;
  clearFlag?: string;
  queueEventId?: string;
  logText: string;
}

export interface EventChoiceDef {
  id: string;
  label: string;
  sublabel: string;
  /** Optional gate so building Med Bay / Brig / Smart Manager / False Flags unlocks smarter responses! */
  requiresRoom?: RoomTypeId;
  requiresTech?: TechId;
  requiresRole?: StaffRole;
  requiresOwnedFlag?: FlagId;
  effect: EventChoiceEffect;
}

export interface EventDef {
  id: string;
  title: string;
  badge: string;
  severity: 'funny' | 'drama' | 'crisis' | 'catastrophe';
  body: string;
  triggerSource: string;
  requirements: EventRequirements;
  weight: number;
  oneTime?: boolean;
  choices: EventChoiceDef[];
}

export interface ActiveEvent {
  def: EventDef;
  triggeredAtLeg: number;
  portName: string;
}

export interface PassengerStats {
  /** 0..100 (higher is better) */
  happiness: number;
  /** 0..100 (higher is fuller / better fed) */
  hunger: number;
  /** 0..100 (higher is more entertained / less bored) */
  boredom: number;
  /** 0..100 (higher is healthier) */
  health: number;
}

export interface VoyageSummary {
  voyageNumber: number;
  routeNames: string[];
  daysAtSea: number;
  returnedEarly: boolean;
  wasPerpetual: boolean;
  passengers: number;
  ticketRevenue: number;
  onboardRevenue: number;
  microTips: number;
  eventFundsDelta: number;
  grossRevenue: number;
  portFees: number;
  roomUpkeep: number;
  staffWages: number;
  loanPayments: number;
  totalExpenses: number;
  netProfit: number;
  cashAfter: number;
  vesselAssetValue: number;
  roomsAssetValue: number;
  debtAfter: number;
  netWorth: number;
  avgHappiness: number;
  avgHunger: number;
  avgBoredom: number;
  avgHealth: number;
  grade: 'S' | 'A' | 'B' | 'C' | 'D';
  diagnosis: string[];
  starBefore: number;
  starAfter: number;
  tierBefore: ProgressionTier;
  tierAfter: ProgressionTier;
  reputationDelta: number;
  eventsFaced: string[];
  newlyUnlockedHints: string[];
}

export interface LogEntry {
  id: number;
  text: string;
  tone: 'info' | 'good' | 'warn' | 'chaos';
}

export interface SimSnapshot {
  activeShipId: string;
  fleet: FleetShip[];
  phase: VoyagePhase;
  voyageNumber: number;
  funds: number;
  debtBalance: number;
  debtPaymentPerDay: number;
  netEquity: number;
  reputation: number;
  stars: number;
  progressionTier: ProgressionTier;
  nextStarRep: number | null;
  hallwayReport: HallwayReport;
  roomStaffing: Record<string, RoomStaffingInfo>;
  roomEnv: Record<string, RoomEnvInfo>;
  projectedPL: ProjectedVoyagePL;
  vesselClassId: VesselClassId;
  shipClassName: string;
  hullWidth: number;
  hullHeight: number;
  deckCount: number;
  maxCapacity: number;
  hullAtMaxStats: boolean;
  passengers: number;
  capacity: number;
  staffCapacity: number;
  /** Service zone throughput vs passengers ("sink or float" capacity readout). */
  serviceCapacity: {
    food: number;
    fun: number;
    utility: number;
    medical: number;
  };
  /** Center ops tips: Food / Entertainment / Hygiene tiers + staffing fill counts. */
  opsSatisfaction: {
    food: {
      tier: 'nonexistent' | 'lacking' | 'sufficient' | 'abundant';
      coverageRatio: number;
      ratePerSec: number;
      projectedDelta: number;
      horizonSec: number;
    };
    entertainment: {
      tier: 'nonexistent' | 'lacking' | 'sufficient' | 'abundant';
      coverageRatio: number;
      ratePerSec: number;
      projectedDelta: number;
      horizonSec: number;
    };
    hygiene: {
      tier: 'nonexistent' | 'lacking' | 'sufficient' | 'abundant';
      coverageRatio: number;
      ratePerSec: number;
      projectedDelta: number;
      horizonSec: number;
    };
    staffing: { covering: number; required: number };
  };
  milestones: MilestoneProgress[];
  unlockedAchievements: string[];
  latestAchievement: { id: string; title: string; icon: string; rewardFunds: number; seq: number } | null;
  stats: PassengerStats;
  smartManagerUnlocked: boolean;
  smartManagerEnabled: boolean;
  maxRouteStops: number;
  selectedRoute: string[];
  currentLegIndex: number;
  legProgress: number; // 0..1
  cruiseDay: number;
  selectedCruiseLength: CruiseLengthId;
  unlockedCruiseLengths: CruiseLengthId[];
  isPerpetualVoyage: boolean;
  inInternationalWaters: boolean;
  activeFlag: FlagId;
  ownedFlags: FlagId[];
  canHotSwapFlags: boolean;
  maritimeHeat: number; // 0..100
  speed: 0 | 1 | 2;
  /** Current paid cleaner shift burn while moored; pause stops it. */
  drydockLaborCostPerMinute: number;
  /** Builder-driven discount applied to construction and room upgrades. */
  builderDiscountPct: number;
  rooms: RoomInstance[];
  staff: StaffMember[];
  unlockedTech: TechId[];
  activeEvent: ActiveEvent | null;
  lastSummary: VoyageSummary | null;
  voyageHistory: VoyageSummary[];
  logs: LogEntry[];
  activeFlags: string[];
}
