import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const DECK_CLEAR_HEIGHT = 0.7;
export const DECK_PLATE_THICKNESS = 0.14;
export const DECK_HEIGHT = DECK_CLEAR_HEIGHT + DECK_PLATE_THICKNESS;
export const SLANTED_WINDOW_RAKE = (DECK_CLEAR_HEIGHT - 0.04) / 1.27;
// Lower bows gain one cell per level; slide upper decks forward to meet the slanted pane tops.
export const deckOffsetX = (deck: number): number => deck * (1 - SLANTED_WINDOW_RAKE);
export const deckElevation = (deck: number): number => 0.9 + deck * DECK_HEIGHT;

/** Geometry and materials shared across a complete ship. */
export class ThreeAssets {
  readonly boxGeometry = new RoundedBoxGeometry(1, 1, 1, 2, 0.07);
  readonly cylinderGeometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 12);
  readonly sphereGeometry = new THREE.SphereGeometry(0.5, 12, 8);
  readonly planeGeometry = new THREE.PlaneGeometry(1, 1);
  private materials = new Map<string, THREE.MeshStandardMaterial>();
  private textures: THREE.Texture[] = [];

  material(color: THREE.ColorRepresentation, metalness = 0, roughness = 0.65): THREE.MeshStandardMaterial {
    const key = `${color}:${metalness}:${roughness}`;
    let material = this.materials.get(key);
    if (!material) {
      material = new THREE.MeshStandardMaterial({ color, metalness, roughness });
      this.materials.set(key, material);
    }
    return material;
  }

  box(parent: THREE.Object3D, x: number, y: number, z: number, w: number, h: number, d: number,
    color: THREE.ColorRepresentation, metalness = 0): THREE.Mesh {
    return this.mesh(parent, this.boxGeometry, x, y, z, w, h, d, color, metalness);
  }

  cylinder(parent: THREE.Object3D, x: number, y: number, z: number, diameter: number, height: number,
    color: THREE.ColorRepresentation, metalness = 0): THREE.Mesh {
    return this.mesh(parent, this.cylinderGeometry, x, y, z, diameter, height, diameter, color, metalness);
  }

  sphere(parent: THREE.Object3D, x: number, y: number, z: number, diameter: number,
    color: THREE.ColorRepresentation): THREE.Mesh {
    return this.mesh(parent, this.sphereGeometry, x, y, z, diameter, diameter, diameter, color);
  }

  private mesh(parent: THREE.Object3D, geometry: THREE.BufferGeometry, x: number, y: number, z: number,
    w: number, h: number, d: number, color: THREE.ColorRepresentation, metalness = 0): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry, this.material(color, metalness));
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  /** Merge static furniture by material to keep large liners within a small draw-call budget. */
  batch(group: THREE.Group): void {
    group.updateMatrixWorld(true);
    const byMaterial = new Map<THREE.Material, THREE.BufferGeometry[]>();
    const sources: THREE.Mesh[] = [];
    const inverse = group.matrixWorld.clone().invert();
    group.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || Array.isArray(object.material)) return;
      let geometry = object.geometry.clone();
      geometry.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inverse, object.matrixWorld));
      if (geometry.index) {
        const indexed = geometry;
        geometry = geometry.toNonIndexed();
        indexed.dispose();
      }
      for (const name of Object.keys(geometry.attributes)) {
        if (!['position', 'normal', 'uv'].includes(name)) geometry.deleteAttribute(name);
      }
      let list = byMaterial.get(object.material);
      if (!list) byMaterial.set(object.material, list = []);
      list.push(geometry);
      sources.push(object);
    });
    for (const mesh of sources) {
      mesh.removeFromParent();
      if (mesh.userData.ownedGeometry) mesh.geometry.dispose();
    }
    for (const [material, geometries] of byMaterial) {
      const geometry = mergeGeometries(geometries);
      geometries.forEach((item) => item.dispose());
      if (!geometry) continue;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = !material.transparent;
      mesh.receiveShadow = true;
      mesh.userData.ownedGeometry = true;
      group.add(mesh);
    }
  }

  clear(group: THREE.Group): void {
    group.traverse((object) => {
      if ((object instanceof THREE.Mesh || object instanceof THREE.Line) && object.userData.ownedGeometry) object.geometry.dispose();
      if ((object instanceof THREE.Mesh || object instanceof THREE.Line) && object.userData.ownedMaterial) {
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach((material) => material.dispose());
      }
      if (object instanceof THREE.InstancedMesh) object.dispose();
      if (object instanceof THREE.Sprite) {
        object.material.map?.dispose();
        object.material.dispose();
      }
    });
    group.clear();
  }

  label(text: string, color = '#fff7e4', width = 1.25, depthTest = false): THREE.Sprite {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    ctx.font = '600 38px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(8, 24, 37, 0.9)';
    ctx.lineWidth = 9;
    ctx.strokeText(text, 256, 64);
    ctx.fillStyle = color;
    ctx.fillText(text, 256, 64);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest, transparent: true }));
    sprite.scale.set(width, width / 4, 1);
    sprite.renderOrder = 20;
    return sprite;
  }

  texture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.anisotropy = 4;
    this.textures.push(texture);
    return texture;
  }

  dispose(): void {
    [this.boxGeometry, this.cylinderGeometry, this.sphereGeometry, this.planeGeometry].forEach((g) => g.dispose());
    this.materials.forEach((material) => material.dispose());
    this.textures.forEach((texture) => texture.dispose());
  }
}
