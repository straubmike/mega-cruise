import * as THREE from 'three';

/** A long cruise-ship foredeck, measured forward from the rectangular build grid. */
export const bowLength = (height: number): number => Math.max(7.4, height * 0.65);
export const HULL_WATERLINE_Y = -0.17;
export const HULL_KEEL_Y = -1.05;
export const HULL_BILGE_Y = -0.84;
export const HULL_BILGE_BEAM = 0.76;

/** Complete build grid inside an elongated, tapered foredeck and a rounded stern. Bow is +X. */
export function shipOutline(width: number, height: number, pointedBow = true): THREE.Shape {
  const shape = new THREE.Shape();
  const top = -0.72, bottom = height - 0.28, center = (height - 1) / 2;
  shape.moveTo(-0.6, -top);
  if (pointedBow) {
    const length = bowLength(height);
    shape.lineTo(width - 0.4, -top);
    shape.bezierCurveTo(width + length * 0.12, -top, width + length * 0.66, -center + height * 0.12, width + length, -center);
    shape.bezierCurveTo(width + length * 0.66, -center - height * 0.12, width + length * 0.12, -bottom, width - 0.4, -bottom);
  } else {
    // Keep the radius within the side overhang so every front build cell still fits.
    const front = width - 0.5, radius = 0.22;
    shape.lineTo(front - radius, -top);
    shape.quadraticCurveTo(front, -top, front, -top - radius);
    shape.lineTo(front, -bottom + radius);
    shape.quadraticCurveTo(front, -bottom, front - radius, -bottom);
  }
  shape.lineTo(-0.6, -bottom);
  shape.quadraticCurveTo(-1.85, -bottom, -1.85, -center);
  shape.quadraticCurveTo(-1.85, -top, -0.6, -top);
  return shape;
}

/** Closed underwater body with rounded bilges, a flat keel, and a raked bow stem. */
export function underwaterHullGeometry(width: number, height: number): THREE.BufferGeometry {
  const contour = shipOutline(width, height).getPoints(48);
  if (contour[0].distanceTo(contour[contour.length - 1]) < 0.0001) contour.pop();
  if (THREE.ShapeUtils.isClockWise(contour)) contour.reverse();
  const profiles = [
    { y: HULL_WATERLINE_Y, beam: 1, bow: 0, stern: 0 },
    { y: -0.34, beam: 0.98, bow: 0.14, stern: 0.05 },
    { y: -0.61, beam: 0.91, bow: 0.55, stern: 0.16 },
    { y: HULL_BILGE_Y, beam: HULL_BILGE_BEAM, bow: 1.05, stern: 0.32 },
    { y: HULL_KEEL_Y, beam: 0.42, bow: 1.55, stern: 0.55 },
  ];
  const centerZ = (height - 1) / 2;
  const positions: number[] = [], uv: number[] = [], indices: number[] = [];
  const rings: THREE.Vector2[][] = [];
  for (const profile of profiles) {
    const ring = contour.map((p) => {
      const bowT = THREE.MathUtils.clamp((p.x - (width - 0.4)) / (bowLength(height) + 0.4), 0, 1);
      const sternT = THREE.MathUtils.clamp((0.4 - p.x) / 2.25, 0, 1);
      const x = p.x - profile.bow * bowT + profile.stern * sternT;
      const z = centerZ + (-p.y - centerZ) * profile.beam;
      positions.push(x, profile.y, z);
      uv.push(x, z);
      return new THREE.Vector2(x, z);
    });
    rings.push(ring);
  }
  const count = contour.length;
  // The shape's XY convention becomes clockwise in world XZ after conversion.
  for (let ring = 0; ring < profiles.length - 1; ring++) {
    for (let i = 0; i < count; i++) {
      const a = ring * count + i, b = ring * count + (i + 1) % count;
      const c = b + count, d = a + count;
      indices.push(a, c, b, a, d, c);
    }
  }
  for (const ring of [0, profiles.length - 1]) {
    const points = rings[ring];
    for (const triangle of THREE.ShapeUtils.triangulateShape(points, [])) {
      const [a, b, c] = triangle;
      const cross = (points[b].x - points[a].x) * (points[c].y - points[a].y) -
        (points[b].y - points[a].y) * (points[c].x - points[a].x);
      const flip = ring === 0 ? cross > 0 : cross < 0;
      indices.push(ring * count + a, ring * count + (flip ? c : b), ring * count + (flip ? b : c));
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** Thin side/stern walls with an open bow: there is no opaque backing behind glazing. */
export function cabinWallOutline(width: number, height: number): THREE.Shape {
  const shape = new THREE.Shape();
  const front = width - 1.5, top = -0.5, bottom = height - 0.5, center = (height - 1) / 2;
  const thickness = 0.12;
  shape.moveTo(front, -top);
  shape.lineTo(-0.6, -top);
  shape.quadraticCurveTo(-1.85, -top, -1.85, -center);
  shape.quadraticCurveTo(-1.85, -bottom, -0.6, -bottom);
  shape.lineTo(front, -bottom);
  shape.lineTo(front, -bottom + thickness);
  shape.lineTo(-0.6, -bottom + thickness);
  shape.quadraticCurveTo(-1.85 + thickness, -bottom + thickness, -1.85 + thickness, -center);
  shape.quadraticCurveTo(-1.85 + thickness, -top - thickness, -0.6, -top - thickness);
  shape.lineTo(front, -top - thickness);
  shape.closePath();
  return shape;
}
