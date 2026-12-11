import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { CollisionWorld, classifyGround, isWall, SURF_PROPS } from './collision.js';
import { Vehicle, DEFAULT_SPEC } from './vehicle.js';
import { CENTERLINE } from './track-data.js';
import { CarAudio } from './audio.js';

const TRACK_URL = 'circuit-de-nevers-magny-cours-2019-layout/source/magny%20cours.glb';
const JEEP_URL = 'jeep-wrangler-adventure-rubicon-wwwvecarzcom/source/jeep%20wrangler%20adventure%20rubicon001.glb';
const JEEP_TEX = 'jeep-wrangler-adventure-rubicon-wwwvecarzcom/textures/';
// Seated driver, posed in Blender in Jeep model coordinates (see race-car-driver-low-poly/glb/pose_driver.py)
const DRIVER_URL = 'race-car-driver-low-poly/glb/driver_seated.glb';
// Steering wheel (Jeep model coords): centre, column axis (towards the driver), grip radius, steering ratio
const SW_CENTER = new THREE.Vector3(-0.379, 1.26, -0.447);
const SW_AXIS = new THREE.Vector3(0, 0.35, 0.937).normalize();
const SW_RIGHT = new THREE.Vector3(1, 0, 0);
const SW_UP = new THREE.Vector3().crossVectors(SW_AXIS, SW_RIGHT).normalize();
const SW_GRIP_R = 0.19;
const SW_MAX_ANGLE = 1.75;   // steering-wheel rotation at full lock (rad, ~100°)
const SW_GLOVE_BACK = 0.07;  // glove centre offset from the rim (glove mesh is ~25 cm long)
const SW_PARTS = ['Object_450', 'Object_451', 'Object_452', 'Object_453', 'Object_454', 'Object_455'];
const STORE_KEY = 'jeepHotlap.magnyCours.v1';
const DT = 1 / 240;
const N = CENTERLINE.length;
const PAINTS = [
  ['Firecracker Red', 0xa8121a], ['Sarge Green', 0x4d5a2a], ['Hydro Blue', 0x1c5fb0], ['Bright White', 0xe6e6e2],
  ['Black', 0x101010], ["Punk'n Orange", 0xd9580b], ['Granite', 0x5b5f63],
];

