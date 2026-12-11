// Collision world: a BVH of the drivable ground (tagged with surface type) and a BVH of barriers.
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';

export const SURF = { NONE: 0, TRACK: 1, KERB: 2, RUNOFF: 3, ASTRO: 4, GRASS: 5, GRAVEL: 6 };

// grip multiplies tyre mu, crr = rolling resistance coefficient, onTrack = inside track limits
export const SURF_PROPS = [
  { name: 'none', grip: 1.0, crr: 0.015, rumble: 0, onTrack: false },
  { name: 'asphalt', grip: 1.0, crr: 0.015, rumble: 0, onTrack: true },
  { name: 'kerb', grip: 0.93, crr: 0.02, rumble: 1, onTrack: true },
  { name: 'run-off', grip: 0.97, crr: 0.02, rumble: 0, onTrack: false },
  { name: 'astroturf', grip: 0.78, crr: 0.045, rumble: 0.3, onTrack: false },
  { name: 'grass', grip: 0.58, crr: 0.08, rumble: 0.5, onTrack: false },
  { name: 'gravel', grip: 0.5, crr: 0.24, rumble: 1, onTrack: false },
];

// Material names in the Magny-Cours model -> surface type (0 = not ground)
export function classifyGround(name) {
  const n = name.toUpperCase();
  if (/^ROAD_TRACK_1_|^STRP_|^RDCP_TRACK|^DECALPITGRID/.test(n)) return SURF.TRACK;
  if (/^RMBL/.test(n)) return SURF.KERB;
  if (/^ROAD/.test(n)) return SURF.RUNOFF;
  if (/^ASTROTURF/.test(n)) return SURF.ASTRO;
  if (/^GRVL_|^SANDA/.test(n)) return SURF.GRAVEL;
  if (/^GRASS_(MC|TERRAIN|TRACKVERGES)|^GRASSPARK/.test(n)) return SURF.GRASS;
  return SURF.NONE;
}

export function isWall(name) {
  return /^(TYREWALL|CONCG|CONCY|GRDL_FENCE|GRDL_SAFETYFENCE|WALLBROWN|WALLCEMENT|DIRTYWALL|WALLWHITE)/i.test(name);
}

// parts: [{ positions: Float32Array (world xyz), index: Uint32Array|Uint16Array|null, surf: number }]
function mergeParts(parts) {
  let nv = 0, ni = 0;
  for (const p of parts) { nv += p.positions.length / 3; ni += p.index ? p.index.length : p.positions.length / 3; }
  const pos = new Float32Array(nv * 3), surf = new Uint8Array(nv), idx = new Uint32Array(ni);
  let vo = 0, io = 0;
  for (const p of parts) {
    const cnt = p.positions.length / 3;
    pos.set(p.positions, vo * 3);
    surf.fill(p.surf || 0, vo, vo + cnt);
    if (p.index) { for (let k = 0; k < p.index.length; k++) idx[io + k] = p.index[k] + vo; io += p.index.length; }
    else { for (let k = 0; k < cnt; k++) idx[io + k] = vo + k; io += cnt; }
    vo += cnt;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return { geometry: g, surf };
}

export class CollisionWorld {
  constructor(groundParts, wallParts) {
    const ground = mergeParts(groundParts);
    this.groundGeom = ground.geometry;
    this.groundSurf = ground.surf; // per vertex (BVH reorders indices, not vertices)
    this.groundBVH = new MeshBVH(this.groundGeom, { maxLeafTris: 8 });
    this.groundTris = this.groundGeom.index.count / 3;
    if (wallParts.length) {
      const walls = mergeParts(wallParts);
      this.wallGeom = walls.geometry;
      this.wallBVH = new MeshBVH(this.wallGeom, { maxLeafTris: 8 });
      this.wallTris = this.wallGeom.index.count / 3;
    } else { this.wallBVH = null; this.wallTris = 0; }
    this._ray = new THREE.Ray();
    this._a = new THREE.Vector3(); this._b = new THREE.Vector3(); this._c = new THREE.Vector3();
    this._target = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 };
  }

  // Returns {distance, point, normal, surf} or null. Results reuse `out` if given.
  raycast(origin, dir, far, out) {
    this._ray.origin.copy(origin); this._ray.direction.copy(dir);
    const hit = this.groundBVH.raycastFirst(this._ray, THREE.DoubleSide, 0, far);
    if (!hit) return null;
    const res = out || { point: new THREE.Vector3(), normal: new THREE.Vector3(), distance: 0, surf: 0 };
    const index = this.groundGeom.index, pos = this.groundGeom.attributes.position;
    const i0 = index.getX(hit.faceIndex * 3), i1 = index.getX(hit.faceIndex * 3 + 1), i2 = index.getX(hit.faceIndex * 3 + 2);
    this._a.fromBufferAttribute(pos, i0); this._b.fromBufferAttribute(pos, i1); this._c.fromBufferAttribute(pos, i2);
    this._b.sub(this._a); this._c.sub(this._a);
    res.normal.crossVectors(this._b, this._c).normalize();
    if (res.normal.dot(dir) > 0) res.normal.negate();
    res.point.copy(hit.point);
    res.distance = hit.distance;
    res.surf = this.groundSurf[i0];
    return res;
  }

  // closest barrier point within maxDist of p, or null
  closestWall(p, maxDist) {
    if (!this.wallBVH) return null;
    const r = this.wallBVH.closestPointToPoint(p, this._target, 0, maxDist);
    return r && r.distance < maxDist ? r : null;
  }
}
