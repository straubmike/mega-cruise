import * as THREE from 'three';
import { RoomTypeId } from '@/sim/types';
import { ThreeAssets } from '@/systems/ThreeAssets';

export type CabinType = 'bunk' | 'cabin' | 'deluxe_cabin' | 'staff_cabin';
export const isCabinType = (type: RoomTypeId): type is CabinType =>
  type === 'bunk' || type === 'cabin' || type === 'deluxe_cabin' || type === 'staff_cabin';

export const CABIN_PALETTES = {
  bunk: { accent: 0x284d68, wood: 0xb48b60, trim: 0x947348 },
  cabin: { accent: 0x346b70, wood: 0xa67e55, trim: 0xa18b64 },
  deluxe_cabin: { accent: 0x55445f, wood: 0x76503a, trim: 0xbb9656 },
  staff_cabin: { accent: 0x466b60, wood: 0xb69972, trim: 0x7b897e },
} satisfies Record<CabinType, { accent: number; wood: number; trim: number }>;

type Surface = 'wood' | 'linen' | 'carpet' | 'stone' | 'planks';

/** Small, seamless PBR maps generated once per fleet; no network asset dependency. */
export class CabinMaterials {
  constructor(private readonly assets: ThreeAssets) {}

  finish(surface: Surface, color = 0xffffff): THREE.MeshStandardMaterial {
    const base = this.assets.surface(`cabin/${surface}`, () => this.makeSurface(surface));
    if (color === 0xffffff) return base;
    return this.assets.surface(`cabin/${surface}/${color}`, () => {
      const material = base.clone();
      material.color.setHex(color);
      return material;
    });
  }

  solid(color: number, metalness = 0, roughness = 0.5): THREE.MeshStandardMaterial {
    return this.assets.material(color, metalness, roughness);
  }

  get brass(): THREE.MeshStandardMaterial { return this.solid(0xc6a46a, 0.74, 0.28); }
  get dark(): THREE.MeshStandardMaterial { return this.solid(0x263234, 0.28, 0.46); }
  get linen(): THREE.MeshStandardMaterial { return this.finish('linen', 0xf6efe2); }

  get lamp(): THREE.MeshStandardMaterial {
    return this.assets.surface('cabin/warm-lamp', () => new THREE.MeshStandardMaterial({
      color: 0xffe7b7, emissive: 0xffbf69, emissiveIntensity: 0.65, roughness: 0.86,
    }));
  }

  get lightStrip(): THREE.MeshStandardMaterial {
    return this.assets.surface('cabin/light-strip', () => new THREE.MeshStandardMaterial({
      color: 0xffe5b1, emissive: 0xffc37b, emissiveIntensity: 1.6, roughness: 0.5,
    }));
  }

  get mirror(): THREE.MeshStandardMaterial {
    return this.assets.surface('cabin/mirror', () => new THREE.MeshStandardMaterial({
      color: 0xb9ccc8, metalness: 0.96, roughness: 0.09, envMapIntensity: 1.9,
    }));
  }

  floor(type: CabinType): THREE.MeshStandardMaterial {
    if (type === 'deluxe_cabin') return this.finish('planks', 0xb49371);
    if (type === 'staff_cabin') return this.finish('planks', 0xb5a58a);
    return this.finish('carpet', type === 'bunk' ? 0x737c80 : 0x7c8e89);
  }

