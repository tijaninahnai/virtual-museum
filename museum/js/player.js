import * as THREE from 'three';

const SPEED = 3.5;                     // metres per second
const KEYS = {
  w: 'f', arrowup: 'f',
  s: 'b', arrowdown: 'b',
  a: 'l', arrowleft: 'l',
  d: 'r', arrowright: 'r',
};
const clamp = THREE.MathUtils.clamp;

/* Owns the camera and walking: keyboard, on-screen pad, drag to look, tap detection, and head bob. */
export function createPlayer({ canvas, camera, pick, onTap }) {
  const state = { x: 0, z: 6, y: 0, yaw: 0, pitch: 0, stride: 0, moving: 0, breath: 0, scale: 1, lookScale: 1 };
  const input = { f: 0, b: 0, l: 0, r: 0 };
  const drag = { on: false, x: 0, y: 0, sx: 0, sy: 0 };
  let enabled = true;
  let verticalDrag = () => false;

  addEventListener('keydown', (e) => {
    const k = KEYS[e.key.toLowerCase()];
    if (k) { input[k] = 1; e.preventDefault(); }
  });
  addEventListener('keyup', (e) => {
    const k = KEYS[e.key.toLowerCase()];
    if (k) input[k] = 0;
  });
  addEventListener('blur', () => Object.keys(input).forEach((k) => (input[k] = 0)));

  document.querySelectorAll('.pad button').forEach((btn) => {
    const k = btn.dataset.k;
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      input[k] = 1;
      btn.setPointerCapture(e.pointerId);
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((ev) =>
      btn.addEventListener(ev, () => (input[k] = 0)));
  });

  canvas.addEventListener('pointerdown', (e) => {
    drag.on = true;
    drag.x = drag.sx = e.clientX;
    drag.y = drag.sy = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (drag.on) {
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      // A mostly vertical drag next to a rope climbs it instead of tilting the view
      const climbing = Math.abs(dy) > Math.abs(dx) && verticalDrag(dy);
      if (!climbing) {
        state.yaw -= dx * 0.005 * state.lookScale;
        state.pitch = clamp(state.pitch - dy * 0.005 * state.lookScale, -1.2, 1.2);
      }
      drag.x = e.clientX;
      drag.y = e.clientY;
    } else if (enabled) {
      canvas.style.cursor = pick(e.clientX, e.clientY) ? 'pointer' : 'grab';
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    if (!drag.on) return;
    drag.on = false;
    const moved = Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy);
    if (moved < 6 && enabled) onTap(e.clientX, e.clientY);   // a tap, not a drag
  });
  canvas.addEventListener('pointercancel', () => { drag.on = false; });

  function place(x, z, yaw = 0, y = 0) {
    Object.assign(state, { x, z, yaw, y });
  }

  function setEnabled(value) {
    enabled = value;
  }

  /* Moves against the room's floor shape, sliding along walls, then places the camera.
     avatar = true switches to third person, with the camera pulled in near walls. */
  function update(dt, { walkable, avatar, groundY = () => 0 }) {
    if (!enabled) Object.keys(input).forEach((k) => (input[k] = 0));

    const forward = input.f - input.b;
    const strafe = input.r - input.l;
    const sin = Math.sin(state.yaw);
    const cos = Math.cos(state.yaw);
    const mx = -sin * forward + cos * strafe;
    const mz = -cos * forward - sin * strafe;
    const len = Math.hypot(mx, mz);
    const step = len > 0 ? (SPEED * dt) / len : 0;

    const nx = state.x + mx * step;
    const nz = state.z + mz * step;
    if (walkable(nx, state.z, 0.5, groundY(nx, state.z, state.y))) state.x = nx;     // each axis is tried on its own, so you slide along walls
    if (walkable(state.x, nz, 0.5, groundY(state.x, nz, state.y))) state.z = nz;

    state.y = groundY(state.x, state.z, state.y);
    state.breath += dt;
    state.stride += dt * 9;
    state.moving += ((len > 0 ? 1 : 0) - state.moving) * Math.min(1, dt * 8);
    const bob = Math.sin(state.stride) * 0.035 * state.moving
              + Math.sin(state.breath * 1.6) * 0.008;

    if (avatar) {
      // the pitch (drag up or down) moves the camera up and down around the visitor
      const el = clamp(0.28 + state.pitch * 0.6, -0.3, 1.25);
      const k = state.scale;
      let d = 3.5 * k;
      while (d > 0.8 * k && !walkable(state.x + sin * d * Math.cos(el), state.z + cos * d * Math.cos(el), 0.3, state.y)) d -= 0.2 * k;
      camera.position.set(state.x + sin * d * Math.cos(el), state.y + 1.4 * k + d * Math.sin(el) + bob, state.z + cos * d * Math.cos(el));
      camera.lookAt(state.x, state.y + 1.4 * k, state.z);
    } else {
      camera.position.set(state.x, state.y + 1.6 * state.scale + bob, state.z);
      camera.rotation.set(state.pitch, state.yaw, 0, 'YXZ');
    }
  }

  return { state, place, setEnabled, update, input, setVerticalDrag: (fn) => { verticalDrag = fn; } };
}
