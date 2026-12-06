import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { CABIN_PALETTES, CabinMaterials, CabinType } from '@/systems/CabinMaterials';
import { ThreeAssets } from '@/systems/ThreeAssets';

/** Open miniature interiors: every module stays inside its construction cell. */
export class CabinModels {
  private readonly m: CabinMaterials;
  constructor(private readonly a: ThreeAssets) { this.m = new CabinMaterials(a); }

  build(type: CabinType, g: THREE.Group): void {
    const palette = CABIN_PALETTES[type], deluxe = type === 'deluxe_cabin';
    g.name = `cabin-interior-${type}`;
    this.rug(g, type);
    if (type === 'staff_cabin') { this.crew(g); return; }
    const single = type === 'bunk', width = single ? 0.43 : 0.59, x = single ? -0.14 : -0.035;
    const wood = this.m.finish('wood', palette.wood), fabric = this.m.finish('linen', palette.accent);

    // A fitted joinery panel reads as a headboard rather than a free-standing bed slab.
    this.box(g, 0, 0.355, -0.425, 0.9, 0.63, 0.045, wood);
    this.box(g, x, 0.389, -0.392, width + 0.085, 0.44, 0.035, this.m.finish('linen', deluxe ? 0xb4a18f : 0xb9b5a6), 0.016);
    for (let i = 1; i < (single ? 3 : 4); i++) {
      this.box(g, x - (width + 0.085) / 2 + i * (width + 0.085) / (single ? 3 : 4), 0.391, -0.371,
        0.004, 0.4, 0.003, wood, 0);
    }
    this.box(g, 0, 0.659, -0.416, 0.86, 0.008, 0.018, this.m.brass, 0);
    this.box(g, x, 0.17, -0.369, width + 0.06, 0.008, 0.012, this.m.lightStrip, 0);
    this.bed(g, x, 0.045, width, fabric, deluxe);
    this.nightstand(g, single ? 0.285 : 0.35, -0.265, wood, deluxe);
    if (!single) this.nightstand(g, -0.392, -0.265, wood, deluxe, true);
    if (single) {
      this.art(g, 0.291, 0.51, -0.392, 0.2, 0.17);
      this.luggage(g, 0.292, 0.23, palette.accent);
    } else {
      for (const z of [0.235, 0.37]) this.box(g, x, 0.272, z, width - 0.01, 0.002, 0.005, this.m.brass, 0);
      this.pillow(g, x, 0.276, -0.094, 0.15, 0.078, fabric, -0.08);
      this.luggage(g, 0.353, 0.28, deluxe ? 0x7a5946 : 0x315459, 0.75);
    }
    // Warm pool on the timber behind the reading light; no per-cabin shadow lights.
    const spill = this.part(g, this.a.planeGeometry, this.m.glow(), single ? 0.285 : 0.35, 0.36, -0.399);
    spill.scale.set(0.27, 0.4, 1);
  }

