/* Room footprints. Two kinds:
   - Rectangles { x, z, w, d }: centre, width along x, depth along z, in whole metres.
   - Outlines: a list of [x, z] points going round the room. Walls follow every edge,
     so a curve is simply a run of close points. */

export const WALL = 0.3;   // wall thickness, grows inward from the outer edge

const clamp = (v, a, b) => Math.min(Math.max(v, a), b);

export function buildFootprint(rects) {
  const cells = new Set();
  const key = (x, z) => `${x},${z}`;

  for (const r of rects) {
    const x0 = Math.round(r.x - r.w / 2), x1 = Math.round(r.x + r.w / 2);
    const z0 = Math.round(r.z - r.d / 2), z1 = Math.round(r.z + r.d / 2);
    for (let x = x0; x < x1; x++) for (let z = z0; z < z1; z++) cells.add(key(x, z));
  }

  const has = (x, z) => cells.has(key(x, z));

  const edges = [];
  for (const k of cells) {
    const [x, z] = k.split(',').map(Number);
    if (!has(x, z - 1)) edges.push({ horizontal: true, line: z, from: x, to: x + 1, nx: 0, nz: -1 });
    if (!has(x, z + 1)) edges.push({ horizontal: true, line: z + 1, from: x, to: x + 1, nx: 0, nz: 1 });
    if (!has(x - 1, z)) edges.push({ horizontal: false, line: x, from: z, to: z + 1, nx: -1, nz: 0 });
    if (!has(x + 1, z)) edges.push({ horizontal: false, line: x + 1, from: z, to: z + 1, nx: 1, nz: 0 });
  }

  const runs = mergeEdges(edges);

  function walkable(x, z, r = 0.5) {
    const x0 = Math.floor(x - r), x1 = Math.floor(x + r);
    const z0 = Math.floor(z - r), z1 = Math.floor(z + r);
    return has(x0, z0) && has(x1, z0) && has(x0, z1) && has(x1, z1);
  }

  return {
    cells, has, runs, walkable,
    nearest: (x, z) => nearestEdge(runs, x, z),
  };
}

/* A room drawn as a polygon. */
export function outlineFootprint(poly) {
  return {
    outline: poly,
    runs: [],
    has: (x, z) => polygonContains(poly, x + 0.5, z + 0.5),
    walkable: (x, z, r = 0.5) => polygonWalkable(poly, x, z, r),
    nearest: (x, z) => nearestOnOutline(poly, x, z),
  };
}

/* The smallest rectangle around a polygon. */
export function boundsRect(poly) {
  const xs = poly.map((p) => p[0]);
  const zs = poly.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const z0 = Math.min(...zs), z1 = Math.max(...zs);
  return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, w: x1 - x0, d: z1 - z0 };
}

/* Average of the corner points. Used to tell inside from outside. */
export function centroid(poly) {
  const n = poly.length;
  return [
    poly.reduce((s, p) => s + p[0], 0) / n,
    poly.reduce((s, p) => s + p[1], 0) / n,
  ];
}

/* Ray casting: is (x, z) inside the polygon? */
export function polygonContains(poly, x, z) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/* Distance from a point to a line segment. */
function segmentDistance(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const L2 = dx * dx + dz * dz;
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / L2, 0, 1);
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

/* True if a body of radius r centred on (x, z) fits inside the polygon. */
export function polygonWalkable(poly, x, z, r = 0.5) {
  if (!polygonContains(poly, x, z)) return false;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const [ax, az] = poly[i];
    const [bx, bz] = poly[(i + 1) % n];
    if (segmentDistance(x, z, ax, az, bx, bz) < r) return false;
  }
  return true;
}

/* Joins unit edges that sit on the same line, facing the same way, into longer runs. */
function mergeEdges(edges) {
  const groups = new Map();
  for (const e of edges) {
    const k = `${e.horizontal}|${e.line}|${e.nx}|${e.nz}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(e);
  }
  const runs = [];
  for (const list of groups.values()) {
    list.sort((a, b) => a.from - b.from);
    let cur = null;
    for (const e of list) {
      if (cur && cur.to === e.from) cur.to = e.to;
      else {
        cur = { ...e };
        runs.push(cur);
      }
    }
  }
  return runs;
}

/* The outer wall nearest to (x, z) on a rectangle footprint. */
export function nearestEdge(runs, x, z) {
  let best = null;
  for (const r of runs) {
    const px = r.horizontal ? clamp(x, r.from, r.to) : r.line;
    const pz = r.horizontal ? r.line : clamp(z, r.from, r.to);
    const d = Math.hypot(x - px, z - pz);
    if (!best || d < best.d) best = { d, px, pz, nx: r.nx, nz: r.nz };
  }
  return best;
}

/* The polygon edge nearest to (x, z), with its outward normal. */
export function nearestOnOutline(poly, x, z) {
  const c = centroid(poly);
  const n = poly.length;
  let best = null;
  for (let i = 0; i < n; i++) {
    const [ax, az] = poly[i];
    const [bx, bz] = poly[(i + 1) % n];
    const dx = bx - ax;
    const dz = bz - az;
    const L2 = dx * dx + dz * dz;
    const t = clamp(((x - ax) * dx + (z - az) * dz) / L2, 0, 1);
    const px = ax + t * dx;
    const pz = az + t * dz;
    const d = Math.hypot(x - px, z - pz);
    if (!best || d < best.d) {
      const L = Math.sqrt(L2);
      let nx = -dz / L;
      let nz = dx / L;
      const mx = (ax + bx) / 2;
      const mz = (az + bz) / 2;
      if (nx * (mx - c[0]) + nz * (mz - c[1]) < 0) { nx = -nx; nz = -nz; }   // point away from the room
      best = { d, px, pz, nx, nz };
    }
  }
  return best;
}

/* Which side of the room a rectangle wall run is on. */
export function sideOf(r) {
  if (r.horizontal) return r.nz < 0 ? 'north' : 'south';
  return r.nx < 0 ? 'west' : 'east';
}

/* Removes the cut intervals from [from, to] and returns the pieces that remain. */
export function subtract(from, to, cuts) {
  let pieces = [[from, to]];
  for (const [c0, c1] of cuts) {
    pieces = pieces.flatMap(([p0, p1]) => {
      if (c1 <= p0 || c0 >= p1) return [[p0, p1]];
      const out = [];
      if (c0 > p0) out.push([p0, c0]);
      if (c1 < p1) out.push([c1, p1]);
      return out;
    });
  }
  return pieces;
}
