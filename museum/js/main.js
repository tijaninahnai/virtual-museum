window.museumStarted = true;
import * as THREE from 'three';
import { preloadModels, buildRoom, disposeRoom, grabbed } from './rooms.js';
import * as multi from './multiplayer.js';
import { setupStart } from './start.js';
import { createPlayer } from './player.js';
import { fadeIn, fadeOut } from './transition.js';
import * as viewer from './viewer.js';
import { createAvatar, bindPanel } from './avatar.js';

/* Renderer and scene. Brightness is tuned in rooms.json under "lighting". */
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.3;
document.body.prepend(renderer.domElement);
const canvas = renderer.domElement;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x101312);
const fill = new THREE.HemisphereLight(0xffffff, 0xb8a98f, 1.0);   // sky light with a warm floor bounce
scene.add(fill);

const camera = new THREE.PerspectiveCamera(65, 1, 0.1, 400);
const clock = new THREE.Clock();

function resize() {
  const w = innerWidth;
  const h = innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.fov = h > w ? 80 : 65;     // wider view on portrait phones
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

/* Room state */
const roomsById = {};
const roomName = document.getElementById('roomName');
let current = null;      // { data, res } for the room on screen
let busy = false;        // true while fading or loading
let armed = false;       // doors fire only after stepping out of a doorway
let nameTimer = 0;
let videoClock = 0;
const tmp = new THREE.Vector3();
let climbing = null;     // { rope, y } while the visitor is on a rope
let climbLock = false;   // after reaching an end, wait until the keys are released
let climbHeld = 0;       // +1 while the on-screen Climb button is held, -1 for Down
let climbDrag = 0;
let driving = null;                        // the go-kart record while the visitor drives one
const KART_Y = 4.8;                        // the height of the bridge deck
const kartHud = document.getElementById('kartHud');
const scopeEl = document.getElementById('scope');
let scopeOn = null;                        // the telescope being looked through, if any       // metres dragged up (+) or down (-) on the screen since the last frame
let startScreen = null;   // the start screen, until you press Start
const createdKarts = new Set();   // karts from other visitors that this room already has
let thirdPerson = true;     // third person by default; the button switches to first person
const climbEl = document.getElementById('climb');
for (const [btn, dir] of [[document.getElementById('climbUp'), 1], [document.getElementById('climbDown'), -1]]) {
  btn.addEventListener('pointerdown', (e) => { e.preventDefault(); climbHeld = dir; btn.setPointerCapture(e.pointerId); });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((ev) => btn.addEventListener(ev, () => { climbHeld = 0; }));
}
const inventoryEl = document.getElementById('inventory');
let inventory = [];                       // ids of the things the visitor is carrying
const headlamp = new THREE.SpotLight(0xfff4e0, 0, 30, Math.PI / 6, 0.4, 1.5);
const headlampTarget = new THREE.Object3D();
headlamp.target = headlampTarget;
scene.add(headlamp, headlampTarget);
const lookDir = new THREE.Vector3();

/* Picking: which artwork is under a screen point */
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();

function pick(x, y) {
  if (!current) return null;
  const r = canvas.getBoundingClientRect();
  ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  let o = raycaster.intersectObjects(current.res.pickables, true)[0]?.object;
  while (o && !o.userData.art) o = o.parent;
  return o ? o.userData.art : null;
}

const avatar = createAvatar(scene, document.getElementById('status'));

const player = createPlayer({
  canvas,
  camera,
  pick,
  onTap(x, y) {
    const art = pick(x, y);
    if (!art) return;
    if (art.drive) { tryEnterKart(art); return; }
    if (art.scope) { enterScope(art); return; }
    if (art.pickup) { grab(art); multi.sendObject({ kind: 'pickup', id: art.pickup.id, picked: true }); }
    else viewer.show(art);
  },
});

function flashRoomName(text, ms = 2600) {
  roomName.textContent = text;
  roomName.classList.add('show');
  clearTimeout(nameTimer);
  nameTimer = setTimeout(() => roomName.classList.remove('show'), ms);
}

/* Leaves the current room (fade out, free memory), builds the target, and fades in with the lights coming up. */
async function enterRoom(id, spawn) {
  busy = true;
  try {
    const carried = driving ? { yaw: driving.yaw, speed: driving.speed } : null;
    if (driving) multi.sendObject({ kind: 'kart', id: driving.item.id, gone: true, driver: null, x: driving.x, y: driving.y, z: driving.z, yaw: driving.yaw });   // a go-kart drives on through a tunnel
    driving = null;
    if (current) {
      await fadeOut();
      scene.remove(current.res.group);
      disposeRoom(current.res);
      current = null;
    }
    const data = roomsById[id];
    if (!data) throw new Error(`No room with id "${id}"`);
    const extra = carried ? [{ id: 'sled-' + multi.identity(), model: 'models/ice_sledge.glb', title: 'Ice sledge', x: spawn.x, z: spawn.z, y: spawn.y ?? 0,
      noPlinth: true, length: 2.4, ry: carried.yaw + Math.PI, drive: true }] : [];
    const res = await buildRoom(data, extra);
    scene.add(res.group);
    current = { data, res };
    climbing = null;
    multi.join(data.id);
    createdKarts.clear();
    player.state.scale = data.visitorScale ?? 1;
    avatar.setScale(data.visitorScale ?? 1);
    driving = carried ? res.vehicles.find((v) => v.item === extra[0]) ?? null : null;
    if (driving) { driving.speed = carried.speed; kartHud.hidden = false; avatar.setShown(false); }
    else { kartHud.hidden = true; avatar.setShown(thirdPerson); }
    if (scopeOn) exitScope();
    climbLock = false;
    const look = data.theme ?? {};
    scene.background = new THREE.Color(look.background ?? '#101312');
    scene.fog = look.fog ? new THREE.Fog(look.fog.color, look.fog.near ?? 8, look.fog.far ?? 30) : null;
    const [sx, sz] = freeSpawn(res, spawn.x, spawn.z);
    player.place(sx, sz, spawn.yaw ?? 0, spawn.y ?? 0);
    armed = false;
    res.bornAt = clock.elapsedTime;
    addCarried(data.pickups ?? []);
    await fadeIn();
    flashRoomName(data.name);
  } catch (err) {
    console.error(err);
    await fadeIn();
    flashRoomName('This room could not be loaded');
  } finally {
    busy = false;
  }
}

/* Walking into a doorway starts the transition. */
function checkDoors() {
  const { x, z } = player.state;
  const door = current.res.doors.find(
    (d) => Math.hypot(x - d.trigger.x, z - d.trigger.z) < d.radius
  );
  if (!door) {
    armed = true;
    return;
  }
  if (armed) {
    armed = false;
    enterRoom(door.to, door.spawn);
  }
}

/* A moving walkway carries the visitor while they stand on it. */
function carryOnConveyors(dt, res) {
  const s = player.state;
  for (const c of res.conveyors) {
    if (Math.abs(s.x - c.x) < c.w / 2 && Math.abs(s.z - c.z) < c.d / 2) {
      const nz = s.z + c.speed * dt;
      if (res.footprint.walkable(s.x, nz, 0.5, s.y)) s.z = nz;
    }
  }
}

/* Plays a video only when the visitor is near it. Several videos at once is the main slowdown on phones. */
function updateVideos(dt) {
  videoClock += dt;
  if (videoClock < 0.25) return;
  videoClock = 0;
  for (const v of current.res.videos) {
    v.group.getWorldPosition(tmp);
    const near = Math.hypot(tmp.x - player.state.x, tmp.z - player.state.z) < 9;
    if (near && v.el.paused) v.el.play().catch(() => {});
    else if (!near && !v.el.paused) v.el.pause();
  }
}

function tick() {
  requestAnimationFrame(tick);
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;

  if (current) {
    const res = current.res;
    const rampRaw = THREE.MathUtils.clamp((t - res.bornAt) / 1.6, 0, 1);
    const ramp = 1 - Math.pow(1 - rampRaw, 3);        // ease-out

    const free = !busy && !viewer.isOpen() && !driving && !scopeOn && !(startScreen && startScreen.isOpen());
    if (driving) drive(dt);
    if (driving) checkDoors();   // a go-kart can go through a tunnel
    syncWorld(dt);
    if (free) updateClimb(dt, res);
    player.setEnabled(free && !climbing);
    if (!scopeOn) player.update(dt, { walkable: res.footprint.walkable, avatar: (driving || thirdPerson) && !!avatar.model, groundY: climbing ? (x, z, y) => y : res.groundY });
    updateClimbHud(res, free);
    multi.frame(dt, player.state, avatar.look);
    if (scopeOn) positionScope(dt);
    if (free) carryOnConveyors(dt, res);
    avatar.follow(player.state);
    updateVideos(dt);
    const lit = inventory.includes('light');
    headlamp.intensity += ((lit ? 45 : 0) - headlamp.intensity) * Math.min(1, dt * 6);
    headlamp.position.copy(camera.position);
    camera.getWorldDirection(lookDir);
    headlampTarget.position.copy(camera.position).addScaledVector(lookDir, 5);
    res.anim.forEach((fn) => fn(t, ramp));
    if (!busy) checkDoors();
  }
  renderer.render(scene, camera);
}

async function boot() {
  const res = await fetch('data/rooms.json');
  if (!res.ok) throw new Error(`data/rooms.json returned ${res.status}`);
  const json = await res.json();

  if (json.lighting) {
    renderer.toneMappingExposure = json.lighting.exposure ?? renderer.toneMappingExposure;
    fill.intensity = json.lighting.fill ?? fill.intensity;
  }
  json.rooms.forEach((room) => { roomsById[room.id] = room; });
  preloadModels(json.rooms);            // in the background, while the start screen is open

  avatar.setGender(avatar.look.gender);
  await enterRoom(json.start, roomsById[json.start].spawn);
}

tick();
boot().catch((err) => {
  console.error(err);
  fadeIn();
  flashRoomName('Could not load rooms. Serve this folder with a local server.', 6000);
});

/* What the visitor is carrying, shown in the top-right corner. */
let carried = [];
function renderInventory() {
  inventoryEl.replaceChildren(...carried.map((i) => {
    const chip = document.createElement('span');
    chip.textContent = i.worn ? `${i.label} (worn)` : i.label;
    return chip;
  }));
  inventoryEl.hidden = carried.length === 0;
  inventory = carried.map((i) => i.id);
}
function addCarried(items) {
  for (const it of items) {
    if (!carried.some((c) => c.id === it.id)) carried.push({ id: it.id, label: it.label, worn: false });
  }
  renderInventory();
}
/* Taking an object off its stand, and putting it on. */
function grab(item) {
  const res = current.res;
  const obj = res.pickables.find((p) => p.userData.art === item);
  if (obj) {
    obj.visible = false;
    res.pickables = res.pickables.filter((p) => p !== obj);
  }
  grabbed.add(item.pickup.id);
  if (!carried.some((c) => c.id === item.pickup.id)) {
    carried.push({ id: item.pickup.id, label: item.pickup.label, worn: true });
  }
  renderInventory();
  flashRoomName(`${item.pickup.label} on`, 1600);
}
/* The nearest floor point to a spawn, so an arrival can never leave the visitor inside something solid. */
function freeSpawn(res, x, z) {
  if (res.footprint.walkable(x, z)) return [x, z];
  for (let r = 0.5; r <= 6; r += 0.5) {
    for (let a = 0; a < 16; a++) {
      const px = x + Math.cos((a * Math.PI) / 8) * r;
      const pz = z + Math.sin((a * Math.PI) / 8) * r;
      if (res.footprint.walkable(px, pz)) return [px, pz];
    }
  }
  return [x, z];
}

/* Climbing: stand in front of a rope and press forward (or Climb) to go up, back (or Down) to go down.
   At the top, forward walks on; on the ground, back walks away. Sideways lets go. */
function updateClimb(dt, res) {
  const input = player.input;
  const s = player.state;
  const pull = climbDrag;              // metres dragged on the screen since the last frame (up is +)
  climbDrag = 0;
  const up = input.f > 0 || climbHeld > 0 || pull > 0;
  const down = input.b > 0 || climbHeld < 0 || pull < 0;
  // After coming down you stay free of the rope until you have walked away from it
  if (climbLock && !res.ropes.some((r) => Math.hypot(s.x - r.x, s.z - r.z) < 1.6)) climbLock = false;
  if (climbLock) return;
  if (!climbing) {
    if (!up && !down) return;
    const rope = res.ropes.find((r) => Math.hypot(s.x - r.x, s.z - r.z) < 1.2);
    if (!rope) return;
    if (up && s.y >= rope.top - 0.1) return;
    if (down && s.y <= 0.1) return;
    climbing = { rope, y: s.y };
  }
  if (input.l > 0 || input.r > 0) { climbing = null; return; }
  const { rope } = climbing;
  if (up) climbing.y += 2.5 * dt;
  if (down) climbing.y -= 3.5 * dt;
  climbing.y += pull;
  climbing.y = THREE.MathUtils.clamp(climbing.y, 0, rope.top);
  s.x = rope.x;
  s.z = rope.z;
  s.y = climbing.y;
  if (up && climbing.y >= rope.top) climbing = null;                                   // at the top you stand on the cliff
  else if (down && climbing.y <= 0) { s.z = rope.standZ ?? s.z; climbing = null; climbLock = true; }             // on the ground you are free
}

/* A vertical drag next to a rope climbs it: drag up to go up, 50 px of drag per metre.
   Returns false when the drag should tilt the view instead. */
function dragClimb(dy) {
  if (!current || busy || viewer.isOpen() || climbLock) return false;
  const s = player.state;
  const rope = climbing ? climbing.rope : current.res.ropes.find((r) => Math.hypot(s.x - r.x, s.z - r.z) < 1.2);
  if (!rope) return false;
  if (!climbing && (dy < 0 ? s.y >= rope.top - 0.1 : s.y <= 0.1)) return false;
  climbDrag += -dy / 50;
  return true;
}

function updateClimbHud(res, free) {
  const s = player.state;
  const near = free && res.ropes.some((r) => Math.hypot(s.x - r.x, s.z - r.z) < 1.6);
  climbEl.hidden = !near || climbLock;
}

player.setVerticalDrag(dragClimb);

const viewBtn = document.getElementById('viewToggle');
viewBtn.addEventListener('click', () => {
  thirdPerson = !thirdPerson;
  avatar.setShown(thirdPerson);
  viewBtn.textContent = thirdPerson ? '1st person' : '3rd person';   // the button names the view it switches to
});

/* Go-karts on the bridge: tap one to get in, drive with the arrow keys or the pad, then press E or Get out. */
document.getElementById('exitKart').addEventListener('click', () => exitKart());
addEventListener('keydown', (e) => { if (driving && e.key.toLowerCase() === 'e') exitKart(); });

function tryEnterKart(item) {
  const rec = current?.res.vehicles.find((v) => v.item === item);
  if (!rec || driving) return;
  if (rec.remote?.gone || (rec.occupiedBy && rec.occupiedBy !== multi.identity())) { flashRoomName('Someone is driving this one', 1500); return; }
  const s = player.state;
  if (Math.hypot(s.x - rec.x, s.z - rec.z) > 3.5) { flashRoomName('Walk closer to get in', 1500); return; }
  driving = rec;
  multi.sendObject(kartState(rec, multi.identity()));
  avatar.setShown(false);
  kartHud.hidden = false;
}

function drive(dt) {
  const v = driving;
  const input = player.input;
  const res = current.res;
  const area = res.drive ?? { x: [-27.5, 27.5], z: [-0.9, 0.9] };   // the track of this room
  const px = v.x;
  const pz = v.z;
  v.speed += ((input.f - input.b) * 10 - v.speed * 0.8) * dt;        // accelerate, roll to a stop
  v.speed = THREE.MathUtils.clamp(v.speed, -4, 14);
  v.yaw += (input.l - input.r) * 1.6 * dt * Math.min(1, Math.abs(v.speed) / 3) * (v.speed < 0 ? -1 : 1);
  v.x += -Math.sin(v.yaw) * v.speed * dt;
  v.z += -Math.cos(v.yaw) * v.speed * dt;
  const inRect = v.x >= area.x[0] && v.x <= area.x[1] && v.z >= area.z[0] && v.z <= area.z[1];
  const r = area.ring ? Math.hypot(v.x - area.ring.cx, v.z - area.ring.cz) : -1;
  const inRing = area.ring && r >= area.ring.min && r <= area.ring.max;
  if (!inRect && !inRing) { v.x = px; v.z = pz; v.speed = 0; }   // the kart stops at the edge of the track
  v.y = res.groundY(v.x, v.z, v.y);                                   // the kart follows the ground, up ramps too
  v.pivot.position.set(v.x, v.y, v.z);
  v.pivot.rotation.y = v.yaw + Math.PI;
  Object.assign(player.state, { x: v.x, z: v.z, yaw: v.yaw, y: v.y });
}

function exitKart() {
  const v = driving;
  if (!v) return;
  const rx = Math.cos(v.yaw);      // the right-hand side of the kart
  const rz = -Math.sin(v.yaw);
  const side = Math.abs(v.z + rz * 1.1) <= 1.2 ? 1 : -1;
  const ex = v.x + side * rx * 1.1;
  const ez = v.z + side * rz * 1.1;
  multi.sendObject(kartState(v, null));
  player.place(ex, ez, v.yaw, current.res.groundY(ex, ez, v.y));
  driving = null;
  kartHud.hidden = true;
  avatar.setShown(thirdPerson);
}

/* The telescope: stand close and tap it to look through. Drag, or use the arrow keys, to swing the view.
   Close (or Escape) to step away; you turn back to where you were standing. */
document.getElementById('scopeClose').addEventListener('click', () => exitScope());
addEventListener('keydown', (e) => { if (scopeOn && e.key === 'Escape') exitScope(); });

function enterScope(item) {
  if (scopeOn) return;
  const s = player.state;
  if (Math.hypot(s.x - item.x, s.z - item.z) > 3.5) { flashRoomName('Walk closer to look through', 1500); return; }
  scopeOn = { item, fov: camera.fov, yaw: s.yaw, pitch: s.pitch };   // remember where you were looking
  const dx = item.scope.x - item.x;
  const dy = item.scope.y - (item.y + 0.9);
  const dz = item.scope.z - item.z;
  s.yaw = Math.atan2(-dx, -dz);                        // start looking at the target
  s.pitch = Math.atan2(dy, Math.hypot(dx, dz));
  s.lookScale = 0.2;                                   // a small drag swings the view only a little
  camera.fov = 7;
  camera.updateProjectionMatrix();
  scopeEl.hidden = false;
}

function positionScope(dt) {
  const it = scopeOn.item;
  const s = player.state;
  const input = player.input;
  s.yaw += (input.l - input.r) * 0.25 * dt;            // the arrow keys swing the view too
  s.pitch = THREE.MathUtils.clamp(s.pitch + (input.f - input.b) * 0.2 * dt, -1.2, 1.2);
  camera.position.set(it.x, it.y + 0.9, it.z);         // the eyepiece stays at the telescope
  camera.rotation.set(s.pitch, s.yaw, 0, 'YXZ');
}

function exitScope() {
  if (!scopeOn) return;
  const s = player.state;
  camera.fov = scopeOn.fov;
  camera.updateProjectionMatrix();
  s.lookScale = 1;
  s.yaw = scopeOn.yaw;
  s.pitch = scopeOn.pitch;
  scopeEl.hidden = true;
  scopeOn = null;
}

multi.init(scene, avatar);
startScreen = setupStart(avatar, () => !!current && !busy);

/* What another visitor needs to see of the kart you drive. */
function kartState(v, driver) {
  return {
    kind: 'kart', id: v.item.id, model: v.item.model, title: v.item.title, length: v.item.length,
    x: v.x, y: v.y, z: v.z, yaw: v.yaw, driver,
  };
}

/* Something another visitor did in this room: a kart moved, was taken, or a pickup was taken. */
function handleObject(o) {
  if (!current) return;
  const res = current.res;
  if (o.kind === 'kart') {
    const v = res.vehicles.find((r) => r.item.id === o.id);
    if (v) { v.remote = o; return; }
    if (!o.gone && o.model && !createdKarts.has(o.id)) {     // a kart that came in from another room
      createdKarts.add(o.id);
      res.late({
        id: o.id, model: o.model, title: o.title ?? 'Go-kart', length: o.length ?? 1.3,
        noPlinth: true, x: o.x, y: o.y ?? 0, z: o.z, ry: (o.yaw ?? 0) + Math.PI, drive: true,
      });
    }
    return;
  }
  if (o.kind === 'pickup' && o.picked) {
    grabbed.add(o.id);
    const p = res.pickables.find((q) => q.userData.art?.pickup?.id === o.id);
    if (p) { p.visible = false; res.pickables = res.pickables.filter((q) => q !== p); }
  }
}

/* Moves the karts that other visitors drive or have left in place. Your own kart is never moved by others. */
function syncWorld(dt) {
  const k = 1 - Math.exp(-dt * 10);
  for (const v of current.res.vehicles) {
    const o = v.remote;
    if (!o || v === driving) continue;
    v.occupiedBy = o.driver ?? null;
    v.pivot.visible = !o.gone;
    if (o.gone) continue;
    v.x += (o.x - v.x) * k;
    v.z += (o.z - v.z) * k;
    v.y = o.y ?? v.y;
    v.yaw += Math.atan2(Math.sin(o.yaw - v.yaw), Math.cos(o.yaw - v.yaw)) * k;
    v.pivot.position.set(v.x, v.y, v.z);
    v.pivot.rotation.y = v.yaw + Math.PI;
  }
}

multi.setSource(() => ({ state: player.state, look: avatar.look, kart: driving ? kartState(driving, multi.identity()) : null }));
multi.onObject(handleObject);
