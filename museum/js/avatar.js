import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { gltfLoader } from './loader.js';

const loader = gltfLoader;

/* The file names in models/ for each character. */
const MODEL_FILES = { male: 'Tijani.glb', female: 'aulia.glb' };

/* The visitor character. Lives in the scene, not in a room, so it stays put when you change rooms. */
export function createAvatar(scene, statusEl) {
  const look = { gender: 'male', hair: 'Hair_Short', outfit: 'Outfit_Casual', color: '#3b6ea8' };
  const cache = {};
  let model = null;
  let shown = true;
  let scale = 1;

  function applyLook() {
    if (!model) return;
    model.traverse((o) => {
      if (!o.isMesh) return;
      if (o.name.startsWith('Hair_')) o.visible = o.name === look.hair;
      if (o.name.startsWith('Outfit_')) {
        o.visible = o.name === look.outfit;
        o.material.color?.set(look.color);
      }
    });
  }

  async function setGender(gender) {
    look.gender = gender;
    try {
      if (!cache[gender]) {
        const gltf = await loader.loadAsync(`models/${MODEL_FILES[gender]}`);
        gltf.scene.traverse((o) => {
          if (o.isMesh && !Array.isArray(o.material)) o.material = o.material.clone();
        });
        // Scale each model to a real height of 1.75 m, with its feet on the floor and centred on the spot
        gltf.scene.updateMatrixWorld(true);
        const raw = new THREE.Box3().setFromObject(gltf.scene);
        gltf.scene.scale.setScalar(1.75 / raw.getSize(new THREE.Vector3()).y);
        const holder = new THREE.Group();
        holder.add(gltf.scene);
        holder.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(holder);
        const centre = box.getCenter(new THREE.Vector3());
        gltf.scene.position.set(-centre.x, -box.min.y, -centre.z);
        holder.visible = false;
        scene.add(holder);
        cache[gender] = holder;
      }
    } catch (err) {
      statusEl.textContent = `Add models/${MODEL_FILES[gender]} to show this character.`;
      console.warn(err);
      return;
    }
    if (look.gender !== gender) return;      // the user switched again while loading
    if (model) model.visible = false;
    model = cache[gender];
    model.scale.setScalar(scale);
    model.visible = shown;
    statusEl.textContent = '';
    applyLook();
  }

  /* Follows the player's position and facing. The model faces +z by default, hence + PI. */
  function follow(state) {
    if (!model) return;
    model.position.set(state.x, state.y ?? 0, state.z);
    model.rotation.y = state.yaw + Math.PI;
  }

  return {
    setShown: (v) => { shown = v; if (model) model.visible = v; },
    setScale: (k) => { scale = k; if (model) model.scale.setScalar(k); },
    setGender,
    applyLook,
    follow,
    look,
    get model() { return model; },
  };
}

/* Connects the customizer panel to the avatar. */
export function bindPanel(avatar) {
  const panel = document.getElementById('creator');
  const editBtn = document.getElementById('edit');

  panel.querySelectorAll('.row[data-group] button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const row = btn.parentElement;
      row.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
      const group = row.dataset.group;
      if (group === 'gender') {
        avatar.setGender(btn.dataset.value);
      } else {
        avatar.look[group] = btn.dataset.value;
        avatar.applyLook();
      }
    });
  });

  document.getElementById('color').addEventListener('input', (e) => {
    avatar.look.color = e.target.value;
    avatar.applyLook();
  });

  document.getElementById('done').onclick = () => {
    panel.hidden = true;
    editBtn.hidden = false;
  };
  editBtn.onclick = () => {
    panel.hidden = false;
    editBtn.hidden = true;
  };
}
