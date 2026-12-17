import * as THREE from 'three';
import { parsePicture, assignFrames } from './pictures.js';
import { gltfLoader } from './loader.js';

const modelCache = new Map();          // each model file is downloaded and parsed once, then copied for each use
let PICTURES = [];                     // the pictures found in art/, already named as <room>_<number>_<title>
let picturesLoaded = false;
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildFootprint, outlineFootprint, boundsRect, centroid, sideOf, subtract, WALL } from './footprint.js';

const textureLoader = new THREE.TextureLoader();

/* Things the visitor has picked up, kept while the page is open. */
export const grabbed = new Set();
const isVideo = (src) => /\.(mp4|webm)$/i.test(src);

/* Builds one room from its rooms.json entry. Resolves once images and models have loaded.
   res.anim holds per-frame functions (time, ramp). ramp goes 0 to 1 as the room fades in. */
export async function buildRoom(data, extra = []) {
  if (!picturesLoaded) await loadPictures();
  const h = data.height ?? 6;
  const t = data.theme ?? {};
  const rects = data.outline
    ? [boundsRect(data.outline)]
    : (data.shape ?? (data.size ? [{ x: 0, z: 0, w: data.size, d: data.size }] : null));
  if (!rects) throw new Error(`Room "${data.id}" needs a "shape", "size" or "outline"`);

  const footprint = data.outline ? outlineFootprint(data.outline) : buildFootprint(rects);
  const group = new THREE.Group();
  const res = { group, footprint, pickables: [], videos: [], doors: [], conveyors: [], anim: [], bornAt: 0, ropes: data.ropes ?? [], vehicles: [], drive: data.drive ?? null };
  const ramps = data.ramps ?? [];
  // Rock tops marked walk can be stood on, the same as a platform
  const platforms = [
    ...(data.platforms ?? []),
    ...(data.rocks ?? []).filter((r) => r.walk).map((r) => ({ x: r.x, z: r.z, w: r.w, d: r.d, y: r.top })),
  ];
  // Height of the floor at (x, z). y is where the visitor already is, so they stay up on a platform
  // and only come down by walking off its edge or back down the ramp.
  res.groundY = (x, z, y) => {
    for (const r of ramps) {
      if (r.axis === 'x') {
        if (Math.abs(z - r.z) <= r.w / 2 && x >= Math.min(r.x0, r.x1) && x <= Math.max(r.x0, r.x1)) {
          return r.from + ((r.to - r.from) * (x - r.x0)) / (r.x1 - r.x0);
        }
      } else if (Math.abs(x - r.x) <= r.w / 2 && z <= Math.max(r.z0, r.z1) && z >= Math.min(r.z0, r.z1)) {
        return r.from + ((r.to - r.from) * (z - r.z0)) / (r.z1 - r.z0);
      }
    }
    for (const p of platforms) {
      if (Math.abs(x - p.x) <= p.w / 2 && Math.abs(z - p.z) <= p.d / 2 && y >= p.y - 0.5) return p.y;
    }
    return data.floorY ?? 0;     // a room can sit higher (Tumpak Sewu's lagoon is above the floor)
  };

  // Things visitors can't walk through: objects, plinths and conveyor rails.
  const blockers = [
    ...(data.props ?? []).filter((p) => p.stand).map((p) => ({ x: p.x, z: p.z, w: p.stand.w, d: p.stand.d })),
    ...(data.rocks ?? []).map((r) => ({ x: r.x, z: r.z, w: r.w, d: r.d, top: r.top })),
    ...(data.props ?? []).filter((p) => p.block && typeof p.block === 'object').map((p) => ({ x: p.x, z: p.z, w: p.block.w, d: p.block.d })),
    ...(data.pools ?? []).map((p) => ({ x: p.x, z: p.z, w: p.w, d: p.d })),
    ...(data.plants ?? []).filter((p) => p.block ?? (p.type === 'cactus' || p.type === 'rock')).map((p) => ({ x: p.x, z: p.z, w: 0.9, d: 0.9 })),
    ...(data.objects ?? []).map((o) => ({ x: o.x, z: o.z, w: o.base?.w ?? 1.4, d: o.base?.d ?? 1.4 })),
    ...(data.conveyors ?? []).flatMap((c) => [
      { x: c.x - (c.w / 2 + 0.06), z: c.z, w: 0.12, d: c.d },
      { x: c.x + (c.w / 2 + 0.06), z: c.z, w: 0.12, d: c.d },
    ]),
  ];
  const floorOnly = footprint.walkable;
  footprint.walkable = (x, z, r = 0.5, y = 0) =>
    floorOnly(x, z, r) &&
    !blockers.some((b) => (b.top === undefined || y < b.top - 0.5) &&
      Math.abs(x - b.x) < b.w / 2 + r && Math.abs(z - b.z) < b.d / 2 + r);

  const ctx = {
    res, data, t, h, rects, blockers,
    light: new THREE.Color(t.light ?? '#ffffff'),
    wallMat: new THREE.MeshStandardMaterial({ color: t.wall ?? '#f1ece2', roughness: 0.95 }),
    glassMat: new THREE.MeshStandardMaterial({
      color: 0xaed4e6, transparent: true, opacity: 0.16, roughness: 0.05,
      side: THREE.DoubleSide, depthWrite: false,
    }),
    viewTex: data.windowView ? loadView(data.windowView) : null,
    pending: [],
  };

  addShell(ctx);
  addPlatforms(ctx);
  if (data.environment) addEnvironment(data.environment, ctx);
  (data.glazing ?? []).forEach((gl) => addGlazing(gl, ctx));
  addRoomLights(ctx);
  addDust(ctx);
  if (t.smoke) addSmoke(typeof t.smoke === 'number' ? t.smoke : t.smoke.count, ctx, typeof t.smoke === 'number' ? {} : t.smoke);
  (data.conveyors ?? []).forEach((c) => addConveyor(c, ctx));
  (data.doors ?? []).forEach((d) => addDoor(d, ctx));
  (data.tunnels ?? []).forEach((t) => addTunnel(t, ctx));
  (data.boxes ?? []).forEach((b) => addBox(b, ctx));
  flushBoxes(res);
  (data.snow ?? []).forEach((s) => addSnow(s, ctx));
  // Pictures named <room>_<number>_<title> fill the frames of their room, in the order of their numbers
  if (data.frames) {
    const { placed } = assignFrames(PICTURES.filter((p) => p.room === data.id), data.frames);
    data.frames.forEach((f, i) => {
      const item = { title: 'Empty frame', x: f.x, y: f.y, z: f.z, ry: f.ry ?? 0, w: f.w ?? 1.1 };
      if (placed[i]) { item.title = placed[i].title || placed[i].file; item.src = `art/${encodeURIComponent(placed[i].file)}`; }
      addArt(item, ctx);
    });
  }
  (data.signs ?? []).forEach((s) => addSign(s, ctx));
  (data.murals ?? []).forEach((m) => addMural(m, ctx));
  (data.art ?? []).forEach((item) => addArt(item, ctx));
  res.late = (item) => addObject(item, ctx);     // objects that other visitors bring in, like a kart from another room
  (data.objects ?? []).forEach((item) => addObject(item, ctx));
  extra.forEach((item) => addObject(item, ctx));
  (data.ropes ?? []).forEach((r) => addRope(r, ctx));
  (data.plants ?? []).forEach((p) => addPlant(p, ctx));
  (data.props ?? []).forEach((p) => addProp(p, ctx));
  (data.vents ?? []).forEach((v) => addVent(v, ctx));
  (data.pools ?? []).forEach((p) => addPool(p, ctx));
  (data.flames ?? []).forEach((f) => addFlame(f, ctx));

  // the room appears after at most 1.5 s; models that are still loading arrive when they are ready
  await Promise.race([Promise.all(ctx.pending), new Promise((done) => setTimeout(done, 1500))]);
  return res;
}

