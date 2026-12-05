import * as Phaser from 'phaser';
import { DECK_STORY_HEIGHT_PX, GAME_CONFIG, TILE_HEIGHT } from '@/config/game.config';
import { RoomType } from '@/config/rooms';
import { DeckManager, WallEdge } from '@/core/DeckManager';
import {
  isCrewCabinTooSmall,
  ROOM_CATALOG,
  STARTING_FOOTPRINT,
  staffBunksForRoom,
} from '@/sim/data/catalog';
import { computeDeckOverlayData, DeckOverlayData } from '@/sim/DeckOverlays';
import { GameSim } from '@/sim/GameSim';
import { OverlayMode, RoomInstance, RoomTypeId, SimSnapshot } from '@/sim/types';
import { CameraController } from '@/systems/CameraController';
import { DeckRenderer } from '@/systems/DeckRenderer';
import { DRYDOCK_ARTWORK_KEY, DRYDOCK_CORE_KEY } from '@/systems/DrydockRenderer';
import { GridInteraction } from '@/systems/GridInteraction';
import { IsoTilesetAtlas } from '@/systems/IsoTilesetAtlas';
import { ShipLifeRenderer } from '@/systems/ShipLifeRenderer';
import { OCEAN_FOAM_ART_KEY } from '@/systems/OceanFoamTexture';
import { SHIP_ARTWORK_KEY } from '@/systems/ShipHullRenderer';
import { soundFx } from '@/systems/SoundFx';
import { HudToolMode, SimHud } from '@/ui/SimHud';
import { IsometricProjection } from '@/utils/isometric';

const SAVE_STORAGE_KEY = 'mega_cruise_save_v2';
const VIEW_STORAGE_KEY = 'mega_cruise_view_facing_left';

/**
 * Playable isometric multi-deck cruise scene:
 * Combines Michael's iso floor/wall/camera scaffold with ionoi's voyage loop,
 * progression unlocks, Smart Manager + manual room micro, and chaotic story events.
 */
export class ShipDeckScene extends Phaser.Scene {
  private readonly projection = new IsometricProjection();
  private readonly deckRenderer = new DeckRenderer(this.projection);
  private readonly gridInteraction = new GridInteraction(this.projection);

  private deckManager!: DeckManager;
  private sim!: GameSim;
  private hud!: SimHud;

  private floorGraphics!: Phaser.GameObjects.Graphics;
  private roomGraphics!: Phaser.GameObjects.Graphics;
  private overlayGraphics!: Phaser.GameObjects.Graphics;
  private hoverGraphics!: Phaser.GameObjects.Graphics;
  private selectGraphics!: Phaser.GameObjects.Graphics;
  /** Pooled GPU sprite layers for textured teak deck planks, autotiled room floors, borders & 3D props! */
  private floorTilePool: Phaser.GameObjects.Image[] = [];
  private roomFloorPool: Phaser.GameObjects.Image[] = [];
  private roomTrimPool: Phaser.GameObjects.Image[] = [];
  private roomPropPool: Phaser.GameObjects.Image[] = [];
  private overlayMode: OverlayMode = 'normal';
  private saveTimer: number | null = null;
  private isHydratingSave = false;
  private wallGraphicsByKey = new Map<string, Phaser.GameObjects.Graphics>();
  /** Pooled room text labels keyed by room.id (zero per-tick Text allocations!). */
  private roomLabelsById = new Map<string, Phaser.GameObjects.Text>();
  private gangwayLabel: Phaser.GameObjects.Text | null = null;
  private lastRoomRenderSig = '';
  private cameraController!: CameraController;
  private lifeRenderer!: ShipLifeRenderer;

  private gridOffsetX = 0;
  /** Screen-Y anchor for Deck 0 (waterline base). */
  private baseGridOffsetY = 0;
  /** Screen-Y of the currently active deck = baseGridOffsetY - activeDeck * DECK_STORY_HEIGHT_PX. */
  private gridOffsetY = 0;
  /** Smooth relative camera elevation tracking when moving up/down decks. */
  private currentCamElevationY = 0;
  private targetCamElevationY = 0;

  private hoveredCell: { x: number; y: number } | null = null;
  private hoveredEdge: { x: number; y: number; edge: WallEdge } | null = null;
  private selectedCell: { x: number; y: number } | null = null;

  private toolMode: HudToolMode = 'select';
  private buildRoomType: RoomTypeId = 'bunk';
  /** Drag-to-zone rectangle endpoints when toolMode === 'build'. */
  private zoneDragStart: { x: number; y: number } | null = null;
  private zoneDragEnd: { x: number; y: number } | null = null;
  /** Clear tool: drag across cells; each room is removed once for the whole gesture. */
  private demolishDragging = false;
  private demolishedRoomIds = new Set<string>();
  private demolishedWallKeys = new Set<string>();
  /** First click of Michael's two-click orthogonal wall placement; null when idle. */
  private wallStart: { x: number; y: number; edge: WallEdge } | null = null;
  private wallPreviewEnd: { x: number; y: number } | null = null;
  /** Copied zone footprint(s) + their walls/doors, anchored at the union's top-left cell. */
  private clipboard: {
    width: number;
    height: number;
    rooms: { typeId: RoomTypeId; cells: { dx: number; dy: number }[] }[];
    walls: { dx: number; dy: number; edge: WallEdge }[];
    doors: { dx: number; dy: number; edge: WallEdge }[];
  } | null = null;
  /** Active drag box while the Copy tool is highlighting zones. */
  private copyBoxStart: { x: number; y: number } | null = null;
  private copyBoxEnd: { x: number; y: number } | null = null;

  private roomRedrawAccum = 0;
  private keyAbort: AbortController | null = null;

  constructor() {
    super('ShipDeckScene');
  }

  preload(): void {
    this.load.image(OCEAN_FOAM_ART_KEY, '/water/foam-detail-v1.png');
    this.load.image(SHIP_ARTWORK_KEY, '/ship/reference-hull.png');
    this.load.image(DRYDOCK_CORE_KEY, '/ship/pier-9-drydock-wide.png');
    this.load.image(DRYDOCK_ARTWORK_KEY, '/ship/pier-9-drydock-outpaint.png');
  }

