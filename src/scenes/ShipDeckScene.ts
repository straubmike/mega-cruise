import * as THREE from 'three';
import { RoomType } from '@/config/rooms';
import { DeckManager, GridRect, SavedWallSegment, StairMode, WallEdge, WallStyle } from '@/core/DeckManager';
import { isCrewCabinTooSmall, ROOM_CATALOG, STARTING_FOOTPRINT } from '@/sim/data/catalog';
import { computeDeckOverlayData, DeckOverlayData } from '@/sim/DeckOverlays';
import { GameSim } from '@/sim/GameSim';
import { savedSternBalconyRows, STERN_BALCONY_ROWS } from '@/sim/DeckLayout';
import { OverlayMode, OwnedShip, PlacementRotation, RoomTypeId } from '@/sim/types';
import { CameraController } from '@/systems/CameraController';
import { GridInteraction, GridPointer } from '@/systems/GridInteraction';
import { ShipRenderer, HighlightCell, PlacementPreview } from '@/systems/ShipRenderer';
import { ShipAgents } from '@/systems/ShipAgents';
import { parkPathBlockers } from '@/systems/WaterslideLayout';
import { OceanRenderer } from '@/systems/OceanRenderer';
import { EnvironmentLighting } from '@/systems/EnvironmentLighting';
import { createFleetDrydockLayout } from '@/systems/DrydockLayout';
import { deckElevation, deckOffsetX, ThreeAssets } from '@/systems/ThreeAssets';
import { soundFx } from '@/systems/SoundFx';
import { HudToolMode, SimHud } from '@/ui/SimHud';

const SAVE_STORAGE_KEY = 'mega_cruise_save_v2';

interface ShipLayout {
  walls: SavedWallSegment[];
  doors: ReturnType<DeckManager['exportAllDoors']>;
  stairs: ReturnType<DeckManager['exportAllStairs']>;
  activeDeck: number;
}

/** Engine-independent game controller; Three.js owns the viewport, the simulation owns the rules. */
export class ShipDeckScene {
  private deckManager: DeckManager;
  private sim!: GameSim;
  private hud!: SimHud;
  private renderer: ShipRenderer;
  private agents: ShipAgents;
  private ocean: OceanRenderer;
  private shipLayouts = new Map<string, ShipLayout>();
  private inactiveRenderers = new Map<string, ShipRenderer>();
  private overlayMode: OverlayMode = 'normal';
  private saveTimer: number | null = null;
  private isHydratingSave = false;
  private resetting = false;
  private hoveredCell: { x: number; y: number } | null = null;
  private hoveredEdge: { x: number; y: number; edge: WallEdge } | null = null;
  private selectedCell: { x: number; y: number } | null = null;
  private toolMode: HudToolMode = 'select';
  private buildRoomType: RoomTypeId = 'bunk';
  private stairMode: StairMode = 'column';
  private wallStyle: WallStyle = 'solid';
  private placementRotation: PlacementRotation = 0;
  private zoneTurns = 0;
  private zoneDragStart: { x: number; y: number } | null = null;
  private zoneDragEnd: { x: number; y: number } | null = null;
  private demolishDragging = false;
  private demolishedRoomIds = new Set<string>();
  private demolishedWallKeys = new Set<string>();
  private wallStart: { x: number; y: number; edge: WallEdge } | null = null;
  private wallPreviewEnd: { x: number; y: number } | null = null;
  /** Copied zone footprint(s) + their walls/doors, anchored at the union's top-left cell. */
  private clipboard: {
    width: number;
    height: number;
    rooms: { typeId: RoomTypeId; rotation: PlacementRotation; cells: { dx: number; dy: number; rotation?: PlacementRotation }[] }[];
    walls: { dx: number; dy: number; edge: WallEdge; style?: WallStyle }[];
    doors: { dx: number; dy: number; edge: WallEdge }[];
  } | null = null;
  /** Active drag box while the Copy tool is highlighting zones. */
  private copyBoxStart: { x: number; y: number } | null = null;
  private copyBoxEnd: { x: number; y: number } | null = null;

  private roomRedrawAccum = 0;
  private inDrydock = true;
  private shipOffsetX = 0;
  private shipOffsetZ = 0;
  private keyAbort: AbortController | null = null;
  private inputAbort = new AbortController();