/* Frees GPU memory and stops videos when leaving a room. */
export function disposeRoom(res) {
  res.videos.forEach(({ el }) => {
    el.pause();
    el.removeAttribute('src');
    el.load();
  });
  res.group.traverse((o) => {
    o.geometry?.dispose();
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    mats.forEach((m) => {
      for (const key in m) if (m[key]?.isTexture) m[key].dispose();
      m.dispose();
    });
  });
}

/* Walls around the outer edge (with any glazing cut out), plus a floor and ceiling per rectangle. */
function addShell(ctx) {
  const { res, t, h, rects, wallMat, data } = ctx;
  if (data.outline) return addOutlineShell(ctx);
  const glazing = data.glazing ?? [];

  for (const r of res.footprint.runs) {
    const holes = glazing
      .filter((g) => sideOf(r) === g.side)
      .map((g) => [Math.max(r.from, g.from), Math.min(r.to, g.to)])
      .filter(([a, b]) => b > a);

    for (const [p0, p1] of subtract(r.from, r.to, holes)) {
      const len = p1 - p0;
      const mid = (p0 + p1) / 2;
      const mesh = new THREE.Mesh(
        r.horizontal ? new THREE.BoxGeometry(len, h, WALL) : new THREE.BoxGeometry(WALL, h, len),
        wallMat
      );
      if (r.horizontal) mesh.position.set(mid, h / 2, r.line - (r.nz * WALL) / 2);
      else mesh.position.set(r.line - (r.nx * WALL) / 2, h / 2, mid);
      res.group.add(mesh);
    }
  }

  const tile = t.tiles ? makeTileTexture() : null;
  const ceilMat = new THREE.MeshStandardMaterial({ color: t.ceiling ?? '#fbf9f4', roughness: 1 });

  for (const r of rects) {
    const floorMat = new THREE.MeshStandardMaterial({
      color: tile ? '#ffffff' : (t.floor ?? '#6b5137'),
      roughness: tile ? 0.4 : 0.6,
    });
    if (tile) {
      const map = tile.clone();
      map.repeat.set(r.w / 1.2, r.d / 1.2);     // 1.2 m tiles
      map.needsUpdate = true;
      floorMat.map = map;
    }

    // Floor sits 5 mm above y = 0 and ceiling 5 mm below the wall tops, so no two faces share a plane (no flicker).
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(r.w, r.d), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(r.x, 0.005, r.z);

    const ceil = new THREE.Mesh(new THREE.PlaneGeometry(r.w, r.d), ceilMat);
    ceil.rotation.x = Math.PI / 2;
    ceil.position.set(r.x, h - 0.005, r.z);

    res.group.add(floor, ceil);
  }
}

/* Floor-to-ceiling glass on one wall, split by thin posts, with the window view outside. */
function addGlazing(gl, ctx) {
  const { res, h, wallMat, glassMat, viewTex, pending, data } = ctx;
  const panel = gl.panel ?? 3;
  const post = gl.post ?? 0.25;

  for (const r of res.footprint.runs) {
    if (sideOf(r) !== gl.side) continue;
    const a = Math.max(r.from, gl.from);
    const b = Math.min(r.to, gl.to);
    if (b - a < 0.01) continue;

    const rot = Math.atan2(-r.nx, -r.nz);                       // faces into the room
    const wallX = (s) => (r.horizontal ? s : r.line - (r.nx * WALL) / 2);
    const wallZ = (s) => (r.horizontal ? r.line - (r.nz * WALL) / 2 : s);

    const n = Math.max(1, Math.round((b - a) / (panel + post)));
    const pw = (b - a - (n + 1) * post) / n;
    const postGeo = r.horizontal
      ? new THREE.BoxGeometry(post, h, WALL)
      : new THREE.BoxGeometry(WALL, h, post);

    if (post > 0) for (let k = 0; k <= n; k++) {
      const s = a + post / 2 + k * (pw + post);
      const m = new THREE.Mesh(postGeo, wallMat);
      m.position.set(wallX(s), h / 2, wallZ(s));
      res.group.add(m);
    }

    const paneGeo = new THREE.PlaneGeometry(pw, h);
    for (let k = 0; k < n; k++) {
      const s = a + post + k * (pw + post) + pw / 2;
      const pane = new THREE.Mesh(paneGeo, glassMat);
      pane.position.set(wallX(s), h / 2, wallZ(s));
      pane.rotation.y = rot;
      res.group.add(pane);
    }

    if (viewTex) {
      const ext = data.windowView.margin ?? 2;        // picture runs 2 m past the glass, so it still fills the view close up
      const bw = (b - a) + 2 * ext;
      const bh = h + 2 * ext;
      const mid = (a + b) / 2;
      const offset = data.windowView.offset ?? 0.05;  // flush just behind the glass
      const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });   // unlit, so the view keeps its colour
      const back = new THREE.Mesh(new THREE.PlaneGeometry(bw, bh), mat);
      back.position.set(
        r.horizontal ? mid : r.line + r.nx * offset,
        h / 2,
        r.horizontal ? r.line + r.nz * offset : mid
      );
      back.rotation.y = rot;
      res.group.add(back);

      const every = data.windowView.repeatEvery ?? 8;
      pending.push(viewTex.then((tex) => {
        if (!tex) return;
        const map = tex.clone();
        const aspect = tex.image.width / tex.image.height;
        map.repeat.set(bw / (bh * aspect), 1);   // keeps the picture's proportions, so it is not stretched
        map.needsUpdate = true;
        mat.map = map;
        mat.needsUpdate = true;
      }));
    }
  }
}

/* Loads the window view once. Mirrored repeats hide the seams, and mipmaps are off to keep it light. */
function loadView(view) {
  return textureLoader.loadAsync(view.src).then((tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.MirroredRepeatWrapping;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    return tex;
  }).catch(() => {
    console.warn('Missing window view:', view.src);
    return null;
  });
}

/* Ceiling light panels on a grid, plus one soft point light per rectangle. */
function addRoomLights({ res, rects, h, t, light }) {
  const panelMat = new THREE.MeshBasicMaterial({ color: light.clone() });

  for (const r of rects) {
    for (let x = r.x - r.w / 2 + 1.75; x < r.x + r.w / 2 - 1; x += 3.5) {
      for (let z = r.z - r.d / 2 + 1.75; z < r.z + r.d / 2 - 1; z += 3.5) {
        if (!res.footprint.has(Math.floor(x), Math.floor(z))) continue;
        const panel = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 1.1), panelMat);
        panel.rotation.x = Math.PI / 2;
        panel.position.set(x, h - 0.03, z);
        res.group.add(panel);
      }
    }

    const pl = new THREE.PointLight(light, 0, 0, 2);
    pl.position.set(r.x, h - 1.2, r.z);
    res.group.add(pl);
    const base = t.roomLight ?? 40;
    res.anim.push((_, ramp) => { pl.intensity = base * ramp; });
  }

  res.anim.push((_, ramp) => {
    panelMat.color.copy(light).multiplyScalar(0.05 + 0.95 * ramp);
  });
}

