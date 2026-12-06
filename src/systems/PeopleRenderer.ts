import * as THREE from 'three';
import type { StaffRole } from '@/sim/types';
import { deckElevation, deckOffsetX, ThreeAssets } from '@/systems/ThreeAssets';

export interface PersonAppearance {
  skin: number;
  hair: number;
  shirt: number;
  trousers: number;
  shoes: number;
  height: number;
  width: number;
  hairstyle: number;
  outfit: number;
  glasses: boolean;
  swimwear?: boolean;
}

export interface PersonPose { elevation: number; seated?: number; pitch?: number }

const SKIN = [0xf0c9a5, 0xdca579, 0xb97f55, 0x8c593f, 0x613f32, 0xe5b394];
const HAIR = [0x29231f, 0x50372a, 0x916441, 0xc9a35e, 0xb8ada1, 0x743e2b];
const SHIRTS = [0xd97653, 0xe3bd65, 0x448f91, 0x8a749e, 0x799665, 0xc66d89, 0x5c86ac, 0xeee3ce];
const TROUSERS = [0x334b61, 0xc5b28e, 0x45564e, 0x675c58];
const INK = 0x252e38, IVORY = 0xf4eddf, GOLD = 0xd8ae5b;

/** Stable identities across frames, deck switches and crew reordering. */
export function personAppearance(identity: string): PersonAppearance {
  let seed = 2166136261;
  for (let i = 0; i < identity.length; i++) seed = Math.imul(seed ^ identity.charCodeAt(i), 16777619);
  const next = (count: number): number => {
    seed = Math.imul(seed ^ (seed >>> 16), 0x45d9f3b);
    return (seed >>> 0) % count;
  };
  return {
    skin: SKIN[next(SKIN.length)], hair: HAIR[next(HAIR.length)],
    shirt: SHIRTS[next(SHIRTS.length)], trousers: TROUSERS[next(TROUSERS.length)],
    shoes: next(3) === 0 ? 0xeee8d8 : 0x333337,
    height: 0.94 + next(7) * 0.015, width: 0.91 + next(7) * 0.03,
    hairstyle: next(5), outfit: next(4), glasses: next(5) === 0,
  };
}

const UNIFORMS: Record<StaffRole, { shirt: number; trousers: number; trim: number }> = {
  janitor: { shirt: 0x528eaa, trousers: 0x314c62, trim: 0x9fcdcf },
  housekeeping: { shirt: 0x7d9d9b, trousers: 0x3d5559, trim: IVORY },
  short_order_cook: { shirt: 0x4d9387, trousers: 0x344c4a, trim: IVORY },
  bartender: { shirt: 0x83648f, trousers: INK, trim: GOLD },
  chef: { shirt: IVORY, trousers: 0x37424b, trim: INK },
  waiter: { shirt: 0x344856, trousers: INK, trim: GOLD },
  dealer: { shirt: 0x34745c, trousers: INK, trim: GOLD },
  medic: { shirt: 0xd27c78, trousers: 0xf1e7d7, trim: IVORY },
  entertainer: { shirt: 0x7e57b0, trousers: 0x3f365d, trim: GOLD },
  builder: { shirt: 0xe7a335, trousers: 0x445c70, trim: 0xf7e69c },
  mechanic: { shirt: 0x546e7a, trousers: 0x354b58, trim: 0x9cbbc2 },
};

type Batch = 'bodies' | 'heads' | 'details' | 'forms' | 'limbs';
// Reserve a complete person in every batch; grow together for large hired crews.
const PARTS_PER_PERSON: Record<Batch, number> = { bodies: 1, heads: 1, details: 36, forms: 20, limbs: 12 };

