import * as THREE from 'three';
import { PlacementRotation } from '@/sim/types';
import { ThreeAssets } from '@/systems/ThreeAssets';
import { WaterslideWater } from '@/systems/WaterslideWater';
import { WaterslideFinish, WaterslideMaterials } from '@/systems/WaterslideMaterials';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { PARK_SCALE, PARK_SLIDES, PARK_STAIRS, PARK_TUBE_WINDOWS, parkRunoutEnd, parkSlideCurve, parkTransform } from '@/systems/WaterslideLayout';
import { ChangingRoomModels } from '@/systems/ChangingRoomModels';

type Point = [number, number, number];
interface FlumeMouth {
  center: THREE.Vector3;
  side: THREE.Vector3;
  down: THREE.Vector3;
  ring: THREE.Vector3[];
}

/** One complete outdoor attraction, shared by the built park and its construction ghost. */
export class WaterslideModels {
  private readonly water: WaterslideWater;
  private readonly finishes: WaterslideMaterials;
  constructor(private readonly a: ThreeAssets) {
    this.water = new WaterslideWater(a);
    this.finishes = new WaterslideMaterials(a);
  }

  buildZone(parent: THREE.Group, cells: readonly { x: number; y: number }[], rotation: PlacementRotation, connected = false): void {
    if (!cells.length) return;
    const transform = parkTransform({ cells: [...cells], rotation });
    const group = new THREE.Group();
    group.name = 'waterslide-park';
    group.position.set(transform.x, 0.03, transform.z);
    group.rotation.y = transform.angle;
    group.scale.setScalar(PARK_SCALE);
    parent.add(group);
    group.userData.poolConnected = connected;
    this.build(group, connected);
  }