  annex(type: CabinType, g: THREE.Group, index: number): void {
    g.name = `cabin-${index === 1 ? 'vanity' : 'lounge'}-${type}`;
    this.rug(g, type);
    const palette = CABIN_PALETTES[type], deluxe = type === 'deluxe_cabin';
    const wood = this.m.finish('wood', palette.wood), fabric = this.m.finish('linen', palette.accent);
    if (index === 1) {
      this.box(g, 0, 0.355, -0.425, 0.9, 0.63, 0.045, wood);
      this.box(g, -0.1, 0.488, -0.395, 0.39, 0.28, 0.026, this.m.brass, 0.035);
      this.box(g, -0.1, 0.488, -0.378, 0.36, 0.25, 0.012, this.m.mirror, 0.03);
      for (const x of [-0.318, 0.118]) this.box(g, x, 0.486, -0.388, 0.009, 0.22, 0.014, this.m.lightStrip, 0);
      this.box(g, 0.02, 0.294, -0.248, 0.79, 0.043, 0.3, deluxe ? this.m.finish('stone', 0xf5e9d4) : wood);
      this.box(g, 0.25, 0.162, -0.25, 0.29, 0.22, 0.265, wood);
      this.box(g, -0.325, 0.169, -0.25, 0.026, 0.22, 0.26, this.m.brass, 0);
      for (const y of [0.145, 0.225]) {
        this.box(g, 0.25, y, -0.113, 0.27, 0.004, 0.004, this.m.dark, 0);
        this.box(g, 0.25, y + 0.025, -0.106, 0.067, 0.007, 0.01, this.m.brass, 0);
      }
      this.chair(g, -0.095, 0.135, fabric, wood);
      this.book(g, -0.16, 0.32, -0.22, palette.accent);
      this.cup(g, 0.23, 0.32, -0.22);
      this.plant(g, -0.345, 0.29, deluxe);
      this.luggage(g, 0.32, 0.29, palette.accent);
    } else {
      this.box(g, 0, 0.143, -0.355, 0.85, 0.2, 0.18, wood);
      this.box(g, 0, 0.252, -0.355, 0.87, 0.023, 0.2, this.m.finish('stone', 0xe8dfcf));
      for (const x of [-0.21, 0.21]) this.box(g, x, 0.153, -0.258, 0.035, 0.005, 0.012, this.m.brass, 0);
      this.art(g, -0.05, 0.471, -0.426, 0.58, 0.3);
      this.box(g, -0.05, 0.471, -0.451, 0.64, 0.37, 0.025, wood);
      this.chair(g, -0.17, 0.09, fabric, wood, true);
      this.cylinder(g, 0.291, 0.153, 0.18, 0.035, 0.22, this.m.brass);
      this.cylinder(g, 0.291, 0.049, 0.18, 0.17, 0.016, this.m.brass);
      this.cylinder(g, 0.291, 0.271, 0.18, 0.25, 0.026, this.m.finish('stone', 0xf0e6d3));
      this.book(g, 0.265, 0.29, 0.18, 0xc2a778, 0.75);
      this.cup(g, 0.353, 0.287, 0.19);
      this.plant(g, 0.333, -0.35, true, 0.268);
    }
  }

  private bed(parent: THREE.Group, x: number, z: number, width: number, fabric: THREE.MeshStandardMaterial,
    deluxe = false, y = 0): void {
    const g = new THREE.Group(); g.name = 'cabin-bed'; parent.add(g);
    this.box(g, x, y + 0.092, z, width - 0.04, 0.075, 0.7, this.m.dark).name = 'cabin-bed-plinth';
    // Remove the brown timber support; lower the intact bedding by its thickness.
    const bedding = new THREE.Group(); bedding.position.y = -0.105; g.add(bedding);
    this.box(bedding, x, y + 0.223, z, width + 0.01, 0.008, 0.753, this.m.finish('linen', 0xc8bcaa), 0.003);
    const mattress = this.box(bedding, x, y + 0.263, z, width, 0.08, 0.745, this.m.linen, 0.028, 2);
    mattress.name = 'cabin-bed-mattress';
    this.box(bedding, x, y + 0.272, z, width + 0.003, 0.006, 0.734, this.m.finish('linen', 0xd8d3c7), 0.003);
    const length = 0.49;
    const duvet = this.a.geometry(`cabin/duvet/${width}`, () => {
      const geometry = new RoundedBoxGeometry(width + 0.013, 0.067, length, 4, 0.028);
      const vertices = geometry.getAttribute('position');
      for (let i = 0; i < vertices.count; i++) {
        const px = vertices.getX(i), py = vertices.getY(i), pz = vertices.getZ(i);
        const edge = Math.pow(Math.abs(px / (width * 0.52)), 3);
        const folds = Math.sin(pz * 55 + Math.sin(px * 21) * 1.4) * 0.004 * edge
          + Math.exp(-Math.pow((pz + 0.14) / 0.05, 2)) * (0.004 + Math.cos(px * 24) * 0.003);
        if (py > 0) vertices.setY(i, py + folds);
      }
      geometry.computeVertexNormals();
      return geometry;
    });
    this.part(bedding, duvet, this.m.linen, x, y + 0.327, z + 0.115).name = 'cabin-bed-duvet';
    this.box(bedding, x, y + 0.355, z - 0.093, width - 0.008, 0.02, 0.052, this.m.linen, 0.009);
    const pillows = width > 0.5 ? [-0.145, 0.145] : [0];
    for (const dx of pillows) {
      const pw = width > 0.5 ? 0.26 : width * 0.84;
      this.pillow(bedding, x + dx, y + 0.347, z - 0.237, pw, 0.17, this.m.linen, -0.11);
    }
    this.box(bedding, x, y + 0.366, z + 0.257, width + 0.018, 0.019, 0.17, fabric, 0.008);
    if (deluxe) for (const dx of [-0.105, 0.105]) {
      this.pillow(bedding, x + dx, y + 0.397, z - 0.159, 0.145, 0.1, fabric, -0.25);
    }
  }

