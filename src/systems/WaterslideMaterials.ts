import * as THREE from 'three';
import { ThreeAssets } from '@/systems/ThreeAssets';

export type WaterslideFinish = 'fiberglass' | 'powdercoat' | 'steel' | 'deck' | 'rubber';
const SIGNS = ['AQUA LOOP', 'SLIDE 01', 'SLIDE 02', 'SLIDE 03', 'SLIDE 04', 'PUMP / FILTER', 'WALK SAFELY', 'SHOWER FIRST',
  'CHANGING 1', 'CHANGING 2', 'CHANGING'];
const SIGN_ROWS = Math.ceil(SIGNS.length / 2);

/** Shared maritime PBR finishes; only color maps use sRGB. */
export class WaterslideMaterials {
  constructor(private readonly a: ThreeAssets) {}

  finish(kind: WaterslideFinish, color: number): THREE.MeshStandardMaterial {
    const base = this.a.surface(`waterslide/finish/${kind}`, () => this.makeFinish(kind));
    return this.a.surface(`waterslide/finish/${kind}/${color}`, () => {
      const material = base.clone();
      material.color.setHex(color);
      return material;
    });
  }

  get light(): THREE.MeshStandardMaterial {
    return this.a.surface('waterslide/wayfinding-light', () => new THREE.MeshStandardMaterial({
      color: 0xb9f5e7, emissive: 0x57cdb9, emissiveIntensity: 0.65, roughness: 0.35,
    }));
  }

  viewingTube(): THREE.MeshPhysicalMaterial {
    return this.a.surface('waterslide/viewing-tube', () => {
      const material = new THREE.MeshPhysicalMaterial({ color: 0xe6faff, roughness: 0.07,
        metalness: 0, ior: 1.49, clearcoat: 1, clearcoatRoughness: 0.07,
        transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide, envMapIntensity: 1.1 });
      material.userData.renderOrder = 4;
      return material;
    }) as THREE.MeshPhysicalMaterial;
  }

