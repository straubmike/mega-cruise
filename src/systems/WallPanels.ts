import * as THREE from 'three';
import { isSlantedWall, isTintedWall, WallSegment, WallStyle } from '@/core/DeckManager';
import { DECK_CLEAR_HEIGHT, SLANTED_WINDOW_RAKE, ThreeAssets } from '@/systems/ThreeAssets';

export interface PanelEnds { left: boolean; right: boolean }
export const WINDOW_TOP_Y = DECK_CLEAR_HEIGHT;
export const WINDOW_BASE_Y = 0.04;
// Crop the existing slope at the requested height, retaining its original angle.
export const WINDOW_RAKE = SLANTED_WINDOW_RAKE;

/** Local panel X runs clockwise around its cell; only exposed run ends need caps. */
export function slantedPanelEnds(segment: WallSegment, slantedKeys: Set<string>): PanelEnds {
  const [dx, dy] = [[-1, 0], [0, -1], [1, 0], [0, 1]][segment.edge];
  return {
    left: !slantedKeys.has(`${segment.x - dx},${segment.y - dy},${segment.edge}`),
    right: !slantedKeys.has(`${segment.x + dx},${segment.y + dy},${segment.edge}`),
  };
}

/** Framed glazing shares the same edge placement and collision rules as bulkheads. */
export class WallPanels {
  readonly glass = new THREE.MeshStandardMaterial({
    color: 0x8ccbd6, metalness: 0.22, roughness: 0.12,
    transparent: true, opacity: 0.24, depthWrite: false, side: THREE.DoubleSide,
  });
  readonly tintedGlass = new THREE.MeshStandardMaterial({
    color: 0x294d60, metalness: 0.18, roughness: 0.12,
    transparent: true, opacity: 0.64, depthWrite: false, side: THREE.DoubleSide,
  });

  constructor(private readonly assets: ThreeAssets) {}

  /** Local +Z faces outside; all glazing stops at the same low parapet height. */
  build(parent: THREE.Group, style: WallStyle, ends: PanelEnds = { left: true, right: true }): void {
    const a = this.assets;
    if (style === 'solid' || style === 'window_wall') {
      if (style === 'window_wall') this.windowWall(parent);
      else a.box(parent, 0, 0.34, 0, 1.025, 0.68, 0.085, 0xe7e4d7);
      a.box(parent, 0, 0.71, 0, 1.045, 0.065, 0.11, 0xd0b47c);
      for (const side of [-1, 1]) a.box(parent, 0, 0.075, side * 0.049, 1.02, 0.1, 0.018, 0x567875);
      return;
    }
    const slanted = isSlantedWall(style);
    const material = isTintedWall(style) ? this.tintedGlass : this.glass;
    const rise = WINDOW_TOP_Y - WINDOW_BASE_Y;
    const rake = slanted ? WINDOW_RAKE : 0;
    const length = Math.hypot(rise, rake);
    const frame = new THREE.Group();
    frame.name = `${style}-panel`;
    frame.position.y = WINDOW_BASE_Y;
    frame.rotation.x = -Math.atan2(rake, rise);
    parent.add(frame);
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(1, length), material);
    pane.name = 'window-pane';
    pane.position.y = length / 2;
    pane.userData.ownedGeometry = true;
    pane.castShadow = false;
    frame.add(pane);
    // Continuous frameless panes: only a thin brass top edge and bottom sill remain.
    for (const y of [0, length]) a.box(frame, 0, y, 0, 1.025, 0.025, 0.04, 0xd0b47c, 0.45);
    if (slanted) {
      if (ends.left) this.endPiece(parent, -0.5, rise, rake, material);
      if (ends.right) this.endPiece(parent, 0.5, rise, rake, material);
    }
  }

  private windowWall(parent: THREE.Group): void {
    const a = this.assets;
    const width = 0.64, bottom = 0.25, top = 0.57;
    const height = top - bottom, center = (bottom + top) / 2;
    const pierWidth = (1.025 - width) / 2;
    // Four solid sections leave a real opening, visible through from either side.
    a.box(parent, 0, bottom / 2, 0, 1.025, bottom, 0.085, 0xe7e4d7);
    a.box(parent, 0, (top + 0.68) / 2, 0, 1.025, 0.68 - top, 0.085, 0xe7e4d7);
    for (const side of [-1, 1]) {
      a.box(parent, side * (width + pierWidth) / 2, center, 0, pierWidth, height, 0.085, 0xe7e4d7);
      a.box(parent, side * width / 2, center, 0, 0.018, height, 0.11, 0xd0b47c, 0.45);
    }
    for (const y of [bottom, top]) a.box(parent, 0, y, 0, width + 0.018, 0.018, 0.11, 0xd0b47c, 0.45);
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(width, height), this.glass);
    pane.name = 'window-pane';
    pane.position.y = center;
    pane.userData.ownedGeometry = true;
    pane.castShadow = false;
    parent.add(pane);
  }

  private endPiece(parent: THREE.Group, x: number, rise: number, rake: number, material: THREE.MeshStandardMaterial): void {
    const bottom = new THREE.Vector3(x, WINDOW_BASE_Y, 0);
    const back = new THREE.Vector3(x, WINDOW_BASE_Y, -1);
    const topBack = new THREE.Vector3(x, WINDOW_BASE_Y + rise, -1);
    const topFront = new THREE.Vector3(x, WINDOW_BASE_Y + rise, -rake);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([...bottom, ...back, ...topBack, ...topFront], 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, rake, 1], 2));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    geometry.computeVertexNormals();
    const pane = new THREE.Mesh(geometry, material);
    pane.name = 'slanted-glass-end';
    pane.userData.ownedGeometry = true;
    parent.add(pane);
    // The cropped end keeps its original full-depth footprint and a level top.
    for (const [from, to] of [[bottom, back], [topFront, topBack]]) {
      const delta = to.clone().sub(from);
      const center = from.clone().add(to).multiplyScalar(0.5);
      const frame = this.assets.box(parent, center.x, center.y, center.z, 0.025, delta.length(), 0.04, 0xd0b47c, 0.45);
      frame.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize());
    }
  }

  dispose(): void { this.glass.dispose(); this.tintedGlass.dispose(); }
}
