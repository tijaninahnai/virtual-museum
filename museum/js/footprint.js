/* Room footprints. A room is a list of rectangles { x, z, w, d }:
   x and z are the centre, w is the width along x, d is the depth along z, all in whole metres.
   Together the rectangles are the walkable floor. Walls are built on every outer edge,
   so any shape works: square, L, T, U, box-on-box. */

export const WALL = 0.3;   // wall thickness, grows inward from the outer edge

export function buildFootprint(rects) {
  const cells = new Set();
  const key = (x, z) => `${x},${z}`;

  for (const r of rects) {
    const x0 = Math.round(r.x - r.w / 2), x1 = Math.round(r.x + r.w / 2);
    const z0 = Math.round(r.z - r.d / 2), z1 = Math.round(r.z + r.d / 2);
    for (let x = x0; x < x1; x++) for (let z = z0; z < z1; z++) cells.add(key(x, z));
  }

  const has = (x, z) => cells.has(key(x, z));

  // One unit edge for every cell side that faces outside the footprint
  const edges = [];
  for (const k of cells) {
    const [x, z] = k.split(',').map(Number);
    if (!has(x, z - 1)) edges.push({ horizontal: true, line: z, from: x, to: x + 1, nx: 0, nz: -1 });
    if (!has(x, z + 1)) edges.push({ horizontal: true, line: z + 1, from: x, to: x + 1, nx: 0, nz: 1 });
    if (!has(x - 1, z)) edges.push({ horizontal: false, line: x, from: z, to: z + 1, nx: -1, nz: 0 });
    if (!has(x + 1, z)) edges.push({ horizontal: false, line: x + 1, from: z, to: z + 1, nx: 1, nz: 0 });
  }

  const runs = mergeEdges(edges);

  /* True if a body of radius r centred on (x, z) stays on the floor. */
  function walkable(x, z, r = 0.5) {
    const x0 = Math.floor(x - r), x1 = Math.floor(x + r);
    const z0 = Math.floor(z - r), z1 = Math.floor(z + r);
    return has(x0, z0) && has(x1, z0) && has(x0, z1) && has(x1, z1);
  }

  return { cells, has, runs, walkable };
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

const clamp = (v, a, b) => Math.min(Math.max(v, a), b);

/* The outer wall nearest to (x, z): the point on it, its outward normal, and the distance. */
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

/* Which side of the room a wall run is on. */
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