/** Five instanced draws for the whole crowd, with no per-person scene graph or textures. */
export class PeopleRenderer {
  private meshes: Record<Batch, THREE.InstancedMesh>;
  private readonly counts: Record<Batch, number> = { bodies: 0, heads: 0, details: 0, forms: 0, limbs: 0 };
  private capacity = 64;
  private people = 0;
  private readonly local = new THREE.Object3D();
  private readonly base = new THREE.Matrix4();
  private readonly joint = new THREE.Matrix4();
  private readonly combined = new THREE.Matrix4();
  private readonly color = new THREE.Color();
  private readonly torsoGeometry: THREE.LatheGeometry;
  private readonly headGeometry = new THREE.SphereGeometry(0.5, 20, 14);
  private readonly limbGeometry = new THREE.CapsuleGeometry(0.5, 1, 3, 8).scale(1, 0.5, 1);

  constructor(private readonly root: THREE.Group, private readonly assets: ThreeAssets) {
    this.torsoGeometry = new THREE.LatheGeometry([
      new THREE.Vector2(0, -0.5), new THREE.Vector2(0.34, -0.5),
      new THREE.Vector2(0.4, -0.44), new THREE.Vector2(0.44, -0.14),
      new THREE.Vector2(0.5, 0.28), new THREE.Vector2(0.46, 0.4),
      new THREE.Vector2(0.28, 0.5), new THREE.Vector2(0, 0.5),
    ], 12);
    this.torsoGeometry.scale(1, 1, 0.65);
    this.meshes = {
      bodies: this.mesh('bodies', this.torsoGeometry), heads: this.mesh('heads', this.headGeometry),
      details: this.mesh('details', assets.boxGeometry), forms: this.mesh('forms', assets.sphereGeometry),
      limbs: this.mesh('limbs', this.limbGeometry),
    };
  }

