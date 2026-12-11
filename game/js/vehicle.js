// Raycast-suspension rigid-body vehicle with a Pacejka-style tyre model, AWD powertrain and auto/manual gearbox.
// Body frame: +X right, +Y up, -Z forward (same as the Jeep model).
import * as THREE from 'three';
import { SURF_PROPS } from './collision.js';

const G = 9.81;
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3();
const _q = new THREE.Quaternion(), _qi = new THREE.Quaternion();

export const DEFAULT_SPEC = {
  mass: 1950,
  com: new THREE.Vector3(0, 0.6, -0.22),          // model coordinates
  inertia: new THREE.Vector3(3900, 4300, 1350),  // pitch(x), yaw(y), roll(z)
  // wheel centres in model coordinates (overwritten from the GLB when available)
  wheels: [
    { pos: new THREE.Vector3(-0.83, 0.42, -1.74), radius: 0.41, front: true, left: true },
    { pos: new THREE.Vector3(0.83, 0.42, -1.74), radius: 0.41, front: true, left: false },
    { pos: new THREE.Vector3(-0.83, 0.40, 1.27), radius: 0.41, front: false, left: true },
    { pos: new THREE.Vector3(0.83, 0.40, 1.27), radius: 0.41, front: false, left: false },
  ],
  hardpointY: 0.78,      // suspension top mount height (model coords)
  sag: 0.1,              // static spring compression (m)
  bumpDamp: 4200, reboundDamp: 5600,
  arbFront: 26000, arbRear: 14000,
  tyreMu: 1.08,
  pacB: 10, pacC: 1.55, pacE: 0.1,
  rollLever: 0.45,       // tyre-force lever height factor (lower = less body roll / rollover)
  maxSteer: 0.62,        // rad at standstill
  steerSpeedFalloff: 0.055,
  // powertrain
  idleRpm: 850, redline: 6500, shiftUpRpm: 6150, shiftDownRpm: 2900,
  torqueCurve: [[0, 220], [1000, 270], [2000, 320], [3000, 360], [4000, 380], [4800, 378], [5600, 355], [6500, 300], [7000, 0]],
  gears: [4.0, 2.6, 1.85, 1.42, 1.12, 0.89],
  reverseRatio: 3.6, finalDrive: 3.73, drivelineEff: 0.88,
  frontDriveSplit: 0.4,
  shiftTime: 0.22,
  brakeForce: 23000,     // total N at full pedal
  brakeBias: 0.62,
  cdA: 0.95,             // drag coefficient * frontal area
};

function interpCurve(c, x) {
  if (x <= c[0][0]) return c[0][1];
  for (let i = 1; i < c.length; i++) if (x < c[i][0]) { const t = (x - c[i - 1][0]) / (c[i][0] - c[i - 1][0]); return c[i - 1][1] + (c[i][1] - c[i - 1][1]) * t; }
  return c[c.length - 1][1];
}

export class Vehicle {
  constructor(world, spec = DEFAULT_SPEC) {
    this.world = world;
    this.s = spec;
    this.pos = new THREE.Vector3();      // COM world position
    this.quat = new THREE.Quaternion();
    this.vel = new THREE.Vector3();
    this.angVel = new THREE.Vector3();
    this.invI = new THREE.Vector3(1 / spec.inertia.x, 1 / spec.inertia.y, 1 / spec.inertia.z);

    const m = spec.mass, com = spec.com;
    const wf = spec.wheels.filter(w => w.front), wr = spec.wheels.filter(w => !w.front);
    const zf = wf[0].pos.z, zr = wr[0].pos.z, wb = zr - zf;
    const loadFront = m * G * (zr - com.z) / wb, loadRear = m * G - loadFront;
    this.wheels = spec.wheels.map(w => {
      const load = (w.front ? loadFront : loadRear) / 2;
      const k = load / spec.sag;
      const staticLen = spec.hardpointY - w.pos.y;
      return {
        ...w,
        hardpoint: new THREE.Vector3(w.pos.x - com.x, spec.hardpointY - com.y, w.pos.z - com.z), // relative to COM
        k, restLen: staticLen + spec.sag, len: staticLen + spec.sag, prevComp: 0,
        contact: false, surf: 0, normal: new THREE.Vector3(0, 1, 0), point: new THREE.Vector3(),
        Fz: 0, comp: 0, vLong: 0, slip: 0, slipLong: 0, spin: 0, spinVel: 0, steer: 0, sliding: false,
        hit: { point: new THREE.Vector3(), normal: new THREE.Vector3(), distance: 0, surf: 0 },
      };
    });

    this.steer = 0;          // current steer angle (rad, + = left)
    this.gear = 1;           // -1 reverse, 1..n
    this.rpm = spec.idleRpm;
    this.shiftTimer = 0;
    this.autoGear = true;
    this.reverseHold = 0;
    this.throttleEff = 0;
    this.speed = 0;          // forward speed m/s (signed)
    this.lastImpact = 0;     // impulse of last wall hit (for audio)
    this.wallContact = false;
  }

