import * as THREE from 'three';
import { ThreeAssets } from '@/systems/ThreeAssets';

/** Bridge-top instruments share the ship's cosmetic clock, including berthed fleet ships. */
export function buildBridgeWeather(bridge: THREE.Group, assets: ThreeAssets, beam: number): void {
  const hull = 0xe4e4d5, deck = 0xd6c39d, rail = 0xe2e4d7, metal = 0x334f5a;
  const weather = new THREE.Group();
  weather.name = 'bridge-weather-apparatus';
  weather.position.y = 0.66;
  bridge.add(weather);
  const rod = (parent: THREE.Group, from: THREE.Vector3, to: THREE.Vector3, diameter: number, color: number): void => {
    const direction = to.clone().sub(from), center = from.clone().add(to).multiplyScalar(0.5);
    const mesh = assets.cylinder(parent, center.x, center.y, center.z, diameter, direction.length(), color, 0.35);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
  };

  const mast = new THREE.Group();
  mast.name = 'bridge-radar-mast';
  mast.position.x = -0.25;
  weather.add(mast);
  // Tapered braced tower, inclined access ladder, and an octagonal service platform.
  const feet = [new THREE.Vector3(-0.4, 0.04, -0.36), new THREE.Vector3(-0.4, 0.04, 0.36), new THREE.Vector3(0.4, 0.04, 0)];
  for (const foot of feet) {
    rod(mast, foot, new THREE.Vector3(foot.x * 0.28, 1.08, foot.z * 0.28), 0.065, hull);
    assets.box(mast, foot.x, 0.025, foot.z, 0.17, 0.05, 0.17, deck);
  }
  for (const side of [-1, 1]) {
    rod(mast, new THREE.Vector3(-0.4, 0.1, side * 0.36), new THREE.Vector3(0.16, 0.88, 0), 0.025, rail);
    rod(mast, new THREE.Vector3(-0.64, 0.04, side * 0.15), new THREE.Vector3(-0.24, 1.12, side * 0.15), 0.027, rail);
  }
  for (let i = 0; i < 9; i++) {
    const t = i / 8;
    rod(mast, new THREE.Vector3(-0.64 + t * 0.4, 0.04 + t * 1.08, -0.15),
      new THREE.Vector3(-0.64 + t * 0.4, 0.04 + t * 1.08, 0.15), 0.023, metal);
  }
  const platform = new THREE.Group();
  platform.name = 'radar-service-platform';
  mast.add(platform);
  const platformMesh = new THREE.Mesh(assets.geometry('radar-service-platform', () => new THREE.CylinderGeometry(0.5, 0.5, 1, 8)), assets.material(deck, 0.08, 0.48));
  platformMesh.position.y = 1.08;
  platformMesh.scale.set(1.25, 0.07, 1.9);
  platformMesh.castShadow = platformMesh.receiveShadow = true;
  platform.add(platformMesh);
  const rim = Array.from({ length: 8 }, (_, i) => {
    const angle = i * Math.PI / 4;
    return new THREE.Vector3(Math.sin(angle) * 0.6, 1.12, Math.cos(angle) * 0.91);
  });
  rim.forEach((from, i) => {
    const to = rim[(i + 1) % rim.length];
    rod(platform, from, from.clone().add(new THREE.Vector3(0, 0.3, 0)), 0.023, rail);
    for (const height of [0.1, 0.2, 0.3]) {
      const rise = new THREE.Vector3(0, height, 0);
      rod(platform, from.clone().add(rise), to.clone().add(rise), 0.018, height === 0.3 ? 0xd0b682 : rail);
    }
  });
  assets.box(mast, 0, 1.36, 0, 0.2, 0.49, 0.2, hull);
  for (const side of [-1, 1]) {
    rod(mast, new THREE.Vector3(side * 0.34, 1.12, 0), new THREE.Vector3(0, 1.66, 0), 0.04, hull);
    assets.cylinder(mast, 0, 1.42, side * 0.74, 0.025, 0.6, rail, 0.4);
    rod(mast, new THREE.Vector3(-0.48, 1.14, side * 0.55), new THREE.Vector3(0, 1.69, 0), 0.012, metal);
  }
  assets.cylinder(mast, 0, 1.71, 0, 0.21, 0.19, hull, 0.3);
  const radar = new THREE.Group();
  radar.name = 'bridge-radar-rotor';
  radar.position.y = 1.84;
  mast.add(radar);
  // The long rectangular open-array scanner rotates on its central vertical bearing.
  assets.cylinder(radar, 0, -0.025, 0, 0.18, 0.09, metal, 0.4);
  assets.box(radar, 0, 0.065, 0, 0.13, 0.13, 2, hull, 0.18);
  assets.box(radar, 0.067, 0.065, 0, 0.012, 0.047, 1.86, 0x778e98, 0.3);
  for (const side of [-1, 1]) assets.box(radar, 0, 0.065, side * 0.98, 0.145, 0.145, 0.045, rail, 0.2);
  assets.batch(radar);
  assets.animateObject(radar, time => { radar.rotation.y = time * 1.05; });
  assets.batch(mast);

  const radome = new THREE.Group();
  radome.name = 'bridge-weather-radome';
  weather.add(radome);
  assets.cylinder(radome, -0.2, 0.12, -beam * 0.27, 0.22, 0.24, hull);
  assets.sphere(radome, -0.2, 0.38, -beam * 0.27, 0.46, hull);
  assets.batch(radome);

  const wind = new THREE.Group();
  wind.name = 'bridge-anemometer-and-vane';
  wind.position.set(0.1, 0, beam * 0.28);
  weather.add(wind);
  assets.cylinder(wind, 0, 0.5, 0, 0.035, 1, metal, 0.5);
  const cups = new THREE.Group();
  cups.name = 'bridge-anemometer-rotor';
  cups.position.y = 0.98;
  wind.add(cups);
  const cupGeometry = assets.geometry('anemometer-cup', () => new THREE.SphereGeometry(0.5, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2));
  const cupMaterial = assets.surface('anemometer-cup', () => new THREE.MeshStandardMaterial({ color: metal, metalness: 0.4, roughness: 0.48, side: THREE.DoubleSide }));
  for (let i = 0; i < 3; i++) {
    const angle = i * Math.PI * 2 / 3;
    const x = Math.cos(angle) * 0.22, z = Math.sin(angle) * 0.22;
    rod(cups, new THREE.Vector3(), new THREE.Vector3(x, 0, z), 0.018, metal);
    const cup = new THREE.Mesh(cupGeometry, cupMaterial);
    cup.position.set(x, 0, z);
    cup.scale.setScalar(0.14);
    cup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(-Math.sin(angle), 0, Math.cos(angle)));
    cup.castShadow = cup.receiveShadow = true;
    cups.add(cup);
  }
  assets.batch(cups);
  assets.animateObject(cups, time => { cups.rotation.y = time * 6 + 0.65 * Math.sin(time * 0.85); });
  const vane = new THREE.Group();
  vane.name = 'bridge-wind-vane';
  vane.position.y = 0.74;
  wind.add(vane);
  assets.box(vane, 0, 0, 0, 0.63, 0.018, 0.025, metal, 0.4);
  assets.box(vane, -0.23, 0.045, 0, 0.17, 0.13, 0.018, hull, 0.3);
  const arrow = new THREE.Mesh(assets.geometry('wind-vane-arrow', () => new THREE.ConeGeometry(0.055, 0.14, 3)), assets.material(metal, 0.4));
  arrow.position.x = 0.32;
  arrow.rotation.z = -Math.PI / 2;
  arrow.castShadow = arrow.receiveShadow = true;
  vane.add(arrow);
  assets.batch(vane);
  assets.animateObject(vane, time => { vane.rotation.y = 0.65 + 0.28 * Math.sin(time * 0.18) + 0.1 * Math.sin(time * 0.51); });
  assets.batch(wind);

  const aerials = new THREE.Group();
  aerials.name = 'bridge-roof-antennas';
  weather.add(aerials);
  for (const side of [-1, 1]) {
    assets.cylinder(aerials, -0.45, 0.43, side * beam * 0.4, 0.025, 0.86, rail, 0.4);
    assets.cylinder(aerials, -0.45, 0.06, side * beam * 0.4, 0.09, 0.12, hull);
  }
  assets.sphere(aerials, -0.45, 0.88, beam * 0.4, 0.055, 0xd5493b);
  assets.batch(aerials);
}
