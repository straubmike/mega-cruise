import * as THREE from 'three';
import { PlacementRotation, RoomTypeId } from '@/sim/types';
import { DECK_CLEAR_HEIGHT, ThreeAssets } from '@/systems/ThreeAssets';
import { CabinModels } from '@/systems/CabinModels';
import { CabinType } from '@/systems/CabinMaterials';
import { WaterslideModels } from '@/systems/WaterslideModels';
import { PoolModels } from '@/systems/PoolModels';
import { ParkPoolConnection } from '@/systems/WaterslideLayout';
import { ChangingRoomModels } from '@/systems/ChangingRoomModels';

/** Small, fully modeled room furnishings. Every room upgrade has its own silhouette. */
export class RoomModels {
  private readonly furnitureScales = new Map<RoomTypeId, number>();
  private readonly cabins: CabinModels;
  private readonly waterslides: WaterslideModels;
  private readonly pools: PoolModels;
  constructor(private readonly a: ThreeAssets) {
    this.cabins = new CabinModels(a);
    this.waterslides = new WaterslideModels(a);
    this.pools = new PoolModels(a);
  }

  buildWaterslide(parent: THREE.Group, cells: readonly { x: number; y: number }[], rotation: PlacementRotation, connected = false): void {
    this.waterslides.buildZone(parent, cells, rotation, connected);
  }

  buildPool(parent: THREE.Group, cells: readonly { x: number; y: number }[], connections: readonly ParkPoolConnection[] = []): void {
    this.pools.buildZone(parent, cells, connections);
  }

  buildCabinAnnex(type: CabinType, parent: THREE.Group, x: number, z: number, rotation: PlacementRotation, index: number): void {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = -rotation * Math.PI / 2;
    g.scale.setScalar(0.85);
    parent.add(g);
    this.cabins.annex(type, g, index);
  }