  reset(position, yaw) {
    // position = ground point under car centre; yaw = heading angle (rad) where forward = (-sin, 0, -cos)
    this.quat.setFromAxisAngle(_v1.set(0, 1, 0), yaw);
    const c = _v2.copy(this.s.com).applyQuaternion(this.quat);
    this.pos.copy(position).add(c).add(_v1.set(0, 0.15, 0));
    this.vel.set(0, 0, 0); this.angVel.set(0, 0, 0);
    this.gear = 1; this.rpm = this.s.idleRpm; this.shiftTimer = 0; this.steer = 0;
    for (const w of this.wheels) { w.len = w.restLen; w.prevComp = 0; w.spinVel = 0; }
  }

  // world-space inverse inertia applied to vector v (in place)
  applyInvInertia(v) {
    _qi.copy(this.quat).invert();
    v.applyQuaternion(_qi);
    v.x *= this.invI.x; v.y *= this.invI.y; v.z *= this.invI.z;
    return v.applyQuaternion(this.quat);
  }

  shift(dir) {
    if (this.shiftTimer > 0) return;
    if (dir > 0) {
      if (this.gear === -1) { this.gear = 1; return; }
      if (this.gear < this.s.gears.length) { this.gear++; this.shiftTimer = this.s.shiftTime; }
    } else {
      if (this.gear > 1) { this.gear--; this.shiftTimer = this.s.shiftTime * 0.7; }
      else if (this.gear === 1 && Math.abs(this.speed) < 2) this.gear = -1;
    }
  }