  create(): void {
    try {
      this.projection.facingLeft = window.localStorage.getItem(VIEW_STORAGE_KEY) !== 'false';
    } catch {
      // Use the left-facing default when storage is unavailable.
    }
    this.deckManager = new DeckManager(
      STARTING_FOOTPRINT.width,
      STARTING_FOOTPRINT.height,
      STARTING_FOOTPRINT.decks
    );
    this.seedStarterWalls();

    // Generate procedural isometric tilesets, autotile borders, 3D props & seamless ocean textures ONCE!
    IsoTilesetAtlas.ensureGenerated(this);

    this.floorGraphics = this.add.graphics().setDepth(0);
    this.roomGraphics = this.add.graphics().setDepth(2.1);
    this.overlayGraphics = this.add.graphics().setDepth(2.6);
    this.selectGraphics = this.add.graphics().setDepth(4);
    this.hoverGraphics = this.add.graphics().setDepth(5);
    this.lifeRenderer = new ShipLifeRenderer(this, this.projection);

    this.sim = new GameSim({
      onResizeFootprint: (w, h) => {
        this.deckManager.resizeFootprint(w, h);
        this.centerGrid();
        this.redraw();
      },
      onAddDeck: () => {
        const newZ = this.deckManager.addDeck();
        this.seedDeckBulkheads(newZ);
        this.deckManager.setActiveDeck(newZ);
        this.updateActiveDeckOffset();
        this.targetCamElevationY = -newZ * DECK_STORY_HEIGHT_PX * 0.6;
        this.clearSelectionHover();
        this.redraw();
      },
      onRoomsChanged: () => {
        this.redrawRooms();
        this.redrawOverlay();
      },
      hasInteriorWallInRect: (x0, y0, x1, y1, z) =>
        this.deckManager.hasInteriorWallInRect({ x0, y0, x1, y1 }, z),
      hasWall: (x, y, edge, z) => this.deckManager.hasWall(x, y, edge, z),
      hasWallBetween: (x, y, nx, ny, z) => this.deckManager.hasWallBetween(x, y, nx, ny, z),
      evaluateHallwayConnectivity: (roomsOnDeck, z) =>
        this.deckManager.computeHallwayConnectivity(roomsOnDeck, z),
      onSaveRequested: () => this.scheduleSave(),
      onClearLayout: () => {
        // Full redesign wipe: player walls/doors gone, then fresh exterior hull + gangway gap.
        this.deckManager.clearAllWallsAndDoors();
        this.deckManager.clearAllRoomCellTags();
        for (let z = 0; z < this.deckManager.getDeckCount(); z++) {
          this.seedDeckBulkheads(z);
        }
        this.deckManager.setActiveDeck(0);
        this.updateActiveDeckOffset();
        this.targetCamElevationY = 0;
        this.clearSelectionHover();
        this.lifeRenderer?.resetAgents();
        this.redraw();
        this.hud.forceRefresh();
      },
    });

    this.tryLoadSavedShip();
    this.centerGrid();
    this.redraw();

    this.cameras.main.setBackgroundColor(GAME_CONFIG.backgroundColor);
    // Keep the complete Pier 9 basin visible, with a slightly wider portrait-phone view.
    this.applyResponsiveCamera();
    this.lifeRenderer?.onResize(this.scale.width || GAME_CONFIG.width, this.scale.height || GAME_CONFIG.height);
    this.input.mouse?.disableContextMenu();

    this.cameraController = new CameraController(
      () => this.cameras.main,
      () => this.input
    );
    this.cameraController.init();

    this.input.on('pointerdown', this.onPointerDown);
    this.input.on('pointerup', this.onPointerUp);
    this.input.on('pointermove', this.onPointerMove);
    this.scale.on('resize', this.onResize);

    this.hud = new SimHud(this.sim, {
      getDeckInfo: () => ({
        activeDeck: this.deckManager.getActiveDeck(),
        deckCount: this.deckManager.getDeckCount(),
        width: this.deckManager.getWidth(),
        height: this.deckManager.getHeight(),
      }),
      onDeckUp: () => this.stepDeck(1),
      onDeckDown: () => this.stepDeck(-1),
      onSelectDeck: (z) => this.selectDeck(z),
      onSelectTool: (mode, roomType) => {
        this.toolMode = mode;
        if (roomType) this.buildRoomType = roomType;
        this.cancelWallPlacement();
        this.cancelDemolishDrag();
        if (mode !== 'copy') {
          this.copyBoxStart = null;
          this.copyBoxEnd = null;
        }
        // Drop sticky yellow cell highlight when leaving Select / after any tool switch.
        this.selectedCell = null;
        this.hoveredEdge = null;
        this.redrawSelection();
        this.redrawHover();
        this.hud.forceRefresh();
      },
      getSelectedCell: () => this.selectedCell,
      getOverlayMode: () => this.overlayMode,
      onSetOverlay: (mode) => {
        this.overlayMode = mode;
        this.redrawOverlay();
        this.hud.forceRefresh();
      },
      getOverlayData: () => this.computeActiveDeckOverlay(),
      getWallSegments: (z) => this.deckManager.getWallSegments(z),
      onResetShip: () => this.resetToNewShip(),
      getClipboardInfo: () => {
        if (!this.clipboard) return null;
        const rooms = this.clipboard.rooms;
        const label =
          rooms.length === 1
            ? ROOM_CATALOG[rooms[0].typeId].name
            : `${rooms.length} zones`;
        return `${label} (${this.clipboard.width}×${this.clipboard.height})`;
      },
      onCopyRoom: () => this.enterCopyMode(),
      onCancelCopy: () => this.cancelCopyMode(),
      onPasteRoom: () => this.pasteClipboard(),
      getViewFacingLeft: () => this.projection.facingLeft,
      onFlipView: () => this.flipView(),
    });

    this.wireKeyboardShortcuts();
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.cleanup, this);
    this.events.once(Phaser.Scenes.Events.DESTROY, this.cleanup, this);