/* Slow drifting dust motes that catch the light. */
function addDust({ res, t, h, rects, light }) {
  const want = t.dust ?? 80;
  const base = new Float32Array(want * 3);
  const phase = new Float32Array(want);
  let n = 0;

  for (let tries = 0; n < want && tries < want * 40; tries++) {
    const r = rects[Math.floor(Math.random() * rects.length)];
    const x = r.x + (Math.random() - 0.5) * r.w;
    const z = r.z + (Math.random() - 0.5) * r.d;
    if (!res.footprint.has(Math.floor(x), Math.floor(z))) continue;
    base[n * 3] = x;
    base[n * 3 + 1] = 0.6 + Math.random() * (h - 1.5);
    base[n * 3 + 2] = z;
    phase[n] = Math.random() * Math.PI * 2;
    n++;
  }
  if (n === 0) return;

  const pos = new THREE.BufferAttribute(base.slice(0, n * 3), 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', pos);
  const mat = new THREE.PointsMaterial({
    color: light, size: 0.04, transparent: true, opacity: 0,
    depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  res.group.add(points);

  res.anim.push((tm, ramp) => {
    const a = pos.array;
    for (let i = 0; i < n; i++) {
      const p = phase[i];
      a[i * 3] = base[i * 3] + Math.sin(tm * 0.2 + p) * 0.3;
      a[i * 3 + 1] = base[i * 3 + 1] + Math.sin(tm * 0.15 + p * 1.7) * 0.2;
      a[i * 3 + 2] = base[i * 3 + 2] + Math.cos(tm * 0.18 + p) * 0.3;
    }
    pos.needsUpdate = true;
    mat.opacity = 0.5 * ramp;
  });
}

/* A moving walkway down the middle. Its surface scrolls, and standing on it carries the visitor along. */
function addConveyor(c, ctx) {
  const { res } = ctx;
  const tex = makeRibTexture();
  tex.repeat.set(1, c.d / 0.8);                  // one rib every 0.8 m
  tex.needsUpdate = true;

  const belt = new THREE.Mesh(
    new THREE.PlaneGeometry(c.w, c.d),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.8 })
  );
  belt.rotation.x = -Math.PI / 2;
  belt.position.set(c.x, 0.012, c.z);
  res.group.add(belt);

  const railMat = new THREE.MeshStandardMaterial({ color: 0x1e2226, roughness: 0.4, metalness: 0.3 });
  for (const side of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.6, c.d), railMat);
    rail.position.set(c.x + side * (c.w / 2 + 0.06), 0.3, c.z);
    res.group.add(rail);
  }

  res.conveyors.push(c);
  res.anim.push((tm) => { tex.offset.y = (tm * c.speed / 0.8) % 1; });
}

/* A doorway on the outer wall nearest to (x, z), with a sign above it. */
function addDoor(d, { res }) {
  const hit = res.footprint.nearest(d.x, d.z);
  if (!hit) {
    console.warn('No outer wall near door', d);
    return;
  }
  const inX = -hit.nx;     // direction into the room
  const inZ = -hit.nz;

  const g = new THREE.Group();
  g.position.set(hit.px + inX * WALL, 0, hit.pz + inZ * WALL);   // on the inner wall face
  g.rotation.y = Math.atan2(inX, inZ);

  const frame = new THREE.Mesh(
    new THREE.BoxGeometry(1.9, 3.1, 0.08),
    new THREE.MeshStandardMaterial({ color: 0x3a3028, roughness: 0.5 })
  );
  frame.position.set(0, 1.55, 0.04);

  const opening = new THREE.Mesh(
    new THREE.PlaneGeometry(1.6, 2.7),
    new THREE.MeshBasicMaterial({ color: 0x080808 })
  );
  opening.position.set(0, 1.35, 0.09);

  const sign = makeSign(d.label ?? 'Next room');
  sign.position.set(0, 3.45, 0.1);

  if (d.tunnel) addTunnel({ x: 0, y: 0, z: 0, ry: 0, w: 3, h: 3.2, label: d.label ?? 'Next room' }, { res: { group: g } });
  else g.add(frame, opening, sign);
  res.group.add(g);

  res.doors.push({
    to: d.to,
    spawn: d.spawn,
    radius: d.radius ?? 1,
    trigger: { x: hit.px + inX * 0.9, z: hit.pz + inZ * 0.9 },
  });
}

/* A departure-board style plaque hung on a wall. */
function addSign(s, { res, h }) {
  const board = makeBoard(s.text, s.w ?? 1.6, s.h ?? 0.5);
  board.position.set(s.x, s.y ?? 3, s.z);
  board.rotation.y = s.ry ?? 0;
  res.group.add(board);

  if (s.hang) {   // hung from the ceiling on two rods, so it reads as mounted
    const top = (s.y ?? 3) + (s.h ?? 0.5) / 2 + 0.05;
    const len = h - top;
    const alongZ = Math.abs(Math.sin(s.ry ?? 0)) > 0.5;
    const rodMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, metalness: 0.6, roughness: 0.4 });
    for (const off of [-0.6, 0.6]) {
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, len, 8), rodMat);
      rod.position.set(alongZ ? s.x : s.x + off, top + len / 2, alongZ ? s.z + off : s.z);
      res.group.add(rod);
    }
  }
}

/* Dark board with amber text, like the flight boards. */
function makeBoard(text, w, h) {
  const group = new THREE.Group();
  const back = new THREE.Mesh(
    new THREE.BoxGeometry(w + 0.1, h + 0.1, 0.05),
    new THREE.MeshStandardMaterial({ color: 0x1a1d20, roughness: 0.6 })
  );

  const c = document.createElement('canvas');
  c.width = 512;
  c.height = Math.round((512 * h) / w);
  const g = c.getContext('2d');
  g.fillStyle = '#0d0f10';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#ffc857';
  g.textAlign = 'center';
  g.textBaseline = 'middle';

  let size = c.height * 0.55;
  g.font = `700 ${size}px system-ui, sans-serif`;
  const tw = g.measureText(text).width;
  const max = c.width * 0.86;
  if (tw > max) {
    size = Math.floor((size * max) / tw);
    g.font = `700 ${size}px system-ui, sans-serif`;
  }
  g.fillText(text, c.width / 2, c.height / 2 + 2);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const face = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex }));
  face.position.z = 0.03;

  group.add(back, face);
  return group;
}

/* Text on a canvas, used for door signs. */
function makeSign(text) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(12, 12, 12, 0.85)';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#ffffff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';

  let size = 56;
  g.font = `600 ${size}px system-ui, sans-serif`;
  const width = g.measureText(text).width;
  const max = c.width - 40;
  if (width > max) {
    size = Math.floor((size * max) / width);
    g.font = `600 ${size}px system-ui, sans-serif`;
  }
  g.fillText(text, c.width / 2, c.height / 2 + 2);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return new THREE.Mesh(
    new THREE.PlaneGeometry(2.2, 0.55),
    new THREE.MeshBasicMaterial({ map: tex })
  );
}

/* Light floor tiles with grout lines. */
function makeTileTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#d6dde1';
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = '#8c979d';
  g.lineWidth = 6;
  g.strokeRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/* Dark belt with light ribs across it. */
function makeRibTexture() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#3a4147';
  g.fillRect(0, 0, 64, 256);
  g.fillStyle = '#7b858c';
  g.fillRect(0, 0, 64, 52);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/* An image or video in a frame, with its own spotlight that breathes slightly. */
function addArt(item, ctx) {
  const { res, t, h, light, pending } = ctx;
  const ry = item.ry ?? 0;

  const g = new THREE.Group();
  g.position.set(item.x, item.y ?? 1.8, item.z);
  g.rotation.y = ry;
  g.scale.set(item.w, item.w, 1);     // y is corrected once the real proportions are known
  g.userData.art = item;

  const frame = new THREE.Mesh(
    new THREE.BoxGeometry(1.08, 1.08, 0.04),
    new THREE.MeshStandardMaterial({ color: 0x2b2118, roughness: 0.4 })
  );
  frame.position.z = -0.03;

  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });
  g.add(frame, new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat));

  if (item.type === 'video' || isVideo(item.src)) {
    const el = document.createElement('video');
    el.src = item.src;
    el.loop = true;
    el.muted = true;
    el.playsInline = true;
    el.preload = 'auto';
    el.addEventListener('loadedmetadata', () => {
      g.scale.y = (item.w * el.videoHeight) / el.videoWidth;
    });
    el.addEventListener('error', () => console.warn('Missing video:', item.src));

    const tex = new THREE.VideoTexture(el);
    tex.colorSpace = THREE.SRGBColorSpace;
    mat.map = tex;
    mat.needsUpdate = true;
    res.videos.push({ el, group: g });     // played or paused by distance in main.js
  } else if (item.src) {
    pending.push(
      textureLoader.loadAsync(item.src).then((tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        mat.map = tex;
        mat.needsUpdate = true;
        g.scale.y = (item.w * tex.image.height) / tex.image.width;
      }).catch(() => console.warn('Missing image:', item.src))
    );
  }

  const spot = new THREE.SpotLight(light, 0, 14, Math.PI / 7, 0.5, 1.5);
  spot.position.set(item.x + Math.sin(ry) * 3, Math.min(5, h - 0.4), item.z + Math.cos(ry) * 3);
  spot.target = g;
  const base = t.spot ?? 55;
  const phase = Math.random() * Math.PI * 2;
  res.anim.push((tm, ramp) => {
    spot.intensity = base * ramp * (1 + 0.04 * Math.sin(tm * 0.9 + phase));
  });

  res.group.add(spot, g);
  res.pickables.push(g);
}

