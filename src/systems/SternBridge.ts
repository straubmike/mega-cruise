import * as THREE from 'three';
import { DECK_HEIGHT, deckElevation, ThreeAssets } from '@/systems/ThreeAssets';

/** The bridge sits on its own level above the highest playable deck, including in cutaway views. */
export function buildSternBridge(parent: THREE.Group, assets: ThreeAssets, height: number, deckCount: number): THREE.Group {
  const bridge = new THREE.Group();
  bridge.name = 'stern-bridge';
  bridge.position.set(-1.05, deckElevation(deckCount), (height - 1) / 2);
  parent.add(bridge);
  const depth = Math.max(1.7, height * 0.45);
  const supportHeight = deckCount * DECK_HEIGHT;
  const support = assets.box(bridge, 0, -supportHeight / 2, 0, 0.82, supportHeight, depth * 0.88, 0xe4e4d5);
  support.name = 'stern-bridge-support';
  assets.box(bridge, 0, -0.055, 0, 1.22, 0.11, depth + 0.3, 0xc4ae87);
  const cabin = assets.box(bridge, 0, 0.31, 0, 0.92, 0.62, depth, 0xecebdd);
  cabin.name = 'stern-bridge-cabin';
  assets.box(bridge, 0.485, 0.42, 0, 0.035, 0.28, Math.max(1.5, height * 0.4), 0x386d7c, 0.25);
  assets.box(bridge, 0, 0.66, 0, 1.08, 0.1, Math.max(1.9, height * 0.49), 0xe9e5d4);
  assets.cylinder(bridge, 0, 1.15, 0, 0.045, 0.9, 0xe9e5d4, 0.5);
  assets.box(bridge, 0, 1.51, 0, 0.72, 0.035, 0.06, 0x607a7d, 0.5);
  assets.box(bridge, 0.03, 1.29, 0.22, 0.025, 0.26, 0.36, 0xd16a51);
  // Narrow side windows mark the stair/service core supporting the raised bridge.
  for (let deck = 0; deck < deckCount; deck++) {
    const y = deckElevation(deck) - bridge.position.y + 0.65;
    for (const side of [-1, 1]) assets.box(bridge, 0, y, side * (depth * 0.44 + 0.015), 0.44, 0.3, 0.025, 0x386d7c, 0.25);
  }
  return bridge;
}