  step(dt, input) {
    const s = this.s, m = s.mass;
    const up = _v1.set(0, 1, 0).applyQuaternion(this.quat).clone();
    const fwd = _v1.set(0, 0, -1).applyQuaternion(this.quat).clone();
    this.speed = this.vel.dot(fwd);
    const absV = Math.abs(this.speed);

    // ---- steering (speed sensitive) ----
    const maxSteer = s.maxSteer / (1 + absV * s.steerSpeedFalloff);
    const target = -input.steer * maxSteer;
    const rate = (Math.sign(target - this.steer) === Math.sign(this.steer) || Math.abs(target) > Math.abs(this.steer)) ? 2.2 : 3.5;
    const dS = target - this.steer;
    this.steer += Math.sign(dS) * Math.min(Math.abs(dS), rate * dt);

    // ---- gearbox / pedals ----
    let throttle = input.throttle, brake = input.brake;
    if (this.autoGear) {
      if (this.gear >= 1 && absV < 1.0 && brake > 0.2 && throttle < 0.05) { this.reverseHold += dt; if (this.reverseHold > 0.25) { this.gear = -1; this.reverseHold = 0; } }
      else if (this.gear === -1 && absV < 1.0 && throttle > 0.2 && brake < 0.05) { this.reverseHold += dt; if (this.reverseHold > 0.1) { this.gear = 1; this.reverseHold = 0; } }
      else this.reverseHold = 0;
    }
    if (this.gear === -1 && this.autoGear) { const t = throttle; throttle = brake; brake = t; }
    if (this.shiftTimer > 0) this.shiftTimer -= dt;

    // driven wheel speed -> engine rpm
    let wheelSpeed = 0; for (const w of this.wheels) wheelSpeed += w.spinVel * w.radius; wheelSpeed /= 4;
    const ratio = this.gear === -1 ? s.reverseRatio : s.gears[this.gear - 1];
    const toRpm = ratio * s.finalDrive * 60 / (2 * Math.PI) / this.wheels[0].radius;
    let rpmWheels = Math.abs(wheelSpeed) * toRpm;
    let rpmTarget = rpmWheels;
    const clutchRpm = s.idleRpm + throttle * 3200;
    let clutchSlip = false;
    if ((this.gear === 1 || this.gear === -1) && rpmWheels < clutchRpm) { rpmTarget = clutchRpm; clutchSlip = true; }
    rpmTarget = Math.max(s.idleRpm, rpmTarget);
    if (this.shiftTimer > 0) rpmTarget = Math.max(s.idleRpm, rpmWheels);
    this.rpm += (rpmTarget - this.rpm) * Math.min(1, dt * (clutchSlip ? 8 : 25));

    if (this.autoGear && this.gear >= 1 && this.shiftTimer <= 0) {
      if (this.rpm > s.shiftUpRpm && this.gear < s.gears.length && !clutchSlip) { this.gear++; this.shiftTimer = s.shiftTime; }
      else if (this.gear > 1) {
        const lowerRpm = Math.abs(wheelSpeed) * s.gears[this.gear - 2] * s.finalDrive * 60 / (2 * Math.PI) / this.wheels[0].radius;
        const downAt = s.shiftDownRpm + (brake > 0.3 ? 1200 : 0) + throttle * 900;
        if (this.rpm < downAt && lowerRpm < s.shiftUpRpm - 700) { this.gear--; this.shiftTimer = s.shiftTime * 0.7; }
      }
    }

    let engineTorque = 0;
    this.throttleEff = this.shiftTimer > 0 ? 0 : throttle;
    if (this.rpm < s.redline) engineTorque = interpCurve(s.torqueCurve, this.rpm) * this.throttleEff;
    else if (this.rpm > s.redline + 150) this.rpm = s.redline + 150;
    if (this.throttleEff < 0.05 && !clutchSlip) engineTorque -= 55 * (this.rpm / s.redline); // engine braking
    const dirSign = this.gear === -1 ? -1 : 1;
    // input.hold: car is held on the grid (start lights) - engine revs, nothing reaches the wheels
    const driveTotal = input.hold ? 0 : dirSign * engineTorque * ratio * s.finalDrive * s.drivelineEff / this.wheels[0].radius;

    // ---- forces ----
    const F = _v3.set(0, -G * m, 0);
    const T = _v4.set(0, 0, 0);
    const down = up.clone().negate();
    const rel = new THREE.Vector3(), cv = new THREE.Vector3(), wf = new THREE.Vector3(), ws = new THREE.Vector3(), force = new THREE.Vector3(), tmp = new THREE.Vector3();

    // suspension pass
    for (const w of this.wheels) {
      const hpWorld = rel.copy(w.hardpoint).applyQuaternion(this.quat).add(this.pos);
      const maxLen = w.restLen + w.radius;
      const hit = this.world.raycast(hpWorld, down, maxLen + 0.05, w.hit);
      if (hit && hit.distance <= maxLen) {
        w.contact = true;
        w.len = Math.max(0, hit.distance - w.radius);
        w.surf = hit.surf; w.normal.copy(hit.normal); w.point.copy(hit.point);
      } else {
        w.contact = false; w.len = Math.min(w.restLen, w.len + dt * 3); w.surf = 0;
      }
      w.comp = w.restLen - w.len;
    }
    // anti-roll + spring/damper
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      if (!w.contact) { w.Fz = 0; w.prevComp = w.comp; continue; }
      const other = this.wheels[i ^ 1];
      const compVel = (w.comp - w.prevComp) / dt; w.prevComp = w.comp;
      let Fs = w.k * w.comp + (compVel > 0 ? s.bumpDamp : s.reboundDamp) * compVel;
      if (w.len < 0.06) Fs += 250000 * (0.06 - w.len); // bump stop
      const arb = w.front ? s.arbFront : s.arbRear;
      Fs += arb * (w.comp - (other.contact ? other.comp : 0));
      w.Fz = Math.min(Math.max(0, Fs), m * G * 2);
    }

