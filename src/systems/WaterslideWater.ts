import * as THREE from 'three';
import { ThreeAssets } from '@/systems/ThreeAssets';

/** GPU flow and spray survive static room batching, rotation, and blueprint previews. */
export class WaterslideWater {
  constructor(private readonly assets: ThreeAssets) {}

  surface(): THREE.MeshStandardMaterial {
    const time = this.assets.visualTime;
    return this.assets.surface('waterslide/water', () => {
      const material = new THREE.MeshPhysicalMaterial({
        color: 0x52cbd5, roughness: 0.1, metalness: 0, side: THREE.DoubleSide,
        ior: 1.333, clearcoat: 1, clearcoatRoughness: 0.09, envMapIntensity: 1.6,
        transparent: true, opacity: 0.92, depthWrite: false,
        emissive: 0x07353b, emissiveIntensity: 0.08,
      });
      material.userData.waterslideTime = time;
      material.userData.maxVertexDisplacement = 0.0035;
      material.onBeforeCompile = shader => {
        shader.uniforms.uSlideTime = time;
        shader.vertexShader = `uniform float uSlideTime; varying vec2 vSlideUv;\n${shader.vertexShader}`
          .replace('#include <begin_vertex>', `#include <begin_vertex>
            vSlideUv = uv;
            transformed.y += 0.0025 * (sin(uv.x * 40.0 - uSlideTime * 11.0)
              + 0.35 * sin(uv.x * 73.0 - uSlideTime * 18.0 + uv.y * 5.0)) * sin(uv.y * 3.141593);`);
        shader.fragmentShader = `uniform float uSlideTime; varying vec2 vSlideUv;
          float slideHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          float slideNoise(vec2 p) {
            vec2 cell = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
            return mix(mix(slideHash(cell), slideHash(cell + vec2(1, 0)), f.x),
              mix(slideHash(cell + vec2(0, 1)), slideHash(cell + vec2(1, 1)), f.x), f.y);
          }
          ${shader.fragmentShader}`
          .replace('#include <color_fragment>', `#include <color_fragment>
            // UV.x follows distance down the channel, so every slide flows downhill.
            vec2 flow = vec2(vSlideUv.x - uSlideTime * 0.85, vSlideUv.y);
            vec2 fluid = vec2(flow.x * 8.0, flow.y * 2.5);
            float coarse = slideNoise(fluid + vec2(0, sin(flow.x * 4.0) * 0.3));
            float fine = slideNoise(fluid * 3.1 + vec2(3.2, 7.1));
            float ripple = 0.5 + 0.5 * sin(flow.x * 37.0 + coarse * 4.0);
            float edges = smoothstep(0.29, 0.49, abs(flow.y - 0.5));
            float slideFoam = smoothstep(0.62, 0.83, coarse * 0.7 + fine * 0.3);
            slideFoam = max(slideFoam, edges * (0.16 + 0.25 * fine));
            float caustic = pow(0.5 + 0.5 * sin(flow.x * 27.0 + sin(flow.y * 19.0) * 2.0), 8.0);
            diffuseColor.rgb *= 0.7 + 0.3 * ripple;
            diffuseColor.rgb += vec3(0.015, 0.05, 0.05) * caustic;
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.85, 0.98, 1.0), slideFoam * 0.85);
            diffuseColor.a *= 0.87 + slideFoam * 0.13;`)
          .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
            roughnessFactor = mix(0.075, 0.29, slideFoam);`)
          .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
            // UV derivatives follow the curved channel after batching and quarter-turn rotation.
            vec3 slideDx = dFdx(-vViewPosition), slideDy = dFdy(-vViewPosition);
            vec2 slideUvDx = dFdx(vSlideUv), slideUvDy = dFdy(vSlideUv);
            vec3 slideTangent = normalize(slideDx * slideUvDy.y - slideDy * slideUvDx.y + vec3(1e-10));
            vec3 slideAcross = normalize(slideDy * slideUvDx.x - slideDx * slideUvDy.x + vec3(1e-10));
            float slope = 0.065 * cos(flow.x * 37.0 + coarse * 4.0) + 0.025 * cos(flow.x * 73.0 + flow.y * 5.0);
            normal = normalize(normal - slideTangent * slope - slideAcross * sin(flow.y * 19.0 + flow.x * 8.0) * 0.035);
            nonPerturbedNormal = normal;`);
      };
      material.customProgramCacheKey = () => 'waterslide-flow-v2';
      return material;
    });
  }

  splash(parent: THREE.Group, start: number, end: number, z: number, emitter: number, pool = false, flowOffset = 0): void {
    const a = this.assets, time = a.visualTime;
    // Extended and standalone outlets coexist in the shared geometry cache.
    const outletKey = `${emitter}${pool ? '/pool' : ''}`;
    const material = a.surface('waterslide/spray', () => {
      const finish = new THREE.MeshPhysicalMaterial({
        color: 0xbfeef4, roughness: 0.12, transparent: true, opacity: 0.78, depthWrite: false,
        ior: 1.333, clearcoat: 1, clearcoatRoughness: 0.12, envMapIntensity: 1.1,
      });
      finish.userData.waterslideTime = time;
      finish.userData.maxVertexDisplacement = 0.25;
      finish.userData.renderOrder = 3;
      finish.onBeforeCompile = shader => {
        shader.uniforms.uSlideTime = time;
        shader.vertexShader = `uniform float uSlideTime; attribute vec4 aSplash;
          varying vec3 vDropData; varying vec2 vDropUv;\n${shader.vertexShader}`
          .replace('#include <begin_vertex>', `#include <begin_vertex>
            float age = fract(uSlideTime * (1.15 + aSplash.y * 0.85) + aSplash.x);
            float angle = aSplash.y * 39.3 + aSplash.w;
            float height = mix(0.065, 0.19, aSplash.y);
            vDropData = vec3(age, aSplash.y, aSplash.z); vDropUv = uv;
            // Different lifetimes and sizes break up the jet into ballistic spray and mist.
            transformed.y += 4.0 * height * age * (1.0 - age);
            transformed.xz += vec2(cos(angle), sin(angle)) * age * mix(0.025, 0.075, aSplash.y);`);
        shader.fragmentShader = `varying vec3 vDropData; varying vec2 vDropUv;\n${shader.fragmentShader}`
          .replace('#include <color_fragment>', `#include <color_fragment>
            float envelope = smoothstep(0.0, 0.08, vDropData.x) * (1.0 - smoothstep(0.55, 1.0, vDropData.x));
            float mist = step(1.5, vDropData.z);
            float softness = pow(max(0.0, sin(vDropUv.y * 3.141593)), mix(0.15, 1.1, mist));
            diffuseColor.a *= envelope * softness * mix(0.83, 0.18, mist);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.94, 0.99, 1.0), mist * 0.65);`);
      };
      finish.customProgramCacheKey = () => 'waterslide-spray-v2';
      return finish;
    });
    // A coherent jet connects the tube mouth to the churn before the spray separates.
    const jet = this.patch(`jet/${outletKey}`, 16, 6, (u, v) => [
      THREE.MathUtils.lerp(start, end, u * 0.87), 0.126 + Math.sin(u * Math.PI) * 0.026,
      z + (v * 2 - 1) * (0.048 + u * 0.025),
    ], (end - start) * 0.87, flowOffset);
    parent.add(new THREE.Mesh(jet, this.surface()));

    // Thin, irregular sheets curl back from the impact and tear into the fine spray.
    for (let fan = 0; fan < 3; fan++) {
      const sheet = this.patch(`sheet/${outletKey}/${fan}`, 12, 6, (u, v) => {
        const across = u * 2 - 1, spread = 0.027 + v * 0.055;
        return [end - 0.085 - Math.sin(v * Math.PI * 0.75) * (0.025 + fan * 0.012) + across * 0.018,
          0.13 + Math.sin(v * Math.PI * 0.72) * (0.10 + fan * 0.03) * (1 - Math.abs(across) * 0.35),
          z + across * spread + (fan - 1) * 0.023];
      });
      this.splashData(sheet, (fan * 0.31 + emitter * 0.17) % 1, fan / 3, 0, emitter);
      const splashSheet = new THREE.Mesh(sheet, this.sheetMaterial());
      splashSheet.renderOrder = 2; parent.add(splashSheet);
    }

    const foam = this.patch(`foam/${outletKey}`, 10, 6, (u, v) => [
      THREE.MathUtils.lerp(start + 0.045, end - 0.012, u), 0.154, z + (v * 2 - 1) * 0.079,
    ]);
    this.splashData(foam, emitter * 0.173, 0, 0, emitter);
    const froth = new THREE.Mesh(foam, this.foamMaterial());
    froth.renderOrder = 1; parent.add(froth);

    // Eight larger drops, twenty fine droplets and twelve faint mist motes per outlet.
    for (let i = 0; i < 40; i++) {
      const kind = i < 8 ? 0 : i < 28 ? 1 : 2;
      const seed = ((i + 1) * 0.371 + emitter * 0.53) % 1;
      const geometry = a.geometry(`waterslide/drop/${emitter}/${i}`, () => {
        const shape = new THREE.SphereGeometry(0.5, kind === 0 ? 8 : kind === 1 ? 6 : 4, kind === 0 ? 6 : kind === 1 ? 4 : 3);
        this.splashData(shape, ((i + 0.5) * 0.618034 + emitter * 0.173) % 1, seed, kind, emitter);
        return shape;
      });
      const drop = new THREE.Mesh(geometry, material);
      drop.position.set(THREE.MathUtils.lerp(start, end, 0.58 + seed * 0.25), 0.132, z + Math.sin(i * 2.4) * 0.027);
      const size = kind === 0 ? 0.009 + seed * 0.009 : kind === 1 ? 0.0035 + seed * 0.004 : 0.02 + seed * 0.018;
      drop.scale.set(size, size * (kind === 2 ? 1 : 1.5 + seed), size);
      drop.renderOrder = 3;
      parent.add(drop);
    }
  }

  private sheetMaterial(): THREE.MeshStandardMaterial {
    const time = this.assets.visualTime;
    return this.assets.surface('waterslide/splash-sheet', () => {
      const material = new THREE.MeshPhysicalMaterial({
        color: 0xb5e7ec, ior: 1.333, clearcoat: 1, clearcoatRoughness: 0.1, roughness: 0.12,
        transparent: true, opacity: 0.68, depthWrite: false, side: THREE.DoubleSide, envMapIntensity: 1.3,
      });
      material.userData.waterslideTime = time; material.userData.maxVertexDisplacement = 0.018;
      material.userData.renderOrder = 2;
      material.onBeforeCompile = shader => {
        shader.uniforms.uSlideTime = time;
        shader.vertexShader = `uniform float uSlideTime; attribute vec4 aSplash;
          varying vec2 vSplashUv; varying float vSplashSeed;\n${shader.vertexShader}`
          .replace('#include <begin_vertex>', `#include <begin_vertex>
            vSplashUv = uv; vSplashSeed = aSplash.x;
            transformed.y += sin(uSlideTime * 14.0 + aSplash.x * 6.283185 + uv.x * 11.0) * uv.y * 0.012;`);
        shader.fragmentShader = `uniform float uSlideTime; varying vec2 vSplashUv; varying float vSplashSeed;\n${shader.fragmentShader}`
          .replace('#include <color_fragment>', `#include <color_fragment>
            float tear = sin(vSplashUv.x * 39.0 + vSplashSeed * 17.0 + sin(vSplashUv.y * 19.0 - uSlideTime * 9.0) * 2.0);
            float film = 1.0 - smoothstep(0.48 + tear * 0.11, 0.96 + tear * 0.04, vSplashUv.y);
            float sides = smoothstep(0.0, 0.14, vSplashUv.x) * (1.0 - smoothstep(0.86, 1.0, vSplashUv.x));
            diffuseColor.a *= film * sides * (0.55 + 0.45 * sin(vSplashUv.y * 3.141593));
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.9, 0.98, 1.0), smoothstep(0.3, 0.95, vSplashUv.y) * 0.65);`);
      };
      material.customProgramCacheKey = () => 'waterslide-splash-sheet-v1';
      return material;
    });
  }

  private foamMaterial(): THREE.MeshStandardMaterial {
    const time = this.assets.visualTime;
    return this.assets.surface('waterslide/foam', () => {
      const material = new THREE.MeshStandardMaterial({
        color: 0xd9f6f3, roughness: 0.63, transparent: true, opacity: 0.86, depthWrite: false, side: THREE.DoubleSide,
      });
      material.userData.waterslideTime = time; material.userData.maxVertexDisplacement = 0.002;
      material.userData.renderOrder = 1;
      material.onBeforeCompile = shader => {
        shader.uniforms.uSlideTime = time;
        shader.vertexShader = `uniform float uSlideTime; attribute vec4 aSplash;
          varying vec2 vFoamUv; varying float vFoamSeed;\n${shader.vertexShader}`
          .replace('#include <begin_vertex>', `#include <begin_vertex>
            vFoamUv = uv; vFoamSeed = aSplash.x;
            transformed.y += sin(uv.x * 35.0 - uSlideTime * 13.0 + uv.y * 17.0) * 0.002;`);
        shader.fragmentShader = `uniform float uSlideTime; varying vec2 vFoamUv; varying float vFoamSeed;
          float foamHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          float foamNoise(vec2 p) {
            vec2 c = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
            return mix(mix(foamHash(c), foamHash(c + vec2(1, 0)), f.x),
              mix(foamHash(c + vec2(0, 1)), foamHash(c + vec2(1, 1)), f.x), f.y);
          }
          ${shader.fragmentShader}`
          .replace('#include <color_fragment>', `#include <color_fragment>
            vec2 flow = vec2(vFoamUv.x * 5.0 - uSlideTime * 2.4 + vFoamSeed * 9.0, vFoamUv.y * 3.0);
            float detail = foamNoise(flow * 3.0), broad = foamNoise(flow);
            float edge = sin(vFoamUv.x * 3.141593) * sin(vFoamUv.y * 3.141593);
            float froth = smoothstep(0.23, 0.64, broad * 0.6 + detail * 0.4);
            float ring = 0.5 + 0.5 * sin(length((vFoamUv - vec2(0.73, 0.5)) * vec2(1.0, 0.8)) * 55.0 - uSlideTime * 12.0);
            diffuseColor.a *= edge * max(froth, ring * 0.3) * smoothstep(0.0, 0.3, vFoamUv.x);
            diffuseColor.rgb *= 0.85 + detail * 0.15;`);
      };
      material.customProgramCacheKey = () => 'waterslide-foam-v1';
      return material;
    });
  }

  private splashData(geometry: THREE.BufferGeometry, phase: number, seed: number, kind: number, emitter: number): void {
    const data = new Float32Array(geometry.getAttribute('position').count * 4);
    for (let i = 0; i < data.length; i += 4) data.set([phase, seed, kind, emitter], i);
    geometry.setAttribute('aSplash', new THREE.BufferAttribute(data, 4));
    geometry.userData.batchAttributes = ['aSplash'];
  }

  private patch(key: string, along: number, across: number, point: (u: number, v: number) => [number, number, number], uvLength = 1, uvOffset = 0): THREE.BufferGeometry {
    return this.assets.geometry(`waterslide/splash/${key}`, () => {
      const vertices: number[] = [], uv: number[] = [], indices: number[] = [];
      for (let i = 0; i <= along; i++) for (let j = 0; j <= across; j++) {
        vertices.push(...point(i / along, j / across)); uv.push(uvOffset + i / along * uvLength, j / across);
        if (i < along && j < across) {
          const first = i * (across + 1) + j;
          indices.push(first, first + across + 1, first + 1, first + 1, first + across + 1, first + across + 2);
        }
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geometry.setIndex(indices); geometry.computeVertexNormals();
      return geometry;
    });
  }
}