/* A 3D model on a plinth or base, lit from above. `length` fits its largest side (use it for vehicles), `height` fits its height. */
function addObject(item, ctx) {
  const { res, t, h, light, pending, blockers } = ctx;
  if (item.pickup && grabbed.has(item.pickup.id)) return;   // already taken by the visitor
  const floorY = item.y ?? 0;
  const topY = floorY + (item.base ? item.base.h : item.noPlinth ? 0 : 1);
  const baseY = topY + (item.hover ?? 0);

  if (item.base) {
    const b = item.base;
    const block = new THREE.Mesh(
      new THREE.BoxGeometry(b.w, b.h, b.d),
      new THREE.MeshStandardMaterial({ color: b.color ?? '#2a2d30', roughness: 0.5 })
    );
    block.position.set(item.x, floorY + b.h / 2, item.z);
    res.group.add(block);
  } else if (!item.noPlinth) {
    const plinth = new THREE.Mesh(
      new THREE.CylinderGeometry(0.6, 0.7, 1, 48),
      new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.3 })
    );
    plinth.position.set(item.x, 0.5, item.z);
    res.group.add(plinth);
  }

  if (item.solid) blockers.push({ x: item.x, z: item.z, w: item.solid.w, d: item.solid.d, top: baseY + item.solid.h });

  if (item.legs) {   // four slim legs; the space between them stays open
    const legMat = new THREE.MeshStandardMaterial({ color: 0x3a3430, roughness: 0.6 });
    const spread = item.legs.spread ?? 0.9;
    for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const x = item.x + dx * spread;
      const z = item.z + dz * spread;
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, baseY - floorY, 10), legMat);
      leg.position.set(x, (floorY + baseY) / 2, z);
      res.group.add(leg);
      blockers.push({ x, z, w: 0.3, d: 0.3 });
    }
  }

  const spot = new THREE.SpotLight(light, 0, 10, Math.PI / 9, 0.6, 1.5);
  spot.position.set(item.x, h - 0.6, item.z);
  spot.target.position.set(item.x, baseY + 0.5, item.z);
  const base = t.objectSpot ?? 60;
  res.anim.push((_, ramp) => { spot.intensity = base * ramp; });
  res.group.add(spot, spot.target);

  pending.push(
    loadModel(item.model).then((gltf) => {
      const model = gltf.scene;
      if (item.recolour) {                       // repaint one part of a model, found by its material name
        model.traverse((o) => {
          if (!o.isMesh) return;
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          const next = mats.map((m) => {
            if (m.name !== item.recolour.material) return m;
            const c = m.clone();
            c.color.set(item.recolour.colour);
            return c;
          });
          o.material = Array.isArray(o.material) ? next : next[0];
        });
      }
      model.traverse((o) => {
        // a mesh is hidden when it, or a part it belongs to, has a name listed in hideParts
        let n = o;
        let hide = false;
        while (n) { if (item.hideParts?.some((p) => (n.name || '').includes(p))) hide = true; n = n.parent; }
        if (o.isMesh && hide) o.visible = false;
        if (o.isMesh) for (const m of [].concat(o.material)) if (m) m.side = THREE.DoubleSide;   // seen from both sides
      });
      for (const a of item.animate ?? []) {        // a part that turns, like the globe or the ferris wheel
        const node = model.getObjectByName(a.name);
        if (node) { const base = node.rotation[a.axis]; res.anim.push((tm) => { node.rotation[a.axis] = base + tm * a.speed; }); }
      }
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const k = item.length
        ? item.length / Math.max(size.x, size.y, size.z)
        : (item.height ?? 1.2) / size.y;

      const zS = item.zScale ?? 1;                // depth multiplier, for shops that are deeper than they are wide
      model.scale.set(k, k, k * zS);
      model.position.set(-center.x * k, -box.min.y * k, -center.z * k * zS);

      const pivot = new THREE.Group();
      pivot.position.set(item.x, baseY, item.z);
      pivot.rotation.y = item.ry ?? 0;
      pivot.add(model);
      pivot.userData.art = item;
      res.group.add(pivot);
      res.pickables.push(pivot);
      if (item.drive) res.vehicles.push({ item, pivot, x: item.x, y: item.y ?? 0, z: item.z, yaw: (item.ry ?? 0) - Math.PI, speed: 0 });   // driven by main.js
      if (!item.drive) res.anim.push((tm) => {
        pivot.position.y = baseY + Math.sin(tm * (item.bobSpeed ?? 1)) * (item.bob ?? 0);
        pivot.rotation.y = (item.ry ?? 0) + tm * (item.spin ?? 0);
        pivot.rotation.z = Math.sin(tm * (item.bobSpeed ?? 1) * 0.5) * (item.sway ?? 0);
      });
    }).catch(() => console.warn('Missing model:', item.model))
  );
}

/* A picture on a wall, cropped to fill its box (centre crop). Unlit, so it keeps its colours. */
function addMural(m, ctx) {
  const { res, pending } = ctx;
  if (m.chain) return addCurvedMural(m, ctx);
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(m.w, m.h), mat);
  mesh.position.set(m.x, m.y ?? m.h / 2, m.z);
  mesh.rotation.y = m.ry ?? 0;
  res.group.add(mesh);

  pending.push(textureLoader.loadAsync(m.src).then((tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    const imgA = tex.image.width / tex.image.height;
    const boxA = m.w / m.h;
    if (imgA > boxA) {
      tex.repeat.set(boxA / imgA, 1);
      tex.offset.set((1 - boxA / imgA) / 2, 0);
    } else {
      tex.repeat.set(1, imgA / boxA);
      tex.offset.set(0, (1 - imgA / boxA) / 2);
    }
    mat.map = tex;
    mat.needsUpdate = true;
  }).catch(() => console.warn('Missing mural:', m.src)));
}

/* Centre-crops a texture so it fills a box of the given width/height ratio. */
function coverCrop(tex, boxA) {
  const imgA = tex.image.width / tex.image.height;
  if (imgA > boxA) {
    tex.repeat.set(boxA / imgA, 1);
    tex.offset.set((1 - boxA / imgA) / 2, 0);
  } else {
    tex.repeat.set(1, imgA / boxA);
    tex.offset.set(0, (1 - imgA / boxA) / 2);
  }
}

/* Soft cloud sprites that drift slowly and fade in with the room. */
function addMist(count, ctx) {
  const { res, rects, h, light } = ctx;
  const mat = new THREE.SpriteMaterial({
    map: makeGlowTexture(), color: light, transparent: true, opacity: 0, depthWrite: false,
  });
  const clouds = [];
  for (let i = 0; i < count; i++) {
    const r = rects[Math.floor(Math.random() * rects.length)];
    const x = r.x + (Math.random() - 0.5) * r.w;
    const z = r.z + (Math.random() - 0.5) * r.d;
    if (!res.footprint.has(Math.floor(x), Math.floor(z))) continue;
    const s = new THREE.Sprite(mat);
    s.position.set(x, 0.8 + Math.random() * Math.min(1.8, h - 1.5), z);
    s.scale.setScalar(5 + Math.random() * 4);
    clouds.push({ s, x, phase: Math.random() * Math.PI * 2 });
    res.group.add(s);
  }
  res.anim.push((tm, ramp) => {
    mat.opacity = 0.28 * ramp;
    for (const c of clouds) c.s.position.x = c.x + Math.sin(tm * 0.05 + c.phase) * 1.5;
  });
}

