import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const loader = new GLTFLoader();

/* The visitor character. Lives in the scene, not in a room, so it stays put when you change rooms. */
export function createAvatar(scene, statusEl) {
  const look = { gender: 'male', hair: 'Hair_Short', outfit: 'Outfit_Casual', color: '#3b6ea8' };
  const cache = {};
  let model = null;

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
        const gltf = await loader.loadAsync(`models/${gender}.glb`);
        gltf.scene.traverse((o) => {
          if (o.isMesh && !Array.isArray(o.material)) o.material = o.material.clone();
        });
        gltf.scene.visible = false;
        scene.add(gltf.scene);
        cache[gender] = gltf.scene;
      }
    } catch (err) {
      statusEl.textContent = `Add models/${gender}.glb to show this character.`;
      console.warn(err);
      return;
    }
    if (look.gender !== gender) return;      // the user switched again while loading
    if (model) model.visible = false;
    model = cache[gender];
    model.visible = true;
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
