import * as THREE from 'three';

const SPEED = 3.5;                     // metres per second
const KEYS = {
  w: 'f', arrowup: 'f',
  s: 'b', arrowdown: 'b',
  a: 'l', arrowleft: 'l',
  d: 'r', arrowright: 'r',
};
const clamp = THREE.MathUtils.clamp;

/* Owns the camera and walking: keyboard, on-screen pad, drag to look, and tap detection. */
export function createPlayer({ canvas, camera, pick, onTap }) {
  const state = { x: 0, z: 6, yaw: 0, pitch: 0 };
  const input = { f: 0, b: 0, l: 0, r: 0 };
  const drag = { on: false, x: 0, y: 0, sx: 0, sy: 0 };
  let enabled = true;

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
      state.yaw -= (e.clientX - drag.x) * 0.005;
      state.pitch = clamp(state.pitch - (e.clientY - drag.y) * 0.005, -1.2, 1.2);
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

  /* Put the player somewhere, e.g. on entering a room. */
  function place(x, z, yaw = 0) {
    Object.assign(state, { x, z, yaw });
  }

  function setEnabled(value) {
    enabled = value;
  }

  /* Moves, clamps to the room, and positions the camera.
     avatar = true switches to third person (the character is visible). */
  function update(dt, { half, avatar }) {
    if (!enabled) Object.keys(input).forEach((k) => (input[k] = 0));

    const forward = input.f - input.b;
    const strafe = input.r - input.l;
    const sin = Math.sin(state.yaw);
    const cos = Math.cos(state.yaw);
    const mx = -sin * forward + cos * strafe;
    const mz = -cos * forward - sin * strafe;
    const len = Math.hypot(mx, mz);
    if (len > 0) {
      state.x += (mx / len) * SPEED * dt;
      state.z += (mz / len) * SPEED * dt;
    }

    const lim = half - 0.6;                // walls stop the body, not the camera
    state.x = clamp(state.x, -lim, lim);
    state.z = clamp(state.z, -lim, lim);

    if (avatar) {
      const cl = half - 0.4;
      camera.position.set(
        clamp(state.x + sin * 3.5, -cl, cl),
        2.4,
        clamp(state.z + cos * 3.5, -cl, cl)
      );
      camera.lookAt(state.x, 1.4, state.z);
    } else {
      camera.position.set(state.x, 1.6, state.z);
      camera.rotation.set(state.pitch, state.yaw, 0, 'YXZ');
    }
  }

  return { state, place, setEnabled, update };
}
