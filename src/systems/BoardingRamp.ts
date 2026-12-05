import * as THREE from 'three';
import { deckElevation, ThreeAssets } from '@/systems/ThreeAssets';

export const BOARDING_WIDTH = 1;
export const SHIP_RAIL_Z = -0.72;

/** A single-cell ramp whose walking surface meets both the quay and the ship. */
export function buildBoardingRamp(parent: THREE.Group, assets: ThreeAssets, x: number,
  shoreZ: number, shoreY: number): THREE.Group {
  const ramp = new THREE.Group();
  ramp.name = 'boarding-ramp';
  parent.add(ramp);
  const shipZ = SHIP_RAIL_Z, shipY = deckElevation(0);
  const run = shipZ - shoreZ, rise = shoreY - shipY;
  const length = Math.hypot(run, rise), angle = Math.atan2(rise, run);
  const thickness = 0.08;
  const floor = new THREE.Mesh(new THREE.BoxGeometry(BOARDING_WIDTH, thickness, length), assets.material(0xc1c8be, 0.45));
  floor.name = 'boarding-ramp-floor';
  floor.rotation.x = angle;
  floor.position.set(x, (shoreY + shipY - thickness * Math.cos(angle)) / 2,
    (shoreZ + shipZ - thickness * Math.sin(angle)) / 2);
  floor.castShadow = floor.receiveShadow = true;
  floor.userData.ownedGeometry = true;
  ramp.add(floor);
  assets.box(ramp, x, shipY - thickness / 2, (SHIP_RAIL_Z - 0.5) / 2,
    BOARDING_WIDTH, thickness, -0.5 - SHIP_RAIL_Z, 0xc1c8be, 0.45);
  const beam = (from: THREE.Vector3, to: THREE.Vector3, color: number) => {
    const delta = to.clone().sub(from), mid = from.clone().add(to).multiplyScalar(0.5);
    const mesh = assets.box(ramp, mid.x, mid.y, mid.z, 0.027, delta.length(), 0.027, color, 0.35);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize());
  };
  const steps = Math.ceil(length / 0.25);
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const tread = assets.box(ramp, x, THREE.MathUtils.lerp(shoreY, shipY, t) + 0.008,
      THREE.MathUtils.lerp(shoreZ, shipZ, t), 0.88, 0.016, 0.035, 0x667f80);
    tread.rotation.x = angle;
  }
  // Stop at the ship rail, leaving the landing onto the reserved cell unobstructed.
  for (const side of [-1, 1]) {
    const px = x + side * BOARDING_WIDTH / 2;
    for (const h of [0.19, 0.38]) beam(new THREE.Vector3(px, shoreY + h, shoreZ),
      new THREE.Vector3(px, shipY + h, SHIP_RAIL_Z), h > 0.3 ? 0xd0b682 : 0xe2e4d7);
    const posts = Math.ceil((SHIP_RAIL_Z - shoreZ) / 0.7);
    for (let i = 0; i <= posts; i++) {
      const t = i / posts, z = THREE.MathUtils.lerp(shoreZ, SHIP_RAIL_Z, t);
      const y = THREE.MathUtils.lerp(shoreY, shipY, t);
      beam(new THREE.Vector3(px, y, z), new THREE.Vector3(px, y + 0.38, z), 0xe2e4d7);
    }
  }
  assets.batch(ramp);
  return ramp;
}