/* Radial white gradient used for the mist. */
function makeGlowTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.4)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* Walls, floor and ceiling for a room drawn as a polygon. Walls are thin boxes along each edge. */
function addOutlineShell(ctx) {
  const { res, t, h, wallMat, data } = ctx;
  const pts = data.outline;
  const n = pts.length;
  const c = centroid(pts);

  for (let i = 0; i < n; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[(i + 1) % n];
    const dx = bx - ax;
    const dz = bz - az;
    const L = Math.hypot(dx, dz);
    const mx = (ax + bx) / 2;
    const mz = (az + bz) / 2;
    let nx = -dz / L;                       // one of the two perpendiculars...
    let nz = dx / L;
    if (nx * (c[0] - mx) + nz * (c[1] - mz) < 0) { nx = -nx; nz = -nz; }   // ...the one pointing into the room

    const wh = data.wallHeight ?? h;      // a low wall (a parapet) lets the view carry on past it
    const wallMaterial = data.wallOpacity !== undefined
      ? new THREE.MeshStandardMaterial({ color: t.wall ?? '#8f9aa0', roughness: 0.2, transparent: true, opacity: data.wallOpacity, depthWrite: false })
      : wallMat;
    const wall = new THREE.Mesh(new THREE.BoxGeometry(L + WALL, wh, WALL), wallMaterial);
    wall.position.set(mx + (nx * WALL) / 2, wh / 2, mz + (nz * WALL) / 2);
    wall.rotation.y = Math.atan2(-dz, dx);
    res.group.add(wall);
  }

  const floor = new THREE.Mesh(
    new THREE.ShapeGeometry(new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)))),
    new THREE.MeshStandardMaterial({ color: t.floor ?? '#6b5137', roughness: 0.6, side: THREE.DoubleSide })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = 0.005;

  const ceil = new THREE.Mesh(
    new THREE.ShapeGeometry(new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, z)))),
    new THREE.MeshStandardMaterial({ color: t.ceiling ?? '#fbf9f4', roughness: 1, side: THREE.DoubleSide })
  );
  ceil.rotation.x = Math.PI / 2;
  ceil.position.y = h - 0.005;

  res.group.add(floor);
  if (!data.open) res.group.add(ceil);      // open-air rooms have no ceiling
}

/* A picture that bends along a run of outline points, so it follows a curved wall. */
function addCurvedMural(m, ctx) {
  const { res, pending, data } = ctx;
  const pts = data.outline.slice(m.chain[0], m.chain[1] + 1);
  const c = m.center ?? centroid(data.outline);
  const inset = WALL + 0.05;                // just inside the finished wall face

  const q = pts.map(([x, z]) => {
    const dx = c[0] - x;
    const dz = c[1] - z;
    const d = Math.hypot(dx, dz);
    return [x + (dx / d) * inset, z + (dz / d) * inset];
  });

  const cum = [0];
  for (let i = 1; i < q.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(q[i][0] - q[i - 1][0], q[i][1] - q[i - 1][1]));
  }
  const total = cum[cum.length - 1];

  const pos = [];
  const uv = [];
  const y0 = m.y - m.h / 2;
  const y1 = m.y + m.h / 2;
  q.forEach(([x, z], i) => {
    const u = cum[i] / total;
    pos.push(x, y0, z, x, y1, z);
    uv.push(u, 0, u, 1);
  });

  const idx = [];
  for (let i = 0; i < q.length - 1; i++) {
    const a = i * 2;
    idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
  res.group.add(new THREE.Mesh(geo, mat));
  addCurvedFrame(m, q, ctx);

  pending.push(textureLoader.loadAsync(m.src).then((tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    coverCrop(tex, total / m.h);
    mat.map = tex;
    mat.needsUpdate = true;
  }).catch(() => console.warn('Missing mural:', m.src)));
}

/* Smoke: puffs that rise from the floor, spread, and fade out, then start again. */
function addSmoke(count, ctx, opts = {}) {
  const { res, rects, h, light } = ctx;
  const top = opts.height ?? h - 1.2;
  const size = opts.size ?? 1;
  const tex = makeGlowTexture();
  const puffs = [];
  for (let i = 0; i < count; i++) {
    const r = rects[Math.floor(Math.random() * rects.length)];
    const x = r.x + (Math.random() - 0.5) * r.w;
    const z = r.z + (Math.random() - 0.5) * r.d;
    if (!res.footprint.has(Math.floor(x), Math.floor(z))) continue;
    const mat = new THREE.SpriteMaterial({
      map: tex, color: opts.color ?? light, transparent: true, opacity: 0, depthWrite: false,
    });
    const s = new THREE.Sprite(mat);
    res.group.add(s);
    puffs.push({ s, mat, x, z, phase: Math.random(), drift: Math.random() * Math.PI * 2 });
  }
  res.anim.push((tm, ramp) => {
    for (const p of puffs) {
      const life = (tm * 0.07 + p.phase) % 1;      // one cycle every ~14 s
      p.s.position.set(
        p.x + Math.sin(tm * 0.1 + p.drift) * 0.6 * life,
        0.3 + life * top,
        p.z + Math.cos(tm * 0.08 + p.drift) * 0.4 * life
      );
      p.s.scale.setScalar(size * (1.5 + life * 4));
      p.mat.opacity = 0.45 * Math.sin(Math.PI * life) * ramp;
    }
  });
}

/* A wooden frame that follows the curved mural: a bar along the top and bottom, and one at each end. */
function addCurvedFrame(m, q, ctx) {
  const { res, data } = ctx;
  const bw = 0.28;                       // frame width
  const dep = 0.12;                      // frame depth
  const pull = 0.12;                     // sits just in front of the picture
  const mat = new THREE.MeshStandardMaterial({ color: 0xc9a24a, roughness: 0.5, metalness: 0 });
  const c = m.center ?? centroid(data.outline);
  const top = m.y + m.h / 2 + bw / 2;
  const bottom = m.y - m.h / 2 - bw / 2;

  const towardCentre = (x, z) => {
    const d = Math.hypot(c[0] - x, c[1] - z);
    return [x + ((c[0] - x) / d) * pull, z + ((c[1] - z) / d) * pull];
  };

  for (let i = 0; i < q.length - 1; i++) {
    const [ax, az] = q[i];
    const [bx, bz] = q[i + 1];
    const dx = bx - ax;
    const dz = bz - az;
    const L = Math.hypot(dx, dz);
    const [mx, mz] = towardCentre((ax + bx) / 2, (az + bz) / 2);
    const rot = Math.atan2(-dz, dx);
    for (const y of [top, bottom]) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(L + 0.02, bw, dep), mat);
      bar.position.set(mx, y, mz);
      bar.rotation.y = rot;
      res.group.add(bar);
    }
  }

  const ends = [
    { i: 0, pt: q[0] },
    { i: q.length - 2, pt: q[q.length - 1] },
  ];
  for (const { i, pt } of ends) {
    const dx = q[i + 1][0] - q[i][0];
    const dz = q[i + 1][1] - q[i][1];
    const [px, pz] = towardCentre(pt[0], pt[1]);
    const post = new THREE.Mesh(new THREE.BoxGeometry(bw, m.h + 2 * bw, dep), mat);
    post.position.set(px, m.y, pz);
    post.rotation.y = Math.atan2(-dz, dx);
    res.group.add(post);
  }
}