  build(type: RoomTypeId, parent: THREE.Group, x: number, z: number, rotation: PlacementRotation = 0): void {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = -rotation * Math.PI / 2;
    parent.add(g);
    const a = this.a;
    const box = (px: number, py: number, pz: number, w: number, h: number, d: number, c: number, metal = 0) =>
      a.box(g, px, py, pz, w, h, d, c, metal);
    const cylinder = (px: number, py: number, pz: number, d: number, h: number, c: number, metal = 0) =>
      a.cylinder(g, px, py, pz, d, h, c, metal);
    const chair = (px: number, pz: number, color = 0x267b82, turn = 0) => {
      const seat = new THREE.Group();
      seat.position.set(px, 0, pz);
      seat.rotation.y = turn;
      a.box(seat, 0, 0.2, 0, 0.22, 0.07, 0.23, color);
      a.box(seat, 0, 0.34, 0.09, 0.22, 0.25, 0.05, color);
      for (const dx of [-0.075, 0.075]) for (const dz of [-0.075, 0.075])
        a.box(seat, dx, 0.09, dz, 0.025, 0.18, 0.025, 0xc9b49a, 0.35);
      g.add(seat);
    };
    const plant = (px: number, pz: number) => {
      cylinder(px, 0.09, pz, 0.16, 0.18, 0xe8dcc8);
      a.sphere(g, px, 0.27, pz, 0.23, 0x44875b);
      a.sphere(g, px + 0.06, 0.36, pz, 0.15, 0x67a46a);
    };
    const bed = (px: number, pz: number, w: number, cover: number, y = 0) => {
      box(px, y + 0.13, pz, w, 0.2, 0.76, 0x5b4434);
      box(px, y + 0.25, pz, w - 0.025, 0.1, 0.72, 0xf7efe0);
      box(px, y + 0.31, pz + 0.1, w - 0.018, 0.05, 0.49, cover);
      box(px, y + 0.32, pz - 0.23, w * 0.73, 0.07, 0.17, 0xfff9ef);
      box(px, y + 0.26, pz - 0.39, w, 0.45, 0.06, 0x735645);
    };

    switch (type) {
      case 'bunk':
      case 'staff_cabin':
      case 'cabin':
      case 'deluxe_cabin':
        this.cabins.build(type, g);
        break;
      case 'snack':
        box(0, 0.22, -0.15, 0.8, 0.44, 0.36, 0xc94d45);
        box(0, 0.46, -0.15, 0.87, 0.06, 0.43, 0xf4e4c4);
        box(0, 0.74, -0.31, 0.85, 0.16, 0.12, 0xf0be55);
        for (const px of [-0.37, 0.37]) box(px, 0.59, -0.31, 0.025, 0.35, 0.025, 0x8e4b36);
        box(-0.16, 0.51, -0.12, 0.24, 0.04, 0.18, 0xb8b8a8, 0.7);
        for (let i = 0; i < 3; i++) {
          box(-0.23 + i * 0.075, 0.55, -0.12, 0.055, 0.045, 0.13, 0xda9c54);
          box(-0.23 + i * 0.075, 0.578, -0.12, 0.024, 0.02, 0.12, 0xae4b31);
        }
        chair(-0.24, 0.3, 0xcd6754, Math.PI);
        chair(0.24, 0.3, 0xcd6754, Math.PI);
        break;
      case 'cocktail_bar':
        box(0, 0.25, -0.16, 0.84, 0.5, 0.35, 0x254f5f);
        box(0, 0.52, -0.16, 0.88, 0.065, 0.4, 0xc79c5e);
        for (let i = 0; i < 5; i++) {
          cylinder(-0.28 + i * 0.13, 0.64, -0.23, 0.047, 0.18, i % 2 ? 0xd18749 : 0x478265);
          cylinder(-0.28 + i * 0.13, 0.745, -0.23, 0.022, 0.05, 0xddcda1);
        }
        for (const px of [-0.28, 0, 0.28]) {
          cylinder(px, 0.17, 0.28, 0.045, 0.34, 0xcba45f, 0.6);
          cylinder(px, 0.35, 0.28, 0.17, 0.055, 0xb4615d);
        }
        break;
      case 'buffet':
        box(0, 0.27, -0.02, 0.82, 0.54, 0.48, 0xe5d9bb);
        box(0, 0.55, -0.02, 0.86, 0.06, 0.53, 0xb9c9c8, 0.65);
        for (const px of [-0.26, 0, 0.26]) {
          box(px, 0.6, -0.02, 0.2, 0.05, 0.31, 0x586b6e, 0.7);
          a.sphere(g, px, 0.64, -0.02, 0.12, px === 0 ? 0x69a05c : 0xda9b52);
        }
        for (const px of [-0.39, 0.39]) box(px, 0.77, -0.18, 0.025, 0.42, 0.025, 0xc0bc9a, 0.4);
        box(0, 0.98, -0.12, 0.87, 0.045, 0.42, 0xf4e0b0);
        break;
      case 'restaurant':
        cylinder(0, 0.21, 0, 0.07, 0.42, 0xa37d4a, 0.4);
        cylinder(0, 0.44, 0, 0.57, 0.055, 0xfcf1dd);
        cylinder(0, 0.51, 0, 0.07, 0.1, 0xcba45f, 0.4);
        a.sphere(g, 0, 0.61, 0, 0.09, 0xeec483);
        for (const px of [-0.17, 0.17]) cylinder(px, 0.48, 0, 0.13, 0.015, 0xffffff);
        chair(0, -0.37, 0x3f7974, Math.PI);
        chair(0, 0.37, 0x3f7974);
        plant(-0.36, -0.32);
        break;
      case 'slots':
        for (const px of [-0.22, 0.22]) {
          box(px, 0.22, -0.13, 0.31, 0.44, 0.36, 0x34314e);
          box(px, 0.62, -0.2, 0.31, 0.4, 0.25, 0x595076);
          box(px, 0.63, -0.058, 0.24, 0.22, 0.02, 0x36b9b1);
          for (let i = 0; i < 3; i++) box(px - 0.075 + i * 0.075, 0.63, -0.04, 0.05, 0.13, 0.015, i === 1 ? 0xffcf62 : 0xfcf4d8);
          box(px, 0.85, -0.2, 0.29, 0.05, 0.23, 0xe9b65f, 0.4);
          cylinder(px, 0.17, 0.23, 0.055, 0.34, 0xdeb565, 0.6);
          cylinder(px, 0.35, 0.23, 0.2, 0.055, 0x9b5478);
        }
        break;
      case 'blackjack':
        cylinder(0, 0.23, 0, 0.3, 0.46, 0x6b4938);
        box(0, 0.48, 0, 0.83, 0.09, 0.52, 0x9b7549);
        box(0, 0.535, 0, 0.74, 0.02, 0.44, 0x327e64);
        for (const px of [-0.23, 0, 0.23]) {
          box(px, 0.553, -0.03, 0.08, 0.008, 0.12, 0xfff7e4);
          cylinder(px + 0.06, 0.56, 0.1, 0.05, 0.03, 0xd65a56);
          chair(px, 0.35, 0x865369);
        }
        break;
      case 'toilet':
        box(-0.2, 0.32, -0.24, 0.29, 0.64, 0.2, 0xf4f1de);
        cylinder(-0.2, 0.21, 0.01, 0.29, 0.32, 0xf8f6e9);
        cylinder(-0.2, 0.39, 0.01, 0.31, 0.04, 0xb9d1d4);
        box(0.25, 0.38, -0.24, 0.3, 0.14, 0.3, 0xe3e9dd);
        box(0.25, 0.67, -0.36, 0.29, 0.32, 0.035, 0x8ab9bd, 0.6);
        cylinder(0.25, 0.51, -0.27, 0.025, 0.15, 0xa7bab8, 0.8);
        break;
      case 'medbay':
        bed(-0.1, 0, 0.48, 0xa3d9c6);
        box(0.31, 0.25, -0.2, 0.2, 0.5, 0.25, 0xe8eee1);
        box(0.31, 0.61, -0.2, 0.22, 0.23, 0.08, 0x264d5c);
        box(0.31, 0.61, -0.15, 0.16, 0.14, 0.02, 0x6bd9ab);
        box(-0.1, 0.5, -0.38, 0.18, 0.055, 0.02, 0xd45356);
        box(-0.1, 0.5, -0.38, 0.055, 0.18, 0.025, 0xd45356);
        break;
      case 'waterslide':
        this.waterslides.build(g);
        break;
      case 'swimming_pool':
        this.pools.buildZone(g, [{ x: 0, y: 0 }]);
        break;
      case 'changing_room':
        new ChangingRoomModels(a).build(g);
        return;
      case 'pool':
        for (const px of [-0.27, 0.27]) {
          const lounger = new THREE.Group();
          lounger.name = 'pool-deck-lounger';
          lounger.position.x = px;
          g.add(lounger);
          for (const dx of [-0.105, 0.105]) {
            a.box(lounger, dx, 0.14, 0.02, 0.025, 0.04, 0.71, 0xf0efe6, 0.3);
            for (const pz of [-0.23, 0.27]) a.box(lounger, dx, 0.075, pz, 0.025, 0.14, 0.035, 0xf0efe6, 0.3);
          }
          a.box(lounger, 0, 0.166, 0.12, 0.21, 0.035, 0.48, 0x3c9aa6);
          const back = a.box(lounger, 0, 0.235, -0.23, 0.215, 0.035, 0.3, 0x3c9aa6);
          back.rotation.x = 0.52;
          const pillow = a.box(lounger, 0, 0.31, -0.33, 0.17, 0.035, 0.1, 0xf5f0df);
          pillow.rotation.x = 0.52;
          for (let stripe = 0; stripe < 5; stripe++) a.box(lounger, 0, 0.186, 0.04 + stripe * 0.061,
            0.205, 0.002, 0.016, 0xe6eadf);
        }
        cylinder(0, 0.145, 0.03, 0.13, 0.025, 0xf0efe6);
        cylinder(0, 0.075, 0.03, 0.025, 0.14, 0xc6d2d1, 0.5);
        break;
      case 'show_lounge':
        // Compact cabaret stage: velvet riser, curtain posts, and a magician spotlight.
        box(0, 0.08, -0.22, 0.78, 0.16, 0.42, 0x5d2f70);
        box(0, 0.22, -0.22, 0.7, 0.05, 0.36, 0x9c5bb2);
        for (const px of [-0.34, 0.34]) {
          cylinder(px, 0.42, -0.38, 0.04, 0.7, 0x3d1c4d);
          box(px, 0.78, -0.28, 0.12, 0.28, 0.04, 0xc45fd6);
        }
        box(0, 0.55, -0.4, 0.55, 0.5, 0.05, 0x2a1838);
        cylinder(0, 0.9, -0.18, 0.08, 0.04, 0xffe082, 0.3);
        for (const px of [-0.22, 0.22]) chair(px, 0.28, 0x7e57c2);
        break;
      case 'theater':
        box(0, 0.1, -0.28, 0.89, 0.2, 0.3, 0x6f413e);
        box(0, 0.63, -0.4, 0.85, 0.87, 0.08, 0x9f4157);
        box(0, 0.65, -0.345, 0.49, 0.56, 0.04, 0x222d43);
        for (const px of [-0.29, 0, 0.29]) for (const pz of [0.07, 0.36]) chair(px, pz, 0xad5163);
        break;
      case 'brig':
        box(0, 0.08, 0, 0.82, 0.15, 0.8, 0x667e82);
        for (let i = 0; i < 6; i++) box(-0.36 + i * 0.145, 0.54, 0.35, 0.025, 0.93, 0.025, 0xa9bbba, 0.7);
        for (const py of [0.14, 1.0]) box(0, py, 0.35, 0.8, 0.035, 0.04, 0xa9bbba, 0.7);
        bed(-0.12, -0.1, 0.4, 0x8f9d9a);
        break;
    }
    if (!g.children.length) return;
    let scale = this.furnitureScales.get(type);
    if (scale === undefined) {
      g.updateWorldMatrix(true, true);
      const bounds = new THREE.Box3().setFromObject(g);
      const height = bounds.max.y - g.getWorldPosition(new THREE.Vector3()).y;
      // Keep the cell and placement origin intact; only the furniture shrinks.
      scale = Math.min(0.85, (DECK_CLEAR_HEIGHT - 0.02) / height);
      this.furnitureScales.set(type, scale);
    }
    g.scale.setScalar(scale);
  }
}
