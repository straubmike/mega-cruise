import * as THREE from 'three';
import { WallEdge } from '@/core/DeckManager';

export interface GridPointer {
  x: number;
  y: number;
  isDown: boolean;
  event: PointerEvent;
  leftButtonDown: () => boolean;
  rightButtonDown: () => boolean;
}

/** Pick the active deck plane so furniture and walls never steal a build click. */
export class GridInteraction {
  private static ray = new THREE.Raycaster();
  private static plane = new THREE.Plane(new THREE.Vector3(0, 1, 0));
  private static point = new THREE.Vector3();
  private static ndc = new THREE.Vector2();

  static worldPoint(pointer: GridPointer, camera: THREE.Camera, canvas: HTMLCanvasElement, elevation: number): THREE.Vector3 | null {
    const rect = canvas.getBoundingClientRect();
    this.ndc.set(pointer.x / rect.width * 2 - 1, 1 - pointer.y / rect.height * 2);
    this.ray.setFromCamera(this.ndc, camera);
    this.plane.constant = -elevation;
    return this.ray.ray.intersectPlane(this.plane, this.point);
  }

  static getCellAtPointer(pointer: GridPointer, camera: THREE.Camera, canvas: HTMLCanvasElement,
    width: number, height: number, elevation: number, originX = 0, originZ = 0): { x: number; y: number } | null {
    const point = this.worldPoint(pointer, camera, canvas, elevation);
    if (!point) return null;
    const x = Math.floor(point.x - originX + 0.5);
    const y = Math.floor(point.z - originZ + 0.5);
    return x >= 0 && y >= 0 && x < width && y < height ? { x, y } : null;
  }

  static nearestEdge(cell: { x: number; y: number }, point: THREE.Vector3): { edge: WallEdge; distance: number } {
    const distances = [point.z - cell.y + 0.5, cell.x + 0.5 - point.x,
      cell.y + 0.5 - point.z, point.x - cell.x + 0.5];
    const distance = Math.min(...distances);
    return { edge: distances.indexOf(distance) as WallEdge, distance };
  }
}
