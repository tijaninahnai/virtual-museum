import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const textureLoader = new THREE.TextureLoader();
const gltfLoader = new GLTFLoader();
const isVideo = (src) => /\.(mp4|webm)$/i.test(src);

/* Builds one room from its rooms.json entry.
   Resolves once images and models have loaded, so the fade-in shows a complete room. */
export async function buildRoom(data) {
  const half = data.size / 2;
  const h = data.height ?? 6;
  const t = data.theme ?? {};
  const group = new THREE.Group();
  const res = { group, half, pickables: [], videos: [] };
  const ctx = { res, t, h, pending: [] };

  const shell = new THREE.Mesh(
    new THREE.BoxGeometry(data.size, h, data.size),
    new THREE.MeshStandardMaterial({ color: t.wall ?? '#e9e4da', side: THREE.BackSide })
  );
  shell.position.y = h / 2;

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(data.size, data.size),
    new THREE.MeshStandardMaterial({ color: t.floor ?? '#4a3b2c', roughness: 0.7 })
  );
  floor.rotation.x = -Math.PI / 2;

   floor.position.y = 0.005;
  group.add(shell, floor, new THREE.AmbientLight(0xffffff, t.ambient ?? 0.6));
  (data.doors ?? []).forEach((d) => group.add(makeDoor(d, half)));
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

/* A doorway on the nearest wall with a sign above it. */
function makeDoor(d, half) {
  const g = new THREE.Group();
  const onZWall = Math.abs(d.z) >= Math.abs(d.x);
  if (onZWall) {
    g.position.set(d.x, 0, Math.sign(d.z) * half);
    g.rotation.y = d.z < 0 ? 0 : Math.PI;
  } else {
    g.position.set(Math.sign(d.x) * half, 0, d.z);
    g.rotation.y = d.x < 0 ? Math.PI / 2 : -Math.PI / 2;
  }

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
  return g;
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

/* An image or video in a frame, with its own spotlight. */
function addArt(item, ctx) {
  const { res, t, h, pending } = ctx;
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
    res.videos.push({ el, group: g });   // started and paused by distance in main.js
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

  const spot = new THREE.SpotLight(t.light ?? 0xffffff, t.spot ?? 35, 14, Math.PI / 7, 0.5, 1.5);
  spot.position.set(item.x + Math.sin(ry) * 3, Math.min(5, h - 0.4), item.z + Math.cos(ry) * 3);
  spot.target = g;

  res.group.add(spot, g);
  res.pickables.push(g);
}

/* A 3D model standing on a plinth, scaled to the height in rooms.json. */
function addObject(item, ctx) {
  const { res, pending } = ctx;
  const height = item.height ?? 1.2;

  const plinth = new THREE.Mesh(
    new THREE.CylinderGeometry(0.6, 0.7, 1, 48),
    new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.3 })
  );
  plinth.position.set(item.x, 0.5, item.z);
  res.group.add(plinth);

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
