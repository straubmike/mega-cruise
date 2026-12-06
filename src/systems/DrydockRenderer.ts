import * as THREE from 'three';
import { DrydockMaterials } from '@/systems/DrydockMaterials';
import { createDrydockLayout, createFleetDrydockLayout, DockLock, DRYDOCK_DETAIL_SCALE } from '@/systems/DrydockLayout';
import type { FleetShip } from '@/sim/types';
import { gangwayX as gangwayXForShip } from '@/sim/DeckLayout';
import { ThreeAssets } from '@/systems/ThreeAssets';
import { buildPier9Hangar } from '@/systems/Pier9Hangar';
import { bowLength, HULL_BILGE_BEAM, HULL_BILGE_Y, HULL_KEEL_Y } from '@/systems/ShipHull';
import { BOARDING_WIDTH, buildBoardingRamp } from '@/systems/BoardingRamp';

const FLOOR = -1.3;
const APRON = 2.35;
const YELLOW = 0xe9ad24;
const DARK = 0x303b40;

/** A dry repair basin with an elevated working quay, clear of the playable grid. */
export class DrydockRenderer {
  readonly root = new THREE.Group();
  readonly waterCutout = new THREE.Vector4(-8, -100, 100, 0);
  readonly secondaryWaterCutout = new THREE.Vector4();
  private readonly solids = new THREE.Group();
  private readonly lights = new THREE.Group();
  private readonly hangar = new THREE.Group();
  private solidTarget = this.solids;
  private lightTarget = this.lights;
  private readonly materials: DrydockMaterials;
  private signature = '';

  constructor(scene: THREE.Scene, private readonly assets: ThreeAssets) {
    this.materials = new DrydockMaterials(assets);
    this.root.name = 'pier-9-drydock';
    this.root.visible = false;
    this.root.add(this.solids, this.lights, this.hangar);
    scene.add(this.root);
  }

  update(visible: boolean, width: number, height: number, gangwayX: number, fleet?: readonly FleetShip[]): void {
    this.root.visible = visible;
    if (!visible) return;
    const signature = fleet ? JSON.stringify(fleet) : `${width}:${height}:${gangwayX}`;
    if (signature === this.signature) return;
    this.signature = signature;
    this.build(width, height, gangwayX, fleet);
  }

  private box(x: number, y: number, z: number, w: number, h: number, d: number,
    color: number, metalness = 0): THREE.Mesh {
    return this.assets.box(this.solidTarget, x, y, z, w, h, d, color, metalness);
  }

  private surface(x: number, y: number, z: number, w: number, h: number, d: number, material: THREE.Material): THREE.Mesh {
    const mesh = this.box(x, y, z, w, h, d, 0xffffff);
    mesh.material = material;
    return mesh;
  }