  private nightstand(g: THREE.Group, x: number, z: number, wood: THREE.MeshStandardMaterial, deluxe: boolean, small = false): void {
    const width = small ? 0.115 : 0.166;
    this.box(g, x, 0.088, z, width - 0.018, 0.08, 0.183, this.m.dark);
    this.box(g, x, 0.189, z, width, 0.17, 0.19, wood);
    this.box(g, x, 0.282, z, width + 0.01, 0.018, 0.2, this.m.finish('stone', deluxe ? 0xf1e5cd : 0xd2cbc0));
    this.box(g, x, 0.2, z + 0.097, width - 0.016, 0.003, 0.004, this.m.dark, 0);
    this.box(g, x, 0.23, z + 0.103, width * 0.35, 0.006, 0.008, this.m.brass, 0);
    this.cylinder(g, x, 0.3, z, 0.068, 0.012, this.m.brass);
    this.cylinder(g, x, 0.345, z, 0.012, 0.085, this.m.brass);
    const shade = this.a.geometry('cabin/lamp-shade', () => new THREE.CylinderGeometry(0.045, 0.067, 0.095, 20));
    this.part(g, shade, this.m.lamp, x, 0.403, z);
    this.cylinder(g, x, 0.359, z, 0.12, 0.008, this.m.lightStrip);
    this.cylinder(g, x, 0.453, z, 0.018, 0.012, this.m.brass);
    const spill = this.part(g, this.a.planeGeometry, this.m.glow(), x, 0.295, z);
    spill.rotation.x = -Math.PI / 2; spill.scale.set(0.27, 0.28, 1);
  }

  private crew(g: THREE.Group): void {
    const wood = this.m.finish('wood', CABIN_PALETTES.staff_cabin.wood);
    const fabric = this.m.finish('linen', CABIN_PALETTES.staff_cabin.accent);
    // Compact naval bunks retain full clearance beneath the deck above.
    for (const y of [0, 0.35]) this.bed(g, -0.145, 0.025, 0.425, fabric, false, y);
    for (const x of [-0.391, 0.103]) for (const z of [-0.376, 0.421]) {
      this.cylinder(g, x, 0.414, z, 0.023, 0.765, this.m.dark);
    }
    for (const x of [-0.384, 0.096]) {
      this.box(g, x, 0.737, 0.16, 0.017, 0.025, 0.5, this.m.dark, 0);
      for (const z of [-0.07, 0.385]) this.box(g, x, 0.703, z, 0.016, 0.064, 0.016, this.m.dark, 0);
    }
    for (const x of [0.145, 0.267]) this.box(g, x, 0.371, 0.363, 0.019, 0.65, 0.024, this.m.dark, 0);
    for (let i = 0; i < 5; i++) this.box(g, 0.206, 0.095 + i * 0.117, 0.365, 0.14, 0.017, 0.025, this.m.brass, 0);
    this.box(g, 0.304, 0.362, -0.213, 0.235, 0.63, 0.3, this.m.finish('wood', 0xcec7b3));
    for (const x of [0.248, 0.36]) {
      this.box(g, x, 0.362, -0.058, 0.105, 0.598, 0.012, this.m.solid(0xaeb5a8, 0.2, 0.6));
      this.box(g, x + 0.028, 0.353, -0.046, 0.012, 0.075, 0.013, this.m.brass, 0);
      for (let i = 0; i < 3; i++) this.box(g, x, 0.565 + i * 0.023, -0.05, 0.069, 0.006, 0.004, this.m.dark, 0);
    }
    this.box(g, -0.145, 0.454, -0.391, 0.44, 0.12, 0.02, wood);
    this.box(g, -0.145, 0.487, -0.376, 0.31, 0.008, 0.012, this.m.lightStrip, 0);
  }