/* Desert plants: cactus, shrub, dry grass or rock. */
function addPlant(p, { res }) {
  const s = p.s ?? 1;
  const g = new THREE.Group();
  const mat = (color, rough = 0.9) => new THREE.MeshStandardMaterial({ color, roughness: rough });

  if (p.type === 'cactus') {
    const green = mat(p.color ?? '#5e7a3e');
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.16 * s, 0.2 * s, 1.8 * s, 14), green);
    body.position.y = 0.9 * s;
    g.add(body);
    for (const side of [-1, 1]) {
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.08 * s, 0.08 * s, 0.6 * s, 10), green);
      arm.rotation.z = (side * Math.PI) / 2;
      arm.position.set(side * 0.35 * s, 1.0 * s, 0);
      const up = new THREE.Mesh(new THREE.CylinderGeometry(0.08 * s, 0.08 * s, 0.6 * s, 10), green);
      up.position.set(side * 0.6 * s, 1.3 * s, 0);
      g.add(arm, up);
    }
  } else if (p.type === 'shrub') {
    for (let i = 0; i < 6; i++) {
      const b = new THREE.Mesh(
        new THREE.IcosahedronGeometry(0.35 * s * (0.7 + Math.random() * 0.5), 1),
        mat(p.color ?? '#7a7f4e')
      );
      b.position.set((Math.random() - 0.5) * 0.9 * s, 0.25 * s, (Math.random() - 0.5) * 0.9 * s);
      b.scale.y = 0.7;
      g.add(b);
    }
  } else if (p.type === 'grass') {
    for (let i = 0; i < 9; i++) {
      const hgt = 0.6 * s * (0.6 + Math.random() * 0.6);
      const blade = new THREE.Mesh(new THREE.ConeGeometry(0.04 * s, hgt, 4), mat(p.color ?? '#b5a46a'));
      blade.position.set((Math.random() - 0.5) * 0.6 * s, hgt / 2, (Math.random() - 0.5) * 0.6 * s);
      blade.rotation.set((Math.random() - 0.5) * 0.4, 0, (Math.random() - 0.5) * 0.4);
      g.add(blade);
    }
  } else {
    const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.5 * s, 0), mat(p.color ?? '#8a6f55'));
    rock.scale.set(1.2, 0.6, 1);
    rock.position.y = 0.3 * s;
    g.add(rock);
  }

  g.position.set(p.x, 0, p.z);
  g.rotation.y = p.ry ?? Math.random() * Math.PI * 2;
  res.group.add(g);
}

/* Still turquoise water. It blocks walking and glows gently. */
function addPool(p, { res }) {
  const colour = p.color ?? '#21c3b8';
  const mat = new THREE.MeshStandardMaterial({
    color: colour, roughness: 0.08, metalness: 0.1,
    emissive: new THREE.Color(colour), emissiveIntensity: 0.1,
  });
  const water = new THREE.Mesh(new THREE.PlaneGeometry(p.w, p.d), mat);
  water.rotation.x = -Math.PI / 2;
  water.position.set(p.x, 0.02, p.z);
  res.group.add(water);
  res.anim.push((tm) => { mat.emissiveIntensity = 0.08 + 0.06 * Math.sin(tm * 0.8); });
}

