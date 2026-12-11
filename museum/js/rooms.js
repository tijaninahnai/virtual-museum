import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { buildFootprint, nearestEdge, WALL } from './footprint.js';

const textureLoader = new THREE.TextureLoader();
const gltfLoader = new GLTFLoader();
const isVideo = (src) => /\.(mp4|webm)$/i.test(src);

/* Builds one room from its rooms.json entry. Resolves once images and models have loaded.
   res.anim holds per-frame functions (time, ramp) that make the room feel alive.
   ramp goes 0 to 1 as the room fades in, so the lights come up on entry. */
export async function buildRoom(data) {
  const h = data.height ?? 6;
  const t = data.theme ?? {};
  const rects = data.shape ?? (data.size ? [{ x: 0, z: 0, w: data.size, d: data.size }] : null);
  if (!rects) throw new Error(`Room "${data.id}" needs a "shape" or a "size"`);

  const footprint = buildFootprint(rects);
  const group = new THREE.Group();
  const res = { group, footprint, pickables: [], videos: [], doors: [], anim: [], bornAt: 0 };
  const ctx = {
    res, t, h, rects,
    light: new THREE.Color(t.light ?? '#ffffff'),
    pending: [],
  };

  addShell(ctx);
  addRoomLights(ctx);
  addDust(ctx);
  (data.doors ?? []).forEach((d) => addDoor(d, ctx));
  (data.art ?? []).forEach((item) => addArt(item, ctx));
  (data.objects ?? []).forEach((item) => addObject(item, ctx));

  await Promise.all(ctx.pending);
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

/* Walls around the outer edge, plus a floor and ceiling for every rectangle. */
function addShell({ res, t, h, rects }) {
  const wallMat = new THREE.MeshStandardMaterial({ color: t.wall ?? '#f1ece2', roughness: 0.95 });
  const floorMat = new THREE.MeshStandardMaterial({ color: t.floor ?? '#6b5137', roughness: 0.6 });
  const ceilMat = new THREE.MeshStandardMaterial({ color: t.ceiling ?? '#fbf9f4', roughness: 1 });

  for (const r of res.footprint.runs) {
    const len = r.to - r.from;
    const mesh = new THREE.Mesh(
      r.horizontal ? new THREE.BoxGeometry(len, h, WALL) : new THREE.BoxGeometry(WALL, h, len),
      wallMat
    );
    const mid = (r.from + r.to) / 2;
    if (r.horizontal) mesh.position.set(mid, h / 2, r.line - (r.nz * WALL) / 2);
    else mesh.position.set(r.line - (r.nx * WALL) / 2, h / 2, mid);
    res.group.add(mesh);
  }

  for (const r of rects) {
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

/* A doorway on the outer wall nearest to (x, z), with a sign above it. */
function addDoor(d, { res }) {
  const hit = nearestEdge(res.footprint.runs, d.x, d.z);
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

  g.add(frame, opening, sign);
  res.group.add(g);

  res.doors.push({
    to: d.to,
    spawn: d.spawn,
    radius: d.radius ?? 1,
    trigger: { x: hit.px + inX * 0.9, z: hit.pz + inZ * 0.9 },
  });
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
  } else {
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

/* A 3D model on a plinth, scaled to the height in rooms.json, lit from above. */
function addObject(item, ctx) {
  const { res, t, h, light, pending } = ctx;
  const height = item.height ?? 1.2;

  const plinth = new THREE.Mesh(
    new THREE.CylinderGeometry(0.6, 0.7, 1, 48),
    new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.3 })
  );
  plinth.position.set(item.x, 0.5, item.z);

  const spot = new THREE.SpotLight(light, 0, 10, Math.PI / 9, 0.6, 1.5);
  spot.position.set(item.x, h - 0.6, item.z);
  spot.target.position.set(item.x, 1.4, item.z);
  const base = t.objectSpot ?? 60;
  res.anim.push((_, ramp) => { spot.intensity = base * ramp; });

  res.group.add(plinth, spot, spot.target);

  pending.push(
    gltfLoader.loadAsync(item.model).then((gltf) => {
      const model = gltf.scene;
      const box = new THREE.Box3().setFromObject(model);
      const k = height / box.getSize(new THREE.Vector3()).y;
      model.scale.setScalar(k);
      model.position.set(item.x, 1 - box.min.y * k, item.z);   // stands on the plinth top (y = 1)
      model.userData.art = item;
      res.group.add(model);
      res.pickables.push(model);
    }).catch(() => console.warn('Missing model:', item.model))
  );
}