    // tyre pass
    const mu0 = s.tyreMu;
    for (const w of this.wheels) {
      const hpWorld = rel.copy(w.hardpoint).applyQuaternion(this.quat);
      const drive = driveTotal * (w.front ? s.frontDriveSplit : 1 - s.frontDriveSplit) * 0.5;
      if (!w.contact) {
        // free-spinning wheel
        w.spinVel += (drive * w.radius / 25 - w.spinVel * 0.5) * dt;
        if (input.handbrake && !w.front) w.spinVel = 0;
        w.slip = 0; w.slipLong = 0; w.sliding = false; w.vLong = 0; w.rumble = 0;
        continue;
      }
      // suspension force at hardpoint along body up
      force.copy(up).multiplyScalar(w.Fz);
      F.add(force);
      T.add(tmp.crossVectors(hpWorld, force));

      // tyre frame
      const n = w.normal;
      const steer = w.front ? this.steer : 0;
      wf.set(-Math.sin(steer), 0, -Math.cos(steer)).applyQuaternion(this.quat);
      wf.addScaledVector(n, -wf.dot(n)).normalize();
      ws.crossVectors(wf, n).normalize(); // right
      const r = rel.copy(w.point).sub(this.pos);
      cv.crossVectors(this.angVel, r).add(this.vel);
      const vL = cv.dot(wf), vS = cv.dot(ws);
      w.vLong = vL;

      const sp = SURF_PROPS[w.surf] || SURF_PROPS[0];
      w.rumble = sp.rumble;
      const mu = mu0 * sp.grip;
      const Fmax = mu * w.Fz;
      // lateral (Pacejka magic formula on slip angle)
      const alpha = Math.atan2(vS, Math.max(Math.abs(vL), 1.5));
      const Ba = s.pacB * alpha;
      let latMu = Math.sin(s.pacC * Math.atan(Ba - s.pacE * (Ba - Math.atan(Ba))));
      let Fy = -Fmax * latMu;
      // longitudinal
      let Fx = drive;
      const brakeF = brake * s.brakeForce * (w.front ? s.brakeBias : 1 - s.brakeBias) * 0.5;
      const vSign = Math.abs(vL) < 0.4 ? vL / 0.4 : Math.sign(vL);
      Fx -= brakeF * vSign;
      Fx -= sp.crr * w.Fz * vSign;
      let locked = false;
      if (input.handbrake && !w.front) { Fx -= Fmax * 0.85 * vSign; Fy *= 0.45; locked = true; }
      // hold still when nearly stopped and not driving
      if (Math.abs(vL) < 0.5 && Math.abs(drive) < 1 && (input.hold || brake > 0.1 || throttle < 0.05)) Fx -= vL * 9000;
      // friction circle
      const demand = Math.hypot(Fx, Fy);
      let longSat = 0;
      if (demand > Fmax && demand > 0) {
        const k = Fmax / demand;
        longSat = Math.abs(Fx) / Fmax - 1;
        Fx *= k; Fy *= k;
      }
      w.slip = Math.max(Math.abs(alpha) / 0.17, 0);
      w.sliding = Math.abs(alpha) > 0.2 || demand > Fmax * 1.05;
      // wheel spin (visual + rpm): rolls with ground, spins up when over-driven
      let targetSpin = vL / w.radius;
      if (locked) targetSpin = 0;
      else if (longSat > 0 && Math.abs(drive) > brakeF) targetSpin += Math.sign(drive) * Math.min(longSat, 3) * 6;
      w.spinVel += (targetSpin - w.spinVel) * Math.min(1, dt * 30);
      w.slipLong = locked ? Math.min(1, Math.abs(vL) / 5) : Math.min(1, Math.max(0, longSat));

      force.copy(wf).multiplyScalar(Fx).addScaledVector(ws, Fy);
      F.add(force);
      // apply tyre force at a raised point to limit roll moment (arcade stability)
      _q.copy(this.quat).invert();
      const rl = tmp.copy(r).applyQuaternion(_q); rl.y *= s.rollLever; rl.applyQuaternion(this.quat);
      T.add(rl.cross(force));
    }