/* Blue sulphur flame: flickering sprites with a blue light on the rock. */
function addFlame(f, { res }) {
  const colour = f.color ?? '#3fa9ff';
  const mat = new THREE.SpriteMaterial({
    map: makeGlowTexture(), color: colour, transparent: true, opacity: 0.8,
    depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const group = new THREE.Group();
  group.position.set(f.x, 0, f.z);

  const sprites = [];
  for (let i = 0; i < 4; i++) {
    const s = new THREE.Sprite(mat);
    s.position.set((Math.random() - 0.5) * 0.4, 0.5 + i * 0.3, (Math.random() - 0.5) * 0.4);
    group.add(s);
    sprites.push({ s, k: 0.5 + Math.random(), phase: Math.random() * Math.PI * 2 });
  }

  const light = new THREE.PointLight(colour, 0, 7, 2);
  light.position.set(0, 1.2, 0);
  group.add(light);
  res.group.add(group);

  const base = f.s ?? 1;
  res.anim.push((tm, ramp) => {
    let flick = 0.5;
    for (const sp of sprites) {
      const v = 0.5 + 0.5 * Math.sin(tm * (4 + 3 * sp.k) + sp.phase);
      sp.s.scale.setScalar(base * (0.6 + 0.8 * v) * (1 - sp.k * 0.25));
      flick += v * 0.1;
    }
    mat.opacity = 0.8 * ramp;
    light.intensity = 3 * ramp * flick;
  });
}

/* Raised platforms (a slab on columns) and ramps that climb to them. */
function addPlatforms({ res, data }) {
  for (const p of data.platforms ?? []) {
    const slab = new THREE.Mesh(
      new THREE.BoxGeometry(p.w, 0.3, p.d),
      new THREE.MeshStandardMaterial({ color: p.color ?? '#3a3430', roughness: 0.8 })
    );
    slab.position.set(p.x, p.y - 0.15, p.z);
    res.group.add(slab);

    for (const [x, z] of p.columns ?? []) {
      const col = new THREE.Mesh(
        new THREE.BoxGeometry(0.6, p.y, 0.6),
        new THREE.MeshStandardMaterial({ color: p.color ?? '#3a3430', roughness: 0.9 })
      );
      col.position.set(x, p.y / 2, z);
      res.group.add(col);
    }
  }

  for (const r of data.ramps ?? []) {
    if (r.axis === 'x') { addXRamp(r, res); continue; }
    const dy = r.to - r.from;
    const dz = r.z1 - r.z0;
    const ramp = new THREE.Mesh(
      new THREE.PlaneGeometry(r.w, Math.hypot(dy, dz)),
      new THREE.MeshStandardMaterial({ color: r.color ?? '#2b2622', roughness: 0.95, side: THREE.DoubleSide })
    );
    ramp.rotation.x = Math.atan2(dz, dy);
    ramp.position.set(r.x, (r.from + r.to) / 2, (r.z0 + r.z1) / 2);
    res.group.add(ramp);
  }
}

/* A 3D model used as scenery: no plinth, no spotlight. Optional `block` makes it solid. */
function addProp(p, { res, pending, blockers }) {
  if (p.stand) {   // a crate or stand the piece sits on
    const st = new THREE.Mesh(
      new THREE.BoxGeometry(p.stand.w, p.stand.h, p.stand.d),
      new THREE.MeshStandardMaterial({ color: p.stand.color ?? '#5a4632', roughness: 0.9 })
    );
    st.position.set(p.x, (p.y ?? 0) + p.stand.h / 2, p.z);
    res.group.add(st);
  }
  pending.push(gltfLoader.loadAsync(p.model).then((gltf) => {
    // A named piece from a pack (p.node), or the whole model. The piece is copied and reset to the origin.
    const found = p.node ? gltf.scene.getObjectByName(p.node) : gltf.scene;
    if (!found) console.warn('No piece named', p.node, 'in', p.model);
    const model = (found ?? gltf.scene).clone();
    model.position.set(0, 0, 0);
    model.rotation.set(0, 0, 0);
    model.scale.set(1, 1, 1);
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const k = p.length ? p.length / Math.max(size.x, size.y, size.z) : (p.height ?? 1) / size.y;
    model.scale.setScalar(k);
    model.position.set(-center.x * k, -box.min.y * k, -center.z * k);
    const pivot = new THREE.Group();
    pivot.position.set(p.x, (p.y ?? 0) + (p.stand?.h ?? 0), p.z);
    pivot.rotation.y = p.ry ?? 0;
    pivot.add(model);
    res.group.add(pivot);
    if (p.block === 'mesh') blockers.push(...meshCells(pivot));   // solid where the model really is
  }).catch(() => console.warn('Missing prop:', p.model)));
}

/* Gas rising from a vent: small bubbles that swell and pop, and slow pale clouds. */
function addVent(v, { res }) {
  const tex = makeGlowTexture();
  const bubbleMat = new THREE.SpriteMaterial({
    map: tex, color: v.color ?? '#d8fff4', transparent: true, opacity: 0,
    depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const bubbles = [];
  for (let i = 0; i < (v.bubbles ?? 10); i++) {
    const s = new THREE.Sprite(bubbleMat);
    res.group.add(s);
    bubbles.push({ s, phase: Math.random(), dx: (Math.random() - 0.5) * 0.6, dz: (Math.random() - 0.5) * 0.6 });
  }

  const clouds = [];
  for (let i = 0; i < (v.clouds ?? 3); i++) {
    const m = new THREE.SpriteMaterial({
      map: tex, color: v.gas ?? '#d9e8a0', transparent: true, opacity: 0, depthWrite: false,
    });
    const s = new THREE.Sprite(m);
    res.group.add(s);
    clouds.push({ s, m, phase: Math.random(), dx: (Math.random() - 0.5) * 0.8, dz: (Math.random() - 0.5) * 0.8 });
  }

  res.anim.push((tm, ramp) => {
    bubbleMat.opacity = 0.9 * ramp;
    for (const b of bubbles) {
      const life = (tm * 0.9 + b.phase) % 1;
      b.s.position.set(v.x + b.dx * life, 0.15 + life * 1.8, v.z + b.dz * life);
      b.s.scale.setScalar(0.22 * Math.sin(Math.PI * life));
    }
    for (const c of clouds) {
      const life = (tm * 0.05 + c.phase) % 1;
      c.s.position.set(v.x + c.dx, 0.6 + life * 4.5, v.z + c.dz);
      c.s.scale.setScalar(1.5 + life * 3.5);
      c.m.opacity = 0.35 * Math.sin(Math.PI * life) * ramp;
    }
  });
}

/* The 1 m squares a model really covers, worked out from its triangles. Used for solid props. */
function meshCells(root, cell = 1) {
  root.updateMatrixWorld(true);
  const cells = new Set();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  root.traverse((o) => {
    if (!o.isMesh) return;
    const pos = o.geometry.attributes.position;
    const index = o.geometry.index;
    for (let k = 0; k < pos.count; k++) {
      a.fromBufferAttribute(pos, k).applyMatrix4(o.matrixWorld);
      cells.add(`${Math.floor(a.x / cell)},${Math.floor(a.z / cell)}`);
    }
    const n = index ? index.count : pos.count;
    for (let k = 0; k + 2 < n; k += 3) {
      const i0 = index ? index.getX(k) : k;
      const i1 = index ? index.getX(k + 1) : k + 1;
      const i2 = index ? index.getX(k + 2) : k + 2;
      a.fromBufferAttribute(pos, i0).applyMatrix4(o.matrixWorld);
      b.fromBufferAttribute(pos, i1).applyMatrix4(o.matrixWorld);
      c.fromBufferAttribute(pos, i2).applyMatrix4(o.matrixWorld);
      const x0 = Math.floor(Math.min(a.x, b.x, c.x) / cell);
      const x1 = Math.floor(Math.max(a.x, b.x, c.x) / cell);
      const z0 = Math.floor(Math.min(a.z, b.z, c.z) / cell);
      const z1 = Math.floor(Math.max(a.z, b.z, c.z) / cell);
      for (let i = x0; i <= x1; i++) {
        for (let j = z0; j <= z1; j++) {
          if (insideTriangle((i + 0.5) * cell, (j + 0.5) * cell, a, b, c)) cells.add(`${i},${j}`);
        }
      }
    }
  });
  return [...cells].map((key) => {
    const [i, j] = key.split(',').map(Number);
    return { x: (i + 0.5) * cell, z: (j + 0.5) * cell, w: cell, d: cell };
  });
}

/* Is (px, pz) inside the triangle a-b-c, looking down the y axis? */
function insideTriangle(px, pz, a, b, c) {
  const d = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
  if (Math.abs(d) < 1e-9) return false;
  const l1 = ((b.z - c.z) * (px - c.x) + (c.x - b.x) * (pz - c.z)) / d;
  const l2 = ((c.z - a.z) * (px - c.x) + (a.x - c.x) * (pz - c.z)) / d;
  return l1 >= 0 && l2 >= 0 && 1 - l1 - l2 >= 0;
}

/* A whole model used as the room's surroundings. fit "cover" (default) scales it so it fills the room
   in every direction; fit "contain" scales it so the whole model fits inside the room. */
function addEnvironment(env, ctx) {
  const { res, h, rects, pending } = ctx;
  const r = rects[0];
  pending.push(loadModel(env.model).then((gltf) => {
    const model = gltf.scene;
    model.traverse((o) => {
      if (!o.isMesh) return;
      repairPositions(o.geometry);
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach((m) => { m.side = THREE.DoubleSide; m.needsUpdate = true; });
    });
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const ratios = [r.w / (size.x || 1), h / (size.y || 1), r.d / (size.z || 1)];
    const k = env.fit === 'contain' ? Math.min(...ratios) : Math.max(...ratios);
    model.scale.setScalar(k);
    model.position.set(-center.x * k, -center.y * k, -center.z * k);
    const pivot = new THREE.Group();
    pivot.position.set(r.x, h / 2, r.z);
    pivot.add(model);
    res.group.add(pivot);
  }).catch(() => console.warn('Missing environment:', env.model)));
}

/* Fills vertices that the file stores as NaN, from their neighbours, so no triangle vanishes. */
function repairPositions(geometry) {
  const pos = geometry.attributes.position;
  const good = (i) => Number.isFinite(pos.getX(i)) && Number.isFinite(pos.getY(i)) && Number.isFinite(pos.getZ(i));
  let allGood = true;
  for (let i = 0; i < pos.count; i++) if (!good(i)) { allGood = false; break; }
  if (allGood) return;
  const index = geometry.index;
  const n = index ? index.count : pos.count;
  for (let pass = 0; pass < 3; pass++) {
    for (let k = 0; k + 2 < n; k += 3) {
      const v = [index ? index.getX(k) : k, index ? index.getX(k + 1) : k + 1, index ? index.getX(k + 2) : k + 2];
      for (const i of v) {
        if (good(i)) continue;
        let sx = 0, sy = 0, sz = 0, c = 0;
        for (const j of v) if (j !== i && good(j)) { sx += pos.getX(j); sy += pos.getY(j); sz += pos.getZ(j); c++; }
        if (c) pos.setXYZ(i, sx / c, sy / c, sz / c);
      }
    }
  }
  let mx = 0, my = 0, mz = 0, c = 0;
  for (let i = 0; i < pos.count; i++) if (good(i)) { mx += pos.getX(i); my += pos.getY(i); mz += pos.getZ(i); c++; }
  for (let i = 0; i < pos.count; i++) if (!good(i)) pos.setXYZ(i, c ? mx / c : 0, c ? my / c : 0, c ? mz / c : 0);
  pos.needsUpdate = true;
  geometry.boundingBox = null;
  geometry.boundingSphere = null;
}

/* A ramp climbing along x (from x0 at ground to x1 at the top). */
function addXRamp(r, res) {
  const dx = r.x1 - r.x0;
  const dy = r.to - r.from;
  const len = Math.hypot(dx, dy);
  const ramp = new THREE.Mesh(
    new THREE.BoxGeometry(len, 0.2, r.w),
    new THREE.MeshStandardMaterial({ color: r.color ?? '#2b2622', roughness: 0.95 })
  );
  ramp.rotation.z = Math.atan2(dy, dx);
  ramp.position.set((r.x0 + r.x1) / 2, (r.from + r.to) / 2, r.z);
  res.group.add(ramp);
}

/* A rope hanging down from a landing to the ground. Stand in front of it and climb. */
function addRope(r, { res }) {
  const rope = new THREE.Mesh(
    new THREE.CylinderGeometry(0.04, 0.04, r.top, 8),
    new THREE.MeshStandardMaterial({ color: 0xd8c39a, roughness: 0.9 })
  );
  rope.position.set(r.x, r.top / 2, r.z);
  res.group.add(rope);
  const anchor = new THREE.Mesh(
    new THREE.BoxGeometry(0.3, 0.12, 0.3),
    new THREE.MeshStandardMaterial({ color: 0x5a4632, roughness: 0.8 })
  );
  anchor.position.set(r.x, r.top + 0.06, r.z);
  res.group.add(anchor);
}

/* Each model file is loaded once and copied for each use, so going back into a room is quick. */
function loadModel(url) {
  if (!modelCache.has(url)) modelCache.set(url, gltfLoader.loadAsync(url));
  return modelCache.get(url).then((gltf) => ({ scene: gltf.scene.clone(true) }));
}

/* The art/ folder is read from its listing, so new pictures are found on the next page load. */
async function loadPictures() {
  picturesLoaded = true;
  try {
    // art/index.json (a list of the picture file names) works on any host, Vercel included.
    // The folder listing is the fallback for a local server.
    let names = [];
    const idx = await fetch('art/index.json');
    if (idx.ok) {
      names = await idx.json();
    } else {
      const html = await (await fetch('art/')).text();
      names = [...html.matchAll(/href="([^"?#]+\.(?:jpe?g|png|webp|gif))"/gi)]
        .map((m) => decodeURIComponent(m[1].split('/').pop()));
    }
    PICTURES = [...new Set(names)].map(parsePicture);
  } catch (err) {
    console.warn('Could not read the art/ folder', err);
  }
}

/* A tunnel: a black half circle in the wall, with a small light above it and a sign. Its door to the next room is the tunnel itself. */
function addTunnel(t, { res }) {
  const w = t.w ?? 3;
  const h = t.h ?? 3.2;
  const r = w / 2;
  const half = new THREE.Shape();
  half.moveTo(-r, 0);
  half.lineTo(-r, h - r);
  half.absarc(0, h - r, r, Math.PI, 0, true);
  half.lineTo(r, 0);
  half.lineTo(-r, 0);
  const opening = new THREE.Mesh(
    new THREE.ShapeGeometry(half),
    new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.DoubleSide })
  );
  const light = new THREE.Mesh(
    new THREE.BoxGeometry(0.8, 0.08, 0.08),
    new THREE.MeshBasicMaterial({ color: 0xffe2a0 })
  );
  light.position.set(0, h + 0.15, 0.05);
  const sign = makeSign(t.label ?? 'Tunnel');
  sign.position.set(0, h + 0.6, 0.1);
  const g = new THREE.Group();
  g.add(opening, light, sign);
  g.position.set(t.x, t.y ?? 0, t.z);
  g.rotation.y = t.ry ?? 0;
  res.group.add(g);
}

/* Ice: a light, lightly scratched texture, made once and reused. */
let iceMap = null;
function iceTexture() {
  if (iceMap) return iceMap;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#dff3ff';
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 260; i++) {
    g.strokeStyle = `rgba(${150 + Math.random() * 60}, ${200 + Math.random() * 40}, 255, ${Math.random() * 0.5})`;
    g.lineWidth = 0.5 + Math.random() * 1.5;
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + (Math.random() - 0.5) * 90, y + (Math.random() - 0.5) * 90);
    g.stroke();
  }
  iceMap = new THREE.CanvasTexture(c);
  iceMap.wrapS = iceMap.wrapT = THREE.RepeatWrapping;
  iceMap.repeat.set(4, 4);
  iceMap.colorSpace = THREE.SRGBColorSpace;
  return iceMap;
}

/* A simple piece of decor: a box, a round column, a ball, or a squashed sphere (snow). y is the bottom. */
/* Decor boxes are collected per material and merged into one mesh per material: far fewer draw calls. */
function addBox(b, { res }) {
  const see = b.opacity === undefined;
  const key = [b.color ?? '#cccccc', b.texture ?? '', b.opacity ?? '', b.glow ? 'glow' : ''].join('|');
  res.boxBatches ??= new Map();
  let batch = res.boxBatches.get(key);
  if (!batch) {
    const Mat = b.glow ? THREE.MeshBasicMaterial : THREE.MeshStandardMaterial;
    const mat = new Mat({
      color: b.color ?? '#cccccc',
      roughness: 0.6,
      map: b.texture === 'ice' ? iceTexture() : b.texture === 'tile' ? tileTexture() : null,
      transparent: !see,
      opacity: see ? 1 : b.opacity,
      depthWrite: see,
    });
    batch = { mat, geos: [] };
    res.boxBatches.set(key, batch);
  }
  let g;
  if (b.sphere) {
    const sq = b.squash ?? 1;
    g = new THREE.SphereGeometry(b.w / 2, 14, 10);
    g.scale(1, sq, 1);
    g.translate(b.x, b.y + (b.w / 2) * sq, b.z);
  } else if (b.round) {
    g = new THREE.CylinderGeometry(b.w / 2, b.w / 2, b.h, 32);
    if (b.ry) g.rotateY(b.ry);
    g.translate(b.x, b.y + b.h / 2, b.z);
  } else {
    g = new THREE.BoxGeometry(b.w, b.h, b.d);
    if (b.ry) g.rotateY(b.ry);
    g.translate(b.x, b.y + b.h / 2, b.z);
  }
  batch.geos.push(g);
}

/* Merges the boxes of a room into one mesh per material. Called once, after all boxes are added. */
function flushBoxes(res) {
  if (!res.boxBatches) return;
  for (const batch of res.boxBatches.values()) {
    const merged = mergeGeometries(batch.geos, false);
    if (merged) {
      res.group.add(new THREE.Mesh(merged, batch.mat));
    } else {
      for (const g of batch.geos) res.group.add(new THREE.Mesh(g, batch.mat));
    }
  }
  res.boxBatches = null;
}

/* Falling snowflakes in a box of the room. */
function addSnow(s, { res }) {
  const [x0, x1, z0, z1, y0, y1] = s.box;
  const n = s.count ?? 300;
  const pos = new Float32Array(n * 3);
  const phase = new Float32Array(n);
  const speed = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    pos[i * 3] = x0 + Math.random() * (x1 - x0);
    pos[i * 3 + 2] = z0 + Math.random() * (z1 - z0);
    phase[i] = Math.random() * (y1 - y0);
    speed[i] = 0.4 + Math.random() * 0.5;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  res.group.add(new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xffffff, size: 0.1, transparent: true, opacity: 0.9 })));
  const h = y1 - y0;
  res.anim.push((tm) => {
    for (let i = 0; i < n; i++) pos[i * 3 + 1] = y0 + (((phase[i] - tm * speed[i]) % h) + h) % h;   // falls, then starts again at the top
    geo.attributes.position.needsUpdate = true;
  });
}

/* Tiles: a grey grout line round each tile, made once and reused. The colour on the box tints it. */
let tileMap = null;
function tileTexture() {
  if (tileMap) return tileMap;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = '#9a9a9a';
  g.lineWidth = 6;
  g.strokeRect(0, 0, 256, 256);
  tileMap = new THREE.CanvasTexture(c);
  tileMap.wrapS = tileMap.wrapT = THREE.RepeatWrapping;
  tileMap.repeat.set(16, 16);
  tileMap.colorSpace = THREE.SRGBColorSpace;
  return tileMap;
}

/* Downloads every model of every room in the background, two at a time, so entering a room is quick. */
export async function preloadModels(roomList) {
  const urls = [...new Set(roomList.flatMap((r) => [
    ...(r.objects ?? []).map((o) => o.model),
    r.environment?.model,
  ]).filter(Boolean))];
  let next = 0;
  const worker = async () => {
    while (next < urls.length) {
      const url = urls[next++];
      await loadModel(url).catch(() => {});
    }
  };
  await Promise.all([worker(), worker()]);
}