  contact(wet = false): THREE.MeshStandardMaterial {
    const shadow = this.a.surface('waterslide/contact-shadow', () => {
      const size = 64, pixels = new Uint8Array(size * size * 4);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const distance = Math.hypot((x + 0.5) / size * 2 - 1, (y + 0.5) / size * 2 - 1);
        const index = (y * size + x) * 4;
        pixels[index] = pixels[index + 1] = pixels[index + 2] = 255;
        pixels[index + 3] = Math.round(Math.pow(Math.max(0, 1 - distance), 1.5) * 190);
      }
      const map = this.a.dataTexture(pixels, size, true);
      map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;
      return new THREE.MeshStandardMaterial({
        map, color: 0x233c3e, opacity: 0.38, transparent: true, depthWrite: false, roughness: 1,
      });
    });
    return wet ? this.a.surface('waterslide/wet-deck', () => new THREE.MeshPhysicalMaterial({
      map: shadow.map, color: 0x68948e, opacity: 0.32, transparent: true, depthWrite: false,
      roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.1, envMapIntensity: 1.1,
    })) : shadow;
  }

  sign(parent: THREE.Group, index: number, x: number, y: number, z: number, width: number, height: number, turn = 0): void {
    const material = this.a.surface('waterslide/signage', () => new THREE.MeshStandardMaterial({
      map: this.signAtlas(), roughness: 0.48, metalness: 0.12,
    }));
    const geometry = this.a.geometry(`waterslide/sign/${index}`, () => {
      const shape = new THREE.PlaneGeometry(1, 1), uv = shape.getAttribute('uv');
      for (let i = 0; i < uv.count; i++) uv.setXY(i, (index % 2 + uv.getX(i)) / 2, (SIGN_ROWS - 1 - Math.floor(index / 2) + uv.getY(i)) / SIGN_ROWS);
      return shape;
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z); mesh.scale.set(width, height, 1); mesh.rotation.y = turn;
    parent.add(mesh);
  }

  private makeFinish(kind: WaterslideFinish): THREE.MeshStandardMaterial {
    const size = 256, color = new Uint8Array(size * size * 4);
    const relief = new Uint8Array(color.length), roughness = new Uint8Array(color.length);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const hash = (Math.imul(x + y * size + 13, 1597334677) ^ Math.imul(y + 17, 3812015801)) >>> 0;
      const noise = hash / 4294967295 - 0.5;
      const grain = Math.sin(x * Math.PI / 2) * Math.sin(y * Math.PI / 2);
      let value = 247 + noise * 5, height = 128 + noise * 14, rough = 69 + noise * 8;
      if (kind === 'deck') {
        const aggregate = hash % 71 < 5 ? -25 : 0;
        value = 238 + noise * 17 + aggregate;
        height = 128 + noise * 35 + aggregate;
        rough = 191 + noise * 22;
      } else if (kind === 'steel') {
        value = 237 + Math.sin(y * Math.PI / 2) * 9 + noise * 4;
        height = 128 + Math.sin(y * Math.PI / 2) * 8 + noise * 3;
        rough = 82 + Math.sin(y * Math.PI / 2) * 15;
      } else if (kind === 'powdercoat') {
        height = 128 + noise * 17; rough = 113 + noise * 11;
      } else if (kind === 'rubber') {
        value = 222 + grain * 12; height = 128 + grain * 24; rough = 230 + noise * 12;
      }
      for (let channel = 0; channel < 3; channel++) {
        color[i + channel] = value; relief[i + channel] = height; roughness[i + channel] = rough;
      }
      color[i + 3] = relief[i + 3] = roughness[i + 3] = 255;
    }
    const settings = {
      map: this.a.dataTexture(color, size, true), bumpMap: this.a.dataTexture(relief, size),
      roughnessMap: this.a.dataTexture(roughness, size), roughness: 1,
      metalness: kind === 'steel' ? 0.9 : kind === 'powdercoat' ? 0.15 : 0,
      bumpScale: kind === 'deck' ? 0.003 : kind === 'rubber' ? 0.0016 : 0.0006,
      envMapIntensity: kind === 'steel' ? 1.2 : 0.7,
    };
    return kind === 'fiberglass'
      ? new THREE.MeshPhysicalMaterial({ ...settings, clearcoat: 0.95, clearcoatRoughness: 0.16, side: THREE.DoubleSide })
      : new THREE.MeshStandardMaterial(settings);
  }

  private signAtlas(): THREE.Texture {
    // Geometry tests also run in Node; the browser draws the full-resolution type atlas.
    if (typeof document === 'undefined') return this.a.dataTexture(new Uint8Array([255, 255, 255, 255]), 1, true);
    const canvas = document.createElement('canvas');
    canvas.width = 512; canvas.height = SIGN_ROWS * 128;
    const ctx = canvas.getContext('2d')!;
    SIGNS.forEach((label, index) => {
      const x = index % 2 * 256, y = Math.floor(index / 2) * 128;
      ctx.fillStyle = '#143c4b'; ctx.fillRect(x, y, 256, 128);
      ctx.strokeStyle = '#93cfc6'; ctx.lineWidth = 3; ctx.strokeRect(x + 5, y + 5, 246, 118);
      ctx.fillStyle = '#46b7b1'; ctx.fillRect(x + 15, y + 19, 4, 90);
      ctx.fillStyle = '#b7ded7'; ctx.font = '600 13px "Segoe UI", sans-serif';
      ctx.fillText(index === 0 ? 'TOP DECK WATER PARK' : 'AQUA LOOP · DECK CLUB', x + 30, y + 37);
      ctx.fillStyle = '#fff8e4'; ctx.font = `700 ${label.length > 11 ? 24 : 30}px "Segoe UI", sans-serif`;
      ctx.fillText(label, x + 29, y + 77);
      ctx.fillStyle = '#b7ded7'; ctx.font = '12px "Segoe UI", sans-serif';
      ctx.fillText(index === 0 ? 'FOUR SLIDES · ONE GREAT DAY' : index === 5 ? 'AUTHORIZED CREW ONLY' : 'FOLLOW CREW INSTRUCTIONS', x + 30, y + 101);
    });
    return this.a.texture(canvas);
  }
}
