import * as THREE from 'three';
import { isSlantedWall, WallSegment } from '@/core/DeckManager';
import { WINDOW_BASE_Y, WINDOW_RAKE, WINDOW_TOP_Y } from '@/systems/WallPanels';

const GLASS_CLEARANCE = 0.008;

/** Deck-local cut planes for partitions meeting a finite slanted glass panel. */
export function slantedWallCuts(wall: WallSegment, glazing: readonly WallSegment[]): THREE.Plane[] {
  if (isSlantedWall(wall.style)) return [];
  const center = edgeCenter(wall);
  const cuts = new Map<string, THREE.Plane>();
  for (const panel of glazing) {
    // Parallel neighbors only share an end; they must retain their full length.
    if (!isSlantedWall(panel.style) || wall.edge % 2 === panel.edge % 2) continue;
    const origin = edgeCenter(panel);
    const normal = [new THREE.Vector3(0, 0, -1), new THREE.Vector3(1, 0, 0),
      new THREE.Vector3(0, 0, 1), new THREE.Vector3(-1, 0, 0)][panel.edge];
    const offset = center.clone().sub(origin);
    const depth = normal.dot(offset);
    const across = normal.z * offset.x - normal.x * offset.z;
    // Only the partition in the glass's own row meets its sloping footprint.
    if (depth < -0.51 || depth > 0.01 || Math.abs(across) > 0.51) continue;
    const slope = WINDOW_RAKE / (WINDOW_TOP_Y - WINDOW_BASE_Y);
    const plane = new THREE.Plane(new THREE.Vector3(normal.x, slope, normal.z),
      -normal.dot(origin) - slope * WINDOW_BASE_Y).normalize();
    plane.constant += GLASS_CLEARANCE;
    cuts.set(`${panel.edge}:${normal.dot(origin)}`, plane);
  }
  return [...cuts.values()];
}

function edgeCenter(segment: WallSegment): THREE.Vector3 {
  return new THREE.Vector3(
    segment.x + (segment.edge === 1 ? 0.5 : segment.edge === 3 ? -0.5 : 0), 0,
    segment.y + (segment.edge === 2 ? 0.5 : segment.edge === 0 ? -0.5 : 0),
  );
}

/** Cut actual geometry before batching; shared source geometry stays untouched. */
export function trimWallMeshes(group: THREE.Group, cuts: readonly THREE.Plane[]): void {
  if (!cuts.length) return;
  group.updateWorldMatrix(true, true);
  const deckToWorld = group.parent?.matrixWorld ?? new THREE.Matrix4();
  const meshes: THREE.Mesh[] = [];
  group.traverse((node) => { if (node instanceof THREE.Mesh) meshes.push(node); });
  for (const mesh of meshes) {
    const deckToMesh = mesh.matrixWorld.clone().invert().multiply(deckToWorld);
    for (const cut of cuts) {
      const geometry = clipConvexGeometry(mesh.geometry, cut.clone().applyMatrix4(deckToMesh));
      if (!geometry) continue;
      if (mesh.userData.ownedGeometry) mesh.geometry.dispose();
      mesh.geometry = geometry;
      mesh.userData.ownedGeometry = true;
    }
  }
}

interface Vertex { position: THREE.Vector3; normal: THREE.Vector3; uv: THREE.Vector2 }

/** Wall components are convex boxes or panes, so each new cut has one convex cap. */
function clipConvexGeometry(source: THREE.BufferGeometry, plane: THREE.Plane): THREE.BufferGeometry | null {
  const positions = source.getAttribute('position');
  const normals = source.getAttribute('normal');
  const uvs = source.getAttribute('uv');
  let outside = false;
  for (let i = 0; i < positions.count; i++) {
    if (plane.distanceToPoint(new THREE.Vector3().fromBufferAttribute(positions, i)) > 1e-7) { outside = true; break; }
  }
  if (!outside) return null;
  const output: Vertex[] = [], rim: THREE.Vector3[] = [];
  const read = (index: number): Vertex => ({
    position: new THREE.Vector3().fromBufferAttribute(positions, index),
    normal: new THREE.Vector3().fromBufferAttribute(normals, index),
    uv: new THREE.Vector2(uvs.getX(index), uvs.getY(index)),
  });
  const count = source.index?.count ?? positions.count;
  for (let i = 0; i < count; i += 3) {
    const triangle = [0, 1, 2].map((j) => read(source.index ? source.index.getX(i + j) : i + j));
    const polygon: Vertex[] = [];
    for (let j = 0; j < 3; j++) {
      const from = triangle[j], to = triangle[(j + 1) % 3];
      const fromDistance = plane.distanceToPoint(from.position), toDistance = plane.distanceToPoint(to.position);
      if (fromDistance <= 0) polygon.push(from);
      if ((fromDistance < 0 && toDistance > 0) || (fromDistance > 0 && toDistance < 0)) {
        const t = fromDistance / (fromDistance - toDistance);
        const point = from.position.clone().lerp(to.position, t);
        polygon.push({ position: point, normal: from.normal.clone().lerp(to.normal, t).normalize(), uv: from.uv.clone().lerp(to.uv, t) });
        if (!rim.some((other) => other.distanceToSquared(point) < 1e-12)) rim.push(point);
      }
    }
    for (let j = 1; j < polygon.length - 1; j++) output.push(polygon[0], polygon[j], polygon[j + 1]);
  }
  if (rim.length >= 3) {
    const center = rim.reduce((sum, point) => sum.add(point), new THREE.Vector3()).divideScalar(rim.length);
    const u = new THREE.Vector3(Math.abs(plane.normal.y) < 0.9 ? 0 : 1, Math.abs(plane.normal.y) < 0.9 ? 1 : 0, 0).cross(plane.normal).normalize();
    const v = plane.normal.clone().cross(u);
    rim.sort((a, b) => {
      const da = a.clone().sub(center), db = b.clone().sub(center);
      return Math.atan2(da.dot(v), da.dot(u)) - Math.atan2(db.dot(v), db.dot(u));
    });
    const cap = (point: THREE.Vector3): Vertex => ({ position: point, normal: plane.normal, uv: new THREE.Vector2(point.dot(u), point.dot(v)) });
    for (let i = 0; i < rim.length; i++) output.push(cap(center), cap(rim[i]), cap(rim[(i + 1) % rim.length]));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(output.flatMap((vertex) => vertex.position.toArray()), 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(output.flatMap((vertex) => vertex.normal.toArray()), 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(output.flatMap((vertex) => vertex.uv.toArray()), 2));
  return geometry;
}
