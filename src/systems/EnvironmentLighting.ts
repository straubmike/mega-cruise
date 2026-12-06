import * as THREE from 'three';
import { SimSnapshot } from '@/sim/types';
import { deckWidth } from '@/sim/DeckLayout';

/** Cool evening fill at the repair yard; daylight returns when the ship sails. */
export class EnvironmentLighting {
  private readonly root = new THREE.Group();
  private readonly sky = new THREE.HemisphereLight(0xd8eff4, 0x87968b, 2.1);
  private readonly sun = new THREE.DirectionalLight(0xffedcf, 3.2);
  private readonly fill = new THREE.DirectionalLight(0xbbdfe8, 0.8);
  private blend = -1;
  private shadowSize = 0;

  constructor(scene: THREE.Scene) {
    this.sun.position.set(-8, 24, 12);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.far = 110;
    this.sun.shadow.normalBias = 0.025;
    this.sun.shadow.bias = -0.0002;
    this.fill.position.set(12, 10, -10);
    this.root.add(this.sky, this.sun, this.sun.target, this.fill, this.fill.target);
    scene.add(this.root);
  }

  update(dt: number, snap: SimSnapshot, shipX = 0, shipZ = 0): void {
    this.sun.position.set(shipX - 8, 24, shipZ + 12);
    this.sun.target.position.set(shipX, 0, shipZ);
    this.fill.position.set(shipX + 12, 10, shipZ - 10);
    this.fill.target.position.set(shipX, 0, shipZ);
    const target = snap.phase === 'drydock' ? 1 : 0;
    this.blend = this.blend < 0 ? target : THREE.MathUtils.lerp(this.blend, target, Math.min(1, dt * 3));
    this.sky.intensity = THREE.MathUtils.lerp(2.1, 1.05, this.blend);
    this.sun.intensity = THREE.MathUtils.lerp(3.2, 1.1, this.blend);
    this.fill.intensity = THREE.MathUtils.lerp(0.8, 0.65, this.blend);
    this.sky.color.setRGB(0.69 + (1 - this.blend) * 0.16, 0.81 + (1 - this.blend) * 0.12, 0.96);
    this.sky.groundColor.set(this.blend > 0.5 ? 0x746355 : 0x87968b);
    const size = Math.max(28, deckWidth(snap.hullWidth, snap.deckCount, 0) + 12, snap.hullHeight + 14);
    if (size !== this.shadowSize) {
      this.shadowSize = size;
      const camera = this.sun.shadow.camera;
      camera.left = camera.bottom = -size;
      camera.right = camera.top = size;
      camera.updateProjectionMatrix();
    }
  }

  dispose(): void {
    this.sun.shadow.dispose();
    this.root.removeFromParent();
  }
}