  build(parent: THREE.Group, connected = false): void {
    const a = this.a;
    const orange = 0xf5a029, steel = 0xf8efd8, teal = 0x168c9c;
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, color: number, finish: WaterslideFinish = 'powdercoat') => {
      const geometry = a.geometry(`waterslide/box/${w}/${h}/${d}`, () =>
        new RoundedBoxGeometry(w, h, d, 2, Math.min(0.008, w * 0.2, h * 0.2, d * 0.2)));
      const mesh = new THREE.Mesh(geometry, this.finishes.finish(finish, color));
      mesh.position.set(x, y, z); mesh.castShadow = mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };
    const patch = (x: number, y: number, z: number, w: number, d: number, material: THREE.Material) => {
      const mesh = new THREE.Mesh(a.planeGeometry, material);
      mesh.position.set(x, y, z); mesh.rotation.x = -Math.PI / 2; mesh.scale.set(w, d, 1);
      mesh.receiveShadow = true; parent.add(mesh);
      return mesh;
    };
    const shaft = a.geometry('waterslide/shaft', () => new THREE.CylinderGeometry(0.5, 0.5, 1, 20));
    const post = (x: number, z: number, height: number) => {
      const column = new THREE.Mesh(shaft, this.finishes.finish('powdercoat', orange));
      column.position.set(x, height / 2 + 0.05, z); column.scale.set(0.055, height, 0.055);
      column.castShadow = column.receiveShadow = true; parent.add(column);
      box(x, 0.075, z, 0.15, 0.05, 0.15, steel);
      patch(x, 0.082, z, 0.32, 0.32, this.finishes.contact());
      const bolt = a.geometry('waterslide/anchor-bolt', () => new THREE.CylinderGeometry(0.009, 0.009, 0.012, 6));
      for (const dx of [-0.047, 0.047]) for (const dz of [-0.047, 0.047]) {
        const fastener = new THREE.Mesh(bolt, this.finishes.finish('steel', 0xc1cece));
        fastener.position.set(x + dx, 0.106, z + dz); fastener.castShadow = true; parent.add(fastener);
      }
    };
    const beam = (from: Point, to: Point, radius = 0.018, color = steel) => {
      const start = new THREE.Vector3(...from), end = new THREE.Vector3(...to);
      const midpoint = start.clone().add(end).multiplyScalar(0.5);
      const mesh = new THREE.Mesh(shaft, this.finishes.finish('powdercoat', color));
      mesh.position.copy(midpoint); mesh.scale.set(radius * 2, start.distanceTo(end), radius * 2);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), end.sub(start).normalize());
      mesh.castShadow = mesh.receiveShadow = true; parent.add(mesh);
    };

    // Raised non-slip pad, drains, and a compact switchback stair/launch tower.
    box(0, 0.045, 0, 4.10, 0.07, 3.36, 0xe8dfc5, 'deck');
    for (const z of [-1.28, 1.28]) {
      box(0, 0.084, z, 3.55, 0.012, 0.065, 0x7faaa7);
      for (let x = -1.65; x <= 1.65; x += 0.15) box(x, 0.092, z, 0.015, 0.008, 0.06, 0x426f71, 'steel');
    }
    new ChangingRoomModels(a).buildPark(parent);
    const stairs = PARK_STAIRS, towerLeft = -1.80, towerRight = -0.75;
    for (const x of [towerLeft, towerRight]) for (const z of [-1.20, -0.28]) post(x, z, 2.53);
    for (let level = 0; level < 5; level++) {
      const y = 0.52 + level * 0.48;
      // Alternating landings leave genuine stair openings instead of solid floor slabs.
      box(-1.275, y, level % 2 ? stairs.back : stairs.front, 1.11, 0.045, 0.24, teal);
      if (level >= 3) box(stairs.rightWalk, y, -0.74, 0.18, 0.045, 0.8, teal);
      if (level === 1) box(stairs.leftWalk, y, -0.74, 0.18, 0.045, 0.8, teal);
      for (const z of [-1.20, -0.28]) {
        const gate = z === -0.28 ? level === 1 ? stairs.left : level === 2 ? stairs.right : null : null;
        const spans = gate === null ? [[towerLeft, towerRight]] : [[towerLeft, gate - 0.14], [gate + 0.14, towerRight]];
        for (const [from, to] of spans) {
          for (const x of [from, to]) beam([x, y + 0.04, z], [x, y + 0.31, z], 0.009);
          for (const height of [0.17, 0.31]) beam([from, y + height, z], [to, y + height, z], height === 0.31 ? 0.018 : 0.009);
          box((from + to) / 2, y + 0.065, z, to - from, 0.07, 0.012, teal);
        }
      }
      beam([towerLeft, y + 0.31, -1.20], [towerLeft, y + 0.31, -0.28]);
      const sideGate = level === 3 ? -0.55 : level === 4 ? -0.91 : null;
      for (const [from, to] of sideGate === null ? [[-1.20, -0.28]] : [[-1.20, sideGate - 0.14], [sideGate + 0.14, -0.28]])
        beam([towerRight, y + 0.31, from], [towerRight, y + 0.31, to]);
      const light = box(-1.275, y + 0.031, level % 2 ? -0.995 : -0.275, 0.85, 0.008, 0.012, teal);
      light.material = this.finishes.light;
    }
    for (let flight = 0; flight < 5; flight++) {
      const reverse = flight % 2 === 1;
      const x = reverse ? stairs.right : stairs.left;
      for (let step = 0; step < 6; step++) {
        const z = reverse ? -0.49 - step * 0.1 : -1.02 + step * 0.1;
        box(x, 0.12 + flight * 0.48 + step * 0.08, z, 0.24, 0.035, 0.12, steel);
        patch(x, 0.139 + flight * 0.48 + step * 0.08, z + (reverse ? -0.035 : 0.035), 0.22, 0.022, this.finishes.finish('rubber', 0x28464b));
        if (step % 2 === 0) for (const dx of [-0.14, 0.14])
          beam([x + dx, 0.12 + flight * 0.48 + step * 0.08, z], [x + dx, 0.4 + flight * 0.48 + step * 0.08, z], 0.007);
      }
      const startZ = reverse ? -0.43 : -1.08, endZ = reverse ? -1.03 : -0.48;
      for (const dx of [-0.14, 0.14]) {
        beam([x + dx, 0.12 + flight * 0.48, startZ], [x + dx, 0.6 + flight * 0.48, endZ], 0.012, teal);
        beam([x + dx, 0.38 + flight * 0.48, startZ], [x + dx, 0.86 + flight * 0.48, endZ], 0.012);
      }
    }
    // Four small peaked canopy panels echo the bright resort structure in the reference.
    for (let i = 0; i < 4; i++) {
      const panel = box(-1.695 + i * 0.28, 3.08, -0.74, 0.29, 0.06, 1.08, i % 2 ? teal : 0xffd447);
      panel.rotation.z = i < 2 ? 0.16 : -0.16;
    }
    for (const x of [towerLeft, towerRight]) for (const z of [-1.20, -0.28])
      beam([x, 2.48, z], [x, 3.08, z], 0.013);
    box(-1.275, 2.92, -0.265, 0.9, 0.21, 0.03, 0x143c4b);
    this.finishes.sign(parent, 0, -1.275, 2.92, -0.247, 0.87, 0.19);
    for (const [index, y, z] of [[1, 2.6, -0.91], [2, 2.12, -0.55]])
      this.finishes.sign(parent, index, -0.708, y, z, 0.19, 0.09, Math.PI / 2);
    this.finishes.sign(parent, 3, stairs.right, 1.63, -0.25, 0.22, 0.1);
    this.finishes.sign(parent, 4, stairs.left, 1.16, -0.25, 0.22, 0.1);
    for (const slide of PARK_SLIDES) this.slide(parent, slide.id, slide.points, slide.color, slide.collar, !slide.enclosed);

    // Orange supports and cross-bracing give the looping tubes a readable structure.
    for (const [x, z, height] of [[0.8, -0.45, 2], [-0.65, 0.1, 1.43], [1.4, 0.65, 1.42], [0.4, -1.2, 1.1]]) {
      post(x, z, height);
      beam([x - 0.18, height, z], [x + 0.18, height, z], 0.025, orange);
    }
    beam([0.8, 0.12, -0.45], [1.4, 1.3, 0.65], 0.015, orange);
    beam([1.4, 0.12, 0.65], [0.8, 1.4, -0.45], 0.015, orange);

    // Separate U-shaped splash runouts: open lips, turquoise water and white foam.
    for (let index = 0; index < PARK_SLIDES.length; index++) {
      const slide = PARK_SLIDES[index], start = slide.points[slide.points.length - 1][0], end = parkRunoutEnd(index, connected), z = slide.exitZ, color = slide.color;
      const outlet = connected && index < 3;
      const mouth = slide.enclosed
        ? (parent.getObjectByName(`waterslide-${slide.id}`) as THREE.Mesh<THREE.TubeGeometry>).geometry : undefined;
      const flowOffset = parkSlideCurve(index).getLength();
      this.slide(parent, `runout-${index}${outlet ? '-pool' : ''}`, [[start, 0.22, z], [(start + end) / 2, 0.22, z], [end, 0.22, z]], color, color, true, mouth, flowOffset);
      if (!outlet) box(end + 0.03, 0.21, z, 0.045, 0.22, 0.26, steel).name = `waterslide-end-block-${index}`;
      patch((start + end) / 2, 0.084, z, 0.65, 0.42, this.finishes.contact(true));
      this.water.splash(parent, start, end, z, index, outlet, flowOffset);
    }
    // A life ring and shower beside the stair entrance complete the deck-level detail.
    const ring = new THREE.Mesh(a.geometry('waterslide-life-ring', () => new THREE.TorusGeometry(0.08, 0.022, 10, 32)), this.finishes.finish('rubber', 0xff7950));
    ring.position.set(-1.806, 0.45, -0.52);
    ring.rotation.y = Math.PI / 2;
    parent.add(ring);
    for (let i = 0; i < 4; i++) {
      const band = new THREE.Mesh(a.geometry('waterslide/life-ring-band', () => new THREE.TorusGeometry(0.08, 0.023, 8, 6, 0.35)), this.finishes.finish('rubber', 0xf8efd8));
      band.position.copy(ring.position); band.rotation.set(0, Math.PI / 2, i * Math.PI / 2); parent.add(band);
    }
    beam([-0.69, 0.1, 1.53], [-0.69, 0.68, 1.53], 0.012);
    beam([-0.69, 0.68, 1.53], [-0.53, 0.68, 1.53], 0.012);
    box(-0.53, 0.67, 1.53, 0.09, 0.025, 0.08, steel);
    patch(-0.60, 0.085, 1.53, 0.28, 0.24, this.finishes.finish('rubber', 0x28464b));
    this.finishes.sign(parent, 7, -0.76, 0.57, 1.53, 0.24, 0.1, -Math.PI / 2);
    // A service cabinet, access panel, hose and valve make the water system legible up close.
    box(1.58, 0.24, -0.43, 0.24, 0.3, 0.31, steel);
    box(1.58, 0.245, -0.267, 0.2, 0.25, 0.012, 0x143c4b);
    this.finishes.sign(parent, 5, 1.58, 0.28, -0.259, 0.18, 0.09);
    for (let i = 0; i < 4; i++) box(1.58, 0.13 + i * 0.022, -0.256, 0.13, 0.007, 0.01, 0x426f71, 'steel');
    beam([1.6, 0.13, -0.6], [1.6, 0.13, -0.82], 0.018, teal);
    beam([1.6, 0.13, -0.7], [1.6, 0.2, -0.7], 0.008, steel);
    const valve = new THREE.Mesh(a.geometry('waterslide/valve-wheel', () => new THREE.TorusGeometry(0.035, 0.006, 6, 16)), this.finishes.finish('powdercoat', 0xf5a029));
    valve.position.set(1.6, 0.2, -0.7); valve.rotation.x = Math.PI / 2; parent.add(valve);
  }

  private slide(parent: THREE.Group, name: string, points: Point[], color: number, collarColor: number, open: boolean, tubeMouth?: THREE.TubeGeometry, flowOffset = 0): void {
    const a = this.a, radius = 0.13;
    const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)), false, 'centripetal');
    const segments = name.startsWith('runout') ? 16 : 224;
    const mouth = tubeMouth ? this.flumeMouth(tubeMouth) : undefined;
    const material = this.finishes.finish('fiberglass', color);
    const geometry = a.geometry(`waterslide/${name}`, () => open
      ? this.flumeGeometry(curve, segments, radius, mouth)
      : this.tubeGeometry(curve, segments, radius, false));
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `waterslide-${name}`;
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);

    if (!open) {
      const windows = new THREE.Mesh(a.geometry(`waterslide/${name}/windows`, () =>
        this.tubeGeometry(curve, segments, radius, true)), this.finishes.viewingTube());
      windows.name = `waterslide-${name}-windows`;
      windows.receiveShadow = true;
      windows.renderOrder = 4;
      parent.add(windows);
      const collars = a.geometry('waterslide-collar', () => new THREE.TorusGeometry(radius + 0.004, 0.006, 6, 24));
      for (let i = 0; i <= 24; i++) {
        const t = i / 24;
        const ring = new THREE.Mesh(collars, this.finishes.finish('fiberglass', collarColor));
        ring.position.copy(curve.getPointAt(t));
        ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), curve.getTangentAt(t));
        ring.castShadow = true;
        parent.add(ring);
        if (i % 6 === 0) for (let bolt = 0; bolt < 4; bolt++) {
          const angle = bolt * Math.PI / 2;
          const position = new THREE.Vector3(Math.cos(angle) * 0.137, Math.sin(angle) * 0.137, 0).applyQuaternion(ring.quaternion).add(ring.position);
          const cap = new THREE.Mesh(a.geometry('waterslide/flange-bolt', () => new THREE.SphereGeometry(0.006, 6, 4)), this.finishes.finish('steel', 0xc1cece));
          cap.position.copy(position); parent.add(cap);
        }
      }
    } else {
      // Rounded rolled lips give the open fiberglass a real edge thickness.
      for (const direction of [-1, 1]) {
        const lip = a.geometry(`waterslide/${name}/lip/${direction}`, () => {
          if (mouth) {
            const vertices = geometry.getAttribute('position'), width = mouth.ring.length;
            const edge = direction < 0 ? 0 : width - 1;
            const points = Array.from({ length: segments + 1 }, (_, i) =>
              new THREE.Vector3().fromBufferAttribute(vertices, i * width + edge));
            return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), segments, 0.007, 6, false);
          }
          const points = curve.getSpacedPoints(name.startsWith('runout') ? 12 : 64).map((p, index, all) => {
            const tangent = curve.getTangentAt(index / (all.length - 1));
            return p.add(new THREE.Vector3(-tangent.z, 0, tangent.x).normalize().multiplyScalar(radius * direction)).add(new THREE.Vector3(0, 0.018, 0));
          });
          return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), points.length - 1, 0.007, 6, false);
        });
        const edge = new THREE.Mesh(lip, material); edge.castShadow = edge.receiveShadow = true; parent.add(edge);
      }
    }
    const water = a.geometry(`waterslide/${name}/water`, () =>
      this.waterGeometry(curve, segments, radius, { mouth, enclosed: !open, flowOffset }));
    const ribbon = new THREE.Mesh(water, this.water.surface());
    ribbon.name = `waterslide-${name}-water`;
    ribbon.receiveShadow = true;
    parent.add(ribbon);
  }

  /** Complementary index sets share the same tube rings at every clear/opaque join. */
  private tubeGeometry(curve: THREE.Curve<THREE.Vector3>, segments: number, radius: number, clear: boolean): THREE.TubeGeometry {
    const geometry = new THREE.TubeGeometry(curve, segments, radius, 24, false);
    const indices = geometry.index!.array, selected: number[] = [], perRing = 24 * 6;
    for (let segment = 0; segment < segments; segment++) {
      const viewing = PARK_TUBE_WINDOWS.some(([start, end]) => segment >= Math.round(start * segments) && segment < Math.round(end * segments));
      if (viewing !== clear) continue;
      for (let i = segment * perRing; i < (segment + 1) * perRing; i++) selected.push(indices[i]);
    }
    geometry.setIndex(selected);
    return geometry;
  }

  /** Reuse the tube's actual lower rim, including its tilted plane and polygon edges. */
  private flumeMouth(tube: THREE.TubeGeometry): FlumeMouth {
    const path = tube.parameters.path, center = path.getPointAt(1), tangent = path.getTangentAt(1);
    const side = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();
    const down = new THREE.Vector3().crossVectors(tangent, side).normalize();
    const vertices = tube.getAttribute('position'), count = tube.parameters.radialSegments;
    const offset = vertices.count - count - 1;
    const rim = Array.from({ length: count }, (_, j) => {
      const point = new THREE.Vector3().fromBufferAttribute(vertices, offset + j), relative = point.clone().sub(center);
      let angle = Math.atan2(relative.dot(down), relative.dot(side));
      if (angle < -0.15) angle += Math.PI * 2;
      return { point, angle };
    }).filter(p => p.angle <= Math.PI + 0.15).sort((a, b) => a.angle - b.angle);
    return { center, side, down, ring: rim.map(p => p.point) };
  }

  private flumeGeometry(curve: THREE.Curve<THREE.Vector3>, segments: number, radius: number, mouth?: FlumeMouth): THREE.BufferGeometry {
    const positions: number[] = [], uv: number[] = [], indices: number[] = [], sides = mouth ? mouth.ring.length - 1 : 24;
    const length = curve.getLength();
    for (let i = 0; i <= segments; i++) {
      const t = i / segments, p = curve.getPointAt(t), tangent = curve.getTangentAt(t);
      const side = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();
      const blend = THREE.MathUtils.smoothstep(t * length, 0, 0.25);
      for (let j = 0; j <= sides; j++) {
        const angle = -0.15 + j / sides * (Math.PI + 0.3);
        const point = new THREE.Vector3(p.x + side.x * radius * Math.cos(angle), p.y - radius * Math.sin(angle), p.z + side.z * radius * Math.cos(angle));
        if (mouth) point.copy(mouth.ring[j].clone().sub(mouth.center).add(p).lerp(point.clone(), blend));
        positions.push(point.x, point.y, point.z);
        uv.push(t * 8, j / sides);
        if (i < segments && j < sides) {
          const start = i * (sides + 1) + j;
          indices.push(start, start + sides + 1, start + 1, start + 1, start + sides + 1, start + sides + 2);
        }
      }
    }
    return this.geometry(positions, uv, indices);
  }

  private waterGeometry(curve: THREE.Curve<THREE.Vector3>, segments: number, radius: number,
    { mouth, enclosed, flowOffset }: { mouth?: FlumeMouth; enclosed: boolean; flowOffset: number }): THREE.BufferGeometry {
    const positions: number[] = [], uv: number[] = [], indices: number[] = [];
    const length = curve.getLength(), across = 6;
    for (let i = 0; i <= segments; i++) {
      const t = i / segments, p = curve.getPointAt(t), tangent = curve.getTangentAt(t);
      const side = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();
      // Keep the stream in the tube's lower cross-section as the chute banks and descends.
      const down = enclosed ? new THREE.Vector3().crossVectors(tangent, side).normalize() : new THREE.Vector3(0, -1, 0);
      for (let j = 0; j <= across; j++) {
        const lateral = j / across * 2 - 1;
        const point = p.clone().addScaledVector(side, radius * 0.65 * lateral).addScaledVector(down, radius * 0.74);
        if (mouth) point.copy(p.clone().addScaledVector(mouth.side, radius * 0.65 * lateral)
          .addScaledVector(mouth.down, radius * 0.74).lerp(point.clone(), THREE.MathUtils.smoothstep(t * length, 0, 0.25)));
        positions.push(point.x, point.y, point.z);
        uv.push(flowOffset + t * length, j / across);
        if (i < segments && j < across) {
          const start = i * (across + 1) + j;
          indices.push(start, start + across + 1, start + 1, start + 1, start + across + 1, start + across + 2);
        }
      }
    }
    return this.geometry(positions, uv, indices);
  }

  private geometry(positions: number[], uv: number[], indices: number[]): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
  }
}