  private chair(g: THREE.Group, x: number, z: number, fabric: THREE.MeshStandardMaterial,
    wood: THREE.MeshStandardMaterial, lounge = false): void {
    const width = lounge ? 0.4 : 0.29, depth = lounge ? 0.37 : 0.27;
    for (const dx of [-width * 0.36, width * 0.36]) for (const dz of [-depth * 0.34, depth * 0.34]) {
      this.box(g, x + dx, 0.093, z + dz, 0.024, 0.11, 0.024, wood, 0.003);
    }
    this.box(g, x, 0.173, z, width, 0.08, depth, fabric, 0.035, 2);
    const back = this.box(g, x, 0.31, z + depth * 0.43, width, 0.245, 0.072, fabric, 0.033, 2);
    back.rotation.x = 0.1;
    if (lounge) {
      for (const dx of [-width * 0.46, width * 0.46]) this.box(g, x + dx, 0.246, z, 0.065, 0.175, depth, fabric, 0.03, 2);
      this.pillow(g, x + 0.04, 0.25, z + 0.08, 0.19, 0.13, this.m.finish('linen', 0xe1d5bc), -0.65);
    }
  }

  private rug(g: THREE.Group, type: CabinType): void {
    const deluxe = type === 'deluxe_cabin';
    this.box(g, 0, 0.034, 0.025, 0.91, 0.016, 0.88, this.m.finish('carpet', deluxe ? 0xd1bfa3 : 0xb7b5a7), 0.008);
    for (const x of [-0.425, 0.425]) this.box(g, x, 0.043, 0.025, 0.01, 0.002, 0.82,
      this.m.finish('linen', deluxe ? 0x9f865f : 0x7e8d8a), 0);
    const shadow = this.part(g, this.a.planeGeometry, this.m.glow(true), -0.03, 0.046, 0.035);
    shadow.rotation.x = -Math.PI / 2; shadow.scale.set(0.98, 0.94, 1);
  }

  private pillow(g: THREE.Group, x: number, y: number, z: number, w: number, d: number,
    material: THREE.MeshStandardMaterial, tilt = 0): void {
    const pillow = this.box(g, x, y, z, w, 0.073, d, material, 0.034, 3);
    pillow.rotation.x = tilt;
    // Fine piping follows the cushion edge, with enough contrast for close inspection.
    const seam = this.box(g, x, y - 0.009, z, w + 0.002, 0.003, d + 0.002, material, 0.001, 1);
    seam.rotation.x = tilt;
  }

  private art(g: THREE.Group, x: number, y: number, z: number, w: number, h: number): void {
    this.box(g, x, y, z, w + 0.024, h + 0.024, 0.018, this.m.brass, 0.004);
    this.box(g, x, y, z + 0.011, w + 0.009, h + 0.009, 0.006, this.m.linen, 0);
    const canvas = this.part(g, this.a.planeGeometry, this.m.artwork, x, y, z + 0.016);
    canvas.scale.set(w, h, 1);
  }