  private beam(from: THREE.Vector3, to: THREE.Vector3, thickness: number, color = YELLOW): void {
    const delta = to.clone().sub(from);
    const middle = from.clone().add(to).multiplyScalar(0.5);
    const mesh = this.box(middle.x, middle.y, middle.z, thickness, delta.length(), thickness, color, 0.45);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize());
  }

  private plane(x: number, y: number, z: number, w: number, h: number, material: THREE.Material, horizontal = true, tile = 0): THREE.Mesh {
    const geometry = new THREE.PlaneGeometry(w, h);
    if (tile) {
      const uv = geometry.getAttribute('uv');
      for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * w + x - w / 2) / tile, (uv.getY(i) * h - z - h / 2) / tile);
    }
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.rotation.set(horizontal ? -Math.PI / 2 : 0, horizontal ? 0 : Math.PI, 0);
    mesh.receiveShadow = true;
    mesh.userData.ownedGeometry = true;
    (material === this.materials.glow ? this.lightTarget : this.solidTarget).add(mesh);
    return mesh;
  }

  private withTargets(solids: THREE.Group, lights: THREE.Group, build: () => void): void {
    const previousSolids = this.solidTarget, previousLights = this.lightTarget;
    this.solidTarget = solids; this.lightTarget = lights;
    try { build(); }
    finally { this.solidTarget = previousSolids; this.lightTarget = previousLights; }
  }

  private scaledDetails(name: string, source: THREE.Vector3, target: THREE.Vector3, build: () => void,
    scale = new THREE.Vector3().setScalar(DRYDOCK_DETAIL_SCALE)): void {
    const solids = new THREE.Group(), lights = new THREE.Group();
    solids.name = name; lights.name = `${name}-lighting`;
    this.withTargets(solids, lights, build);
    for (const group of [solids, lights]) {
      group.scale.copy(scale);
      group.position.copy(target).sub(source.clone().multiply(scale));
    }
    this.solidTarget.add(solids); this.lightTarget.add(lights);
  }

  private build(width: number, height: number, gangwayX: number, fleet?: readonly FleetShip[]): void {
    const a = this.assets;
    a.clear(this.solids);
    a.clear(this.lights);
    a.clear(this.hangar);
    const fleetLayout = fleet ? createFleetDrydockLayout(fleet) : undefined;
    const layout = fleetLayout ?? createDrydockLayout(width, height);
    width = fleetLayout?.width ?? width;
    height = fleetLayout?.height ?? height;
    const { left, right, back, front, secondBack, secondFront, coast, yardStartX, shipOffsetX } = layout;
    const [mainBasin, secondBasin] = layout.basins;
    const ships = fleetLayout?.ships ?? [{ width, hullWidth: width, hullHeight: height, deckCount: 1, x: shipOffsetX, z: 0, berth: 0 }];
    const lastFront = layout.basins[layout.basins.length - 1].minZ;
    this.root.userData.berthCount = layout.basins.length;
    this.root.userData.occupiedBerths = ships.map((ship) => ship.berth);
    this.waterCutout.set(mainBasin.minX, mainBasin.minZ, mainBasin.maxX, mainBasin.maxZ);
    this.secondaryWaterCutout.set(secondBasin.minX, lastFront, secondBasin.maxX, secondBasin.maxZ);
    const facade = back + 2.15;
    const stairs = [right - 2];

    // The former lock chambers now belong to the continuous drained repair floors.
    for (const rect of layout.land) {
      const x = (rect.minX + rect.maxX) / 2, z = (rect.minZ + rect.maxZ) / 2;
      const block = new THREE.Mesh(new THREE.BoxGeometry(rect.maxX - rect.minX, APRON - FLOOR, rect.maxZ - rect.minZ), a.material(0x74716a));
      block.position.set(x, (APRON + FLOOR) / 2, z);
      block.castShadow = block.receiveShadow = true;
      block.userData.ownedGeometry = true;
      this.solids.add(block);
      this.plane(x, APRON + 0.008, z, rect.maxX - rect.minX, rect.maxZ - rect.minZ, this.materials.concrete, true, 6);
    }
    for (const rect of layout.basins) this.plane((rect.minX + rect.maxX) / 2, FLOOR, (rect.minZ + rect.maxZ) / 2,
      rect.maxX - rect.minX, rect.maxZ - rect.minZ, this.materials.concrete, true, 6);

    for (let x = left; x < right; x += 2.8) {
      const segment = Math.min(2.8, right - x);
      this.surface(x + segment / 2, (APRON + FLOOR) / 2, back, segment - 0.018, APRON - FLOOR, 0.4, this.materials.wall);
      this.box(x + segment / 2, APRON + 0.025, back - 0.02, segment, 0.12, 0.57, 0xbab1a0);
      this.box(x + segment / 2, FLOOR + 0.035, back - 0.63, segment, 0.05, 0.22, 0x363d3d, 0.5);
      for (let j = 0; j < 10; j++) this.box(x + j * 0.28, FLOOR + 0.064, back - 0.63, 0.045, 0.025, 0.2, 0x858276, 0.6);
      this.box(x + segment / 2, FLOOR + 0.015, back - 0.96, segment, 0.02, 0.045, YELLOW);
    }
    this.railing(left, back, right, back, APRON, stairs);
    // Finish the missing side walls and the two sides of the central divider.
    for (const rect of layout.basins) {
      this.retainingWall(right, rect.minZ, right, rect.maxZ);
      const ship = ships.find((entry) => layout.basins[entry.berth] === rect);
      this.retainingWall(left, rect.minZ, right, rect.minZ, true,
        ship ? ship.x + (fleetLayout ? gangwayXForShip(ship.hullWidth, ship.deckCount) : gangwayX) : undefined);
      this.box(right + 1.0, APRON + 0.02, (rect.minZ + rect.maxZ) / 2, 0.06, 0.02, rect.maxZ - rect.minZ, YELLOW);
    }
    for (const rect of layout.basins.slice(1)) this.retainingWall(right, rect.maxZ, left, rect.maxZ);
    let coastCursor = lastFront - 80;
    for (const lock of [...layout.locks].sort((a, b) => a.centerZ - b.centerZ)) {
      this.retainingWall(coast, coastCursor, coast, lock.centerZ - lock.width / 2, false);
      coastCursor = lock.centerZ + lock.width / 2;
    }
    this.retainingWall(coast, coastCursor, coast, back + 80, false);
    for (const [index, lock] of layout.locks.entries()) this.entranceLock(lock, index + 1);

    for (let x = left + 1.4; x < right; x += 3.9) {
      this.wallLamp(x, APRON - 0.72, back - 0.28);
      this.beacon(x, APRON, back - 0.05);
    }
    for (let z = back - 3; z > lastFront; z -= 4.5) {
      if (layout.locks.some((lock) => Math.abs(z - lock.centerZ) < lock.width / 2 + 0.6)) continue;
      this.box(left + 0.27, APRON - 0.65, z, 0.16, 0.12, 0.35, DARK, 0.5);
      this.surface(left + 0.36, APRON - 0.69, z, 0.1, 0.055, 0.28, this.materials.lamp);
      this.plane(left + 1.0, FLOOR + 0.018, z, 2.0, 3.1, this.materials.glow);
      this.beacon(left, APRON, z);
    }
    // Narrower stair footprints still connect the original floor and lock-quay levels.
    for (const z of layout.basins.map((rect) => rect.maxZ)) {
      const anchor = new THREE.Vector3(stairs[0], FLOOR, z);
      this.scaledDetails('yard-stairs', anchor, anchor, () => this.staircase(stairs[0], z),
        new THREE.Vector3(DRYDOCK_DETAIL_SCALE, 1, DRYDOCK_DETAIL_SCALE));
    }
    const secondCenter = (secondFront + secondBack) / 2;
    this.scaledDetails('secondary-workshop', new THREE.Vector3(width + 6, FLOOR, secondCenter),
      new THREE.Vector3(width + 4, FLOOR, secondCenter), () => {
        this.workZone(width + 6, secondCenter, 5.0, 3.4);
        this.crate(width + 5.0, FLOOR, secondBack - 5.0, 1.1);
        this.cargoTank(width + 7.0, FLOOR, secondBack - 5.0);
      });

    // Keep the authored hangar on its existing quay while the berths extend seaward.
    const authoredRight = Math.max(32, width + 20);
    buildPier9Hangar(this.hangar, a, this.materials, yardStartX, authoredRight, 0, APRON);
    const apronEquipment = new THREE.Group(), apronLights = new THREE.Group();
    this.withTargets(apronEquipment, apronLights, () => {
      this.cabinet(5.2, APRON, -0.65, 0x285e80);
      this.cabinet(9.3, APRON, -0.7, 0xb13b28);
      this.cargoTank(7.3, APRON, -0.9);
      this.drum(4.2, APRON, -0.8, 0x337083);
      this.crate(-6.7, APRON, -0.8, 0.8);
      this.forklift(-1.4, APRON, -0.8);
    });
    a.batch(apronEquipment);
    this.hangar.add(apronEquipment, apronLights);
    const hangarScaleX = (right - yardStartX) / (authoredRight - yardStartX);
    this.hangar.scale.set(hangarScaleX, DRYDOCK_DETAIL_SCALE, DRYDOCK_DETAIL_SCALE);
    this.hangar.position.set(yardStartX * (1 - hangarScaleX), APRON * (1 - DRYDOCK_DETAIL_SCALE), facade);
    this.hangar.traverse(object => {
      if (object instanceof THREE.PointLight) {
        object.distance *= DRYDOCK_DETAIL_SCALE;
        object.intensity *= DRYDOCK_DETAIL_SCALE ** 2;
      }
    });
    // Service lines and drains follow the edge, leaving an open repair floor.
    this.scaledDetails('main-workshop', new THREE.Vector3(width + 7, FLOOR, 1), new THREE.Vector3(width + 4, FLOOR, 1), () => {
      this.workZone(width + 7, 1.0, 5.2, 3.2);
      this.crate(width + 5.8, FLOOR, 1.4, 1.35);
      this.pallet(width + 8, FLOOR, 0.8);
      this.pallet(width + 8.15, FLOOR + 0.18, 0.82);
      this.trolley(width + 9, FLOOR, -0.4);
    });
    this.scaledDetails('forecourt-workshop', new THREE.Vector3(-2.8, FLOOR, -5.3), new THREE.Vector3(-3, FLOOR, front + 2), () => {
      this.workZone(-2.8, -5.3, 6.0, 3.8);
      this.bench(-3.4, FLOOR, -4.5);
      this.cabinet(-2.1, FLOOR, -6.0, 0xb33c29);
      for (let i = 0; i < 3; i++) this.drum(-5.2 + i * 0.5, FLOOR, -4.2, i % 2 ? 0x3c5660 : 0xb4892b);
      this.hose(-1.7, FLOOR + 0.07, -4.7);
      for (const x of [-5.5, 0.0]) this.bollard(x, FLOOR, -7.0);
    });
    const inspectionArea = new THREE.Vector3(left + 2, FLOOR, back - 4);
    this.scaledDetails('inspection-area', inspectionArea, inspectionArea,
      () => this.workZone(left + 2.0, back - 4.0, 2.7, 3.4, true));
    for (const ship of ships) {
      const hullCenter = ship.z + (ship.hullHeight - 1) / 2;
      for (let x = 0; x < ship.width; x += 2) for (const side of [-1, 1]) {
        this.shipStand(x + ship.x, hullCenter + side * (ship.hullHeight + 0.44) * 0.5 * HULL_BILGE_BEAM);
      }
      for (let x = 1; x < ship.width + bowLength(ship.hullHeight) - 2.5; x += 3) {
        this.box(x + ship.x, (FLOOR + HULL_KEEL_Y) / 2, hullCenter, 0.8, HULL_KEEL_Y - FLOOR, 0.75, 0x514c43);
      }
    }

    a.batch(this.solids);
    for (const ship of ships) {
      const basin = layout.basins[ship.berth];
      const ramp = buildBoardingRamp(this.solids, a, ship.x + (fleetLayout ? gangwayXForShip(ship.hullWidth, ship.deckCount) : gangwayX),
        basin.minZ - 0.4 - ship.z, APRON + 0.085);
      ramp.position.z = ship.z;
    }
  }

  private retainingWall(x: number, z: number, nx: number, nz: number, decorate = true, gateX?: number): void {
    const length = Math.hypot(nx - x, nz - z);
    if (length < 0.05) return;
    const horizontal = Math.abs(nx - x) > Math.abs(nz - z);
    const normalX = -(nz - z) / length, normalZ = (nx - x) / length;
    const count = Math.ceil(length / 2.8), step = length / count;
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count;
      const px = THREE.MathUtils.lerp(x, nx, t), pz = THREE.MathUtils.lerp(z, nz, t);
      this.surface(px, (APRON + FLOOR) / 2, pz, horizontal ? step - 0.015 : 0.4,
        APRON - FLOOR, horizontal ? 0.4 : step - 0.015, this.materials.wall);
      this.box(px, APRON + 0.025, pz, horizontal ? step : 0.57, 0.12, horizontal ? 0.57 : step, 0xbab1a0);
      if (!decorate || (gateX !== undefined && Math.abs(px - gateX) < 0.8)) continue;
      this.box(px + normalX * 0.85, FLOOR + 0.02, pz + normalZ * 0.85,
        horizontal ? step : 0.045, 0.02, horizontal ? 0.045 : step, YELLOW);
      if (i % 2) continue;
      const lampX = px + normalX * 0.27, lampZ = pz + normalZ * 0.27;
      this.box(lampX, APRON - 0.65, lampZ, horizontal ? 0.35 : 0.16, 0.12, horizontal ? 0.16 : 0.35, DARK, 0.5);
      this.surface(lampX + normalX * 0.08, APRON - 0.69, lampZ + normalZ * 0.08,
        horizontal ? 0.28 : 0.1, 0.055, horizontal ? 0.1 : 0.28, this.materials.lamp);
      this.plane(px + normalX * 0.9, FLOOR + 0.018, pz + normalZ * 0.9, 3.0, 3.0, this.materials.glow);
      const spill = this.plane(px + normalX * 0.215, (FLOOR + APRON - 0.65) / 2,
        pz + normalZ * 0.215, 2.1, APRON - FLOOR, this.materials.glow, false);
      spill.rotation.y = Math.atan2(normalX, normalZ);
      this.beacon(px, APRON, pz);
    }
    if (gateX !== undefined) {
      this.railing(x, z, gateX - BOARDING_WIDTH / 2, z, APRON);
      this.railing(gateX + BOARDING_WIDTH / 2, z, nx, nz, APRON);
    } else this.railing(x, z, nx, nz, APRON);
  }

  private entranceLock(lock: DockLock, index: number): void {
    const low = lock.centerZ - lock.width / 2;
    // One outside gate per berth; no inner gate, sill, catwalk, or chamber walls remain.
    const gateX = lock.outerX;
      for (const side of [-1, 1]) {
        const hinge = new THREE.Vector3(gateX, 0, lock.centerZ + side * lock.width / 2);
        const tip = new THREE.Vector3(gateX + 0.6, 0, lock.centerZ);
        const length = hinge.distanceTo(tip);
        const yaw = Math.atan2(tip.x - hinge.x, tip.z - hinge.z);
        const mid = hinge.clone().add(tip).multiplyScalar(0.5);
        const panel = this.box(mid.x, (APRON + FLOOR) / 2, mid.z, 0.26, APRON - FLOOR - 0.08, length, 0x325b61, 0.6);
        panel.rotation.y = yaw;
        for (const y of [FLOOR + 0.12, FLOOR + 1.1, APRON - 0.15]) {
          const rail = this.box(mid.x + 0.17, y, mid.z, 0.16, 0.13, length, 0x7b9492, 0.65);
          rail.rotation.y = yaw;
        }
        for (let i = 0; i <= 6; i++) {
          const point = hinge.clone().lerp(tip, i / 6);
          this.box(point.x + 0.19, (APRON + FLOOR) / 2, point.z, 0.12, APRON - FLOOR - 0.15, 0.13, 0x78908c, 0.65);
          this.box(point.x, APRON + 0.46, point.z, 0.045, 0.9, 0.045, YELLOW, 0.5);
        }
        this.beam(new THREE.Vector3(hinge.x + 0.24, FLOOR + 0.25, hinge.z),
          new THREE.Vector3(tip.x + 0.24, APRON - 0.25, tip.z), 0.095, 0x78908c);
        const deck = this.box(mid.x, APRON + 0.02, mid.z, 0.72, 0.12, length + 0.05, 0x7f867a, 0.5);
        deck.rotation.y = yaw;
        for (const offset of [-0.3, 0.3]) this.beam(new THREE.Vector3(hinge.x + offset, APRON + 0.9, hinge.z),
          new THREE.Vector3(tip.x + offset, APRON + 0.9, tip.z), 0.045);
        this.assets.cylinder(this.solidTarget, hinge.x, (APRON + FLOOR) / 2, hinge.z, 0.32, APRON - FLOOR + 0.2, 0x597375, 0.65);
        const equipmentZ = hinge.z + side * 0.85;
        const landDirection = 1;
        const equipmentX = gateX + landDirection * 0.8;
        this.box(equipmentX, APRON + 0.48, equipmentZ, 0.9, 0.95, 0.8, 0x375f68, 0.5);
        this.surface(equipmentX + 0.47, APRON + 0.61, equipmentZ, 0.03, 0.2, 0.25, this.materials.lamp);
        this.beacon(equipmentX, APRON + 0.96, equipmentZ);
        this.beam(new THREE.Vector3(gateX + landDirection * 1.4, APRON + 0.25, equipmentZ),
          new THREE.Vector3(hinge.x + 0.2, APRON + 0.25, hinge.z), 0.12, 0xb5b8a7);
      }
    const label = this.assets.label(`LOCK ${String(index).padStart(2, '0')}`, '#ffe4a4', 2.8, true);
    label.position.set(lock.outerX + 0.5, APRON + 1.3, low - 1.4);
    this.solidTarget.add(label);
  }

  private railing(x: number, z: number, nx: number, nz: number, y: number, gaps: number[] = []): void {
    const length = Math.hypot(nx - x, nz - z);
    const count = Math.ceil(length / 1.35);
    for (let i = 0; i < count; i++) {
      const a = i / count, b = (i + 1) / count;
      const px = THREE.MathUtils.lerp(x, nx, a), pz = THREE.MathUtils.lerp(z, nz, a);
      const qx = THREE.MathUtils.lerp(x, nx, b), qz = THREE.MathUtils.lerp(z, nz, b);
      if (gaps.some((gap) => Math.abs((px + qx) / 2 - gap) < 0.95)) continue;
      this.box(px, y + 0.45, pz, 0.048, 0.9, 0.048, YELLOW, 0.5);
      for (const h of [0.43, 0.88]) this.beam(new THREE.Vector3(px, y + h, pz), new THREE.Vector3(qx, y + h, qz), 0.043);
    }
    this.box(nx, y + 0.45, nz, 0.048, 0.9, 0.048, YELLOW, 0.5);
  }

  private staircase(x: number, back: number): void {
    const top = back - 0.8;
    const bottom = top - 4.5;
    const count = 19;
    this.box(x, APRON - 0.06, top, 1.6, 0.14, 1.4, 0xc88f16, 0.5);
    for (const dx of [-0.69, 0.69]) {
      this.box(x + dx, (APRON + FLOOR) / 2, top - 0.35, 0.1, APRON - FLOOR, 0.1, YELLOW, 0.5);
      this.beam(new THREE.Vector3(x + dx, APRON - 0.1, top - 0.5), new THREE.Vector3(x + dx, FLOOR + 0.1, bottom), 0.1);
      this.beam(new THREE.Vector3(x + dx, APRON + 0.8, top - 0.5), new THREE.Vector3(x + dx, FLOOR + 0.9, bottom), 0.045);
      this.beam(new THREE.Vector3(x + dx, APRON + 0.4, top - 0.5), new THREE.Vector3(x + dx, FLOOR + 0.5, bottom), 0.035);
    }
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1), z = THREE.MathUtils.lerp(bottom, top - 0.5, t);
      const y = THREE.MathUtils.lerp(FLOOR + 0.1, APRON - 0.05, t);
      this.box(x, y, z, 1.35, 0.065, 0.29, YELLOW, 0.65);
      this.box(x, y + 0.036, z, 1.15, 0.009, 0.14, 0x7f732c, 0.5);
      if (i % 3 === 0) for (const dx of [-0.69, 0.69]) this.box(x + dx, y + 0.43, z, 0.045, 0.85, 0.045, YELLOW, 0.5);
    }
    this.railing(x - 0.76, top - 0.5, x - 0.76, back + 0.2, APRON);
    this.railing(x + 0.76, top - 0.5, x + 0.76, back + 0.2, APRON);
  }

  private wallLamp(x: number, y: number, z: number, floor = FLOOR): void {
    this.box(x, y + 0.06, z, 0.45, 0.14, 0.22, DARK, 0.6);
    this.surface(x, y - 0.03, z - 0.08, 0.31, 0.055, 0.18, this.materials.lamp);
    this.plane(x, (y + floor) / 2, z + 0.015, 2.1, y - floor + 0.9, this.materials.glow, false);
    this.plane(x, floor + 0.016, z - 0.55, 2.5, 3.1, this.materials.glow);
  }

  private beacon(x: number, y: number, z: number): void {
    this.box(x, y + 0.04, z, 0.24, 0.08, 0.24, DARK, 0.6);
    this.assets.cylinder(this.solidTarget, x, y + 0.42, z, 0.11, 0.76, YELLOW, 0.5);
    this.surface(x, y + 0.65, z, 0.12, 0.28, 0.12, this.materials.lamp);
    this.assets.cylinder(this.solidTarget, x, y + 0.84, z, 0.2, 0.07, YELLOW, 0.6);
  }

  private workZone(x: number, z: number, w: number, d: number, hatched = false): void {
    for (const side of [-1, 1]) {
      this.box(x + side * w / 2, FLOOR + 0.016, z, 0.045, 0.02, d, YELLOW);
      this.box(x, FLOOR + 0.016, z + side * d / 2, w, 0.02, 0.045, YELLOW);
    }
    if (hatched) for (let i = 0; i < d * 2; i++) {
      const stripe = this.box(x, FLOOR + 0.018, z - d / 2 + 0.25 + i * 0.44, w * 0.92, 0.022, 0.045, YELLOW);
      stripe.rotation.y = -0.18;
    }
  }

  private pallet(x: number, y: number, z: number): void {
    for (const dx of [-0.38, 0.38]) this.box(x + dx, y + 0.07, z, 0.13, 0.14, 0.95, 0x89603a);
    for (let i = 0; i < 6; i++) this.box(x, y + 0.17, z - 0.43 + i * 0.17, 1.15, 0.07, 0.13, i % 2 ? 0xbb8b4d : 0xc69754);
  }

  private crate(x: number, y: number, z: number, size: number): void {
    this.box(x, y + size / 2 + 0.05, z, size, size, size, 0x8e7d65);
    for (const dx of [-0.45, 0.45]) {
      this.box(x + dx * size, y + size / 2 + 0.05, z, 0.065, size + 0.08, size + 0.08, 0xb6a487, 0.2);
      this.box(x, y + size / 2 + 0.05, z + dx * size, size + 0.08, size + 0.08, 0.065, 0xb6a487, 0.2);
    }
    this.box(x, y + size + 0.09, z, size + 0.08, 0.06, size + 0.08, 0xc2b296);
    const diagonal = this.box(x, y + size / 2 + 0.06, z - size / 2 - 0.04, size * 1.2, 0.065, 0.025, 0xc5ad83);
    diagonal.rotation.z = Math.PI / 4;
  }

  private cabinet(x: number, y: number, z: number, color: number): void {
    this.box(x, y + 0.55, z, 0.85, 1.1, 0.52, color, 0.55);
    this.box(x, y + 1.14, z, 0.91, 0.08, 0.58, 0x929b96, 0.65);
    for (let i = 0; i < 5; i++) {
      this.box(x, y + 0.15 + i * 0.19, z - 0.27, 0.73, 0.016, 0.015, 0x382f26, 0.5);
      this.box(x, y + 0.23 + i * 0.19, z - 0.29, 0.25, 0.025, 0.04, 0xb5b4a0, 0.7);
    }
  }

  private cargoTank(x: number, y: number, z: number): void {
    this.pallet(x, y, z);
    this.box(x, y + 0.7, z, 0.95, 0.95, 0.85, 0xd8d6c8);
    for (const side of [-1, 1]) {
      for (let i = 0; i < 5; i++) {
        this.box(x - 0.5 + i * 0.25, y + 0.7, z + side * 0.46, 0.025, 1.05, 0.025, 0x7b8988, 0.7);
        this.box(x + side * 0.5, y + 0.7, z - 0.46 + i * 0.23, 0.025, 1.05, 0.025, 0x7b8988, 0.7);
      }
      for (const dy of [0.27, 0.63, 1.03, 1.2]) {
        this.box(x, y + dy, z + side * 0.46, 1.03, 0.025, 0.025, 0x7b8988, 0.7);
        this.box(x + side * 0.5, y + dy, z, 0.025, 0.025, 0.94, 0x7b8988, 0.7);
      }
    }
    this.assets.cylinder(this.solidTarget, x, y + 1.22, z, 0.15, 0.04, DARK);
    this.box(x, y + 0.34, z - 0.5, 0.12, 0.1, 0.12, 0x364e5b, 0.5);
  }

  private drum(x: number, y: number, z: number, color: number): void {
    this.assets.cylinder(this.solidTarget, x, y + 0.36, z, 0.43, 0.72, color, 0.5);
    for (const dy of [0.05, 0.22, 0.53, 0.71]) this.assets.cylinder(this.solidTarget, x, y + dy, z, 0.45, 0.025, 0x847960, 0.6);
  }

  private bench(x: number, y: number, z: number): void {
    this.box(x, y + 0.82, z, 1.85, 0.14, 0.7, 0xb48e58);
    for (const dx of [-0.76, 0.76]) for (const dz of [-0.24, 0.24]) this.box(x + dx, y + 0.4, z + dz, 0.08, 0.8, 0.08, DARK, 0.6);
    this.box(x, y + 0.22, z, 1.7, 0.07, 0.58, 0x686c61, 0.5);
    this.box(x + 0.55, y + 0.97, z - 0.12, 0.24, 0.2, 0.25, 0x596970, 0.7);
    for (let i = 0; i < 4; i++) this.box(x - 0.5 + i * 0.19, y + 0.92, z + 0.12, 0.1, 0.05, 0.22, 0xbaa789, 0.5);
  }

  private trolley(x: number, y: number, z: number): void {
    this.box(x, y + 0.2, z, 1.0, 0.08, 0.72, 0x8a8b73, 0.5);
    for (const dx of [-0.4, 0.4]) for (const dz of [-0.25, 0.25]) this.assets.sphere(this.solidTarget, x + dx, y + 0.1, z + dz, 0.16, DARK);
    this.railing(x - 0.45, z + 0.31, x + 0.45, z + 0.31, y + 0.2);
  }

  private hose(x: number, y: number, z: number): void {
    const points = Array.from({ length: 45 }, (_, i) => {
      const t = i / 44 * Math.PI * 3.8;
      return new THREE.Vector3(x + Math.cos(t) * (0.25 + i * 0.012), y, z + Math.sin(t) * (0.25 + i * 0.008));
    });
    const mesh = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 70, 0.025, 5, false), this.assets.material(YELLOW, 0.2));
    mesh.userData.ownedGeometry = true; this.solidTarget.add(mesh);
  }

  private bollard(x: number, y: number, z: number): void {
    this.assets.cylinder(this.solidTarget, x, y + 0.4, z, 0.14, 0.8, YELLOW, 0.5);
    this.assets.cylinder(this.solidTarget, x, y + 0.82, z, 0.24, 0.08, YELLOW, 0.5);
    this.box(x, y + 0.18, z - 0.09, 0.2, 0.12, 0.13, DARK);
  }

  private forklift(x: number, y: number, z: number): void {
    this.box(x, y + 0.4, z, 0.78, 0.55, 1.2, 0xc7951e, 0.5);
    this.box(x, y + 0.85, z + 0.2, 0.5, 0.35, 0.4, DARK);
    for (const dx of [-0.43, 0.43]) for (const dz of [-0.4, 0.4]) {
      const wheel = this.assets.cylinder(this.solidTarget, x + dx, y + 0.25, z + dz, 0.4, 0.16, 0x242d2d);
      wheel.rotation.z = Math.PI / 2;
    }
    for (const dx of [-0.3, 0.3]) {
      this.box(x + dx, y + 1.15, z - 0.42, 0.055, 1.45, 0.055, DARK, 0.6);
      this.box(x + dx, y + 1.2, z + 0.45, 0.04, 1.35, 0.04, DARK, 0.6);
      this.box(x + dx, y + 0.15, z - 1.0, 0.12, 0.06, 0.9, 0x85877a, 0.7);
    }
    this.box(x, y + 1.94, z, 0.85, 0.08, 1.15, 0xc7951e, 0.5);
  }

  private shipStand(x: number, z: number): void {
    this.box(x, FLOOR + 0.06, z, 0.62, 0.12, 0.65, 0xb88b25, 0.5);
    for (const side of [-1, 1]) this.beam(new THREE.Vector3(x, FLOOR + 0.12, z + side * 0.27), new THREE.Vector3(x, HULL_BILGE_Y - 0.04, z), 0.065);
    this.box(x, HULL_BILGE_Y - 0.04, z, 0.4, 0.08, 0.28, 0x4d4536);
  }

  dispose(): void {
    this.assets.clear(this.solids);
    this.assets.clear(this.lights);
    this.assets.clear(this.hangar);
    this.materials.dispose();
    this.root.removeFromParent();
  }
}