    // Signal OpenGame SDK (if hosted on opengame.io) that the first playable frame is ready.
    (window as unknown as { og?: { ready?: () => void } }).og?.ready?.();
  }

  update(_time: number, delta: number): void {
    const dtSec = delta / 1000;
    // Smoothly glide camera vertically when stepping up/down decks (preserves user pan!)
    const elevDiff = this.targetCamElevationY - this.currentCamElevationY;
    if (Math.abs(elevDiff) > 0.25) {
      const step = elevDiff * Math.min(1, dtSec * 8);
      this.currentCamElevationY += step;
      this.cameras.main.scrollY += step;
    }

    this.sim.tick(dtSec);
    const snap = this.sim.getSnapshot();
    this.lifeRenderer?.update(
      dtSec,
      snap,
      this.deckManager.getActiveDeck(),
      this.deckManager.getWidth(),
      this.deckManager.getHeight(),
      this.gridOffsetX,
      this.gridOffsetY,
      (sx, sy, tx, ty, z) => this.deckManager.findTilePath(sx, sy, tx, ty, z)
    );
    // Refresh room cleanliness bars / overlays ~4x/sec while sailing
    this.roomRedrawAccum += delta;
    if (this.roomRedrawAccum >= 250) {
      this.roomRedrawAccum = 0;
      if (snap.phase === 'sailing') {
        this.redrawRooms();
        if (this.overlayMode !== 'normal') this.redrawOverlay();
      }
    }
  }

  private readonly cleanup = (): void => {
    this.keyAbort?.abort();
    this.keyAbort = null;
    this.hud?.dispose();
    this.lifeRenderer?.destroy();
    this.cameraController?.dispose();
    for (const s of this.floorTilePool) s.destroy();
    for (const s of this.roomFloorPool) s.destroy();
    for (const s of this.roomTrimPool) s.destroy();
    for (const s of this.roomPropPool) s.destroy();
    this.floorTilePool.length = 0;
    this.roomFloorPool.length = 0;
    this.roomTrimPool.length = 0;
    this.roomPropPool.length = 0;
    this.input?.off('pointerdown', this.onPointerDown);
    this.input?.off('pointerup', this.onPointerUp);
    this.input?.off('pointermove', this.onPointerMove);
    this.scale?.off('resize', this.onResize);
  };

  private readonly onResize = (): void => {
    this.applyResponsiveCamera();
    this.lifeRenderer?.onResize(this.scale.width || GAME_CONFIG.width, this.scale.height || GAME_CONFIG.height);
    this.centerGrid();
    this.redraw();
  };

  private applyResponsiveCamera(): void {
    const phone = window.matchMedia('(max-width: 900px) and (pointer: coarse)').matches;
    const portrait = phone && window.innerHeight > window.innerWidth;
    this.cameras.main.setZoom(portrait ? Math.min(0.64, GAME_CONFIG.initialZoom) : GAME_CONFIG.initialZoom);
  }

  private wireKeyboardShortcuts(): void {
    this.keyAbort?.abort();
    this.keyAbort = new AbortController();
    window.addEventListener(
      'keydown',
      (e) => {
        const target = e.target as HTMLElement | null;
        if (
          target instanceof HTMLInputElement ||
          target instanceof HTMLSelectElement ||
          target instanceof HTMLTextAreaElement ||
          target?.isContentEditable
        ) {
          return;
        }
        const key = e.key.toLowerCase();

        // Clipboard tools for rooms + their walls/doors (don't steal normal text copy).
        if ((e.ctrlKey || e.metaKey) && key === 'c') {
          if (window.getSelection()?.toString()) return;
          e.preventDefault();
          this.enterCopyMode();
          return;
        }
        if ((e.ctrlKey || e.metaKey) && key === 'v') {
          e.preventDefault();
          this.pasteClipboard();
          return;
        }

        if (key === 'q' || e.key === 'PageDown') {
          this.stepDeck(-1);
        } else if (key === 'e' || e.key === 'PageUp') {
          this.stepDeck(1);
        } else if (key === 'escape') {
          if (this.wallStart) {
            this.cancelWallPlacement();
          } else if (this.hud.closeMenus()) {
            // Closed open top/bottom submenu drawer
          } else if (this.toolMode === 'copy') {
            this.cancelCopyMode();
          } else {
            this.toolMode = 'select';
            this.zoneDragStart = null;
            this.zoneDragEnd = null;
            this.cancelDemolishDrag();
            this.selectedCell = null;
            this.hud.setToolState('select');
            this.redrawSelection();
            this.redrawHover();
            this.hud.forceRefresh();
          }
        } else if (key === ' ') {
          const snap = this.sim.getSnapshot();
          if (snap.phase === 'sailing' && !snap.activeEvent) {
            e.preventDefault();
            this.sim.setSpeed(snap.speed === 0 ? 1 : 0);
          }
        } else if (key === '1') {
          if (this.sim.getSnapshot().phase === 'sailing') this.sim.setSpeed(1);
        } else if (key === '2') {
          if (this.sim.getSnapshot().phase === 'sailing') this.sim.setSpeed(2);
        } else if (key === 'o') {
          const modes: OverlayMode[] = ['normal', 'view', 'noise', 'hygiene', 'flow'];
          const next = modes[(modes.indexOf(this.overlayMode) + 1) % modes.length];
          this.overlayMode = next;
          this.redrawOverlay();
          this.hud.forceRefresh();
        }
      },
      { signal: this.keyAbort.signal }
    );
  }

  private stepDeck(delta: number): void {
    const prevZ = this.deckManager.getActiveDeck();
    const newZ = delta > 0 ? this.deckManager.deckUp() : this.deckManager.deckDown();
    if (newZ === prevZ) return;
    this.updateActiveDeckOffset();
    this.targetCamElevationY = -newZ * DECK_STORY_HEIGHT_PX * 0.6;
    this.cancelWallPlacement();
    this.clearSelectionHover();
    this.redraw();
    this.hud.forceRefresh();
  }

  private seedStarterWalls(): void {
    this.seedDeckBulkheads(0);
  }

  private seedDeckBulkheads(z: number): void {
    // Exterior hull bulkheads along the two back edges (leaving a Gangway doorway on Deck 0!)
    const w = this.deckManager.getWidth();
    const h = this.deckManager.getHeight();
    const gangway = this.deckManager.getGangwayCell();
    for (let x = 0; x < w; x++) {
      if (z === 0 && x === gangway.x) continue; // Open Boarding Gangway entrance from Pier 9!
      this.deckManager.addWall(x, 0, 0, z);
    }
    for (let y = 0; y < h; y++) this.deckManager.addWall(0, y, 3, z);
  }

  private updateActiveDeckOffset(): void {
    const z = this.deckManager.getActiveDeck();
    this.gridOffsetY = this.baseGridOffsetY - z * DECK_STORY_HEIGHT_PX;
    this.lifeRenderer?.invalidateHull();
  }

  private centerGrid(): void {
    const w = this.deckManager.getWidth();
    const h = this.deckManager.getHeight();
    const first = this.projection.isoToScreen(0, 0);
    const last = this.projection.isoToScreen(w - 1, h - 1);
    const midX = (first.x + last.x) / 2;
    const midY = (first.y + last.y) / 2;
    const viewW = this.scale.width || GAME_CONFIG.width;
    const viewH = this.scale.height || GAME_CONFIG.height;
    // Center the ship in the basin between the command rail and minimap.
    this.gridOffsetX = viewW / 2 - midX;
    this.baseGridOffsetY = viewH / 2 - midY + TILE_HEIGHT * 0.35;
    this.updateActiveDeckOffset();
  }

  private flipView(): void {
    this.projection.facingLeft = !this.projection.facingLeft;
    this.cancelWallPlacement();
    this.zoneDragStart = null;
    this.zoneDragEnd = null;
    this.cancelDemolishDrag();
    this.hoveredCell = null;
    this.hoveredEdge = null;
    this.centerGrid();
    this.redraw();
    this.hud.forceRefresh();
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, String(this.projection.facingLeft));
    } catch {
      // The control remains usable without storage.
    }
  }

  private selectDeck(z: number): void {
    const prevZ = this.deckManager.getActiveDeck();
    const newZ = this.deckManager.setActiveDeck(z);
    if (newZ === prevZ) return;
    this.updateActiveDeckOffset();
    this.targetCamElevationY = -newZ * DECK_STORY_HEIGHT_PX * 0.6;
    this.cancelWallPlacement();
    this.clearSelectionHover();
    this.redraw();
    this.hud.forceRefresh();
  }

  private computeActiveDeckOverlay(): DeckOverlayData {
    const z = this.deckManager.getActiveDeck();
    const roomsOnDeck = this.sim.getSnapshot().rooms.filter((r) => r.z === z);
    return computeDeckOverlayData(
      this.deckManager.getWidth(),
      this.deckManager.getHeight(),
      z,
      roomsOnDeck,
      (x, y, edge, dz) => this.deckManager.hasWall(x, y, edge, dz)
    );
  }

  private redrawOverlay(): void {
    if (this.overlayMode === 'normal') {
      this.overlayGraphics.clear();
      return;
    }
    const z = this.deckManager.getActiveDeck();
    const snap = this.sim.getSnapshot();
    const roomsOnDeck = snap.rooms.filter((r) => r.z === z);
    const data = this.computeActiveDeckOverlay();
    const conn = this.deckManager.computeHallwayConnectivity(roomsOnDeck, z);
    this.deckRenderer.drawOverlay(
      this.overlayMode,
      data,
      roomsOnDeck,
      conn.reachableHallwayKeys,
      new Set(conn.disconnectedRoomIds),
      snap.roomStaffing,
      this.overlayGraphics,
      this.gridOffsetX,
      this.gridOffsetY
    );
  }

  private scheduleSave(): void {
    if (this.isHydratingSave || typeof window === 'undefined') return;
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      try {
        const payload = {
          sim: this.sim.exportSaveData(),
          walls: this.deckManager.exportAllWalls(),
          doors: this.deckManager.exportAllDoors(),
        };
        window.localStorage.setItem(SAVE_STORAGE_KEY, JSON.stringify(payload));
      } catch {
        // Ignore private-browsing quota errors
      }
    }, 300);
  }

  private tryLoadSavedShip(): void {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(SAVE_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as {
        sim?: Record<string, unknown>;
        walls?: { x: number; y: number; edge: WallEdge; z: number }[];
        doors?: { x: number; y: number; edge: WallEdge; z: number }[];
      };
      if (!parsed?.sim || !Array.isArray(parsed.walls)) return;
      this.isHydratingSave = true;
      const w = Number(parsed.sim.hullWidth ?? STARTING_FOOTPRINT.width);
      const h = Number(parsed.sim.hullHeight ?? STARTING_FOOTPRINT.height);
      const d = Number(parsed.sim.deckCount ?? STARTING_FOOTPRINT.decks);
      this.deckManager.importAllWalls(w, h, d, parsed.walls, parsed.doors ?? []);
      this.sim.importSaveData(parsed.sim);
    } catch {
      // Ignore corrupt save and start fresh
    } finally {
      this.isHydratingSave = false;
    }
  }

  private resetToNewShip(): void {
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.removeItem(SAVE_STORAGE_KEY);
      } catch {
        // ignore
      }
      window.location.reload();
    }
  }

  private redraw(): void {
    this.floorGraphics.clear();
    this.redrawDeckPlankSprites();
    this.redrawRooms(true);
    this.redrawOverlay();
    this.redrawWalls();
    this.redrawSelection();
    this.redrawHover();
  }

  /**
   * Renders pooled GPU sprite tiles for varnished teak deck planking + Gangway/Stairs!
   */
  private redrawDeckPlankSprites(): void {
    const w = this.deckManager.getWidth();
    const h = this.deckManager.getHeight();
    const z = this.deckManager.getActiveDeck();
    const gangway = this.deckManager.getGangwayCell();
    const themeIdx = z % 4;
    let used = 0;

    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) {
        const scr = this.projection.isoToScreen(x, y);
        const sx = Math.round(scr.x + this.gridOffsetX);
        const sy = Math.round(scr.y + this.gridOffsetY);
        const isGw = x === gangway.x && y === gangway.y;
        const key = isGw
          ? z === 0
            ? 'tile-gangway'
            : 'tile-stairs'
          : `deck-floor-${themeIdx}-${(x + y) % 2}`;

        let img = this.floorTilePool[used];
        if (!img) {
          img = this.add.image(sx, sy, key).setOrigin(0.5, 0.5).setDepth(0.5);
          this.floorTilePool.push(img);
        } else {
          if (img.texture.key !== key) img.setTexture(key);
          img.setPosition(sx, sy).setVisible(true);
        }
        img.setFlipX(this.projection.facingLeft);
        used++;
      }
    }
    for (let i = used; i < this.floorTilePool.length; i++) {
      this.floorTilePool[i].setVisible(false);
    }
  }

  /**
   * 4-neighbor bitmask autotiling for rooms:
   * - Patterned room floor tileset (carpet / marble / diner checkerboard / sparkling pool water)
   * - 16-variant autotiled pool stone coping or architectural baseboard trim on outer edges only
   * - 3D shaded isometric furniture props smartly spaced inside each zone!
   */
  private redrawAutotiledRoomSprites(roomsOnDeck: ReturnType<GameSim['getSnapshot']>['rooms']): void {
    let floorUsed = 0;
    let trimUsed = 0;
    let propUsed = 0;

    const acquire = (pool: Phaser.GameObjects.Image[], idx: number, x: number, y: number, key: string, depth: number) => {
      let img = pool[idx];
      if (!img) {
        img = this.add.image(x, y, key).setOrigin(0.5, 0.5).setDepth(depth);
        pool.push(img);
      } else {
        if (img.texture.key !== key) img.setTexture(key);
        img.setPosition(x, y).setDepth(depth).setVisible(true);
      }
      return img.setFlipX(this.projection.facingLeft);
    };

    for (const room of roomsOnDeck) {
      const cellSet = new Set(room.cells.map((c) => `${c.x},${c.y}`));
      const floorKey = `room-floor-${room.typeId}`;
      const propKey = `prop-${room.typeId}`;
      const isPool = room.typeId === 'pool';
      const cellCount = room.cells.length;
      const def = ROOM_CATALOG[room.typeId];

      // Cabins furnish beds, not floor tiles. A big Single used to sprout a
      // dormitory of beds because props were placed every other cell; keep the
      // open-plan footprint and only place the beds the room actually sells.
      // (Double bed sprite = 2 guests, crew bunk sprite = 1 bunk per 2 cells.)
      const isCabin = def.category === 'cabin';
      const bedCount = isCabin
        ? def.staffCapacity > 0
          ? Math.max(1, staffBunksForRoom(room.typeId, cellCount))
          : Math.max(1, Math.min(cellCount, Math.ceil(def.capacity / 2)))
        : 0;
      const bedCellIndices = new Set<number>();
      if (isCabin && bedCount > 0) {
        for (let i = 0; i < bedCount; i++) {
          const idx = Math.min(cellCount - 1, Math.floor(((i + 0.5) * cellCount) / bedCount));
          bedCellIndices.add(idx);
        }
      }
      const propStride = isPool ? 4 : 2;

      room.cells.forEach((cell, cellIdx) => {
        const scr = this.projection.isoToScreen(cell.x, cell.y);
        const sx = Math.round(scr.x + this.gridOffsetX);
        const sy = Math.round(scr.y + this.gridOffsetY);

        // 1. Patterned floor tile
        acquire(this.roomFloorPool, floorUsed++, sx, sy, floorKey, 1.4);

        // 2. 4-neighbor same-room bitmask autotile (N=1, E=2, S=4, W=8)
        let mask = 0;
        if (cellSet.has(`${cell.x},${cell.y - 1}`)) mask |= 1;
        if (cellSet.has(`${cell.x + 1},${cell.y}`)) mask |= 2;
        if (cellSet.has(`${cell.x},${cell.y + 1}`)) mask |= 4;
        if (cellSet.has(`${cell.x - 1},${cell.y}`)) mask |= 8;
        const trimKey = isPool ? `pool-coping-${mask}` : `room-trim-${mask}`;
        acquire(this.roomTrimPool, trimUsed++, sx, sy, trimKey, 1.7);

        // 3. Smartly spaced 3D isometric furniture prop sprite (avoid crowding multi-cell pools/cabins)
        const showProp =
          room.typeId === 'hallway'
            ? false
            : isCabin
              ? bedCellIndices.has(cellIdx)
              : cellCount === 1 ||
                (isPool
                  ? cellIdx === 0 || cellIdx % propStride === 2
                  : cellIdx % propStride === 0 || cellCount <= 2);
        if (showProp) {
          const propDepth = 2.25 + sy * 0.0001;
          acquire(this.roomPropPool, propUsed++, sx, sy - 9, propKey, propDepth);
        }
      });
    }

    for (let i = floorUsed; i < this.roomFloorPool.length; i++) this.roomFloorPool[i].setVisible(false);
    for (let i = trimUsed; i < this.roomTrimPool.length; i++) this.roomTrimPool[i].setVisible(false);
    for (let i = propUsed; i < this.roomPropPool.length; i++) this.roomPropPool[i].setVisible(false);
  }

  private redrawRooms(force = false): void {
    const z = this.deckManager.getActiveDeck();
    const snap = this.sim.getSnapshot();
    const roomsOnDeck = snap.rooms.filter((r) => r.z === z);
    const manualByRoomId = new Map<string, string>();
    for (const s of snap.staff) {
      const ids =
        s.role === 'housekeeping' && s.assignedRoomIds?.length
          ? s.assignedRoomIds
          : s.assignedRoomId
            ? [s.assignedRoomId]
            : [];
      for (const id of ids) {
        if (!manualByRoomId.has(id)) manualByRoomId.set(id, s.name.split(' ')[0]);
      }
    }
    const disconnectedSet = new Set(snap.hallwayReport.disconnectedRoomIds);
    const gangway = this.deckManager.getGangwayCell();

    const sig = `${z}|${Math.round(this.gridOffsetX)},${Math.round(this.gridOffsetY)}|${gangway.x},${gangway.y}|` +
      roomsOnDeck
        .map((r) => {
          const st = snap.roomStaffing[r.id];
          return `${r.id}:${r.typeId}:${r.cells.length}:${r.x},${r.y}:${r.broken ? 1 : 0}:${disconnectedSet.has(r.id) ? 1 : 0}:${st?.status ?? ''}:${Math.round((st?.multiplier ?? 1) * 100)}:${Math.round(r.cleanliness / 5)}:${manualByRoomId.get(r.id) ?? ''}`;
        })
        .join(';');

    if (!force && sig === this.lastRoomRenderSig) return;
    this.lastRoomRenderSig = sig;

    const manualRoomIds = new Set(manualByRoomId.keys());
    this.syncDeckManagerRoomTypes(snap.rooms);
    this.redrawAutotiledRoomSprites(roomsOnDeck);
    this.deckRenderer.drawRooms(
      roomsOnDeck,
      manualRoomIds,
      this.roomGraphics,
      this.gridOffsetX,
      this.gridOffsetY
    );

    // Draw reserved Boarding Gangway (Deck 1) / Deck Stairs (Deck 2+) marker
    this.gridInteraction.fillCellHighlight(
      gangway.x,
      gangway.y,
      this.roomGraphics,
      this.gridOffsetX,
      this.gridOffsetY,
      0x38bdf8,
      0.24
    );
    this.gridInteraction.drawCellHighlight(
      gangway.x,
      gangway.y,
      this.roomGraphics,
      this.gridOffsetX,
      this.gridOffsetY,
      0xffd54f,
      0.92,
      2
    );
    const gp = this.projection.isoToScreen(gangway.x, gangway.y);
    const gx = Math.round(gp.x + this.gridOffsetX);
    const gy = Math.round(gp.y + this.gridOffsetY - 2);
    const gangwayText = z === 0 ? '⚓\nGANGWAY' : '🪜\nSTAIRS';
    if (!this.gangwayLabel) {
      this.gangwayLabel = this.add
        .text(gx, gy, gangwayText, {
          fontFamily: '"Segoe UI", sans-serif',
          fontSize: '9px',
          fontStyle: 'bold',
          color: '#ffe082',
          align: 'center',
          stroke: '#0a121b',
          strokeThickness: 3,
        })
        .setOrigin(0.5, 0.5)
        .setDepth(6);
    } else {
      this.gangwayLabel.setPosition(gx, gy);
      if (this.gangwayLabel.text !== gangwayText) this.gangwayLabel.setText(gangwayText);
    }

    // Highlight disconnected rooms in red so players immediately see missing hallway/doorway access!
    for (const room of roomsOnDeck) {
      if (!disconnectedSet.has(room.id)) continue;
      for (const cell of room.cells) {
        this.gridInteraction.drawCellHighlight(
          cell.x,
          cell.y,
          this.roomGraphics,
          this.gridOffsetX,
          this.gridOffsetY,
          0xff5252,
          0.95,
          2.5
        );
      }
    }

    // Reuse pooled Phaser.Text objects — default code-only; details on Select hover/select
    this.syncRoomOverlayLabels(roomsOnDeck, snap, manualByRoomId, disconnectedSet);
  }

  /** Room ids under the Select cursor / selection (for detail overlays). */
  private getSelectFocusRoomIds(z: number): Set<string> {
    const ids = new Set<string>();
    const add = (cell: { x: number; y: number } | null) => {
      if (!cell) return;
      const room = this.sim.getRoomAt(cell.x, cell.y, z);
      if (room) ids.add(room.id);
    };
    add(this.selectedCell);
    if (this.toolMode === 'select') add(this.hoveredCell);
    return ids;
  }

  /**
   * Default: room code only. On Select hover/select: assigned crew, bunks, understaffed %, etc.
   * Crew Cabins never show redundant "CREW (N crew)".
   */
  private syncRoomOverlayLabels(
    roomsOnDeck: RoomInstance[],
    snap: SimSnapshot,
    manualByRoomId: Map<string, string>,
    disconnectedSet: Set<string>
  ): void {
    const z = this.deckManager.getActiveDeck();
    const focusIds = this.getSelectFocusRoomIds(z);
    const visibleIds = new Set<string>();

    for (const room of roomsOnDeck) {
      // Corridors are self-explanatory on the deck — skip floating room-code labels.
      if (room.typeId === 'hallway') continue;
      visibleIds.add(room.id);
      const def = ROOM_CATALOG[room.typeId];
      let sumX = 0;
      let sumY = 0;
      for (const cell of room.cells) {
        const p = this.projection.isoToScreen(cell.x, cell.y);
        sumX += p.x;
        sumY += p.y;
      }
      const n = Math.max(1, room.cells.length);
      const tx = Math.round(sumX / n + this.gridOffsetX);
      const ty = Math.round(sumY / n + this.gridOffsetY - 2);
      const showDetail = focusIds.has(room.id);
      const assignedFirst = manualByRoomId.get(room.id);
      const isDisconnected = disconnectedSet.has(room.id);
      const stInfo = snap.roomStaffing[room.id];
      const bunks = staffBunksForRoom(room.typeId, room.cells.length);
      const isCrewHousing = bunks > 0;

      const required = stInfo?.requiredStaffCount ?? 0;
      const covering = stInfo?.coveringStaffCount ?? 0;
      const staffed = stInfo?.status === 'staffed' || stInfo?.status === 'boosted';
      const needsCrew = required > 0 && !staffed;
      const shownCovering = Math.min(required, Math.round(covering * 10) / 10);
      const staffTag =
        required > 0 ? `${needsCrew ? '! ' : ''}${shownCovering}/${required}` : '';

      let detail = '';
      if (showDetail) {
        if (isDisconnected) {
          detail = '⚠ NO HALL';
        } else if (room.broken) {
          detail = '! CLOG';
        } else if (stInfo?.status === 'closed') {
          detail = `⛔ NO ${(stInfo.primaryRole ?? 'CREW').toUpperCase()}`;
        } else {
          const parts: string[] = [];
          if (assignedFirst) parts.push(`★ ${assignedFirst}`);
          if (isCrewHousing) {
            parts.push(`+${bunks} bunk${bunks === 1 ? '' : 's'}`);
          } else if (stInfo?.status === 'understaffed') {
            parts.push(`${Math.round(stInfo.multiplier * 100)}%`);
          } else if (def.countMode === 'per_room') {
            parts.push(`+${def.capacity}p`);
          } else {
            parts.push(
              `${stInfo?.effectiveCapacity ?? room.cells.length * def.servePerCell}cap`
            );
          }
          detail = parts.join(' · ');
        }
      }

      const head = staffTag ? `${room.code} ${staffTag}` : room.code;
      const content = detail ? `${head}\n${detail}` : head;
      const color =
        isDisconnected || stInfo?.status === 'closed'
          ? '#ff8a80'
          : room.broken
            ? '#ffebee'
            : needsCrew
              ? '#ffb74d'
              : assignedFirst && showDetail
                ? '#fff8c4'
                : '#ffffff';

      let label = this.roomLabelsById.get(room.id);
      if (!label) {
        label = this.add
          .text(tx, ty, content, {
            fontFamily: '"Segoe UI", sans-serif',
            fontSize: '10px',
            fontStyle: 'bold',
            color,
            align: 'center',
            stroke: '#0a121b',
            strokeThickness: 3,
          })
          .setOrigin(0.5, 0.5)
          .setDepth(6);
        this.roomLabelsById.set(room.id, label);
      } else {
        if (label.x !== tx || label.y !== ty) label.setPosition(tx, ty);
        if (label.text !== content) label.setText(content);
        if (label.style.color !== color) label.setColor(color);
        if (!label.visible) label.setVisible(true);
      }
    }

    for (const [id, label] of this.roomLabelsById) {
      if (!visibleIds.has(id)) {
        label.destroy();
        this.roomLabelsById.delete(id);
      }
    }
  }

  private redrawWalls(): void {
    const active = this.deckRenderer.drawWalls(
      this.deckManager,
      (coordKey, depth) => {
        let g = this.wallGraphicsByKey.get(coordKey);
        if (!g) {
          g = this.add.graphics();
          this.wallGraphicsByKey.set(coordKey, g);
        }
        g.setDepth(depth);
        return g;
      },
      this.gridOffsetX,
      this.gridOffsetY
    );
    for (const [key, g] of this.wallGraphicsByKey) {
      if (!active.has(key)) {
        g.destroy();
        this.wallGraphicsByKey.delete(key);
      }
    }
  }

  private redrawSelection(): void {
    this.selectGraphics.clear();
    if (!this.selectedCell) return;
    this.gridInteraction.fillCellHighlight(
      this.selectedCell.x,
      this.selectedCell.y,
      this.selectGraphics,
      this.gridOffsetX,
      this.gridOffsetY,
      0xffcc33,
      0.26
    );
    this.gridInteraction.drawCellHighlight(
      this.selectedCell.x,
      this.selectedCell.y,
      this.selectGraphics,
      this.gridOffsetX,
      this.gridOffsetY,
      0xffcc33,
      0.95,
      2.5
    );
    this.refreshRoomLabelFocus();
  }

  /** Re-apply code-only vs detail labels when Select hover/selection changes. */
  private refreshRoomLabelFocus(): void {
    const z = this.deckManager.getActiveDeck();
    const snap = this.sim.getSnapshot();
    const roomsOnDeck = snap.rooms.filter((r) => r.z === z);
    const manualByRoomId = new Map<string, string>();
    for (const s of snap.staff) {
      const ids =
        s.role === 'housekeeping' && s.assignedRoomIds?.length
          ? s.assignedRoomIds
          : s.assignedRoomId
            ? [s.assignedRoomId]
            : [];
      for (const id of ids) {
        if (!manualByRoomId.has(id)) manualByRoomId.set(id, s.name.split(' ')[0]);
      }
    }
    const disconnectedSet = new Set(snap.hallwayReport.disconnectedRoomIds);
    this.syncRoomOverlayLabels(roomsOnDeck, snap, manualByRoomId, disconnectedSet);
  }

  private redrawHover(): void {
    this.hoverGraphics.clear();
    if (this.toolMode === 'select') this.refreshRoomLabelFocus();
    if (this.toolMode === 'wall') {
      const preview = this.getWallPreviewSegments();
      if (preview.length > 0) {
        for (const seg of preview) {
          this.deckRenderer.drawWallOnEdge(
            this.hoverGraphics,
            seg.x,
            seg.y,
            seg.edge,
            this.gridOffsetX,
            this.gridOffsetY,
            { ghost: true }
          );
        }
        return;
      }
      if (this.hoveredEdge) {
        this.deckRenderer.drawWallOnEdge(
          this.hoverGraphics,
          this.hoveredEdge.x,
          this.hoveredEdge.y,
          this.hoveredEdge.edge,
          this.gridOffsetX,
          this.gridOffsetY,
          { ghost: true }
        );
      }
      return;
    }

    if (this.toolMode === 'door') {
      if (this.hoveredEdge) {
        this.deckRenderer.drawDoorOnEdge(
          this.hoverGraphics,
          this.hoveredEdge.x,
          this.hoveredEdge.y,
          this.hoveredEdge.edge,
          this.gridOffsetX,
          this.gridOffsetY,
          { ghost: true }
        );
        this.gridInteraction.drawEdgeHighlight(
          this.hoveredEdge.x,
          this.hoveredEdge.y,
          this.hoveredEdge.edge,
          this.hoverGraphics,
          this.gridOffsetX,
          this.gridOffsetY,
          0xffcc66,
          0.9,
          3
        );
      }
      return;
    }
    if (this.toolMode === 'copy') {
      const z = this.deckManager.getActiveDeck();
      const rect = this.copyBoxStart
        ? DeckManager.normalizeRect(this.copyBoxStart, this.copyBoxEnd ?? this.copyBoxStart)
        : null;
      const touched = new Map<string, RoomInstance>();
      const addRoomAt = (x: number, y: number) => {
        const room = this.sim.getRoomAt(x, y, z);
        if (room) touched.set(room.id, room);
      };
      if (rect) {
        for (let x = rect.x0; x <= rect.x1; x++) {
          for (let y = rect.y0; y <= rect.y1; y++) {
            addRoomAt(x, y);
            this.gridInteraction.fillCellHighlight(
              x,
              y,
              this.hoverGraphics,
              this.gridOffsetX,
              this.gridOffsetY,
              0x6bcf8e,
              0.2
            );
            this.gridInteraction.drawCellHighlight(
              x,
              y,
              this.hoverGraphics,
              this.gridOffsetX,
              this.gridOffsetY,
              0x6bcf8e,
              0.9,
              2
            );
          }
        }
      } else if (this.hoveredCell) {
        addRoomAt(this.hoveredCell.x, this.hoveredCell.y);
      }
      // Paint the whole room footprint(s) that the box would grab, so a partial
      // drag still shows the full zone that gets copied.
      for (const room of touched.values()) {
        for (const cell of room.cells) {
          this.gridInteraction.fillCellHighlight(
            cell.x,
            cell.y,
            this.hoverGraphics,
            this.gridOffsetX,
            this.gridOffsetY,
            0x9ef0b8,
            0.32
          );
          this.gridInteraction.drawCellHighlight(
            cell.x,
            cell.y,
            this.hoverGraphics,
            this.gridOffsetX,
            this.gridOffsetY,
            0x2fbf71,
            0.95,
            2.5
          );
        }
      }
      return;
    }
    if (this.toolMode === 'build' && this.zoneDragStart && this.zoneDragEnd) {
      const z = this.deckManager.getActiveDeck();
      const rect = DeckManager.normalizeRect(this.zoneDragStart, this.zoneDragEnd);
      const blockedByWall = this.deckManager.hasInteriorWallInRect(rect, z);
      const accent = ROOM_CATALOG[this.buildRoomType].accentColor;
      const gangway = this.deckManager.getGangwayCell();
      const originRoom = this.sim.getRoomAt(this.zoneDragStart.x, this.zoneDragStart.y, z);
      const extendTarget =
        originRoom && originRoom.typeId === this.buildRoomType ? originRoom : undefined;
      let hasOverlap = false;
      let cellCount = 0;
      for (let x = rect.x0; x <= rect.x1; x++) {
        for (let y = rect.y0; y <= rect.y1; y++) {
          cellCount += 1;
          const occupant = this.sim.getRoomAt(x, y, z);
          if (
            (x === gangway.x && y === gangway.y) ||
            (occupant && occupant !== extendTarget)
          ) {
            hasOverlap = true;
          }
        }
      }
      const tooSmall = !extendTarget && isCrewCabinTooSmall(this.buildRoomType, cellCount);
      const invalid = blockedByWall || hasOverlap || tooSmall;
      const color = invalid ? 0xe57373 : accent;
      for (let x = rect.x0; x <= rect.x1; x++) {
        for (let y = rect.y0; y <= rect.y1; y++) {
          this.gridInteraction.fillCellHighlight(
            x,
            y,
            this.hoverGraphics,
            this.gridOffsetX,
            this.gridOffsetY,
            color,
            invalid ? 0.38 : 0.34
          );
          this.gridInteraction.drawCellHighlight(
            x,
            y,
            this.hoverGraphics,
            this.gridOffsetX,
            this.gridOffsetY,
            color,
            0.95,
            2
          );
        }
      }
      return;
    }

    if (this.toolMode === 'demolish' && this.hoveredEdge) {
      const isDoor = this.deckManager.hasDoor(
        this.hoveredEdge.x,
        this.hoveredEdge.y,
        this.hoveredEdge.edge
      );
      if (isDoor) {
        this.deckRenderer.drawDoorOnEdge(
          this.hoverGraphics,
          this.hoveredEdge.x,
          this.hoveredEdge.y,
          this.hoveredEdge.edge,
          this.gridOffsetX,
          this.gridOffsetY,
          { ghost: true }
        );
      } else {
        this.deckRenderer.drawWallOnEdge(
          this.hoverGraphics,
          this.hoveredEdge.x,
          this.hoveredEdge.y,
          this.hoveredEdge.edge,
          this.gridOffsetX,
          this.gridOffsetY,
          { ghost: true }
        );
      }
      this.gridInteraction.drawEdgeHighlight(
        this.hoveredEdge.x,
        this.hoveredEdge.y,
        this.hoveredEdge.edge,
        this.hoverGraphics,
        this.gridOffsetX,
        this.gridOffsetY,
        0xff5252,
        1,
        5
      );
      return;
    }

    if (this.hoveredCell) {
      const z = this.deckManager.getActiveDeck();
      const gangway = this.deckManager.getGangwayCell();
      const isGangway = this.hoveredCell.x === gangway.x && this.hoveredCell.y === gangway.y;
      const occupied = Boolean(this.sim.getRoomAt(this.hoveredCell.x, this.hoveredCell.y, z));
      let color = 0xffff66;
      if (this.toolMode === 'build') {
        const crewTooSmall = isCrewCabinTooSmall(this.buildRoomType, 1);
        color =
          occupied || isGangway || crewTooSmall
            ? 0xff5252
            : ROOM_CATALOG[this.buildRoomType].accentColor;
      } else if (this.toolMode === 'demolish') {
        color = occupied ? 0xff5252 : 0x8fa0b3;
      }
      this.gridInteraction.fillCellHighlight(
        this.hoveredCell.x,
        this.hoveredCell.y,
        this.hoverGraphics,
        this.gridOffsetX,
        this.gridOffsetY,
        color,
        0.24
      );
      this.gridInteraction.drawCellHighlight(
        this.hoveredCell.x,
        this.hoveredCell.y,
        this.hoverGraphics,
        this.gridOffsetX,
        this.gridOffsetY,
        color,
        0.85,
        2
      );
    }
  }

  private getWallPreviewSegments(): { x: number; y: number; edge: WallEdge }[] {
    if (!this.wallStart || !this.wallPreviewEnd) return [];
    return DeckManager.orthogonalWallLine(
      this.wallStart,
      this.wallPreviewEnd.x,
      this.wallPreviewEnd.y,
      this.deckManager.getWidth(),
      this.deckManager.getHeight()
    );
  }

  private readonly onPointerDown = (pointer: Phaser.Input.Pointer): void => {
    if (pointer.rightButtonDown()) {
      if (this.toolMode === 'copy') {
        this.cancelCopyMode();
        return;
      }
      if (this.wallStart) this.cancelWallPlacement();
      if (this.zoneDragStart) {
        this.zoneDragStart = null;
        this.zoneDragEnd = null;
        this.redrawHover();
      }
      if (this.demolishDragging) {
        this.cancelDemolishDrag();
        this.redrawHover();
      }
      return;
    }
    if (!pointer.leftButtonDown()) return;

    this.updateHover(pointer);

    if (this.toolMode === 'wall') {
      const shiftHeld = Boolean((pointer.event as MouseEvent | undefined)?.shiftKey);
      if (shiftHeld && this.hoveredEdge && this.deckManager.hasWall(this.hoveredEdge.x, this.hoveredEdge.y, this.hoveredEdge.edge)) {
        this.deckManager.toggleWall(this.hoveredEdge.x, this.hoveredEdge.y, this.hoveredEdge.edge);
        this.cancelWallPlacement();
        this.redrawWalls();
        this.sim.notifyLayoutChanged();
        this.redrawRooms(true);
        this.redrawOverlay();
        this.redrawHover();
        soundFx.playDemolish();
        return;
      }
      this.handleWallClick();
      return;
    }

    if (this.toolMode === 'door') {
      if (this.hoveredEdge) {
        this.deckManager.toggleDoor(this.hoveredEdge.x, this.hoveredEdge.y, this.hoveredEdge.edge);
        this.selectedCell = null;
        this.redrawWalls();
        this.sim.notifyLayoutChanged();
        this.redrawRooms(true);
        this.redrawOverlay();
        this.redrawSelection();
        this.redrawHover();
        soundFx.playWall();
      }
      return;
    }

    if (this.toolMode === 'copy') {
      if (this.hoveredCell) {
        this.copyBoxStart = { ...this.hoveredCell };
        this.copyBoxEnd = { ...this.hoveredCell };
        this.redrawHover();
      }
      return;
    }

    if (this.toolMode === 'build' && this.hoveredCell) {
      this.zoneDragStart = { ...this.hoveredCell };
      this.zoneDragEnd = { ...this.hoveredCell };
      this.redrawHover();
      return;
    }

    if (this.toolMode === 'demolish') {
      this.demolishDragging = true;
      this.demolishedRoomIds.clear();
      this.demolishedWallKeys.clear();
      this.applyDemolishAtPointer();
      return;
    }

    if (this.toolMode === 'select' && this.hoveredCell) {
      this.selectedCell = { ...this.hoveredCell };
      this.redrawSelection();
      this.hud.forceRefresh();
    }
  };

  private readonly onPointerUp = (pointer: Phaser.Input.Pointer): void => {
    if (this.toolMode === 'copy' && this.copyBoxStart) {
      this.finalizeCopySelection();
      return;
    }

    if (this.demolishDragging) {
      this.cancelDemolishDrag();
      this.redrawHover();
      return;
    }

    if (this.toolMode === 'build' && this.zoneDragStart && this.zoneDragEnd) {
      const z = this.deckManager.getActiveDeck();
      const rect = DeckManager.normalizeRect(this.zoneDragStart, this.zoneDragEnd);
      if (this.deckManager.hasInteriorWallInRect(rect, z)) {
        this.hud.showToast(
          'Blocked by interior wall! Perimeter walls are OK, or clear the wall first.',
          'err'
        );
        this.zoneDragStart = null;
        this.zoneDragEnd = null;
        this.redrawHover();
        return;
      }
      const cellCount = (rect.x1 - rect.x0 + 1) * (rect.y1 - rect.y0 + 1);
      if (isCrewCabinTooSmall(this.buildRoomType, cellCount)) {
        const min = ROOM_CATALOG[this.buildRoomType].minCells;
        this.hud.showToast(
          `Crew Cabin needs at least ${min} cells — drag a larger zone (1×1 blocked).`,
          'err'
        );
        this.zoneDragStart = null;
        this.zoneDragEnd = null;
        this.redrawHover();
        return;
      }
      const expandCabin = Boolean((pointer.event as MouseEvent | undefined)?.shiftKey);
      const res = this.sim.placeZoneRect(
        this.buildRoomType,
        rect.x0,
        rect.y0,
        rect.x1,
        rect.y1,
        z,
        expandCabin,
        { x: this.zoneDragStart.x, y: this.zoneDragStart.y }
      );
      if (!res.ok && res.message) {
        this.hud.showToast(res.message, 'err');
      } else {
        // Placement done — never leave a sticky yellow cell highlight behind.
        this.selectedCell = null;
        this.redrawRooms(true);
        this.redrawOverlay();
        this.redrawSelection();
        this.hud.forceRefresh();
        soundFx.playBuild();
      }
      this.zoneDragStart = null;
      this.zoneDragEnd = null;
      this.redrawHover();
    }
  };

  private readonly onPointerMove = (pointer: Phaser.Input.Pointer): void => {
    if (this.cameraController.isPanning()) return;
    this.updateHover(pointer);
    if (this.toolMode === 'copy' && this.copyBoxStart && this.hoveredCell) {
      if (
        !this.copyBoxEnd ||
        this.copyBoxEnd.x !== this.hoveredCell.x ||
        this.copyBoxEnd.y !== this.hoveredCell.y
      ) {
        this.copyBoxEnd = { ...this.hoveredCell };
        this.redrawHover();
      }
    }
    if (this.toolMode === 'build' && this.zoneDragStart && this.hoveredCell) {
      if (
        !this.zoneDragEnd ||
        this.zoneDragEnd.x !== this.hoveredCell.x ||
        this.zoneDragEnd.y !== this.hoveredCell.y
      ) {
        this.zoneDragEnd = { ...this.hoveredCell };
        this.redrawHover();
      }
    }
    if (this.toolMode === 'demolish' && this.demolishDragging && pointer.isDown) {
      this.applyDemolishAtPointer();
    }
  };

  /** Clear tool: remove whole rooms (once each) and walls/doors under the pointer while dragging. */
  private applyDemolishAtPointer(): void {
    const z = this.deckManager.getActiveDeck();
    let changed = false;

    if (this.hoveredEdge) {
      const wk = `${this.hoveredEdge.x},${this.hoveredEdge.y},${this.hoveredEdge.edge},${z}`;
      if (!this.demolishedWallKeys.has(wk)) {
        if (this.deckManager.hasDoor(this.hoveredEdge.x, this.hoveredEdge.y, this.hoveredEdge.edge)) {
          this.deckManager.removeDoor(this.hoveredEdge.x, this.hoveredEdge.y, this.hoveredEdge.edge);
          this.demolishedWallKeys.add(wk);
          changed = true;
        } else if (this.deckManager.hasWall(this.hoveredEdge.x, this.hoveredEdge.y, this.hoveredEdge.edge)) {
          this.deckManager.toggleWall(this.hoveredEdge.x, this.hoveredEdge.y, this.hoveredEdge.edge);
          this.demolishedWallKeys.add(wk);
          changed = true;
        }
      }
    }

    if (this.hoveredCell) {
      const room = this.sim.getRoomAt(this.hoveredCell.x, this.hoveredCell.y, z);
      if (room && !this.demolishedRoomIds.has(room.id)) {
        const res = this.sim.removeRoom(this.hoveredCell.x, this.hoveredCell.y, z);
        if (res.ok && res.roomId) {
          this.demolishedRoomIds.add(res.roomId);
          changed = true;
        } else if (!res.ok && res.message && this.demolishedRoomIds.size === 0 && this.demolishedWallKeys.size === 0) {
          this.hud.showToast(res.message, 'err');
        }
      }
    }

    if (changed) {
      this.selectedCell = null;
      this.redrawWalls();
      this.sim.notifyLayoutChanged();
      this.redrawRooms(true);
      this.redrawOverlay();
      this.redrawSelection();
      this.redrawHover();
      soundFx.playDemolish();
    }
  }

  private cancelDemolishDrag(): void {
    this.demolishDragging = false;
    this.demolishedRoomIds.clear();
    this.demolishedWallKeys.clear();
  }

  /** Ctrl+C / Copy button: enter box-highlight mode so players can grab zones without over-dragging. */
  private enterCopyMode(): void {
    this.toolMode = 'copy';
    this.copyBoxStart = null;
    this.copyBoxEnd = null;
    this.selectedCell = null;
    this.zoneDragStart = null;
    this.zoneDragEnd = null;
    this.cancelWallPlacement();
    this.cancelDemolishDrag();
    this.hud.setToolState('copy');
    this.redrawSelection();
    this.redrawHover();
    this.hud.showToast(
      'Copy mode — drag a box around whole zones (or click one), then paste with Ctrl+V. Esc cancels.',
      'ok'
    );
  }

  /** Esc / Cancel button / right-click: leave copy mode without changing the clipboard. */
  private cancelCopyMode(): void {
    this.copyBoxStart = null;
    this.copyBoxEnd = null;
    this.toolMode = 'select';
    this.hud.setToolState('select');
    this.redrawHover();
    this.hud.forceRefresh();
  }

  /** Snapshot every zone touched by the copy box (whole zones) plus nearby walls & doors. */
  private finalizeCopySelection(): void {
    const start = this.copyBoxStart;
    const end = this.copyBoxEnd ?? start;
    this.copyBoxStart = null;
    this.copyBoxEnd = null;
    if (!start || !end) {
      this.redrawHover();
      return;
    }

    const z = this.deckManager.getActiveDeck();
    const rect = DeckManager.normalizeRect(start, end);
    const roomsOnDeck = this.sim.getSnapshot().rooms.filter((r) => r.z === z);
    const grabbed = roomsOnDeck.filter((room) =>
      room.cells.some(
        (c) => c.x >= rect.x0 && c.x <= rect.x1 && c.y >= rect.y0 && c.y <= rect.y1
      )
    );

    if (grabbed.length === 0) {
      this.redrawHover();
      this.hud.showToast('Copy box touched no zones — drag across a room or hallway.', 'err');
      return;
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const room of grabbed) {
      for (const c of room.cells) {
        minX = Math.min(minX, c.x);
        maxX = Math.max(maxX, c.x);
        minY = Math.min(minY, c.y);
        maxY = Math.max(maxY, c.y);
      }
    }
    const inBox = (x: number, y: number) => x >= minX && x <= maxX && y >= minY && y <= maxY;

    this.clipboard = {
      width: maxX - minX + 1,
      height: maxY - minY + 1,
      rooms: grabbed.map((room) => ({
        typeId: room.typeId,
        cells: room.cells.map((c) => ({ dx: c.x - minX, dy: c.y - minY })),
      })),
      walls: this.deckManager
        .getWallSegments(z)
        .filter((s) => inBox(s.x, s.y))
        .map((s) => ({ dx: s.x - minX, dy: s.y - minY, edge: s.edge })),
      doors: this.deckManager
        .getDoorSegments(z)
        .filter((s) => inBox(s.x, s.y))
        .map((s) => ({ dx: s.x - minX, dy: s.y - minY, edge: s.edge })),
    };

    this.toolMode = 'select';
    this.hud.setToolState('select');
    this.selectedCell = null;
    this.redrawSelection();
    this.redrawHover();
    this.hud.forceRefresh();
    soundFx.playWall();
    const what =
      grabbed.length === 1
        ? ROOM_CATALOG[grabbed[0].typeId].name
        : `${grabbed.length} zones`;
    this.hud.showToast(
      `Copied ${what} (${this.clipboard.width}×${this.clipboard.height}) — hover a tile and press Ctrl+V to paste.`,
      'ok'
    );
  }

  /** Ctrl+V / Paste button: rebuild the copied zones + walls/doors at the hovered tile. */
  private pasteClipboard(): void {
    const clip = this.clipboard;
    if (!clip) {
      this.hud.showToast('Clipboard is empty — copy a zone first (Ctrl+C).', 'err');
      return;
    }
    if (this.sim.getSnapshot().phase !== 'drydock') {
      this.hud.showToast('Return to Drydock before pasting rooms.', 'err');
      return;
    }
    const anchor = this.hoveredCell ?? this.selectedCell;
    if (!anchor) {
      this.hud.showToast('Hover an empty deck tile to paste.', 'err');
      return;
    }

    const deckWidth = this.deckManager.getWidth();
    const deckHeight = this.deckManager.getHeight();
    if (anchor.x + clip.width > deckWidth || anchor.y + clip.height > deckHeight) {
      this.hud.showToast(
        `Copied zones are ${clip.width}×${clip.height} — move the cursor so they fit on this deck.`,
        'err'
      );
      return;
    }

    const z = this.deckManager.getActiveDeck();
    const snap = this.sim.getSnapshot();

    // Preflight: don't spend money or place half a blueprint.
    let totalCost = 0;
    for (const room of clip.rooms) {
      const def = ROOM_CATALOG[room.typeId];
      totalCost += this.sim.getDrydockCost(
        def.cost + Math.max(0, room.cells.length - 1) * def.costPerCell
      );
      for (const c of room.cells) {
        const x = anchor.x + c.dx;
        const y = anchor.y + c.dy;
        if (this.sim.getRoomAt(x, y, z)) {
          this.hud.showToast(
            `Can't paste — tile (${x}, ${y}) is occupied. Move the cursor to clear floor.`,
            'err'
          );
          return;
        }
      }
    }
    if (snap.funds < totalCost) {
      this.hud.showToast(
        `Need $${totalCost.toLocaleString()} to paste ${clip.rooms.length} zone(s) (have $${Math.round(snap.funds).toLocaleString()}).`,
        'err'
      );
      return;
    }

    let pasted = 0;
    for (const room of clip.rooms) {
      const cells = room.cells.map((c) => ({ x: anchor.x + c.dx, y: anchor.y + c.dy }));
      const res = this.sim.placeRoomCells(room.typeId, cells, z);
      if (!res.ok) {
        if (res.message) this.hud.showToast(res.message, 'err');
        break;
      }
      pasted += 1;
    }
    if (pasted === 0) return;

    const width = this.deckManager.getWidth();
    const height = this.deckManager.getHeight();
    for (const w of clip.walls) {
      const x = anchor.x + w.dx;
      const y = anchor.y + w.dy;
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      this.deckManager.addWall(x, y, w.edge, z);
    }
    for (const d of clip.doors) {
      const x = anchor.x + d.dx;
      const y = anchor.y + d.dy;
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      if (!this.deckManager.hasDoor(x, y, d.edge, z)) {
        this.deckManager.toggleDoor(x, y, d.edge, z);
      }
    }

    this.selectedCell = { x: anchor.x, y: anchor.y };
    this.redrawWalls();
    this.sim.notifyLayoutChanged();
    this.redrawRooms(true);
    this.redrawOverlay();
    this.redrawSelection();
    this.redrawHover();
    this.hud.forceRefresh();
    soundFx.playBuild();
    this.hud.showToast(
      `Pasted ${pasted} zone${pasted === 1 ? '' : 's'} — walls & doors included.`,
      'ok'
    );
  }

  private handleWallClick(): void {
    if (!this.wallStart) {
      if (!this.hoveredEdge) return;
      this.wallStart = { ...this.hoveredEdge };
      this.wallPreviewEnd = { x: this.hoveredEdge.x, y: this.hoveredEdge.y };
      this.redrawHover();
      return;
    }

    const end = this.wallPreviewEnd ?? this.hoveredCell;
    if (!end) return;

    const segs = DeckManager.orthogonalWallLine(
      this.wallStart,
      end.x,
      end.y,
      this.deckManager.getWidth(),
      this.deckManager.getHeight()
    );
    if (segs.length === 1) {
      // Clicking the same single edge twice toggles (lets you punch doorways or erase a wall!)
      this.deckManager.toggleWall(segs[0].x, segs[0].y, segs[0].edge);
    } else {
      for (const seg of segs) {
        this.deckManager.addWall(seg.x, seg.y, seg.edge);
      }
    }
    this.wallStart = null;
    this.wallPreviewEnd = null;
    this.redrawWalls();
    this.sim.notifyLayoutChanged();
    this.redrawRooms(true);
    this.redrawOverlay();
    this.redrawHover();
    soundFx.playWall();
  }

  private cancelWallPlacement(): void {
    if (!this.wallStart) return;
    this.wallStart = null;
    this.wallPreviewEnd = null;
    this.redrawHover();
  }

  private updateHover(pointer: Phaser.Input.Pointer): void {
    const cell = this.gridInteraction.getCellAtPointer(
      pointer,
      this.cameras.main,
      this.deckManager.getWidth(),
      this.deckManager.getHeight(),
      this.gridOffsetX,
      this.gridOffsetY
    );

    if (!cell) {
      if (this.hoveredCell || this.hoveredEdge) {
        this.hoveredCell = null;
        this.hoveredEdge = null;
        this.redrawHover();
      }
      return;
    }

    if (this.toolMode === 'wall' || this.toolMode === 'door') {
      const edge = this.gridInteraction.getNearestEdge(
        cell.x,
        cell.y,
        pointer,
        this.cameras.main,
        this.gridOffsetX,
        this.gridOffsetY
      ) as WallEdge;
      let dirty = false;
      if (
        !this.hoveredEdge ||
        this.hoveredEdge.x !== cell.x ||
        this.hoveredEdge.y !== cell.y ||
        this.hoveredEdge.edge !== edge
      ) {
        this.hoveredEdge = { x: cell.x, y: cell.y, edge };
        this.hoveredCell = cell;
        dirty = true;
      }
      if (this.toolMode === 'wall' && this.wallStart) {
        if (
          !this.wallPreviewEnd ||
          this.wallPreviewEnd.x !== cell.x ||
          this.wallPreviewEnd.y !== cell.y
        ) {
          this.wallPreviewEnd = { x: cell.x, y: cell.y };
          dirty = true;
        }
      }
      if (dirty) this.redrawHover();
      return;
    }

    if (this.toolMode === 'demolish') {
      const edge = this.gridInteraction.getNearestEdge(
        cell.x,
        cell.y,
        pointer,
        this.cameras.main,
        this.gridOffsetX,
        this.gridOffsetY
      ) as WallEdge;
      const hasWall =
        this.deckManager.hasWall(cell.x, cell.y, edge) ||
        this.deckManager.hasDoor(cell.x, cell.y, edge);
      const hasRoom = Boolean(this.sim.getRoomAt(cell.x, cell.y, this.deckManager.getActiveDeck()));
      let targetWall = false;
      if (hasWall) {
        if (!hasRoom) {
          targetWall = true;
        } else {
          // Near edge prioritizes wall deletion; center of tile targets the room
          const world = this.cameras.main.getWorldPoint(pointer.x, pointer.y);
          const pts = this.projection.getIsometricTilePoints(cell.x, cell.y);
          const p1 = { x: pts[edge].x + this.gridOffsetX, y: pts[edge].y + this.gridOffsetY };
          const p2 = { x: pts[(edge + 1) % 4].x + this.gridOffsetX, y: pts[(edge + 1) % 4].y + this.gridOffsetY };
          const dx = p2.x - p1.x;
          const dy = p2.y - p1.y;
          const lenSq = dx * dx + dy * dy || 1;
          const t = Math.max(0, Math.min(1, ((world.x - p1.x) * dx + (world.y - p1.y) * dy) / lenSq));
          const dist = Math.hypot(world.x - (p1.x + t * dx), world.y - (p1.y + t * dy));
          targetWall = dist < 11;
        }
      }

      const nextEdge = targetWall ? { x: cell.x, y: cell.y, edge } : null;
      const edgeChanged =
        (this.hoveredEdge === null) !== (nextEdge === null) ||
        (this.hoveredEdge !== null &&
          nextEdge !== null &&
          (this.hoveredEdge.x !== nextEdge.x ||
            this.hoveredEdge.y !== nextEdge.y ||
            this.hoveredEdge.edge !== nextEdge.edge));
      const cellChanged =
        !this.hoveredCell || this.hoveredCell.x !== cell.x || this.hoveredCell.y !== cell.y;

      if (edgeChanged || cellChanged) {
        this.hoveredEdge = nextEdge;
        this.hoveredCell = cell;
        this.redrawHover();
      }
      return;
    }

    this.hoveredEdge = null;
    if (!this.hoveredCell || this.hoveredCell.x !== cell.x || this.hoveredCell.y !== cell.y) {
      this.hoveredCell = cell;
      this.redrawHover();
    }
  }

  private syncDeckManagerRoomTypes(rooms: readonly { typeId: RoomTypeId; z: number; cells: { x: number; y: number }[] }[]): void {
    const w = this.deckManager.getWidth();
    const h = this.deckManager.getHeight();
    const decks = this.deckManager.getDeckCount();
    const toDeckRoomType = (typeId: RoomTypeId): RoomType => {
      if (typeId === 'hallway') return 'hallway';
      if (typeId === 'staff_cabin') return 'staff';
      const cat = ROOM_CATALOG[typeId].category;
      if (cat === 'cabin') return 'passenger';
      if (cat === 'food') return 'food';
      if (cat === 'fun') return 'entertainment';
      return 'staff';
    };

    for (let z = 0; z < decks; z++) {
      for (let x = 0; x < w; x++) {
        for (let y = 0; y < h; y++) {
          const prev = this.deckManager.getCell(x, y, z);
          if (prev?.roomType) this.deckManager.setCell(x, y, { ...prev, roomType: undefined }, z);
        }
      }
    }
    for (const room of rooms) {
      if (room.z >= decks) continue;
      const rt = toDeckRoomType(room.typeId);
      for (const c of room.cells) {
        if (c.x < w && c.y < h) {
          const prev = this.deckManager.getCell(c.x, c.y, room.z) ?? {};
          this.deckManager.setCell(c.x, c.y, { ...prev, roomType: rt }, room.z);
        }
      }
    }
  }

  private clearSelectionHover(): void {
    this.selectedCell = null;
    this.hoveredCell = null;
    this.hoveredEdge = null;
    this.zoneDragStart = null;
    this.zoneDragEnd = null;
    this.copyBoxStart = null;
    this.copyBoxEnd = null;
    this.cancelDemolishDrag();
    this.refreshRoomLabelFocus();
  }
}
