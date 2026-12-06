import * as THREE from 'three';
import { DECK_HEIGHT, deckElevation, deckOffsetX, ThreeAssets } from '@/systems/ThreeAssets';

/** The bridge sits one level above the top deck, supported only by that deck's stern apron. */
export function buildSternBridge(parent: THREE.Group, assets: ThreeAssets, height: number, deckCount: number): THREE.Group {
  const bridge = new THREE.Group();
  bridge.name = 'stern-bridge';
  const topDeck = deckCount - 1;
  bridge.position.set(deckOffsetX(topDeck) - 1.05, deckElevation(deckCount), (height - 1) / 2);
  parent.add(bridge);
  const depth = Math.max(1.7, height * 0.45);
  const support = assets.box(bridge, 0, -DECK_HEIGHT / 2, 0, 0.82, DECK_HEIGHT, depth * 0.88, 0xe4e4d5);
  support.name = 'stern-bridge-support';
  for (const side of [-1, 1]) assets.box(bridge, 0, -DECK_HEIGHT + 0.65,
    side * (depth * 0.44 + 0.015), 0.44, 0.3, 0.025, 0x294d60, 0.18);
  assets.box(bridge, 0, -0.055, 0, 1.22, 0.11, depth + 0.3, 0xd6c39d);
  const cabin = assets.box(bridge, 0, 0.31, 0, 0.92, 0.62, depth, 0xe4e4d5);
  cabin.name = 'stern-bridge-cabin';
  assets.box(bridge, 0.485, 0.42, 0, 0.035, 0.28, Math.max(1.5, height * 0.4), 0x294d60, 0.18);
  assets.box(bridge, 0, 0.66, 0, 1.08, 0.1, Math.max(1.9, height * 0.49), 0xd6c39d);
  assets.cylinder(bridge, 0, 1.15, 0, 0.045, 0.9, 0xe4e4d5, 0.5);
  assets.box(bridge, 0, 1.51, 0, 0.72, 0.035, 0.06, 0x334f5a, 0.5);
  assets.box(bridge, 0.03, 1.29, 0.22, 0.025, 0.26, 0.36, 0xd16a51);
  return bridge;
}