  private mesh(batch: Batch, geometry: THREE.BufferGeometry): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geometry, this.assets.material(0xffffff, 0, 0.82), this.capacity * PARTS_PER_PERSON[batch]);
    mesh.name = `ship-agent-${batch}`;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.count = 0;
    this.root.add(mesh);
    return mesh;
  }

  begin(): void {
    this.people = 0;
    for (const batch of Object.keys(this.counts) as Batch[]) this.counts[batch] = 0;
  }

  end(): void {
    for (const batch of Object.keys(this.meshes) as Batch[]) {
      const mesh = this.meshes[batch];
      mesh.count = this.counts[batch];
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceColor?.clearUpdateRanges();
      if (mesh.count === 0) continue;
      mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16);
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) {
        mesh.instanceColor.addUpdateRange(0, mesh.count * 3);
        mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  person(a: PersonAppearance, role: StaffRole | null, x: number, z: number, deck: number,
    yaw: number, phase: number, stride: number, time: number, pose?: PersonPose): void {
    this.reservePerson();
    const uniform = role ? UNIFORMS[role] : null;
    const swimming = !role && a.swimwear === true, onePiece = swimming && a.outfit % 2 === 0;
    const shirt = swimming && !onePiece ? a.skin : uniform?.shirt ?? a.shirt;
    const trousers = swimming ? a.shirt : uniform?.trousers ?? a.trousers;
    const shorts = !role && (swimming || a.outfit === 1);
    const swing = Math.sin(phase) * stride;
    const seated = pose?.seated ?? 0;
    const bob = (1 - Math.cos(phase * 2)) * 0.0025 * stride * (1 - seated) - seated * 0.14;
    this.local.position.set(x + deckOffsetX(deck), deckElevation(deck) + (pose?.elevation ?? 0.025), z);
    this.local.rotation.set(pose?.pitch ?? 0, yaw, 0, 'YXZ');
    this.local.scale.set(a.width, a.height, 1);
    this.local.updateMatrix();
    this.base.copy(this.local.matrix);
    this.joint.copy(this.base);

    // Shaped shoulders and waist, collar, separate neck, ears and a small projecting nose.
    this.part('bodies', 0, 0.305 + bob, 0, 0.185, 0.185, 0.17, shirt);
    this.part('forms', 0, 0.405 + bob, 0, 0.049, 0.065, 0.05, a.skin);
    this.part('heads', 0, 0.474 + bob, 0.004, 0.126, 0.15, 0.123, a.skin);
    for (const side of [-1, 1]) {
      this.part('forms', side * 0.062, 0.472 + bob, 0.002, 0.024, 0.038, 0.026, a.skin);
      this.part('details', side * 0.021, 0.391 + bob, 0.035, 0.032, 0.025, 0.022,
        swimming ? a.skin : role || a.outfit === 2 ? IVORY : shirt, 0, side * -0.35);
      this.part('forms', side * 0.023, 0.486 + bob, 0.060, 0.012, 0.015, 0.007, INK);
      this.part('details', side * 0.023, 0.499 + bob, 0.057, 0.022, 0.006, 0.009, a.hair);
    }
    this.part('forms', 0, 0.469 + bob, 0.065, 0.024, 0.032, 0.028, a.skin);
    this.part('details', 0, 0.444 + bob, 0.059, 0.029, 0.005, 0.007, 0x975f50);
    this.hair(a, bob, role === 'chef' || role === 'short_order_cook' || role === 'builder'
      || role === 'mechanic' || role === 'janitor' || role === 'entertainer');
    if (a.glasses) {
      for (const side of [-1, 1]) {
        this.part('details', side * 0.026, 0.487 + bob, 0.065, 0.043, 0.025, 0.01, INK);
        this.part('details', side * 0.056, 0.488 + bob, 0.036, 0.006, 0.007, 0.055, INK);
      }
      this.part('details', 0, 0.489 + bob, 0.067, 0.018, 0.006, 0.008, INK);
    }

    // Waist, then hip/knee and shoulder/elbow pivots. Hands and shoes follow their limbs.
    this.part('details', 0, 0.218 + bob, 0, 0.137, 0.045, 0.087, trousers);
    this.part('details', 0, 0.233 + bob, 0.002, 0.14, 0.013, 0.09, role ? INK : trousers);
    for (const side of [-1, 1]) {
      const hip = swing * side * 0.38 * (1 - seated) - 1.35 * seated;
      this.pivot(side * 0.042, 0.212 + bob, 0, hip);
      this.part('limbs', 0, -0.046, 0, 0.063, 0.118, 0.068, onePiece ? a.skin : trousers);
      // Flex only the trailing knee, keeping the planted leg close to the deck.
      const knee = Math.max(0, swing * side) * 0.52 * (1 - seated) + 0.15 * seated;
      this.local.position.set(0, -0.098, 0);
      this.local.rotation.set(knee, 0, 0);
      this.local.scale.setScalar(1);
      this.local.updateMatrix();
      this.joint.multiply(this.local.matrix);
      this.part('limbs', 0, -0.039, 0, 0.052, 0.095, 0.057, shorts ? a.skin : trousers);
      if (swimming) this.part('details', 0, -0.088, 0.012, 0.055, 0.027, 0.08, a.skin);
      else {
        this.part('details', 0, -0.087, 0.016, 0.062, 0.04, 0.107, role ? INK : a.shoes);
        this.part('details', 0, -0.101, 0.02, 0.064, 0.01, 0.109, role ? 0x44484a : IVORY);
      }

      this.pivot(side * 0.09, 0.366 + bob, 0, -hip * 0.8 * (1 - seated) - seated * 0.55, side * -0.09);
      this.part('limbs', 0, -0.027, 0, 0.054, 0.076, 0.06, swimming ? a.skin : shirt);
      this.part('limbs', 0, -0.062, 0, 0.037, 0.058, 0.04, a.skin);
      this.local.position.set(0, -0.079, 0);
      this.local.rotation.set(-0.13 - Math.max(0, swing * side) * 0.22, 0, 0);
      this.local.scale.setScalar(1);
      this.local.updateMatrix();
      this.joint.multiply(this.local.matrix);
      this.part('limbs', 0, -0.029, 0, 0.033, 0.074, 0.036, a.skin);
      this.part('forms', 0, -0.069, 0, 0.039, 0.047, 0.037, a.skin);
    }
    this.joint.copy(this.base);

    if (uniform && role) this.uniform(role, uniform.trim, bob);
    else if (!swimming && a.outfit === 0) {
      // Breton stripes read clearly from the management camera.
      for (const y of [0.272, 0.301, 0.33]) this.part('details', 0, y + bob, 0.05, 0.146, 0.01, 0.012, IVORY);
    } else if (!swimming && a.outfit === 2) {
      this.part('details', 0, 0.318 + bob, 0.055, 0.011, 0.125, 0.012, IVORY);
      this.part('details', -0.044, 0.332 + bob, 0.055, 0.031, 0.028, 0.012, IVORY);
    } else if (!swimming && a.outfit === 3) {
      this.part('details', 0, 0.335 + bob, 0.055, 0.055, 0.047, 0.012, IVORY);
      this.part('details', 0, 0.335 + bob, 0.064, 0.028, 0.025, 0.006, a.shirt);
    }
    // Subtle breathing in the shoulders without sliding stationary feet or faces.
    const breath = Math.sin(time * 1.9 + a.hairstyle) * 0.001;
    this.part('forms', 0, 0.374 + bob + breath, -0.001, 0.115, 0.04, 0.079, shirt);
  }

  private hair(a: PersonAppearance, bob: number, covered: boolean): void {
    this.part('forms', 0, 0.523 + bob, -0.009, 0.132, 0.065, 0.119, a.hair);
    if (covered) return;
    if (a.hairstyle === 1 || a.hairstyle === 3) {
      this.part('forms', 0, 0.477 + bob, -0.043, 0.137, 0.135, 0.067, a.hair);
      if (a.hairstyle === 3) this.part('forms', 0, 0.506 + bob, -0.085, 0.07, 0.077, 0.064, a.hair);
    } else if (a.hairstyle === 2) {
      for (const side of [-1, 1]) this.part('forms', side * 0.041, 0.535 + bob, -0.012, 0.079, 0.076, 0.105, a.hair);
      this.part('forms', 0, 0.552 + bob, -0.022, 0.088, 0.062, 0.095, a.hair);
    } else if (a.hairstyle === 4) {
      this.part('forms', -0.023, 0.541 + bob, 0.013, 0.107, 0.055, 0.092, a.hair);
    }
  }

  private uniform(role: StaffRole, trim: number, bob: number): void {
    this.part('details', -0.041, 0.342 + bob, 0.055, 0.031, 0.014, 0.014, trim);
    if (role === 'chef' || role === 'short_order_cook' || role === 'housekeeping') {
      this.part('details', 0, 0.266 + bob, 0.057, 0.108, 0.127, 0.018, IVORY);
      for (const side of [-1, 1]) this.part('details', side * 0.038, 0.351 + bob, 0.056, 0.012, 0.085, 0.014, IVORY);
    }
    if (role === 'chef') {
      this.part('details', 0, 0.547 + bob, 0, 0.123, 0.047, 0.113, IVORY);
      for (const side of [-1, 0, 1]) this.part('forms', side * 0.038, 0.587 + bob, 0, 0.078, 0.07, 0.116, IVORY);
      for (const side of [-1, 1]) for (const y of [0.334, 0.366]) this.part('forms', side * 0.024, y + bob, 0.06, 0.009, 0.009, 0.006, INK);
    } else if (role === 'builder' || role === 'mechanic' || role === 'janitor' || role === 'short_order_cook') {
      const hat = role === 'builder' ? 0xf5c64b : role === 'short_order_cook' ? IVORY : INK;
      this.part('forms', 0, 0.538 + bob, 0, 0.15, 0.077, 0.143, hat);
      this.part('details', 0, 0.523 + bob, 0.034, 0.164, 0.014, 0.146, hat);
      if (role === 'builder') {
        for (const side of [-1, 1]) this.part('details', side * 0.057, 0.314 + bob, 0.056, 0.015, 0.13, 0.014, trim);
        this.part('details', 0, 0.289 + bob, 0.057, 0.143, 0.015, 0.015, trim);
        this.part('details', 0, 0.559 + bob, 0, 0.018, 0.042, 0.12, hat);
      } else if (role === 'mechanic' || role === 'janitor') {
        this.part('details', 0, 0.305 + bob, 0.059, 0.008, 0.143, 0.011, trim);
        this.part('details', 0.044, 0.329 + bob, 0.056, 0.035, 0.034, 0.014, trim);
      }
    } else if (role === 'bartender' || role === 'waiter' || role === 'dealer') {
      this.part('details', 0, 0.348 + bob, 0.051, 0.039, 0.081, 0.016, IVORY);
      for (const side of [-1, 1]) this.part('details', side * 0.013, 0.376 + bob, 0.062, 0.028, 0.016, 0.012, trim, 0, side * 0.25);
      for (const y of [0.28, 0.31]) this.part('forms', 0, y + bob, 0.059, 0.01, 0.01, 0.008, trim);
    } else if (role === 'medic') {
      this.part('details', 0.041, 0.34 + bob, 0.058, 0.031, 0.038, 0.012, IVORY);
      this.part('details', 0.041, 0.34 + bob, 0.066, 0.021, 0.007, 0.007, 0xb74e4e);
      this.part('details', 0.041, 0.34 + bob, 0.066, 0.007, 0.024, 0.007, 0xb74e4e);
    } else if (role === 'entertainer') {
      for (const side of [-1, 1]) this.part('details', side * 0.038, 0.344 + bob, 0.056, 0.018, 0.088, 0.013, trim, 0, side * -0.32);
      this.part('details', 0, 0.54 + bob, 0, 0.165, 0.017, 0.145, INK);
      this.part('details', 0, 0.576 + bob, 0, 0.115, 0.063, 0.108, INK);
      this.part('details', 0, 0.552 + bob, 0.002, 0.12, 0.013, 0.112, trim);
    }
  }

  private pivot(x: number, y: number, z: number, angle: number, lean = 0): void {
    this.local.position.set(x, y, z);
    this.local.rotation.set(angle, 0, lean);
    this.local.scale.setScalar(1);
    this.local.updateMatrix();
    this.joint.multiplyMatrices(this.base, this.local.matrix);
  }

  private part(batch: Batch, x: number, y: number, z: number, w: number, h: number, d: number,
    color: number, angle = 0, lean = 0): void {
    const index = this.counts[batch]++;
    this.local.position.set(x, y, z);
    this.local.rotation.set(angle, 0, lean);
    this.local.scale.set(w, h, d);
    this.local.updateMatrix();
    this.combined.multiplyMatrices(this.joint, this.local.matrix);
    this.meshes[batch].setMatrixAt(index, this.combined);
    this.meshes[batch].setColorAt(index, this.color.setHex(color));
  }

  private reservePerson(): void {
    if (++this.people <= this.capacity) return;
    this.capacity *= 2;
    for (const batch of Object.keys(this.meshes) as Batch[]) {
      const old = this.meshes[batch], mesh = this.mesh(batch, old.geometry);
      mesh.instanceMatrix.array.set(old.instanceMatrix.array);
      if (old.instanceColor) {
        mesh.setColorAt(0, this.color);
        mesh.instanceColor!.array.set(old.instanceColor.array);
      }
      old.removeFromParent();
      old.dispose();
      this.meshes[batch] = mesh;
    }
  }

  dispose(): void {
    for (const mesh of Object.values(this.meshes)) { mesh.removeFromParent(); mesh.dispose(); }
    this.torsoGeometry.dispose();
    this.headGeometry.dispose();
    this.limbGeometry.dispose();
  }
}