  constructor(private readonly canvas: HTMLCanvasElement, private readonly scene: THREE.Scene,
    private readonly cameraController: CameraController, private readonly assets: ThreeAssets, private readonly lighting: EnvironmentLighting) {
    this.deckManager = new DeckManager(STARTING_FOOTPRINT.width, STARTING_FOOTPRINT.height, STARTING_FOOTPRINT.decks);
    this.renderer = new ShipRenderer(scene, assets);
    this.agents = new ShipAgents(scene, assets);
    this.ocean = new OceanRenderer(scene, assets);
    // Blank slate: no preinstalled perimeter walls — players build every bulkhead.
    this.sim = new GameSim({
      onResizeFootprint: (w, h) => {
        this.deckManager.resizeFootprint(w, h);
        this.centerGrid();
        this.redraw();
      },
      onAddDeck: () => {
        const newZ = this.deckManager.addDeck();
        this.agents.resetAgents();
        this.deckManager.setActiveDeck(newZ);
        this.centerGrid();
        this.updateActiveDeck();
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
      isReservedAccessCell: (x, y, z) => this.deckManager.isReservedAccessCell(x, y, z),
      listStairCells: () =>
        this.deckManager.exportAllStairs().map(({ x, y, z }) => ({ x, y, z })),
      onSaveRequested: () => this.scheduleSave(),
      onShipChanging: (shipId) => {
        this.shipLayouts.set(shipId, this.captureLayout());
        this.renderer.clearInteraction();
        this.renderer.root.name = `berthed-${shipId}`;
        this.renderer.root.userData.active = false;
        this.inactiveRenderers.set(shipId, this.renderer);
      },
      onShipChanged: (ship) => {
        this.renderer = this.inactiveRenderers.get(ship.id) ?? new ShipRenderer(this.scene, this.assets);
        this.inactiveRenderers.delete(ship.id);
        this.renderer.root.name = 'ship-renderer';
        const layout = this.shipLayouts.get(ship.id);
        this.deckManager = new DeckManager(ship.hullWidth, ship.hullHeight, ship.deckCount);
        if (layout) {
          this.deckManager.importAllWalls(ship.hullWidth, ship.hullHeight, ship.deckCount,
            layout.walls, layout.doors, layout.stairs);
          this.deckManager.setActiveDeck(layout.activeDeck);
        }
        this.toolMode = 'select';
        this.cancelGesture();
        this.cancelWallPlacement();
        this.clearSelectionHover();
        this.agents.resetAgents();
        this.redraw();
        this.centerGrid();
        this.hud?.setToolState('select');
      },
      onClearLayout: () => {
        // Commissioning clears the interior while retaining the new ship's bow glazing.
        this.deckManager.clearAllWallsAndDoors(true);
        this.deckManager.clearAllRoomCellTags();
        this.deckManager.setActiveDeck(0);
        this.updateActiveDeck();
        this.clearSelectionHover();
        this.agents.resetAgents();
        this.redraw();
        this.hud?.forceRefresh();
      },
    });


    this.tryLoadSavedShip();
    this.centerGrid(true);
    this.redraw();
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
      onSelectTool: (mode, roomType, stairMode, wallStyle) => {
        if (mode !== this.toolMode || roomType && roomType !== this.buildRoomType) this.placementRotation = 0;
        this.zoneDragStart = this.zoneDragEnd = null;
        this.toolMode = mode;
        if (roomType) this.buildRoomType = roomType;
        if (stairMode) this.stairMode = stairMode;
        if (wallStyle) this.wallStyle = wallStyle;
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
    });


    this.wireKeyboardShortcuts();
    const options = { signal: this.inputAbort.signal };
    canvas.addEventListener('pointerdown', (event) => {
      if (event.button === 0 && !event.altKey) canvas.setPointerCapture(event.pointerId);
      this.onPointerDown(this.pointer(event));
    }, options);
    canvas.addEventListener('pointermove', (event) => this.onPointerMove(this.pointer(event)), options);
    canvas.addEventListener('pointerup', (event) => this.onPointerUp(this.pointer(event)), options);
    canvas.addEventListener('pointercancel', () => this.cancelGesture(), options);
    canvas.addEventListener('lostpointercapture', () => this.cancelGesture(), options);
    canvas.addEventListener('pointerleave', () => {
      if (!this.zoneDragStart && !this.demolishDragging) { this.hoveredCell = this.hoveredEdge = null; this.redrawHover(); }
    }, options);
    window.addEventListener('pagehide', () => this.saveNow(), options);
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.saveNow(); }, options);
    this.scheduleSave();
  }

  private pointer(event: PointerEvent): GridPointer {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top, event, isDown: event.buttons !== 0,
      leftButtonDown: () => (event.buttons & 1) !== 0, rightButtonDown: () => (event.buttons & 2) !== 0 };
  }

  private cancelGesture(): void {
    this.zoneDragStart = this.zoneDragEnd = null;
    this.copyBoxStart = this.copyBoxEnd = null;
    this.cancelDemolishDrag();
    this.redrawHover();
  }

  update(dt: number): void {
    this.cameraController.update(dt);
    this.sim.tick(dt);
    const snap = this.sim.getSnapshot();
    if (this.inDrydock !== (snap.phase === 'drydock')) {
      this.inDrydock = snap.phase === 'drydock';
      this.syncShipPosition();
      this.inactiveRenderers.forEach((renderer) => { renderer.root.visible = this.inDrydock; });
      this.zoneDragStart = this.zoneDragEnd = null;
      this.refreshRoomLabelFocus();
      this.redrawHover();
    }
    this.lighting.update(dt, snap, this.shipOffsetX, this.shipOffsetZ);
    const blocked = parkPathBlockers(snap.rooms);
    const dressedBlocked = parkPathBlockers(snap.rooms, true);
    this.agents.update(dt, snap, this.deckManager.getActiveDeck(), this.deckManager.getWidth(), this.deckManager.getHeight(),
      (sx, sy, tx, ty, z, swimwear) => this.deckManager.findTilePath(sx, sy, tx, ty, z, (swimwear ? blocked : dressedBlocked).get(z)));
    this.ocean.update(dt, snap, this.deckManager.getWidth(0), this.deckManager.getHeight());
    this.roomRedrawAccum += dt;
    if (this.roomRedrawAccum >= 0.25) {
      this.roomRedrawAccum = 0;
      this.redrawRooms();
      if (this.overlayMode !== 'normal') this.redrawOverlay();
    }
  }

  prepareOcean(renderer: THREE.WebGLRenderer): void {
    this.ocean.render(renderer,this.cameraController.camera);
  }

  resetOcean(): void { this.ocean.reset(); }

  dispose(): void {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.saveNow();
    this.inputAbort.abort();
    this.keyAbort?.abort();
    this.hud.dispose();
    this.agents.dispose();
    this.ocean.dispose();
    this.renderer.dispose();
    this.inactiveRenderers.forEach((renderer) => renderer.dispose());
  }

  private centerGrid(reset = false): void {
    this.cameraController.frame(this.deckManager.getWidth(0), this.deckManager.getHeight(), deckElevation(this.deckManager.getActiveDeck()), reset);
  }

  private updateActiveDeck(): void {
    this.cameraController.setDeck(deckElevation(this.deckManager.getActiveDeck()));
  }

  private stepDeck(delta: number): void { this.selectDeck(this.deckManager.getActiveDeck() + delta); }

  private selectDeck(z: number): void {
    const previous = this.deckManager.getActiveDeck();
    if (this.deckManager.setActiveDeck(z) === previous) return;
    this.updateActiveDeck();
    this.cancelWallPlacement();
    this.clearSelectionHover();
    this.redraw();
    this.hud.forceRefresh();
  }

  private wireKeyboardShortcuts(): void {
    this.keyAbort?.abort();
    this.keyAbort = new AbortController();
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLElement && e.target.isContentEditable)) return;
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
        if (e.ctrlKey || e.metaKey || e.altKey) return;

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
        } else if (key === 'v') {
          e.preventDefault();
          this.centerGrid(true);
        } else if (key === 'r' && !e.repeat) {
          e.preventDefault();
          this.rotateRoomOrPlacement();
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

  private computeActiveDeckOverlay(): DeckOverlayData {
    const z = this.deckManager.getActiveDeck();
    const roomsOnDeck = this.sim.getSnapshot().rooms.filter((r) => r.z === z);
    const accessCells: { x: number; y: number }[] = this.deckManager
      .getStairsOnDeck(z)
      .map((s) => ({ x: s.x, y: s.y }));
    if (z === 0) {
      const gw = this.deckManager.getGangwayCell();
      if (!accessCells.some((c) => c.x === gw.x && c.y === gw.y)) accessCells.push(gw);
    }
    return computeDeckOverlayData(
      this.deckManager.getWidth(),
      this.deckManager.getHeight(),
      z,
      roomsOnDeck,
      (x, y, edge, dz) => this.deckManager.hasWall(x, y, edge, dz),
      accessCells
    );
  }

  private getZoneRect(): GridRect | null {
    const fixed = ROOM_CATALOG[this.buildRoomType].fixedFootprint;
    const anchor = this.zoneDragStart ?? (this.toolMode === 'build' && fixed ? this.hoveredCell : null);
    if (fixed && anchor) {
      const width = this.placementRotation % 2 ? fixed.height : fixed.width;
      const height = this.placementRotation % 2 ? fixed.width : fixed.height;
      return { x0: anchor.x, y0: anchor.y, x1: anchor.x + width - 1, y1: anchor.y + height - 1 };
    }
    if (!this.zoneDragStart || !this.zoneDragEnd) return null;
    const rect = DeckManager.normalizeRect(this.zoneDragStart, this.zoneDragEnd);
    return this.zoneTurns % 2 ? {
      x0: rect.x0, y0: rect.y0,
      x1: rect.x0 + rect.y1 - rect.y0,
      y1: rect.y0 + rect.x1 - rect.x0,
    } : rect;
  }

  private rotateRoomOrPlacement(): void {
    if (this.sim.getSnapshot().phase !== 'drydock') return;
    const selectedRoom = this.toolMode === 'select' && this.selectedCell
      ? this.sim.getRoomAt(this.selectedCell.x, this.selectedCell.y, this.deckManager.getActiveDeck())
      : undefined;
    if (selectedRoom) {
      const result = this.sim.rotateRoom(selectedRoom.id);
      if (!result.ok) {
        if (result.message) this.hud.showToast(result.message, 'err');
        return;
      }
      this.hud.showToast(`Room ${selectedRoom.code}: ${(selectedRoom.rotation ?? 0) * 90}°`, 'ok');
    } else if (this.toolMode === 'build') {
      this.placementRotation = ((this.placementRotation + 1) % 4) as PlacementRotation;
      if (this.zoneDragStart) this.zoneTurns = (this.zoneTurns + 1) % 4;
      this.hud.showToast(`${ROOM_CATALOG[this.buildRoomType].name}: ${this.placementRotation * 90}° · R to rotate`, 'ok');
    } else if (this.toolMode === 'select' && this.clipboard) {
      const clip = this.clipboard;
      const rotateCell = (cell: { dx: number; dy: number }) => ({ dx: clip.height - 1 - cell.dy, dy: cell.dx });
      this.clipboard = {
        width: clip.height, height: clip.width,
        rooms: clip.rooms.map((room) => ({ ...room,
          rotation: ((room.rotation + 1) % 4) as PlacementRotation,
          cells: room.cells.map((cell) => ({ ...rotateCell(cell), ...(cell.rotation === undefined ? {} : {
            rotation: ((cell.rotation + 1) % 4) as PlacementRotation,
          }) })),
        })),
        walls: clip.walls.map((wall) => ({ ...rotateCell(wall), edge: ((wall.edge + 1) % 4) as WallEdge, ...(wall.style ? { style: wall.style } : {}) })),
        doors: clip.doors.map((door) => ({ ...rotateCell(door), edge: ((door.edge + 1) % 4) as WallEdge })),
      };
      this.hud.showToast(`Rotated copied rooms · ${this.clipboard.width}×${this.clipboard.height} · R to rotate`, 'ok');
    } else return;
    this.redrawHover();
    this.hud.forceRefresh();
  }

  private scheduleSave(): void {
    if (this.isHydratingSave || typeof window === 'undefined') return;
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 300);
  }

  private saveNow(): void {
      if (this.resetting || this.isHydratingSave) return;
      try {
        this.shipLayouts.set(this.sim.getSnapshot().activeShipId, this.captureLayout());
        const payload = {
          sim: this.sim.exportSaveData(),
          walls: this.deckManager.exportAllWalls(),
          doors: this.deckManager.exportAllDoors(),
          stairs: this.deckManager.exportAllStairs(),
          bowGlazingVersion: 1,
          shipLayouts: Object.fromEntries(this.shipLayouts),
        };
        window.localStorage.setItem(SAVE_STORAGE_KEY, JSON.stringify(payload));
      } catch {
        // Ignore private-browsing quota errors
      }
  }

  private tryLoadSavedShip(): void {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(SAVE_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as {
        sim?: Record<string, unknown>;
        walls?: SavedWallSegment[];
        doors?: { x: number; y: number; edge: WallEdge; z: number }[];
        stairs?: { x: number; y: number; z: number; graphic: 'column' | 'up_down' | 'up' | 'down' }[];
        bowGlazingVersion?: number;
        shipLayouts?: Record<string, ShipLayout>;
      };
      if (!parsed?.sim || !Array.isArray(parsed.walls)) return;
      this.isHydratingSave = true;
      this.shipLayouts = new Map(Object.entries(parsed.shipLayouts ?? {}));
      const w = Number(parsed.sim.hullWidth ?? STARTING_FOOTPRINT.width);
      const h = Number(parsed.sim.hullHeight ?? STARTING_FOOTPRINT.height);
      const d = Number(parsed.sim.deckCount ?? STARTING_FOOTPRINT.decks);
      const previousSternRows = savedSternBalconyRows(parsed.sim);
      this.deckManager.importAllWalls(w, h, d, parsed.walls, parsed.doors ?? [], parsed.stairs ?? [], parsed.bowGlazingVersion !== 1, previousSternRows);
      this.sim.importSaveData(parsed.sim);
      const restoredWidth = this.sim.getSnapshot().hullWidth;
      if (restoredWidth !== w) this.deckManager.resizeFootprint(restoredWidth, h);
      // Apply the same stern-row conversion to each berthed ship's partitions and access cells.
      const savedShips = Array.isArray(parsed.sim.inactiveShips) ? parsed.sim.inactiveShips as OwnedShip[] : [];
      for (const ship of this.sim.getOwnedShips()) {
        const previous = savedShips.find(saved => saved?.id === ship.id);
        const layout = this.shipLayouts.get(ship.id);
        if (!previous || !layout || previousSternRows === STERN_BALCONY_ROWS && previous.hullWidth === ship.hullWidth) continue;
        const deck = new DeckManager(previous.hullWidth, ship.hullHeight, ship.deckCount);
        deck.importAllWalls(previous.hullWidth, ship.hullHeight, ship.deckCount, layout.walls, layout.doors, layout.stairs, false, previousSternRows);
        deck.resizeFootprint(ship.hullWidth, ship.hullHeight);
        layout.walls = deck.exportAllWalls();
        layout.doors = deck.exportAllDoors();
        layout.stairs = deck.exportAllStairs();
      }
    } catch {
      // Ignore corrupt save and start fresh
    } finally {
      this.isHydratingSave = false;
    }
  }

  private resetToNewShip(): void {
    if (typeof window !== 'undefined') {
      this.resetting = true;
      if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
      try {
        window.localStorage.removeItem(SAVE_STORAGE_KEY);
      } catch {
        // ignore
      }
      window.location.reload();
    }
  }


  private redraw(): void {
    this.syncShipPosition();
    this.redrawInactiveShips();
    this.syncDeckManagerRoomTypes(this.sim.getSnapshot().rooms);
    this.renderer.redraw(this.deckManager, this.sim.getSnapshot());
    this.redrawOverlay(); this.redrawSelection(); this.redrawHover();
    this.refreshRoomLabelFocus();
  }

  /** Move the vessel, its people, and the camera together; build/save coordinates stay local. */
  private syncShipPosition(): void {
    const snap = this.sim.getSnapshot();
    const position = snap.phase === 'drydock'
      ? createFleetDrydockLayout(snap.fleet).ships.find((ship) => ship.id === snap.activeShipId) : undefined;
    const x = position?.x ?? 0, z = position?.z ?? 0;
    this.renderer.root.userData.shipId = snap.activeShipId;
    this.renderer.root.userData.active = true;
    if (x === this.shipOffsetX && z === this.shipOffsetZ) return;
    this.shipOffsetX = x;
    this.shipOffsetZ = z;
    this.renderer.root.position.x = x;
    this.renderer.root.position.z = z;
    this.agents.root.position.x = x;
    this.agents.root.position.z = z;
    this.cameraController.setWorldOffset(x, z);
  }

  private captureLayout(): ShipLayout {
    return { walls: this.deckManager.exportAllWalls(), doors: this.deckManager.exportAllDoors(),
      stairs: this.deckManager.exportAllStairs(), activeDeck: this.deckManager.getActiveDeck() };
  }

  private redrawInactiveShips(): void {
    const snap = this.sim.getSnapshot();
    const ships = this.sim.getOwnedShips();
    for (const [id, renderer] of this.inactiveRenderers) {
      if (id === snap.activeShipId || !ships.some((ship) => ship.id === id)) {
        renderer.dispose();
        this.inactiveRenderers.delete(id);
      }
    }
    const layout = createFleetDrydockLayout(snap.fleet);
    for (const ship of ships) {
      if (ship.id === snap.activeShipId) continue;
      let renderer = this.inactiveRenderers.get(ship.id);
      if (!renderer) {
        renderer = new ShipRenderer(this.scene, this.assets);
        renderer.root.name = `berthed-${ship.id}`;
        renderer.root.userData.shipId = ship.id;
        renderer.root.userData.active = false;
        this.inactiveRenderers.set(ship.id, renderer);
      }
      const deck = new DeckManager(ship.hullWidth, ship.hullHeight, ship.deckCount);
      const saved = this.shipLayouts.get(ship.id);
      if (saved) {
        deck.importAllWalls(ship.hullWidth, ship.hullHeight, ship.deckCount, saved.walls, saved.doors, saved.stairs);
        saved.walls = deck.exportAllWalls();
      }
      deck.setActiveDeck(ship.deckCount - 1);
      const position = layout.ships.find((entry) => entry.id === ship.id)!;
      renderer.root.position.set(position.x, 0, position.z);
      renderer.root.visible = snap.phase === 'drydock';
      renderer.redraw(deck, { ...snap, ...ship });
    }
  }

  private redrawRooms(_force = false): void {
    const snap = this.sim.getSnapshot();
    this.syncDeckManagerRoomTypes(snap.rooms);
    this.renderer.redrawRooms(this.deckManager, snap);
    this.refreshRoomLabelFocus();
  }

  private redrawWalls(): void { this.renderer.redrawWalls(this.deckManager); }
  private isEntryCell(cell: { x: number; y: number }): boolean {
    const entry = this.deckManager.getGangwayCell();
    return cell.x === entry.x && cell.y === entry.y;
  }

  private redrawSelection(): void {
    this.renderer.select(this.selectedCell && !this.isEntryCell(this.selectedCell) ? this.selectedCell : null);
    this.refreshRoomLabelFocus();
  }
  private refreshRoomLabelFocus(): void {
    this.renderer.updateLabels(this.deckManager, this.sim.getSnapshot(), this.getSelectFocusRoomIds(this.deckManager.getActiveDeck()));
  }

  private redrawOverlay(): void {
    const snap = this.sim.getSnapshot();
    const z = this.deckManager.getActiveDeck();
    const rooms = snap.rooms.filter((room) => room.z === z);
    this.renderer.overlay(this.overlayMode, this.computeActiveDeckOverlay(), rooms, snap,
      this.deckManager.computeHallwayConnectivity(rooms, z).reachableHallwayKeys);
  }

  private redrawHover(): void {
    if (this.toolMode === 'select') this.refreshRoomLabelFocus();
    if (this.sim.getSnapshot().phase !== 'drydock' && this.toolMode !== 'select') {
      this.renderer.highlight([]);
      return;
    }
    if (this.toolMode === 'wall' || this.toolMode === 'door') {
      const segments = this.toolMode === 'wall' ? this.getWallPreviewSegments() : [];
      const edges = segments.length ? segments : this.hoveredEdge ? [this.hoveredEdge] : [];
      this.renderer.highlight([], edges.map((edge) => ({ ...edge, style: this.wallStyle })), this.toolMode === 'door');
      return;
    }
    // Clear tool: ghost the targeted wall/door section (esp. shared walls between adjacent rooms).
    if (this.toolMode === 'demolish') {
      const cells: HighlightCell[] = [];
      const walls = this.hoveredEdge ? [{ ...this.hoveredEdge,
        style: this.deckManager.getWallStyle(this.hoveredEdge.x, this.hoveredEdge.y, this.hoveredEdge.edge) ?? 'solid' }] : [];
      if (!this.hoveredEdge && this.hoveredCell) {
        cells.push({ ...this.hoveredCell, color: 0xf27765 });
      }
      const doorGhost = Boolean(
        this.hoveredEdge &&
          this.deckManager.hasDoor(this.hoveredEdge.x, this.hoveredEdge.y, this.hoveredEdge.edge)
      );
      this.renderer.highlight(cells, walls, doorGhost, true);
      return;
    }
    const cells: HighlightCell[] = [];
    if (this.toolMode === 'select' && this.clipboard && this.hoveredCell && this.sim.getSnapshot().phase === 'drydock'
      && !this.sim.getRoomAt(this.hoveredCell.x, this.hoveredCell.y, this.deckManager.getActiveDeck())) {
      const clip = this.clipboard, anchor = this.hoveredCell;
      const z = this.deckManager.getActiveDeck();
      const placements = clip.rooms.map((room) => ({ typeId: room.typeId, rotation: room.rotation,
        cells: room.cells.map((cell) => ({ x: anchor.x + cell.dx, y: anchor.y + cell.dy,
          ...(cell.rotation === undefined ? {} : { rotation: cell.rotation }),
        })),
      }));
      const invalid = placements.some((room) => this.sim.getRoomPlacementError(room.typeId, room.cells, z, room.rotation) || room.cells.some((cell) => {
        if (cell.x >= this.deckManager.getWidth() || cell.y >= this.deckManager.getHeight()) return true;
        if (this.deckManager.isReservedAccessCell(cell.x, cell.y, z) && room.typeId !== 'hallway') return true;
        return Boolean(this.sim.getRoomAt(cell.x, cell.y, z));
      }));
      for (const room of placements) for (const cell of room.cells) {
        const skipAccess = room.typeId === 'hallway' && this.deckManager.isReservedAccessCell(cell.x, cell.y, z);
        if (skipAccess) continue;
        cells.push({ ...cell, color: invalid ? 0xe57373 : 0x6bcf8e });
      }
      const edgeAtAnchor = (edge: { dx: number; dy: number; edge: WallEdge; style?: WallStyle }) => ({ x: anchor.x + edge.dx, y: anchor.y + edge.dy, edge: edge.edge, style: edge.style });
      this.renderer.highlight(cells, clip.walls.map(edgeAtAnchor), false, invalid ? [] : placements, clip.doors.map(edgeAtAnchor));
      return;
    }
    if (this.toolMode === 'copy') {
      const z = this.deckManager.getActiveDeck();
      const rect = this.copyBoxStart
        ? DeckManager.normalizeRect(this.copyBoxStart, this.copyBoxEnd ?? this.copyBoxStart)
        : this.hoveredCell ? DeckManager.normalizeRect(this.hoveredCell, this.hoveredCell) : null;
      if (rect) {
        const touched = this.sim.getSnapshot().rooms.filter((room) => room.z === z && room.cells.some(
          (cell) => cell.x >= rect.x0 && cell.x <= rect.x1 && cell.y >= rect.y0 && cell.y <= rect.y1
        ));
        const highlights = new Map<string, HighlightCell>();
        if (this.copyBoxStart) for (let x = rect.x0; x <= rect.x1; x++) for (let y = rect.y0; y <= rect.y1; y++)
          highlights.set(`${x},${y}`, { x, y, color: 0x6bcf8e });
        for (const room of touched) for (const cell of room.cells)
          highlights.set(`${cell.x},${cell.y}`, { ...cell, color: 0x9ef0b8 });
        cells.push(...highlights.values());
      }
      this.renderer.highlight(cells);
      return;
    }
    if (this.toolMode === 'stairs' && this.hoveredCell) {
      const z = this.deckManager.getActiveDeck();
      const plan = this.deckManager.planStairPlacement(
        this.stairMode,
        this.hoveredCell.x,
        this.hoveredCell.y,
        z
      );
      let invalid = plan === null;
      if (plan) {
        for (const cell of plan) {
          if (this.sim.getRoomAt(cell.x, cell.y, cell.z)) {
            invalid = true;
            break;
          }
        }
      }
      const color = invalid ? 0xe57373 : 0xd3ac58;
      // Ghost shows the active-deck cell; red means the column/neighbors are blocked.
      cells.push({ ...this.hoveredCell, color });
    } else if (this.toolMode === 'build' && this.getZoneRect()) {
      const rect = this.getZoneRect()!;
      const z = this.deckManager.getActiveDeck();
      const origin = this.zoneDragStart ?? this.hoveredCell!;
      const originRoom = this.sim.getRoomAt(origin.x, origin.y, z);
      const extendingId = !ROOM_CATALOG[this.buildRoomType].fixedFootprint && originRoom?.typeId === this.buildRoomType ? originRoom.id : null;
      let invalid = rect.x1 >= this.deckManager.getWidth() || rect.y1 >= this.deckManager.getHeight()
        || this.deckManager.hasInteriorWallInRect(rect, z);
      const count = (rect.x1 - rect.x0 + 1) * (rect.y1 - rect.y0 + 1);
      invalid ||= isCrewCabinTooSmall(this.buildRoomType, count);
      const isHallway = this.buildRoomType === 'hallway';
      let placeableCount = 0;
      for (let x = rect.x0; x <= rect.x1; x++) for (let y = rect.y0; y <= rect.y1; y++) {
        const reserved = this.deckManager.isReservedAccessCell(x, y, z);
        if (reserved && isHallway) continue;
        const room = this.sim.getRoomAt(x, y, z);
        invalid ||= Boolean(room && room.id !== extendingId) || reserved;
        placeableCount += 1;
      }
      if (isHallway && placeableCount === 0) invalid = true;
      const footprint = [];
      for (let x = rect.x0; x <= rect.x1; x++) for (let y = rect.y0; y <= rect.y1; y++) footprint.push({ x, y });
      const proposed = new Map((extendingId ? originRoom!.cells : []).map(c => [`${c.x},${c.y}`, c]));
      for (const cell of footprint) proposed.set(`${cell.x},${cell.y}`, cell);
      invalid ||= Boolean(this.sim.getRoomPlacementError(this.buildRoomType, [...proposed.values()], z, this.placementRotation));
      for (let x = rect.x0; x <= rect.x1; x++) for (let y = rect.y0; y <= rect.y1; y++) {
        const reserved = this.deckManager.isReservedAccessCell(x, y, z);
        if (reserved && isHallway) continue;
        cells.push({ x, y, color: invalid ? 0xe57373 : ROOM_CATALOG[this.buildRoomType].accentColor });
      }
    } else if (this.hoveredCell) {
      const z = this.deckManager.getActiveDeck();
      const occupied =
        this.sim.getRoomAt(this.hoveredCell.x, this.hoveredCell.y, z) ||
        (this.toolMode === 'build' && (this.deckManager.isReservedAccessCell(this.hoveredCell.x, this.hoveredCell.y, z)
          || this.sim.getRoomPlacementError(this.buildRoomType, [this.hoveredCell], z)));
      const color = this.toolMode === 'build' ? occupied ? 0xe57373 : ROOM_CATALOG[this.buildRoomType].accentColor : 0xe8cc88;
      cells.push({ ...this.hoveredCell, color });
    }
    // Skip furniture ghosts on gangway/stairs (#24 entry guard + #25 reserved access).
    const placements: PlacementPreview[] =
      this.toolMode === 'build' &&
      cells.length &&
      !this.sim.getRoomPlacementError(this.buildRoomType, cells, this.deckManager.getActiveDeck(), this.placementRotation) &&
      !cells.some((cell) => this.deckManager.isReservedAccessCell(cell.x, cell.y, this.deckManager.getActiveDeck()))
        ? [{ typeId: this.buildRoomType, rotation: this.placementRotation, cells }]
        : [];
    this.renderer.highlight(cells, [], false, placements);
  }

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

  private readonly onPointerDown = (pointer: GridPointer): void => {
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
    if (!pointer.leftButtonDown() || pointer.event.altKey || this.cameraController.isPanning()) return;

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

    if (this.toolMode === 'stairs') {
      if (this.hoveredCell) this.placeStairsAt(this.hoveredCell.x, this.hoveredCell.y);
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
      this.zoneTurns = 0;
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

  private readonly onPointerUp = (pointer: GridPointer): void => {
    if (pointer.event.button !== 0 || pointer.event.altKey) return;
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
      const rect = this.getZoneRect()!;
      if (rect.x1 >= this.deckManager.getWidth() || rect.y1 >= this.deckManager.getHeight()) {
        this.hud.showToast('The rotated room must fit entirely on the deck.', 'err');
        this.zoneDragStart = this.zoneDragEnd = null;
        this.redrawHover();
        return;
      }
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
        { x: this.zoneDragStart.x, y: this.zoneDragStart.y },
        this.placementRotation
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

  private readonly onPointerMove = (pointer: GridPointer): void => {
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
      if (ROOM_CATALOG[this.buildRoomType].fixedFootprint) this.zoneDragStart = { ...this.hoveredCell };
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

  /** Clear tool: remove whole rooms (once each) and walls/doors/stairs under the pointer while dragging. */
  private applyDemolishAtPointer(): void {
    const z = this.deckManager.getActiveDeck();
    let changed = false;

    // Prefer the ghost-targeted wall/door so shared edges between adjacent rooms clear cleanly.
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
    } else if (this.hoveredCell) {
      const stairKey = `stair:${this.hoveredCell.x},${this.hoveredCell.y},${z}`;
      if (
        this.deckManager.hasStair(this.hoveredCell.x, this.hoveredCell.y, z) &&
        !this.demolishedWallKeys.has(stairKey)
      ) {
        this.deckManager.clearStair(this.hoveredCell.x, this.hoveredCell.y, z);
        this.demolishedWallKeys.add(stairKey);
        changed = true;
      }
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
      this.redraw();
      this.redrawSelection();
      this.redrawHover();
      soundFx.playDemolish();
    }
  }

  /** Place stairs for the active stair mode at the targeted cell (multi-deck writes when needed). */
  private placeStairsAt(x: number, y: number): void {
    if (this.sim.getSnapshot().phase !== 'drydock') {
      this.hud.showToast('Return to Drydock before placing stairs.', 'err');
      return;
    }
    const z = this.deckManager.getActiveDeck();
    const plan = this.deckManager.planStairPlacement(this.stairMode, x, y, z);
    if (!plan) {
      this.hud.showToast(
        this.stairMode === 'column'
          ? 'Cannot place stair column here.'
          : this.stairMode === 'down'
            ? 'Down Stair needs a lower deck — stamp another deck first, or switch decks.'
            : 'Up / Up-Down stairs need a higher deck — stamp another deck first.',
        'err'
      );
      return;
    }
    for (const cell of plan) {
      if (this.sim.getRoomAt(cell.x, cell.y, cell.z)) {
        this.hud.showToast('Blocked — a room occupies this stair column. Clear rooms first.', 'err');
        return;
      }
    }
    for (const cell of plan) {
      this.deckManager.setStair(cell.x, cell.y, cell.graphic, cell.z);
    }
    this.selectedCell = null;
    this.sim.notifyLayoutChanged();
    this.redraw();
    this.redrawSelection();
    this.redrawHover();
    this.hud.forceRefresh();
    soundFx.playBuild();
    const label =
      this.stairMode === 'column'
        ? 'Stair Column'
        : this.stairMode === 'up_down'
          ? 'Up/Down Stair'
          : this.stairMode === 'up'
            ? 'Up Stair'
            : 'Down Stair';
    this.hud.showToast(`Placed ${label} at (${x}, ${y}).`, 'ok');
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
        rotation: room.rotation ?? 0,
        cells: room.cells.map((c) => ({ dx: c.x - minX, dy: c.y - minY,
          ...(c.rotation === undefined ? {} : { rotation: c.rotation }),
        })),
      })),
      walls: this.deckManager
        .getWallSegments(z)
        .filter((s) => inBox(s.x, s.y))
        .map((s) => ({ dx: s.x - minX, dy: s.y - minY, edge: s.edge, ...(s.style ? { style: s.style } : {}) })),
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
      `Copied ${what} (${this.clipboard.width}×${this.clipboard.height}) — R to rotate · Ctrl+V to paste at the hovered tile.`,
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
    const gangway = this.deckManager.getGangwayCell();
    for (const room of clip.rooms) {
      const def = ROOM_CATALOG[room.typeId];
      const isHallway = room.typeId === 'hallway';
      const placeCells = room.cells.filter((c) => {
        const x = anchor.x + c.dx;
        const y = anchor.y + c.dy;
        return !(isHallway && x === gangway.x && y === gangway.y);
      });
      const placementError = this.sim.getRoomPlacementError(room.typeId,
        placeCells.map(c => ({ x: anchor.x + c.dx, y: anchor.y + c.dy })), z, room.rotation);
      if (placementError) {
        this.hud.showToast(placementError, 'err');
        return;
      }
      if (isHallway && placeCells.length === 0) {
        this.hud.showToast('Gangway/Stairs already serve as the entrance walkway.', 'err');
        return;
      }
      totalCost += this.sim.getDrydockCost(
        def.cost + Math.max(0, placeCells.length - 1) * def.costPerCell
      );
      for (const c of placeCells) {
        const x = anchor.x + c.dx;
        const y = anchor.y + c.dy;
        if (x === gangway.x && y === gangway.y) {
          this.hud.showToast('Keep the gangway and deck stairs clear.', 'err');
          return;
        }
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
      const cells = room.cells.map((c) => ({ x: anchor.x + c.dx, y: anchor.y + c.dy,
        ...(c.rotation === undefined ? {} : { rotation: c.rotation }),
      }));
      const res = this.sim.placeRoomCells(room.typeId, cells, z, room.rotation);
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
      this.deckManager.addWall(x, y, w.edge, z, w.style);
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
    if (segs.length === 1 && this.deckManager.getWallStyle(segs[0].x, segs[0].y, segs[0].edge) === this.wallStyle) {
      // Clicking the same single edge twice toggles (lets you punch doorways or erase a wall!)
      this.deckManager.toggleWall(segs[0].x, segs[0].y, segs[0].edge);
    } else {
      for (const seg of segs) {
        this.deckManager.addWall(seg.x, seg.y, seg.edge, this.deckManager.getActiveDeck(), this.wallStyle);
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


  private updateHover(pointer: GridPointer): void {
    const elevation = deckElevation(this.deckManager.getActiveDeck());
    const originX = this.shipOffsetX + deckOffsetX(this.deckManager.getActiveDeck());
    const cell = GridInteraction.getCellAtPointer(pointer, this.cameraController.camera, this.canvas,
      this.deckManager.getWidth(), this.deckManager.getHeight(), elevation, originX, this.shipOffsetZ);
    if (!cell) {
      if (this.hoveredCell || this.hoveredEdge) { this.hoveredCell = this.hoveredEdge = null; this.redrawHover(); }
      return;
    }
    let nextEdge: { x: number; y: number; edge: WallEdge } | null = null;
    if (this.toolMode === 'wall' || this.toolMode === 'door' || this.toolMode === 'demolish') {
      const point = GridInteraction.worldPoint(pointer, this.cameraController.camera, this.canvas, elevation)!;
      point.x -= originX;
      point.z -= this.shipOffsetZ;
      const nearest = GridInteraction.nearestEdge(cell, point);
      const hasWall = this.deckManager.hasWall(cell.x, cell.y, nearest.edge) || this.deckManager.hasDoor(cell.x, cell.y, nearest.edge);
      const hasRoom = Boolean(this.sim.getRoomAt(cell.x, cell.y, this.deckManager.getActiveDeck()));
      // Clear tool: allow wall targeting near shared edges between adjacent rooms (looser than 0.2).
      if (this.toolMode !== 'demolish' || (hasWall && (!hasRoom || nearest.distance < 0.32))) {
        nextEdge = { ...cell, edge: nearest.edge };
      }
    }
    const changed = !this.hoveredCell || this.hoveredCell.x !== cell.x || this.hoveredCell.y !== cell.y ||
      this.hoveredEdge?.edge !== nextEdge?.edge || this.hoveredEdge?.x !== nextEdge?.x || this.hoveredEdge?.y !== nextEdge?.y;
    this.hoveredCell = cell;
    this.hoveredEdge = nextEdge;
    if (this.toolMode === 'wall' && this.wallStart) this.wallPreviewEnd = { ...cell };
    if (changed) this.redrawHover();
  }

  private syncDeckManagerRoomTypes(rooms: readonly { typeId: RoomTypeId; z: number; cells: { x: number; y: number }[] }[]): void {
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
      const w = this.deckManager.getWidth(z);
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
        if (c.x < this.deckManager.getWidth(room.z) && c.y < h) {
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