  private luggage(g: THREE.Group, x: number, z: number, color: number, scale = 1): void {
    const bag = new THREE.Group(); bag.position.set(x, 0.048, z); bag.scale.setScalar(scale); g.add(bag);
    this.box(bag, 0, 0.09, 0, 0.19, 0.15, 0.24, this.m.finish('linen', color), 0.018, 2);
    for (const x of [-0.06, 0.06]) this.box(bag, x, 0.091, 0, 0.012, 0.155, 0.243, this.m.finish('wood', 0xb0966e), 0.004);
    this.box(bag, 0, 0.174, 0, 0.065, 0.018, 0.017, this.m.brass, 0.005);
    for (const x of [-0.065, 0.065]) this.cylinder(bag, x, 0.01, 0.086, 0.023, 0.02, this.m.dark);
  }

  private plant(g: THREE.Group, x: number, z: number, tall: boolean, y = 0.045): void {
    this.cylinder(g, x, y + 0.063, z, 0.12, 0.126, this.m.finish('stone', 0xded4bf));
    this.cylinder(g, x, y + 0.124, z, 0.1, 0.008, this.m.solid(0x443f31));
    const leaves = this.a.geometry('cabin/leaf', () => new THREE.SphereGeometry(0.5, 8, 6));
    for (let i = 0; i < 7; i++) {
      const angle = i * 2.4;
      const leaf = this.part(g, leaves, this.m.solid(i % 2 ? 0x4e7051 : 0x294f43, 0, 0.72),
        x + Math.cos(angle) * 0.047, y + 0.19 + (i % 3) * 0.035, z + Math.sin(angle) * 0.047);
      leaf.scale.set(0.045, tall ? 0.21 : 0.12, 0.075);
      leaf.rotation.set(Math.sin(angle) * 0.5, angle, Math.cos(angle) * 0.55);
    }
  }

  private book(g: THREE.Group, x: number, y: number, z: number, color: number, scale = 1): void {
    const book = new THREE.Group(); book.position.set(x, y, z); book.rotation.y = -0.19; g.add(book);
    this.box(book, 0, 0.008, 0, 0.12 * scale, 0.016, 0.085 * scale, this.m.solid(color), 0.002);
    this.box(book, 0, 0.007, 0.002, 0.113 * scale, 0.01, 0.077 * scale, this.m.linen, 0);
  }

  private cup(g: THREE.Group, x: number, y: number, z: number): void {
    this.cylinder(g, x, y + 0.004, z, 0.066, 0.008, this.m.finish('stone', 0xf2e7d4));
    this.cylinder(g, x, y + 0.023, z, 0.041, 0.035, this.m.finish('stone', 0xf2e7d4));
    this.cylinder(g, x, y + 0.042, z, 0.031, 0.002, this.m.solid(0x493322));
    this.box(g, x + 0.024, y + 0.026, z, 0.018, 0.019, 0.012, this.m.linen, 0.005);
  }

  private box(g: THREE.Group, x: number, y: number, z: number, w: number, h: number, d: number,
    material: THREE.MeshStandardMaterial, radius = 0.006, segments = 1): THREE.Mesh {
    const r = Math.min(radius, w / 2, h / 2, d / 2);
    const geometry = this.a.geometry(`cabin/box/${w}/${h}/${d}/${r}/${segments}`, () =>
      r ? new RoundedBoxGeometry(w, h, d, segments, r) : new THREE.BoxGeometry(w, h, d));
    return this.part(g, geometry, material, x, y, z);
  }

  private cylinder(g: THREE.Group, x: number, y: number, z: number, diameter: number, height: number,
    material: THREE.MeshStandardMaterial): THREE.Mesh {
    const geometry = this.a.geometry('cabin/cylinder', () => new THREE.CylinderGeometry(0.5, 0.5, 1, 24));
    const mesh = this.part(g, geometry, material, x, y, z);
    mesh.scale.set(diameter, height, diameter);
    return mesh;
  }

  private part(g: THREE.Group, geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial,
    x: number, y: number, z: number): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = !material.transparent;
    mesh.receiveShadow = true;
    g.add(mesh);
    return mesh;
  }
}
