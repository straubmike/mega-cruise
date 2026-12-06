import * as THREE from 'three';
import { ThreeAssets } from '@/systems/ThreeAssets';
import { PARK_SCALE, ParkPoolConnection, parkPoint } from '@/systems/WaterslideLayout';

export const POOL_WATER_Y = 0.16;
const EDGES = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const;
type Cell = { x: number; y: number };

/** Smooth marine basins of any painted shape, with coping only on exposed edges. */
export class PoolModels {
  constructor(private readonly a: ThreeAssets) {}

  buildZone(parent: THREE.Group, cells: readonly Cell[], connections: readonly ParkPoolConnection[] = []): void {
    if (!cells.length) return;
    const group = new THREE.Group();
    group.name = 'pool-basin';
    group.userData.tileCount = cells.length;
    parent.add(group);
    const occupied = new Set(cells.map(c => `${c.x},${c.y}`));
    const liner = this.liner(), water = this.water();
    const floor = this.a.geometry('pool/floor', () => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2));
    let ladder: { x: number; z: number; dx: number; dz: number } | undefined;
    for (const cell of cells) {
      const bottom = new THREE.Mesh(floor, liner);
      bottom.name = 'pool-basin-floor';
      bottom.position.set(cell.x, 0.04, cell.y);
      bottom.receiveShadow = true;
      group.add(bottom);
      const surface = new THREE.Mesh(floor, water);
      surface.name = 'pool-water';
      surface.position.set(cell.x, POOL_WATER_Y, cell.y);
      surface.receiveShadow = true;
      surface.renderOrder = 1;
      group.add(surface);
      EDGES.forEach(([dx, dz], edge) => {
        if (occupied.has(`${cell.x + dx},${cell.y + dz}`)) return;
        const horizontal = dz !== 0, cx = cell.x + dx * 0.5, cz = cell.y + dz * 0.5;
        let spans = [[-0.5, 0.5]];
        for (const connection of connections) {
          if (connection.edge !== edge) continue;
          for (const mouth of connection.mouths) {
            if (Math.abs((horizontal ? mouth.z - cz : mouth.x - cx)) > 0.001) continue;
            const offset = horizontal ? mouth.x - cx : mouth.z - cz, half = 0.155 * PARK_SCALE;
            spans = spans.flatMap(([from, to]) => [
              [from, Math.min(to, offset - half)], [Math.max(from, offset + half), to],
            ].filter(([a, b]) => b - a > 0.001));
          }
        }
        for (const [from, to] of spans) {
          const middle = (from + to) / 2, length = to - from;
          const x = cx - dx * 0.045 + (horizontal ? middle : 0);
          const z = cz - dz * 0.045 + (horizontal ? 0 : middle);
          const wall = this.a.box(group, x, 0.105, z, horizontal ? length : 0.075, 0.13,
            horizontal ? 0.075 : length, 0x9ddadd);
          wall.material = this.a.surface('pool/shell', () => new THREE.MeshPhysicalMaterial({
            color: 0xb3dce3, roughness: 0.25, clearcoat: 0.8, clearcoatRoughness: 0.14,
          }));
          const coping = this.a.box(group, x, 0.193, z, horizontal ? length : 0.09, 0.045,
            horizontal ? 0.09 : length, 0xf1ecda);
          coping.material = this.a.surface('pool/coping', () => new THREE.MeshPhysicalMaterial({
            color: 0xf1ecda, roughness: 0.48, clearcoat: 0.25,
          }));
          coping.name = 'pool-coping';
        }
        if (!ladder && spans.some(([from, to]) => to - from > 0.4)) ladder = { x: cx - dx * 0.025, z: cz - dz * 0.025, dx, dz };
      });
    }
    if (connections.length) {
      for (const connection of connections) {
        const p = parkPoint(connection.park, [3 / PARK_SCALE, 0, 1.43]);
        const [dx, dz] = EDGES[connection.edge];
        this.ladder(group, p.x, p.z, dx, dz);
      }
    } else if (ladder) this.ladder(group, ladder.x, ladder.z, ladder.dx, ladder.dz);
  }

  private ladder(parent: THREE.Group, x: number, z: number, dx: number, dz: number): void {
    const group = new THREE.Group();
    group.name = 'pool-ladder';
    group.position.set(x, 0, z);
    group.rotation.y = Math.atan2(dx, dz);
    parent.add(group);
    const chrome = this.a.surface('pool/ladder', () => new THREE.MeshStandardMaterial({
      color: 0xcadce1, metalness: 0.85, roughness: 0.23,
    }));
    const tube = (points: THREE.Vector3[], radius: number, key: string) => {
      const geometry = this.a.geometry(`pool/ladder/${key}`, () =>
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 20, radius, 8, false));
      const mesh = new THREE.Mesh(geometry, chrome);
      mesh.castShadow = mesh.receiveShadow = true;
      group.add(mesh);
    };
    for (const side of [-1, 1]) tube([
      new THREE.Vector3(side * 0.13, 0.065, -0.18), new THREE.Vector3(side * 0.13, 0.33, -0.16),
      new THREE.Vector3(side * 0.13, 0.39, -0.06), new THREE.Vector3(side * 0.13, 0.215, 0),
    ], 0.012, `rail/${side}`);
    for (let step = 0; step < 3; step++) {
      const tread = this.a.box(group, 0, 0.075 + step * 0.06, -0.17, 0.25, 0.016, 0.07, 0xdde7e5, 0.6);
      tread.name = 'pool-ladder-tread';
    }
  }

  private liner(): THREE.MeshStandardMaterial {
    const time = this.a.visualTime;
    return this.a.surface('pool/liner', () => {
      const material = new THREE.MeshPhysicalMaterial({ color: 0x368fae,
        roughness: 0.3, clearcoat: 0.8, clearcoatRoughness: 0.16 });
      material.userData.waterslideTime = time;
      material.onBeforeCompile = shader => {
        shader.uniforms.uBasinTime = time;
        shader.vertexShader = `varying vec2 vBasinPoint;\n${shader.vertexShader}`.replace(
          '#include <begin_vertex>', '#include <begin_vertex>\nvBasinPoint = (modelMatrix * vec4(position, 1.0)).xz;');
        shader.fragmentShader = `uniform float uBasinTime; varying vec2 vBasinPoint;\n${shader.fragmentShader}`
          .replace('#include <color_fragment>', `#include <color_fragment>
            vec2 q = vBasinPoint * 7.0;
            q += vec2(sin(q.y + uBasinTime * 0.6), cos(q.x * 0.8 - uBasinTime * 0.4)) * 0.6;
            float light = pow(1.0 - abs(sin(q.x + sin(q.y * 1.3))
              * cos(q.y * 1.1 + sin(q.x * 0.7))), 16.0);
            diffuseColor.rgb += vec3(0.08, 0.15, 0.16) * light;`);
      };
      material.customProgramCacheKey = () => 'pool-liner-v1';
      return material;
    });
  }

  private water(): THREE.MeshStandardMaterial {
    const time = this.a.visualTime;
    return this.a.surface('pool/water', () => {
      const material = new THREE.MeshPhysicalMaterial({ color: 0x36bdd9, roughness: 0.11,
        ior: 1.333, clearcoat: 1, clearcoatRoughness: 0.08, envMapIntensity: 1.3,
        transparent: true, opacity: 0.58, depthWrite: false });
      material.userData.waterslideTime = time;
      material.userData.renderOrder = 1;
      material.onBeforeCompile = shader => {
        shader.uniforms.uPoolTime = time;
        shader.vertexShader = `varying vec2 vPoolPoint;\n${shader.vertexShader}`.replace(
          '#include <begin_vertex>', '#include <begin_vertex>\nvPoolPoint = (modelMatrix * vec4(position, 1.0)).xz;');
        shader.fragmentShader = `uniform float uPoolTime; varying vec2 vPoolPoint;\n${shader.fragmentShader}`
          .replace('#include <color_fragment>', `#include <color_fragment>
            vec2 p = vPoolPoint * 9.0;
            float ripple = sin(p.x + sin(p.y * 0.73 + uPoolTime) + uPoolTime * 1.3)
              * sin(p.y - sin(p.x * 0.61 - uPoolTime * 0.8));
            float caustic = pow(1.0 - abs(ripple), 12.0);
            diffuseColor.rgb += vec3(0.07, 0.12, 0.12) * caustic;
            diffuseColor.a += caustic * 0.08;`)
          .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
            vec3 poolTangent = normalize(dFdx(-vViewPosition) + vec3(1e-10));
            vec3 poolAcross = normalize(dFdy(-vViewPosition) + vec3(1e-10));
            normal = normalize(normal + poolTangent * ripple * 0.055
              + poolAcross * cos(p.x * 0.8 + p.y + uPoolTime) * 0.04);
            nonPerturbedNormal = normal;`);
      };
      material.customProgramCacheKey = () => 'pool-water-v1';
      return material;
    });
  }
}