const $ = id => document.getElementById(id);
const fmt = t => {
  if (t == null || !isFinite(t)) return '--:--.---';
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(3)}`;
};
const fmtDelta = d => (d < 0 ? '−' : '+') + Math.abs(d).toFixed(3);

// ---------------------------------------------------------------- renderer / scene
const canvas = $('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.85;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.1, 6000);
scene.fog = new THREE.Fog(0xc4d3e0, 700, 3200);

const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - 40), THREE.MathUtils.degToRad(215));
function makeSky() {
  const sky = new Sky(); sky.scale.setScalar(12000);
  const u = sky.material.uniforms;
  u.turbidity.value = 5; u.rayleigh.value = 1.1; u.mieCoefficient.value = 0.004; u.mieDirectionalG.value = 0.8;
  u.sunPosition.value.copy(sunDir);
  return sky;
}
scene.add(makeSky());
{
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene(); envScene.add(makeSky());
  scene.environment = pmrem.fromScene(envScene, 0, 1, 20000).texture;
  scene.environmentIntensity = 0.55;
}
const hemi = new THREE.HemisphereLight(0xdde8ff, 0x55603f, 0.55);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff0dc, 2.4);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -22, right: 22, top: 22, bottom: -22, near: 1, far: 300 });
sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03;
scene.add(sun, sun.target);

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ---------------------------------------------------------------- loading
const loader = new GLTFLoader();
const texLoader = new THREE.TextureLoader();
const progress = { track: 0, jeep: 0, driver: 0 };
function showProgress() {
  const p = progress.track * 0.74 + progress.jeep * 0.23 + progress.driver * 0.03;
  $('barfill').style.width = (p * 100).toFixed(1) + '%';
  $('loadpct').textContent = Math.floor(p * 100) + '%';
  $('loadtxt').textContent = p < 1 ? (progress.track < 1 ? 'LOADING CIRCUIT' : 'LOADING VEHICLE') : 'PREPARING SESSION';
}
const TIPS = [
  'Kerbs count as track — but put all four wheels off and the lap is invalidated.',
  'A two-tonne Jeep hates trail-braking: brake in a straight line, then turn in.',
  'Press G to race against the ghost of your best lap.',
  'Press C to cycle cameras — try the cockpit view.',
  'Adelaide hairpin is the slowest corner: brake early and get on the power early.',
  'Gravel traps bite hard. If you run wide, straighten up and ride it out.',
  'Hold S when stopped to reverse. Press R to reset onto the track.',
  'Press T for a manual gearbox and shift with Q / E.',
  'Watch the live delta: green means you are ahead of your best lap.',
  'Purple sector = your fastest ever. Green = better than your best lap.',
];
let tipIdx = Math.floor(Math.random() * TIPS.length);
function nextTip() {
  const el = $('tip'); if (!el || el.dataset.error) return;
  el.style.opacity = 0;
  setTimeout(() => { if (el.dataset.error) return; el.innerHTML = `<b>TIP</b>${TIPS[tipIdx++ % TIPS.length]}`; el.style.opacity = 1; }, 400);
}
nextTip();
const tipTimer = setInterval(nextTip, 5200);
function loadGLB(url, key) {
  return new Promise((res, rej) => loader.load(url, res, e => { if (e.total) { progress[key] = e.loaded / e.total; showProgress(); } }, rej));
}

// ---------------------------------------------------------------- track
const ALPHA_RE = /TREE|PINE|BUSH|GRASS_ROW|3DGRAS|CROWD|FENCE|GRDL|SAFETY|PLANT|FLAG|CREW|MARSHAL|CAMGUY|SCAFF|RAIL|TENTSTRAP|STANDFENCE|BRDGBAR|STARTING|TOWERMETAL|STRUCT|CRANE|TELEHANDLER|GATE|CORNERWORKER|COMMISS/;
function fixTrackMaterial(m) {
  if (!m || m.userData.fixed) return;
  m.userData.fixed = true;
  const n = (m.name || '').toUpperCase();
  if (/GLASS|^WIND0/.test(n)) { m.transparent = true; m.opacity = 0.4; m.depthWrite = false; }
  else if (/SHADOW/.test(n)) { m.transparent = true; m.depthWrite = false; m.polygonOffset = true; m.polygonOffsetFactor = -2; m.polygonOffsetUnits = -2; }
  else if (m.map && ALPHA_RE.test(n)) { m.alphaTest = 0.5; m.side = THREE.DoubleSide; }
  if (/^STRP_|^DECAL|^RMBL|^ROADWHITE|^ROADEX/.test(n)) { m.polygonOffset = true; m.polygonOffsetFactor = -1; m.polygonOffsetUnits = -1; if (m.map) m.alphaTest = 0.3; }
  if (m.map) m.map.anisotropy = 8;
}

function processTrack(gltf) {
  const root = gltf.scene;
  scene.add(root);
  root.updateMatrixWorld(true);
  const ground = [], walls = [];
  const v = new THREE.Vector3();
  root.traverse(o => {
    if (!o.isMesh) return;
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    fixTrackMaterial(m);
    const name = m ? m.name || '' : '';
    const s = classifyGround(name), w = isWall(name);
    o.receiveShadow = !!s || /CONC|WALL|ROAD|GRASS|GRVL|SAND|ASTRO/i.test(name);
    if (!s && !w) return;
    const pos = o.geometry.attributes.position;
    const arr = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld); arr[i * 3] = v.x; arr[i * 3 + 1] = v.y; arr[i * 3 + 2] = v.z; }
    (s ? ground : walls).push({ positions: arr, index: o.geometry.index ? o.geometry.index.array : null, surf: s });
  });
  return new CollisionWorld(ground, walls);
}

// ---------------------------------------------------------------- jeep
const paintMat = new THREE.MeshPhysicalMaterial({ color: PAINTS[0][1], metalness: 0.45, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.06 });
const rearLightMat = new THREE.MeshStandardMaterial({ color: 0x5a0000, emissive: 0xff1010, emissiveIntensity: 0.35, roughness: 0.2 });
function tex(file, srgb = true) {
  const t = texLoader.load(JEEP_TEX + file);
  t.flipY = false; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const std = (o) => new THREE.MeshStandardMaterial(o);
function wheelMaterial() {
  const m = std({ color: 0xffffff, vertexColors: true, roughness: 0.8, metalness: 0.2 });
  m.onBeforeCompile = sh => {
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <color_fragment>', 'diffuseColor.rgb *= mix(vec3(0.028), vec3(0.6), vColor.g);')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.93, 0.32, vColor.g);')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = mix(0.0, 0.85, vColor.g);');
  };
  return m;
}
const jeepMatCache = new Map();
function jeepMaterial(old) {
  const full = old.name || '';
  const key = /^t_light_d/.test(full) ? full : full.replace(/\.\d+$/, '');
  if (jeepMatCache.has(key)) return jeepMatCache.get(key);
  let m;
  const n = key;
  if (/PRIMARY/.test(n)) m = paintMat;
  else if (/SECONDARY/.test(n)) m = std({ color: 0x2e2e2e, metalness: 0.6, roughness: 0.5, vertexColors: true });
  else if (/^mix2/.test(n)) m = std({ color: 0x3a3a3a, metalness: 0.5, roughness: 0.55, vertexColors: true });
  else if (/^wheel_01_diff_WHEEL/.test(n)) m = std({ color: 0xbfc3c7, metalness: 0.9, roughness: 0.25 });
  else if (/^wheel_01_diff/.test(n)) m = wheelMaterial();
  else if (n === 't_light_d') m = new THREE.MeshPhysicalMaterial({ color: 0xffffff, emissive: 0xfff4dd, emissiveIntensity: 0.5, roughness: 0.05, metalness: 0.1 });
  else if (n === 't_light_d.001') m = rearLightMat;
  else if (n === 't_light_d.002') m = std({ color: 0x8a4a00, emissive: 0xff8a00, emissiveIntensity: 0.25, roughness: 0.2 });
  else if (/^t_light_d/.test(n)) m = std({ color: 0xd8d8d8, metalness: 1, roughness: 0.12 });
  else if (/^black/.test(n)) m = std({ color: 0x0d0d0d, roughness: 0.55, metalness: 0.1 });
  else if (/darkgrey/.test(n)) m = std({ color: 0x262626, roughness: 0.6 });
  else if (n === 'grey') m = std({ color: 0x777777, roughness: 0.5, metalness: 0.4 });
  else if (/univ-glass/.test(n)) m = new THREE.MeshPhysicalMaterial({ color: 0x0b1116, metalness: 0, roughness: 0.04, transparent: true, opacity: 0.35, depthWrite: false, envMapIntensity: 1.6 });
  else if (n === 't_tyre_d') m = std({ map: tex('t_tyre_d.png'), roughness: 0.9 });
  else if (n === 't_rim_d') m = std({ color: 0x9a9da0, metalness: 0.9, roughness: 0.3 });
  else if (n === 't_logo_d') m = std({ map: tex('t_logo_d.png'), metalness: 0.6, roughness: 0.35 });
  else if (n === 't_logo_a_d') m = std({ map: tex('t_logo_a_d.png'), alphaTest: 0.5, metalness: 0.5, roughness: 0.35 });
  else if (n === 't_grid_a_d') m = std({ map: tex('t_grid_a_d.png'), roughness: 0.6 });
  else if (n === 't_grid_d_d') m = std({ map: tex('t_grid_d_d.png'), roughness: 0.6 });
  else if (/^t_grid/.test(n)) m = std({ color: 0x151515, roughness: 0.6 });
  else if (n === 'T_Dashboard_E') { const t = tex('T_Dashboard_E_1.png'); m = std({ map: t, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: 0.5 }); }
  else if (/^t_engine/.test(n)) m = std({ color: 0x3a3a3a, metalness: 0.6, roughness: 0.5 });
  else if (n === '192364') m = std({ color: 0x8a4a00, emissive: 0xff7a00, emissiveIntensity: 0.15 });
  else if (/^dash_plastic/.test(n)) m = std({ color: 0x171717, roughness: 0.7 });
  else if (/^carpet/.test(n)) m = std({ map: tex('carpet02_c_mip0.png'), roughness: 1 });
  else if (/leather/.test(n)) m = std({ color: 0x1b1b1b, roughness: 0.6 });
  else if (/^org_grain/.test(n)) m = std({ color: 0x202020, roughness: 0.75 });
  else if (n === 'cloth09') m = std({ map: tex('cloth09.png'), roughness: 0.95 });
  else if (/^cloth/.test(n)) m = std({ color: 0x2a2a2a, roughness: 0.95 });
  else if (/alcantara/.test(n)) m = std({ color: 0x181818, roughness: 0.95 });
  else if (/licenseplate/.test(n)) m = std({ color: 0xf0f0f0, roughness: 0.4, vertexColors: true });
  else m = std({ color: 0x2c2c2c, roughness: 0.6 });
  m.name = key;
  jeepMatCache.set(key, m);
  return m;
}

function processJeep(gltf) {
  const model = gltf.scene;
  model.updateMatrixWorld(true);
  const tyreMat = std({ color: 0x151515, roughness: 0.88, metalness: 0 });
  const rimMat = std({ color: 0x8d9196, roughness: 0.3, metalness: 0.9 });
  const sz = new THREE.Vector3();
  model.traverse(o => {
    if (!o.isMesh) return;
    const n = o.material.name || '';
    if (/^wheel_01_diff/.test(n) && !/WHEEL/.test(n)) {
      // tyre and rim are separate meshes sharing one material name: tell them apart by size
      o.geometry.computeBoundingBox(); o.geometry.boundingBox.getSize(sz);
      o.material = Math.max(sz.x, sz.y, sz.z) > 0.6 ? tyreMat : rimMat;
    } else o.material = jeepMaterial(o.material);
    o.castShadow = true;
  });
  // group wheel nodes by corner and re-parent under pivot -> steer -> spin groups
  const corners = new Map();
  for (const node of model.children.slice()) {
    // GLTFLoader sanitizes names ("wheel_lf.child.001" -> "wheel_lfchild001")
    if (!/^wheel_lf\.?child/i.test(node.name)) continue;
    const k = `${node.position.x.toFixed(2)},${node.position.z.toFixed(2)}`;
    if (!corners.has(k)) corners.set(k, []);
    corners.get(k).push(node);
  }
  const wheels = [];
  for (const nodes of corners.values()) {
    const box = new THREE.Box3();
    nodes.forEach(n => box.expandByObject(n, true));
    const c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
    const pivot = new THREE.Group(), steer = new THREE.Group(), spin = new THREE.Group();
    pivot.position.copy(c); model.add(pivot); pivot.add(steer); steer.add(spin);
    model.updateMatrixWorld(true);
    nodes.forEach(n => spin.attach(n));
    wheels.push({ pivot, steer, spin, center: c, radius: size.y / 2, front: c.z < 0, left: c.x < 0 });
  }
  if (wheels.length !== 4 || wheels.filter(w => w.front).length !== 2 || wheels.filter(w => w.left).length !== 2) {
    throw new Error(`Jeep wheel setup failed: found ${wheels.length} wheel groups (${model.children.map(c => c.name).filter(n => /wheel/i.test(n)).join(', ') || 'no wheel nodes'})`);
  }
  wheels.sort((a, b) => (b.front - a.front) || (b.left - a.left));
  // steering wheel: re-parent its parts under a pivot that rotates about the column axis
  const steeringWheel = new THREE.Group();
  steeringWheel.position.copy(SW_CENTER);
  model.add(steeringWheel);
  model.updateMatrixWorld(true);
  let swParts = 0;
  for (const name of SW_PARTS) { const o = model.getObjectByName(name); if (o) { steeringWheel.attach(o); swParts++; } }
  if (swParts !== SW_PARTS.length) console.warn(`steering wheel: found ${swParts}/${SW_PARTS.length} parts`);
  return { model, wheels, steeringWheel };
}

// ---------------------------------------------------------------- driver (rigid parts + 2-bone arm IK)
const ARM_POLE = { L: new THREE.Vector3(-0.55, -0.35, 0.75).normalize(), R: new THREE.Vector3(0.55, -0.35, 0.75).normalize() };
const _m4 = new THREE.Matrix4(), _bx = new THREE.Vector3(), _by = new THREE.Vector3(), _bz = new THREE.Vector3();
// frame with +Y along the limb and +X towards the pole (controls twist)
function limbFrame(out, origin, dir, pole) {
  _by.copy(dir).normalize();
  _bx.copy(pole).addScaledVector(_by, -pole.dot(_by)).normalize();
  _bz.crossVectors(_bx, _by);
  return out.makeBasis(_bx, _by, _bz).setPosition(origin);
}
function processDriver(gltf) {
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const headParts = [];
  root.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = true;
    const n = o.material.name || '';
    if (/Glass/i.test(n)) Object.assign(o.material, { transparent: true, opacity: 0.55, depthWrite: false, roughness: 0.05, metalness: 0.3 });
    else if (/trasparent|Strip/i.test(n)) o.material.alphaTest = 0.5;
    if (/head|HELMET|HANS|detached4/i.test(o.name)) headParts.push(o);
  });
  const arms = {};
  for (const side of ['L', 'R']) {
    const upper = root.getObjectByName('drv_upperarm_' + side);
    const fore = root.getObjectByName('drv_forearm_' + side);
    const glove = root.getObjectByName('drv_glove_' + side);
    if (!upper || !fore || !glove || !upper.userData.shoulder) throw new Error('Driver model is missing arm parts / joint data');
    const S = new THREE.Vector3().fromArray(upper.userData.shoulder);
    const E = new THREE.Vector3().fromArray(upper.userData.elbow);
    const G = new THREE.Vector3().fromArray(upper.userData.grip);
    const pole = ARM_POLE[side];
    const dU = E.clone().sub(S), dF = G.clone().sub(E);
    // bake each part into its limb frame so it can be re-oriented / stretched at runtime
    const bake = (o, origin, dir) => {
      o.geometry.applyMatrix4(o.matrixWorld);
      o.geometry.applyMatrix4(limbFrame(new THREE.Matrix4(), origin, dir, pole).invert());
      o.matrixAutoUpdate = false;
      if (o.parent !== root) root.attach(o);
      o.matrix.identity(); o.matrixWorldNeedsUpdate = true;
    };
    bake(upper, S, dU); bake(fore, E, dF); bake(glove, G, dF);
    arms[side] = { upper, fore, glove, S, a: dU.length(), b: dF.length(), pole, E: new THREE.Vector3(), G: new THREE.Vector3() };
  }
  const headBox = new THREE.Box3();
  headParts.filter(o => /head/i.test(o.name)).forEach(o => headBox.expandByObject(o));
  const eye = headBox.isEmpty() ? new THREE.Vector3(-0.38, 1.6, 0.05) : headBox.getCenter(new THREE.Vector3()).add(new THREE.Vector3(0, -0.06, -0.02));
  return { root, arms, headParts, eye };
}
const _d = new THREE.Vector3(), _v = new THREE.Vector3(), _sc = new THREE.Matrix4();
function solveArm(arm) {
  const { S, G, pole } = arm;
  _d.copy(G).sub(S);
  const dist = Math.max(1e-4, _d.length());
  const k = Math.max(1, dist / ((arm.a + arm.b) * 0.97));   // stretch short low-poly arms if needed
  const A = arm.a * k, B = arm.b * k;
  _d.divideScalar(dist);
  const x = (A * A - B * B + dist * dist) / (2 * dist);
  const h = Math.sqrt(Math.max(0, A * A - x * x));
  _v.copy(pole).addScaledVector(_d, -pole.dot(_d)).normalize();
  arm.E.copy(S).addScaledVector(_d, x).addScaledVector(_v, h);
  _sc.makeScale(1, k, 1);
  limbFrame(arm.upper.matrix, S, _v.copy(arm.E).sub(S), pole).multiply(_sc);
  const fdir = _d.copy(G).sub(arm.E);
  limbFrame(arm.fore.matrix, arm.E, fdir, pole).multiply(_sc);
  limbFrame(arm.glove.matrix, G, fdir, pole);
  arm.upper.matrixWorldNeedsUpdate = arm.fore.matrixWorldNeedsUpdate = arm.glove.matrixWorldNeedsUpdate = true;
}
const _q2 = new THREE.Quaternion();
function gripPoint(out, angle) {
  return out.copy(SW_CENTER).addScaledVector(SW_RIGHT, Math.cos(angle) * SW_GRIP_R).addScaledVector(SW_UP, Math.sin(angle) * SW_GRIP_R);
}
const _rim = new THREE.Vector3();
function placeHand(arm, angle) {
  gripPoint(_rim, angle);
  // glove centre sits slightly behind the rim (towards the shoulder / driver) so the fingers wrap it
  arm.G.copy(_rim).sub(arm.S).normalize().multiplyScalar(-SW_GLOVE_BACK).add(_rim).addScaledVector(SW_AXIS, 0.025);
  solveArm(arm);
}
function updateSteeringAndDriver(car) {
  // wheel angle follows the steering *input*: full lock = SW_MAX_ANGLE at any speed (steering range shrinks with speed)
  const maxNow = car.s.maxSteer / (1 + Math.abs(car.speed) * car.s.steerSpeedFalloff);
  const norm = THREE.MathUtils.clamp(car.steer / maxNow, -1, 1);
  const theta = norm * SW_MAX_ANGLE;                 // + = anticlockwise (left), seen from the driver
  jeep.steeringWheel.quaternion.setFromAxisAngle(SW_AXIS, theta);
  if (!driver) return;
  placeHand(driver.arms.L, Math.PI - 0.3 + theta);   // hands stay on the rim at ~10 and 2 o'clock
  placeHand(driver.arms.R, 0.3 + theta);
}

// ---------------------------------------------------------------- state
let world, car, carRoot, jeep, ghostRoot, spec, driver = null;
let state = 'loading';
let simTime = 0, accumulator = 0;
const audio = new CarAudio();
const prevPos = new THREE.Vector3(), prevQuat = new THREE.Quaternion();
const visPos = new THREE.Vector3(), visQuat = new THREE.Quaternion();

const store = (() => { try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch { return {}; } })();
const saveStore = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (e) { console.warn('save failed', e); } };
store.paint ??= 0;
store.history ??= [];
let best = store.best || null; // {time, sectors, timeAt, ghost}

const session = { laps: [] };
const timing = {
  active: false, start: 0, next: 1, valid: true, sectorStart: 0, sectors: [], lapNo: 0,
  timeAt: new Float32Array(N).fill(NaN), ghostRec: [], lastRec: -1, offTime: 0, last: null,
};
let progressIdx = N - 8;
let ghostOn = true;
let camMode = 0;
const CAM_MODES = ['Chase', 'Far chase', 'Hood', 'Cockpit'];

// ---------------------------------------------------------------- track geometry helpers
const PTS = CENTERLINE.map(p => new THREE.Vector2(p[0], p[1]));
function tangentAt(i) { const a = PTS[(i - 1 + N) % N], b = PTS[(i + 1) % N]; return b.clone().sub(a).normalize(); }
const gates = [0, Math.round(N / 3), Math.round(2 * N / 3)].map(i => ({ i, p: PTS[i].clone(), t: tangentAt(i), halfW: CENTERLINE[i][2] / 2 + 14, prev: null }));
const down = new THREE.Vector3(0, -1, 0);
function groundAt(x, z) { return world.raycast(new THREE.Vector3(x, 300, z), down, 600); }
function placeAt(idx) {
  idx = (idx + N) % N;
  const p = PTS[idx], t = tangentAt(idx);
  const hit = groundAt(p.x, p.y);
  const yaw = Math.atan2(-t.x, -t.y);
  car.reset(hit ? hit.point : new THREE.Vector3(p.x, 0, p.y), yaw);
  progressIdx = idx;
  prevPos.copy(car.pos); prevQuat.copy(car.quat);
  gates.forEach(g => g.prev = null);
  camSnap = true;
}
function nearestIdx(x, z, around = null) {
  let bi = 0, bd = Infinity;
  if (around != null) {
    for (let k = -20; k <= 30; k++) { const j = (around + k + N) % N; const d = (PTS[j].x - x) ** 2 + (PTS[j].y - z) ** 2; if (d < bd) { bd = d; bi = j; } }
    if (bd < 30 * 30) return bi;
  }
  for (let j = 0; j < N; j++) { const d = (PTS[j].x - x) ** 2 + (PTS[j].y - z) ** 2; if (d < bd) { bd = d; bi = j; } }
  return bi;
}

// ---------------------------------------------------------------- HUD helpers
let msgTimer = 0;
function flash(text, sub = '', secs = 2.5, color = '#fff') {
  const el = $('msg');
  el.innerHTML = `<span style="color:${color}">${text}</span>${sub ? `<small>${sub}</small>` : ''}`;
  el.style.opacity = 1; msgTimer = secs;
}
function setSectorBox(i, time, cls) {
  const el = $('s' + i);
  el.textContent = time == null ? `S${i + 1}` : time.toFixed(3);
  el.className = 'mono ' + (cls || '');
}
function bestSectorEver(i) {
  let b = Infinity;
  for (const l of store.history) if (l.sectors && l.sectors[i] < b) b = l.sectors[i];
  for (const l of session.laps) if (l.valid && l.sectors[i] < b) b = l.sectors[i];
  return b;
}

// ---------------------------------------------------------------- timing
function startLap(t) {
  Object.assign(timing, { active: true, start: t, next: 1, valid: true, sectorStart: t, sectors: [], lastRec: -1, offTime: 0 });
  timing.lapNo++;
  timing.timeAt.fill(NaN);
  timing.ghostRec = [];
  [0, 1, 2].forEach(i => setSectorBox(i, null));
}
function completeSector(i, t) {
  const st = t - timing.sectorStart;
  timing.sectors[i] = st; timing.sectorStart = t;
  const be = bestSectorEver(i);
  const pb = best && best.sectors ? best.sectors[i] : Infinity;
  setSectorBox(i, st, !timing.valid ? '' : st <= be ? 'best' : st <= pb ? 'pb' : 'slow');
  if (best && i < 2) {
    const cum = timing.sectors.slice(0, i + 1).reduce((a, b) => a + b, 0);
    const bcum = best.sectors.slice(0, i + 1).reduce((a, b) => a + b, 0);
    const d = cum - bcum;
    flash(`S${i + 1}  ${fmtDelta(d)}`, '', 1.6, d < 0 ? 'var(--green)' : 'var(--red)');
  }
}
function completeLap(t) {
  completeSector(2, t);
  const time = t - timing.start;
  const lap = { time, valid: timing.valid, sectors: timing.sectors.slice(), no: timing.lapNo };
  session.laps.push(lap);
  timing.last = time;
  if (lap.valid) {
    store.history.push({ time, sectors: lap.sectors, date: Date.now() });
    store.history.sort((a, b) => a.time - b.time);
    store.history = store.history.slice(0, 15);
  }
  if (lap.valid && (!best || time < best.time)) {
    const prev = best ? best.time : null;
    best = { time, sectors: lap.sectors, timeAt: Array.from(timing.timeAt, v => isNaN(v) ? null : +v.toFixed(3)), ghost: timing.ghostRec };
    store.best = best;
    lap.pb = true;
    flash('NEW BEST LAP', fmt(time) + (prev ? `  (${fmtDelta(time - prev)})` : ''), 3.5, 'var(--purple)');
  } else if (!lap.valid) {
    flash('LAP ' + fmt(time), 'invalid – not counted', 3, 'var(--red)');
  } else {
    flash('LAP ' + fmt(time), best ? fmtDelta(time - best.time) + ' to best' : '', 3);
  }
  saveStore();
}
function invalidateLap(reason) {
  if (!timing.active || !timing.valid) return;
  timing.valid = false;
  flash('LAP INVALIDATED', reason, 2.5, 'var(--red)');
}
function onGate(gi, t, forward) {
  if (!forward) {
    if (gi === 0 && timing.active) { timing.active = false; flash('Timing stopped', 'crossed the line backwards', 2.5); }
    return;
  }
  if (gi === 0) {
    if (timing.active && timing.next === 0) completeLap(t);
    else if (timing.active) flash('Lap discarded', 'sectors missed', 2.5, 'var(--red)');
    else flash('GO!', 'timing started', 1.5, 'var(--green)');
    startLap(t);
  } else if (timing.active) {
    if (gi === timing.next) { completeSector(gi - 1, t); timing.next = (gi + 1) % 3; }
    else invalidateLap('sector missed');
  }
}
function checkGates() {
  const x = car.pos.x, z = car.pos.z;
  for (let gi = 0; gi < 3; gi++) {
    const g = gates[gi];
    const dx = x - g.p.x, dz = z - g.p.y;
    const s = dx * g.t.x + dz * g.t.y;
    const lat = Math.abs(-dx * g.t.y + dz * g.t.x);
    if (lat > g.halfW || Math.abs(s) > 25) { g.prev = null; continue; }
    if (g.prev != null) {
      if (g.prev < 0 && s >= 0) onGate(gi, simTime - DT + DT * (-g.prev / (s - g.prev)), true);
      else if (g.prev >= 0 && s < 0) onGate(gi, simTime, false);
    }
    g.prev = s;
  }
}

// ---------------------------------------------------------------- input
const keys = new Set();
const pad = { prev: [] };
let throttleKey = 0, brakeKey = 0;
addEventListener('keydown', e => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  if (e.repeat) { keys.add(e.code); return; }
  keys.add(e.code);
  if (state === 'driving' || state === 'paused') onAction(e.code);
});
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('blur', () => keys.clear());
document.addEventListener('visibilitychange', () => { if (document.hidden && state === 'driving') setPaused(true); });

function onAction(code) {
  if (code === 'Escape' || code === 'KeyP') return setPaused(state === 'driving');
  if (state !== 'driving') return;
  switch (code) {
    case 'KeyR': if (!countdown || countdown.goTime != null) resetToTrack(); break;
    case 'KeyC': camMode = (camMode + 1) % CAM_MODES.length; camSnap = true; flash(CAM_MODES[camMode] + ' camera', '', 1); break;
    case 'KeyG': ghostOn = !ghostOn; flash(ghostOn ? 'Ghost on' : 'Ghost off', '', 1); break;
    case 'KeyT': car.autoGear = !car.autoGear; flash(car.autoGear ? 'Automatic gearbox' : 'Manual gearbox', car.autoGear ? '' : 'Q / E to shift', 1.5); break;
    case 'KeyE': case 'ShiftRight': if (!car.autoGear) car.shift(1); break;
    case 'KeyQ': case 'ControlRight': if (!car.autoGear) car.shift(-1); break;
    case 'KeyM': audio.setMuted(!audio.muted); flash(audio.muted ? 'Sound off' : 'Sound on', '', 1); break;
    case 'KeyH': $('help').style.display = $('help').style.display === 'none' ? '' : 'none'; break;
  }
}

function readInput(dt) {
  const k = c => keys.has(c);
  const up = k('KeyW') || k('ArrowUp'), dn = k('KeyS') || k('ArrowDown');
  throttleKey = up ? Math.min(1, throttleKey + dt * 5) : Math.max(0, throttleKey - dt * 8);
  brakeKey = dn ? Math.min(1, brakeKey + dt * 6) : Math.max(0, brakeKey - dt * 10);
  let steer = (k('KeyD') || k('ArrowRight') ? 1 : 0) - (k('KeyA') || k('ArrowLeft') ? 1 : 0);
  let throttle = throttleKey, brake = brakeKey, handbrake = k('Space');
  const gp = navigator.getGamepads ? [...navigator.getGamepads()].find(g => g && g.connected) : null;
  if (gp) {
    const ax = gp.axes[0] || 0;
    const a = Math.abs(ax) < 0.08 ? 0 : Math.sign(ax) * Math.pow((Math.abs(ax) - 0.08) / 0.92, 1.4);
    if (a !== 0) steer = a;
    const b = i => gp.buttons[i] || { value: 0, pressed: false };
    throttle = Math.max(throttle, b(7).value);
    brake = Math.max(brake, b(6).value);
    handbrake = handbrake || b(0).pressed;
    const pressed = i => b(i).pressed && !pad.prev[i];
    if (pressed(3)) onAction('KeyC');
    if (pressed(2)) onAction('KeyR');
    if (pressed(5)) { if (car.autoGear) car.autoGear = false; car.shift(1); }
    if (pressed(4)) { if (car.autoGear) car.autoGear = false; car.shift(-1); }
    if (pressed(9)) onAction('Escape');
    pad.prev = gp.buttons.map(x => x.pressed);
  }
  return { throttle, brake, steer, handbrake };
}

function resetToTrack() {
  const idx = nearestIdx(car.pos.x, car.pos.z, progressIdx);
  placeAt(idx);
  invalidateLap('car reset');
}
function restartFromGrid() {
  placeAt(N - 8);
  timing.active = false;
  [0, 1, 2].forEach(i => setSectorBox(i, null));
  startCountdown();
}

// ---------------------------------------------------------------- start lights
// Five reds come on one per second, then after a random hold they all go out: GO.
let countdown = null;
function setLights(n, go = false) {
  document.querySelectorAll('#lights .pod').forEach((p, i) => p.classList.toggle('on', i < n));
  $('lights').classList.toggle('go', go);
}
function lightsMsg(html, show) { const el = $('lightsMsg'); if (html != null) el.innerHTML = html; el.style.opacity = show ? 1 : 0; }
function startCountdown() {
  countdown = { t: 0, lit: 0, out: 5 + 0.5 + Math.random() * 2.0, goTime: null };
  car.gear = 1; car.reverseHold = 0;
  setLights(0);
  $('lights').style.display = 'flex';
  lightsMsg('GET READY<small>REV IT UP · TIMING STARTS AT THE LINE</small>', true);
}
function beep(...a) { try { audio.beep(...a); } catch (e) { console.warn('beep failed', e); } }
function updateCountdown(dt) {
  const c = countdown;
  c.t += dt;
  if (c.goTime == null) {
    const lit = Math.min(5, Math.floor(c.t));
    if (lit !== c.lit) { c.lit = lit; setLights(lit); if (lit === 1) lightsMsg(null, false); beep(520, 0.16); }
    if (c.t >= c.out) {
      c.goTime = c.t;
      setLights(0, true);
      lightsMsg('<span style="color:var(--green)">GO!</span>', true);
      beep(1040, 0.45, 0.4);
    }
    return true; // still holding the car
  }
  if (c.t - c.goTime > 1.2) { $('lights').style.display = 'none'; lightsMsg(null, false); countdown = null; }
  return false;
}

// ---------------------------------------------------------------- camera
let camSnap = true;
const camPos = new THREE.Vector3();
let camYaw = 0;
const tmpV = new THREE.Vector3(), tmpV2 = new THREE.Vector3();
let menuTime = 0;
function updateCamera(dt) {
  if (state === 'menu' || state === 'ready' || state === 'loading') {
    // slow cinematic orbit around the Jeep on the grid
    menuTime += dt;
    const a = 0.9 + menuTime * 0.11, r = 7.2 + Math.sin(menuTime * 0.23) * 1.2;
    const h = 1.15 + Math.sin(menuTime * 0.17) * 0.45;
    const c = tmpV.copy(visPos).add(tmpV2.set(0, 0.85, 0));
    camera.position.set(c.x + Math.sin(a) * r, visPos.y + h, c.z + Math.cos(a) * r);
    camera.lookAt(c.x - Math.cos(a) * 2.0, c.y, c.z + Math.sin(a) * 2.0); // aim left of the car so it sits right of the menu panel
    camera.fov = 40; camera.near = 0.1; camera.updateProjectionMatrix();
    camSnap = true;
    return;
  }
  const fwd = tmpV.set(0, 0, -1).applyQuaternion(visQuat);
  const yaw = Math.atan2(-fwd.x, -fwd.z);
  const speed = car.vel.length();
  if (camMode <= 1) {
    const dist = camMode === 0 ? 6.4 : 10.5, h = camMode === 0 ? 2.3 : 3.6;
    if (camSnap) camYaw = yaw;
    let d = yaw - camYaw; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
    camYaw += d * (1 - Math.exp(-dt * 5));
    const target = tmpV2.set(visPos.x + Math.sin(camYaw) * dist, visPos.y + h, visPos.z + Math.cos(camYaw) * dist);
    const g = world && groundAt(target.x, target.z);
    if (g && target.y < g.point.y + 0.8) target.y = g.point.y + 0.8;
    if (camSnap) camPos.copy(target); else camPos.lerp(target, 1 - Math.exp(-dt * 14));
    camera.position.copy(camPos);
    camera.lookAt(visPos.x - Math.sin(camYaw) * 2, visPos.y + 1.25, visPos.z - Math.cos(camYaw) * 2);
    camera.fov = 60 + Math.min(14, speed * 0.2);
    camera.near = 0.1;
  } else {
    const eye = camMode === 2 ? tmpV2.set(0, 1.62, -1.15) : driver ? tmpV2.copy(driver.eye) : tmpV2.set(-0.37, 1.53, 0.12);
    carRoot.localToWorld(eye);
    camera.position.copy(eye);
    camera.quaternion.copy(visQuat);
    camera.rotateX(camMode === 2 ? -0.06 : -0.035);
    camera.fov = camMode === 2 ? 70 : 58;
    camera.near = 0.03;
  }
  camera.updateProjectionMatrix();
  camSnap = false;
}

// ---------------------------------------------------------------- minimap
const mm = $('minimap'), mctx = mm.getContext('2d');
const mmBase = document.createElement('canvas'); mmBase.width = mm.width; mmBase.height = mm.height;
let mmTf;
function buildMinimap() {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of PTS) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.y); z1 = Math.max(z1, p.y); }
  const pad = 30, W = mm.width, s = (W - pad * 2) / Math.max(x1 - x0, z1 - z0);
  const ox = (W - (x1 - x0) * s) / 2, oz = (W - (z1 - z0) * s) / 2;
  mmTf = (x, z) => [ox + (x - x0) * s, oz + (z - z0) * s];
  const c = mmBase.getContext('2d');
  c.lineJoin = c.lineCap = 'round';
  const path = () => { c.beginPath(); PTS.forEach((p, i) => { const [a, b] = mmTf(p.x, p.y); i ? c.lineTo(a, b) : c.moveTo(a, b); }); c.closePath(); };
  path(); c.strokeStyle = 'rgba(0,0,0,0.6)'; c.lineWidth = 14; c.stroke();
  path(); c.strokeStyle = 'rgba(235,235,235,0.9)'; c.lineWidth = 7; c.stroke();
  for (const g of gates) {
    const [a, b] = mmTf(g.p.x, g.p.y);
    c.save(); c.translate(a, b); c.rotate(Math.atan2(g.t.y, g.t.x));
    c.fillStyle = g.i === 0 ? '#ff3b3b' : '#ffd23f'; c.fillRect(-2, -10, 4, 20); c.restore();
  }
}
function drawMinimap(ghostPos) {
  mctx.clearRect(0, 0, mm.width, mm.height);
  mctx.drawImage(mmBase, 0, 0);
  if (ghostPos) { const [a, b] = mmTf(ghostPos.x, ghostPos.z); mctx.fillStyle = 'rgba(110,210,255,0.9)'; mctx.beginPath(); mctx.arc(a, b, 7, 0, 7); mctx.fill(); }
  const [a, b] = mmTf(visPos.x, visPos.z);
  const fwd = tmpV.set(0, 0, -1).applyQuaternion(visQuat);
  mctx.save(); mctx.translate(a, b); mctx.rotate(Math.atan2(fwd.z, fwd.x));
  mctx.fillStyle = '#ffb000'; mctx.strokeStyle = '#000'; mctx.lineWidth = 2.5;
  mctx.beginPath(); mctx.moveTo(14, 0); mctx.lineTo(-9, 9); mctx.lineTo(-5, 0); mctx.lineTo(-9, -9); mctx.closePath(); mctx.stroke(); mctx.fill();
  mctx.restore();
}

// ---------------------------------------------------------------- ghost
const ghostMat = new THREE.MeshBasicMaterial({ color: 0x7fd8ff, transparent: true, opacity: 0.28, depthWrite: false });
function sampleGhost(tau, outPos, outQuat) {
  const g = best && best.ghost;
  if (!g || g.length < 2 || tau < g[0][0] || tau > g[g.length - 1][0]) return false;
  let lo = 0, hi = g.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (g[mid][0] <= tau) lo = mid; else hi = mid; }
  const a = g[lo], b = g[hi], f = (tau - a[0]) / Math.max(1e-6, b[0] - a[0]);
  outPos.set(a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f);
  outQuat.set(a[4], a[5], a[6], a[7]).slerp(tmpQ.set(b[4], b[5], b[6], b[7]), f);
  return true;
}
const tmpQ = new THREE.Quaternion();

// ---------------------------------------------------------------- pause / menu
function setPaused(p) {
  if (p && state === 'driving') {
    state = 'paused';
    $('pause').style.display = 'flex';
    renderLapList();
  } else if (!p && state === 'paused') {
    state = 'driving';
    $('pause').style.display = 'none';
  }
}
function renderLapList() {
  const best = Math.min(...session.laps.filter(l => l.valid).map(l => l.time));
  $('laplist').innerHTML = session.laps.length ? session.laps.map(l =>
    `<div class="${!l.valid ? 'inv' : l.time === best ? 'pb' : ''}"><span>Lap ${l.no}</span><span>${l.sectors.map(s => s.toFixed(2)).join(' · ')}</span><span>${fmt(l.time)}${l.valid ? '' : ' ✕'}</span></div>`
  ).reverse().join('') : '<div><span>No laps yet</span></div>';
  $('alltime').textContent = store.best ? fmt(store.best.time) + (store.history.length > 1 ? `   (${store.history.length} valid laps recorded)` : '') : '--:--.---';
}
function buildSwatches(el) {
  el.innerHTML = '';
  PAINTS.forEach(([name, col], i) => {
    const d = document.createElement('div');
    d.style.background = '#' + col.toString(16).padStart(6, '0');
    d.title = name;
    if (i === store.paint) d.className = 'sel';
    d.onclick = () => { store.paint = i; paintMat.color.setHex(col); saveStore(); buildSwatches($('swatches')); buildSwatches($('swatches2')); };
    el.appendChild(d);
  });
}
$('resume').onclick = () => setPaused(false);
$('restart').onclick = () => { setPaused(false); restartFromGrid(); };
$('clearbest').onclick = () => {
  if (!confirm('Delete your best lap, ghost and lap history?')) return;
  best = null; delete store.best; store.history = []; saveStore(); renderLapList();
};

// ---------------------------------------------------------------- main loop
let lastFrame = performance.now(), fpsAcc = 0, fpsN = 0, upsideTime = 0, wrongTime = 0;
const ghostPos = new THREE.Vector3(), ghostQuat = new THREE.Quaternion();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - lastFrame) / 1000); lastFrame = now;
  if (!car) return;
  fpsAcc += dt; fpsN++;
  if (fpsAcc > 0.5) { $('fps').textContent = `${Math.round(fpsN / fpsAcc)} fps`; fpsAcc = 0; fpsN = 0; }

  if (state === 'driving') {
    let input = readInput(dt);
    if (countdown && updateCountdown(dt)) input = { throttle: input.throttle, brake: 0, steer: input.steer, handbrake: true, hold: true };
    accumulator += dt;
    let steps = 0;
    while (accumulator >= DT && steps < 40) {
      prevPos.copy(car.pos); prevQuat.copy(car.quat);
      car.step(DT, input);
      simTime += DT;
      checkGates();
      accumulator -= DT; steps++;
    }
    if (steps >= 40) accumulator = 0;
    if (car.lastImpact > 1500) audio.impact(car.lastImpact / 9000);
    car.lastImpact = 0;
    rearLightMat.emissiveIntensity = input.brake > 0.1 && car.gear !== -1 ? 3.5 : 0.35;

    // progress / wrong way / limits
    progressIdx = nearestIdx(car.pos.x, car.pos.z, progressIdx);
    const tan = tangentAt(progressIdx);
    const fwd = tmpV.set(0, 0, -1).applyQuaternion(car.quat);
    const dirDot = fwd.x * tan.x + fwd.z * tan.y;
    wrongTime = dirDot < -0.3 && car.speed > 3 ? wrongTime + dt : 0;
    $('wrongway').style.display = wrongTime > 1 ? 'block' : 'none';

    if (timing.active) {
      const lt = simTime - timing.start;
      if (isNaN(timing.timeAt[progressIdx])) timing.timeAt[progressIdx] = lt;
      if (lt - timing.lastRec >= 1 / 30) {
        timing.lastRec = lt;
        const r = carRoot.position, q = carRoot.quaternion;
        timing.ghostRec.push([+lt.toFixed(3), +r.x.toFixed(3), +r.y.toFixed(3), +r.z.toFixed(3), +q.x.toFixed(4), +q.y.toFixed(4), +q.z.toFixed(4), +q.w.toFixed(4)]);
      }
      const contacts = car.wheels.filter(w => w.contact);
      const off = contacts.length === 4 && contacts.every(w => !SURF_PROPS[w.surf].onTrack);
      timing.offTime = off ? timing.offTime + dt : 0;
      if (timing.offTime > 0.3) invalidateLap('all four wheels off track');
    }
    // flipped / fell out of world
    upsideTime = car.upright < 0.3 ? upsideTime + dt : 0;
    if (upsideTime > 2 || car.pos.y < -120) { upsideTime = 0; resetToTrack(); }
  }

  // interpolate visual transform
  const alpha = accumulator / DT;
  visQuat.copy(prevQuat).slerp(car.quat, alpha);
  visPos.copy(prevPos).lerp(car.pos, alpha).sub(tmpV.copy(spec.com).applyQuaternion(visQuat));
  carRoot.position.copy(visPos); carRoot.quaternion.copy(visQuat);
  jeep.wheels.forEach((wv, i) => {
    const w = car.wheels[i];
    wv.pivot.position.y = spec.hardpointY - w.len;
    wv.steer.rotation.y = w.steer;
    wv.spin.rotation.x = -w.spin;
  });
  updateSteeringAndDriver(car);
  if (driver) driver.headParts.forEach(o => o.visible = camMode !== 3);

  // ghost
  let gp = null;
  if (ghostOn && timing.active && state !== 'menu' && sampleGhost(simTime - timing.start, ghostPos, ghostQuat)) {
    ghostRoot.visible = true; ghostRoot.position.copy(ghostPos); ghostRoot.quaternion.copy(ghostQuat); gp = ghostPos;
  } else ghostRoot.visible = false;

  // sun follows car for shadow
  sun.position.copy(visPos).addScaledVector(sunDir, 120);
  sun.target.position.copy(visPos);

  updateCamera(dt);
  updateHUD(dt, gp);
  audio.update(car, state !== 'driving' && state !== 'menu'); // idle engine in the menu
  renderer.render(scene, camera);
}

let hudCache = {};
function setText(id, v) { if (hudCache[id] !== v) { hudCache[id] = v; $(id).textContent = v; } }
function updateHUD(dt, gp) {
  if (msgTimer > 0) { msgTimer -= dt; if (msgTimer <= 0) $('msg').style.opacity = 0; }
  setText('spd', Math.round(car.vel.length() * 3.6));
  setText('gear', car.gear === -1 ? 'R' : String(car.gear));
  setText('gearmode', car.autoGear ? 'AUTO' : 'MANUAL');
  $('rpmfill').style.width = Math.min(100, car.rpm / car.s.redline * 100).toFixed(1) + '%';
  const surfs = car.wheels.filter(w => w.contact).map(w => SURF_PROPS[w.surf].name);
  setText('surface', surfs.length ? [...new Set(surfs)].join(' · ') : 'airborne');
  if (timing.active) {
    const lt = simTime - timing.start;
    setText('curtime', fmt(lt));
    setText('lapno', `LAP ${timing.lapNo}`);
    const b = best && best.timeAt ? best.timeAt[progressIdx] : null;
    if (b != null && !isNaN(timing.timeAt[progressIdx])) {
      const d = lt - b;
      setText('delta', fmtDelta(d));
      $('delta').className = 'mono ' + (d < 0 ? 'neg' : 'pos');
    } else setText('delta', '');
  } else {
    setText('curtime', '--:--.---'); setText('lapno', 'OUT LAP'); setText('delta', '');
  }
  $('curtime').classList.toggle('invalid', timing.active && !timing.valid);
  $('invalidTag').style.display = timing.active && !timing.valid ? 'inline' : 'none';
  setText('lasttime', fmt(timing.last));
  setText('besttime', fmt(best ? best.time : null));
  drawMinimap(gp);
}

// ---------------------------------------------------------------- boot
async function boot() {
  try {
    const [trackGltf, jeepGltf, driverGltf] = await Promise.all([loadGLB(TRACK_URL, 'track'), loadGLB(JEEP_URL, 'jeep'),
      loadGLB(DRIVER_URL, 'driver').catch(e => { console.warn('driver model not loaded', e); return null; })]);
    progress.track = progress.jeep = progress.driver = 1; showProgress();
    await new Promise(r => setTimeout(r, 30));
    world = processTrack(trackGltf);
    jeep = processJeep(jeepGltf);
    spec = { ...DEFAULT_SPEC, wheels: jeep.wheels.map(w => ({ pos: w.center.clone(), radius: w.radius, front: w.front, left: w.left })) };
    car = new Vehicle(world, spec);
    carRoot = new THREE.Group(); carRoot.add(jeep.model); scene.add(carRoot);
    if (driverGltf) {
      try { driver = processDriver(driverGltf); jeep.model.add(driver.root); }
      catch (e) { console.warn('driver setup failed', e); driver = null; }
    }
    ghostRoot = jeep.model.clone(true);
    ghostRoot.traverse(o => { if (o.isMesh) { o.material = ghostMat; o.castShadow = false; } });
    ghostRoot.visible = false; scene.add(ghostRoot);
    paintMat.color.setHex(PAINTS[store.paint] ? PAINTS[store.paint][1] : PAINTS[0][1]);
    buildMinimap();
    buildSwatches($('swatches')); buildSwatches($('swatches2'));
    placeAt(N - 8);
    // let the suspension settle on the grid before the reveal
    for (let i = 0; i < 360; i++) car.step(DT, { throttle: 0, brake: 0, steer: 0, handbrake: true, hold: true }); // (brake would engage reverse)
    prevPos.copy(car.pos); prevQuat.copy(car.quat);
    renderer.compile(scene, camera);
    $('ldBest').textContent = best ? fmt(best.time) : '—';
    $('menuBest').textContent = best ? fmt(best.time) : 'No lap set yet';
    state = 'ready';
    $('loader').classList.add('ready');
    const toMenu = () => {
      if (state !== 'ready') return;
      audio.start();
      clearInterval(tipTimer);
      state = 'menu'; menuTime = 0;
      $('loader').classList.add('hide');
      setTimeout(() => { $('loader').style.display = 'none'; }, 900);
      $('menu').style.display = 'block';
    };
    const go = () => {
      if (state !== 'menu') return;
      $('menu').style.display = 'none';
      $('hud').style.display = 'block';
      state = 'driving'; camSnap = true;
      startCountdown();
    };
    $('loader').addEventListener('click', toMenu);
    $('go').onclick = go;
    addEventListener('keydown', e => {
      if (e.code !== 'Enter' && e.code !== 'Space') return;
      if (state === 'ready') toMenu(); else if (state === 'menu' && e.code === 'Enter') go();
    });
    window.__game = { car, world, timing, get state() { return state; }, placeAt, simTime: () => simTime, setCam: m => { camMode = m; camSnap = true; } };
  } catch (err) {
    console.error(err);
    const tip = $('tip'); tip.dataset.error = '1'; tip.style.opacity = 1;
    tip.innerHTML = `<span style="color:#ff6b6b">Failed to load: ${err.message || err}</span><br>Serve this folder over HTTP (see README) — opening index.html directly from disk will not work.`;
  }
}
requestAnimationFrame(frame);
boot();