  /** Soft, local contact and lamp spill survive static batching without adding lights. */
  glow(shadow = false): THREE.MeshStandardMaterial {
    return this.assets.surface(`cabin/${shadow ? 'contact' : 'light-spill'}`, () => {
      const size = 64, data = new Uint8Array(size * size * 4);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const radius = Math.hypot((x + 0.5) / size * 2 - 1, (y + 0.5) / size * 2 - 1);
        const i = (y * size + x) * 4;
        data[i] = data[i + 1] = data[i + 2] = 255;
        data[i + 3] = Math.round(Math.pow(Math.max(0, 1 - radius), shadow ? 1.3 : 1.7) * (shadow ? 105 : 80));
      }
      const map = this.assets.dataTexture(data, size, true);
      map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;
      return new THREE.MeshStandardMaterial({
        map, color: shadow ? 0x111b20 : 0xe7ad60,
        emissive: shadow ? 0x000000 : 0xffbb66, emissiveIntensity: shadow ? 0 : 0.55,
        transparent: true, depthWrite: false, roughness: 1,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
      });
    });
  }

  get artwork(): THREE.MeshStandardMaterial {
    return this.assets.surface('cabin/coastal-art', () => {
      const size = 128, data = new Uint8Array(size * size * 4);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const u = x / size, v = y / size;
        const wave = 0.04 * Math.sin(u * 11) + 0.015 * Math.sin(u * 27);
        const sun = Math.hypot(u - 0.71, v - 0.72) < 0.09;
        const color = sun ? [226, 184, 115] : v > 0.55 + wave ? [198, 201, 184]
          : v > 0.39 + wave ? [86, 132, 139] : v > 0.24 - wave ? [43, 86, 104] : [30, 58, 78];
        const i = (y * size + x) * 4, grain = ((x * 17 + y * 31) % 7) - 3;
        data[i] = color[0] + grain; data[i + 1] = color[1] + grain; data[i + 2] = color[2] + grain; data[i + 3] = 255;
      }
      return new THREE.MeshStandardMaterial({ map: this.assets.dataTexture(data, size, true), roughness: 0.94 });
    });
  }

  private makeSurface(surface: Surface): THREE.MeshStandardMaterial {
    const size = 256, color = new Uint8Array(size * size * 4);
    const relief = new Uint8Array(color.length), roughness = new Uint8Array(color.length);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size, i = (y * size + x) * 4;
      // Integer hash gives deterministic grain; periodic waves wrap without seams.
      const hash = Math.imul(x + y * size + 17, 1597334677) ^ Math.imul(y + 31, 3812015801);
      const noise = (hash >>> 0) / 4294967295 - 0.5;
      let value = 240, height = 128, rough = 220;
      if (surface === 'wood' || surface === 'planks') {
        const grain = Math.sin(u * Math.PI * 128 + Math.sin(v * Math.PI * 4) * 1.8 + Math.sin(v * Math.PI * 10) * 0.4);
        const pores = Math.pow(Math.max(0, grain), 10);
        const plank = Math.floor(x / 64), joint = (y + plank * 73) % 256;
        const seam = surface === 'planks' && (x % 64 < 1 || joint < 1);
        value = seam ? 120 : 228 + grain * 9 + noise * 8 - pores * 10 + (surface === 'planks' ? plank % 3 * 4 : 0);
        height = seam ? 65 : 140 + grain * 12 - pores * 17;
        rough = 145 + pores * 32 + noise * 9;
      } else if (surface === 'linen' || surface === 'carpet') {
        const warp = Math.sin(x * Math.PI / 2), weft = Math.sin(y * Math.PI / 2);
        const diagonal = surface === 'carpet' ? Math.sin((x + (Math.floor(y / 32) % 2 ? y : -y)) * Math.PI / 16) : 0;
        value = 239 + warp * 4 + weft * 3 + diagonal * 5 + noise * 9;
        height = 128 + warp * 19 + weft * 16 + noise * 8;
        rough = 233 + noise * 12;
      } else {
        const vein = Math.sin(u * 31 + Math.sin(v * Math.PI * 4) * 3 + Math.sin(v * Math.PI * 10));
        const fine = Math.pow(Math.max(0, vein), 20);
        value = 240 - fine * 25 + noise * 3;
        height = 128 + fine * 2;
        rough = 93 + fine * 20 + noise * 5;
      }
      color[i] = color[i + 1] = color[i + 2] = value; color[i + 3] = 255;
      relief[i] = relief[i + 1] = relief[i + 2] = height; relief[i + 3] = 255;
      roughness[i] = roughness[i + 1] = roughness[i + 2] = rough; roughness[i + 3] = 255;
    }
    return new THREE.MeshStandardMaterial({
      map: this.assets.dataTexture(color, size, true), bumpMap: this.assets.dataTexture(relief, size),
      roughnessMap: this.assets.dataTexture(roughness, size),
      bumpScale: surface === 'carpet' ? 0.007 : surface === 'linen' ? 0.002 : 0.0015,
      roughness: 1, metalness: 0, envMapIntensity: surface === 'stone' ? 0.6 : 0.35,
    });
  }
}