    // aero drag
    const v2 = this.vel.lengthSq();
    if (v2 > 0.01) F.addScaledVector(this.vel, -0.5 * 1.2 * s.cdA * Math.sqrt(v2));

    // ---- integrate ----
    this.vel.addScaledVector(F, dt / m);
    const angAcc = this.applyInvInertia(T.clone());
    this.angVel.addScaledVector(angAcc, dt);
    this.angVel.multiplyScalar(1 - 0.15 * dt);
    this.pos.addScaledVector(this.vel, dt);
    const w = this.angVel;
    _q.set(w.x * dt * 0.5, w.y * dt * 0.5, w.z * dt * 0.5, 0).multiply(this.quat);
    this.quat.x += _q.x; this.quat.y += _q.y; this.quat.z += _q.z; this.quat.w += _q.w;
    this.quat.normalize();
    for (const wh of this.wheels) { wh.spin += wh.spinVel * dt; wh.steer = wh.front ? this.steer : 0; }

    this.collideWalls();
  }

  collideWalls() {
    this.wallContact = false;
    if (!this.world.wallBVH) return;
    const R = 0.92;
    const centres = [-1.25, -0.25, 0.9];
    const up = _v1.set(0, 1, 0).applyQuaternion(this.quat);
    const c = new THREE.Vector3(), n = new THREE.Vector3(), r = new THREE.Vector3(), vc = new THREE.Vector3(), tmp = new THREE.Vector3(), tang = new THREE.Vector3();
    for (const z of centres) {
      r.set(0, 0.38, z).applyQuaternion(this.quat);
      c.copy(this.pos).add(r);
      const hit = this.world.closestWall(c, R);
      if (!hit) continue;
      n.copy(c).sub(hit.point);
      const d = n.length();
      if (d < 1e-4) continue;
      n.divideScalar(d);
      // ignore contacts pushing mostly up/down (ground-like wall geometry)
      const vert = n.dot(up);
      if (Math.abs(vert) > 0.75) continue;
      n.addScaledVector(up, -vert).normalize();
      const pen = R - d;
      this.pos.addScaledVector(n, pen);
      this.wallContact = true;
      const rc = r.clone().addScaledVector(n, -R);
      vc.crossVectors(this.angVel, rc).add(this.vel);
      const vn = vc.dot(n);
      if (vn < 0) {
        const rxn = tmp.crossVectors(rc, n);
        const k = 1 / this.s.mass + this.applyInvInertia(rxn.clone()).cross(rc).dot(n);
        const j = -(1 + 0.15) * vn / k;
        const impulse = n.clone().multiplyScalar(j);
        // friction (scraping)
        tang.copy(vc).addScaledVector(n, -vn);
        const vt = tang.length();
        if (vt > 1e-3) impulse.addScaledVector(tang.divideScalar(vt), -Math.min(j * 0.35, vt * this.s.mass * 0.5));
        this.vel.addScaledVector(impulse, 1 / this.s.mass);
        this.angVel.add(this.applyInvInertia(tmp.crossVectors(rc, impulse)));
        this.lastImpact = Math.max(this.lastImpact, j);
      }
    }
  }

  get speedKmh() { return this.vel.length() * 3.6; }
  get upright() { return _v1.set(0, 1, 0).applyQuaternion(this.quat).y; }
  heading() { const f = _v1.set(0, 0, -1).applyQuaternion(this.quat); return Math.atan2(-f.x, -f.z); }
}
