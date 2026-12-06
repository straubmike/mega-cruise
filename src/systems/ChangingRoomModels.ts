import * as THREE from 'three';
import { ThreeAssets } from '@/systems/ThreeAssets';
import { WaterslideMaterials } from '@/systems/WaterslideMaterials';
import { PARK_CHANGING_ROOMS, PARK_DECK_Y } from '@/systems/WaterslideLayout';

/** Private curtained cubicles, using the water park's shared finishes and signs. */
export class ChangingRoomModels {
  private readonly finishes: WaterslideMaterials;
  constructor(private readonly assets: ThreeAssets) { this.finishes = new WaterslideMaterials(assets); }

  buildPark(parent: THREE.Group): void {
    PARK_CHANGING_ROOMS.forEach((p, index) => this.build(parent, p.x, p.z, 0.42, 0.26, 0.55, PARK_DECK_Y, index));
  }

  build(parent: THREE.Group, x = 0, z = 0, width = 0.82, depth = 0.72, height = 0.62, floor = 0.025, index = 2): void {
    const group = new THREE.Group(); group.name = 'changing-room'; group.userData.booth = index;
    group.position.set(x, floor, z); parent.add(group);
    const box = (px: number, py: number, pz: number, w: number, h: number, d: number, color = 0xf8efd8) => {
      const mesh = this.assets.box(group, px, py, pz, w, h, d, color);
      mesh.material = this.finishes.finish('powdercoat', color); return mesh;
    };
    for (const side of [-1, 1]) box(side * width / 2, height / 2, 0, 0.018, height, depth);
    box(0, height / 2, depth / 2, width, height, 0.018);
    box(0, height + 0.008, 0, width + 0.025, 0.025, depth + 0.025, 0x168c9c);
    box(0, 0.008, 0, width, 0.016, depth, 0x168c9c);
    box(width * 0.26, 0.13, depth * 0.1, width * 0.3, 0.025, depth * 0.6);
    box(0, height - 0.055, -depth / 2, width, 0.11, 0.018, 0x168c9c);
    this.finishes.sign(group, 8 + index, 0, height - 0.05, -depth / 2 - 0.011, width * 0.88, 0.075, Math.PI);
    const curtainHeight = height - 0.105, curtainWidth = width - 0.04;
    const geometry = this.assets.geometry(`changing-room/curtain/${curtainWidth}/${curtainHeight}`, () => {
      const geometry = new THREE.PlaneGeometry(curtainWidth, curtainHeight, 20, 1), vertices = geometry.getAttribute('position');
      for (let i = 0; i < vertices.count; i++) vertices.setZ(i, Math.sin((vertices.getX(i) / curtainWidth + 0.5) * Math.PI * 12) * 0.008);
      geometry.computeVertexNormals(); return geometry;
    });
    const curtain = new THREE.Mesh(geometry, this.finishes.finish('rubber', 0x28464b));
    curtain.name = 'changing-room-privacy-curtain';
    curtain.position.set(0, 0.025 + curtainHeight / 2, -depth / 2 - 0.005);
    curtain.rotation.y = Math.PI; curtain.castShadow = curtain.receiveShadow = true; group.add(curtain);
    for (let hook = 0; hook < 5; hook++) box(-width * 0.32 + hook * width * 0.16, height - 0.13,
      -depth / 2 - 0.012, 0.012, 0.012, 0.018);
  }
}
