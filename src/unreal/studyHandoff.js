import { Matrix3, Matrix4, Quaternion, Vector3 } from 'three';

// Both athletes share the JiuQuest skeleton. The take stores 65 skinning
// matrices per role, followed by two eyes per role, in Unreal centimetres.
const stride = 134 * 12;
const Z = new Vector3(0, 0, 1);
const mix = (a, b, t) => a + t * (b - a);
const turn = a => Math.atan2(Math.sin(a), Math.cos(a));

export function readStudy(buffer, pressure, volume) {
  const h = new DataView(buffer);
  const count = h.getUint32(8, true), fps = h.getFloat32(12, true);
  if (h.getUint32(0, false) !== 0x4a514142 || h.getUint32(24, true) !== 134 ||
      !count || !(fps > 0) || buffer.byteLength !== 104 + count * (16 + stride * 4)) {
    throw new Error('Invalid technique');
  }
  return {
    count, fps, pressure, volume,
    yaw: h.getFloat32(92, true) * Math.PI / 180, pitch: h.getFloat32(96, true) * Math.PI / 180,
    track: new Float32Array(buffer, 104, count * 4), poses: new Float32Array(buffer, 104 + count * 16),
  };
}

export function studyFrame(take, frame, swap = false) {
  const pose = take.poses.subarray(frame * stride, (frame + 1) * stride);
  const camera = [...take.track.subarray(frame * 4, frame * 4 + 4), take.yaw, take.pitch];
  const pressure = take.pressure?.[frame], volume = take.volume?.[frame];
  if (!swap) return { pose, camera, pressure, volume };
  // The next performer was the partner. Move the whole person, including the
  // eyes and baked garment contacts, into their new slot without mirroring.
  const reversed = new Float32Array(stride);
  for (const [i, j, length] of [[0, 65, 65], [130, 132, 2]]) {
    reversed.set(pose.subarray(i * 12, (i + length) * 12), j * 12);
    reversed.set(pose.subarray(j * 12, (j + length) * 12), i * 12);
  }
  return { pose: reversed, camera, pressure: pressure?.slice().reverse(), volume: volume?.slice().reverse() };
}

// Inverse bind pivots from orbit/straight-arm-lock-opening.glb, converted
// to Z-up centimetres as in pack_armbar.py. The packed joints are independent
// world matrices. Rebuild the anatomical chains in parent order for blending.
const rig = [];
function joint(slot, parent, x, y, z) {
  rig.push({ slot, parent, pivot: new Vector3(x, y, z) });
}
joint(1, null, 0, -37, 91.907);
joint(2, 1, 0, -33.39, 104.197);
joint(3, 2, 0, -32.31, 114.777);
joint(4, 3, 0, -32.01, 128.087);
joint(53, 4, 0, -36.84, 149.047);
joint(54, 53, 0, -34.44, 156.977);
joint(0, 54, 0, -33.2, 164.2); // hair
joint(65, 54, -3.35, -25.708, 161.426);
joint(66, 54, 3.35, -25.708, 161.426);
const fingers = [
  [[82.389,-35.176,141.831], [85.648,-35.222,141.706], [88.436,-35.264,141.600]],
  [[82.193,-37.729,142.079], [85.941,-37.818,141.935], [88.950,-37.878,141.820]],
  [[80.503,-42.702,141.943], [83.662,-42.799,141.822], [86.402,-42.892,141.718]],
  [[81.589,-40.477,142.072], [85.186,-40.459,141.934], [88.014,-40.431,141.826]],
  [[74.030,-35.134,139.799], [77.141,-33.632,137.878], [79.934,-32.284,136.154]],
];
for (const side of [0, 1]) {
  const arm = 6 + 24 * side, leg = 55 + 5 * side, sign = side ? -1 : 1;
  joint(arm - 1, 4, sign * 3.14, -29.35, 146.527);
  joint(arm, arm - 1, sign * 21.2012, -39.24, 142.547);
  joint(arm + 1, arm, sign * 46.3012, -40, 142.547);
  joint(arm + 2, arm + 1, sign * 70.6487, -39.24, 142.547);
  fingers.forEach((finger, i) => finger.forEach(([x, y, z], k) => {
    const slot = arm + 3 + i * 4 + k;
    joint(slot, k ? slot - 1 : arm + 2, sign * x, y, z);
  }));
  joint(leg, 1, sign * 11.4305, -36.3, 94.1168);
  joint(leg + 1, leg, sign * 11.4305, -36.31, 51.2368);
  joint(leg + 2, leg + 1, sign * 11.4305, -41.45, 5.6468);
  joint(leg + 3, leg + 2, sign * 11.4305, -27.23, -1.4832);
  // Leaf slots are elbow and knee cloth controls in the packed rig (gi_bends.py).
  for (const i of [6, 10, 14]) joint(arm + i, arm + 1, sign * 46.3012, -40, 142.547);
  for (const i of [arm + 18, arm + 22, leg + 4]) joint(i, leg + 1, sign * 11.4305, -36.31, 51.2368);
}

const offset = (actor, i) => (i < 65 ? actor * 65 + i : 130 + actor * 2 + i - 65) * 12;

// Hook Sweep has a seated, posted fighter at frame 85 and a standing
// partner at frame 0. Keep both complete rigs, including eyes and gi,
// and give the seated fighter room for both feet in front of the partner.
export function seatedGuardFrame(take, swap = false) {
  const standing = studyFrame(take, 0, swap);
  const seated = studyFrame(take, 85, swap);
  const actor = swap ? 1 : 0;
  const pose = standing.pose.slice();
  for (let joint = 0; joint < 67; joint++) {
    const j = offset(actor, joint);
    pose.set(seated.pose.subarray(j, j + 12), j);
    pose[j + 7] += 58; // Unreal Y, centimetres
  }
  const contacts = key => standing[key]?.map((value, i) => i === actor ? seated[key]?.[i] : value);
  return { pose, camera: [0, 40, 65, 119, -.15, .28], pressure: contacts('pressure'), volume: contacts('volume') };
}

const matrix = q => new Matrix3().setFromMatrix4(new Matrix4().makeRotationFromQuaternion(q));

function unpack(pose, actor) {
  const joints = [];
  for (const { slot, parent, pivot } of rig) {
    const j = offset(actor, slot);
    const m = new Matrix4().set(
      pose[j], pose[j+1], pose[j+2], pose[j+3],
      pose[j+4], pose[j+5], pose[j+6], pose[j+7],
      pose[j+8], pose[j+9], pose[j+10], pose[j+11], 0, 0, 0, 1,
    );
    const p = pivot.clone().applyMatrix4(m);
    const q = new Quaternion().setFromRotationMatrix(new Matrix4().extractRotation(m)).normalize();
    // Preserve authored scale, compression and shear separately from rotation.
    const stretch = matrix(q).transpose().multiply(new Matrix3().setFromMatrix4(m));
    const base = joints[parent];
    const inv = base?.q.clone().invert();
    const local = base ? inv.clone().multiply(q) : q;
    const link = base ? p.clone().sub(base.p).applyQuaternion(inv) : p;
    joints[slot] = { p, q, local, link, stretch };
  }
  return joints;
}

// A single yaw for both athletes. Shoulders, torso, head and hips establish
// the pair's bearing independently of the arms reaching for a new grip.
function bearing(pair) {
  const points = pair.flatMap(body => [1, 4, 6, 30, 54, 55, 60].map(i => body[i].p));
  const center = points.reduce((sum, p) => sum.add(p), new Vector3()).divideScalar(points.length);
  center.z = 0;
  return { center, points: points.map(p => p.clone().sub(center)) };
}

function alignment(from, to) {
  let dot = 0, cross = 0;
  from.points.forEach(({ x, y }, i) => {
    const p = to.points[i];
    dot += x * p.x + y * p.y;
    cross += x * p.y - y * p.x;
  });
  return Math.atan2(cross, dot);
}

function writeJoint(out, j, pivot, p, q, a, b, t) {
  const shape = new Matrix3();
  for (let i = 0; i < 9; i++) shape.elements[i] = mix(a.elements[i], b.elements[i], t);
  const basis = matrix(q).multiply(shape);
  const translation = p.clone().sub(pivot.clone().applyMatrix3(basis));
  for (let i = 0; i < 3; i++) {
    for (let k = 0; k < 3; k++) out[j + 4*i + k] = basis.elements[i + 3*k];
    out[j + 4*i + 3] = translation.getComponent(i);
  }
}

// A foot or hand can swing below the mat between two valid poses. Redirect
// that segment at its pivot instead of shortening it or lifting both fighters.
// Never impose greater clearance than the two recorded samples provide.
const clearance = {
  2: 7, 3: 9, 4: 10, 53: 10, 54: 12,
  6: 7, 7: 5, 8: 3, 30: 7, 31: 5, 32: 3,
  55: 6, 56: 6, 57: 5, 58: 2, 60: 6, 61: 6, 62: 5, 63: 2,
};
function aboveMat(base, offset, q, slot, z) {
  const dz = Math.min(clearance[slot], z) - base.p.z;
  if (!(offset.z < dz)) return;
  const link = offset.clone().normalize();
  const length = offset.length();
  offset.z = 0;
  offset.setLength(Math.sqrt(Math.max(0, length*length - dz*dz)));
  offset.z = Math.min(dz, length);
  const lift = new Quaternion().setFromUnitVectors(link, offset.clone().normalize());
  // Both thighs share a pelvis and the chest has several children.
  if (![55, 60, 53].includes(slot)) base.q.premultiply(lift);
  q.premultiply(lift);
}

function blendContacts(a, b, t, sleeve) {
  return [0, 1].map(actor => [0, 1].map(side => {
    const x = a?.[actor]?.[side], y = b?.[actor]?.[side];
    if (!sleeve) return mix(x ?? 1, y ?? 1, t);
    if (!x && !y) return undefined;
    return Array.from({ length: 6 }, (_, k) => mix(x?.[k] ?? 0, y?.[k] ?? 0, t));
  }));
}

// Fade out a fixed local rotation difference from frame zero. Using the
// same correction throughout avoids choosing a different arc on consecutive
// frames when a moving joint crosses 180 degrees.
export function studyHandoff(opening, take) {
  if (opening.pose.buffer === take.poses.buffer && opening.pose.byteOffset === take.poses.byteOffset)
    return frame => studyFrame(take, frame);
  const pair = pose => [unpack(pose, 0), unpack(pose, 1)];
  const before = pair(opening.pose), first = pair(studyFrame(take, 0).pose);
  const from = bearing(before), to = bearing(first);
  // Choose the shortest camera sweep through the room and the shortest
  // apparent turn of the pair within that moving view.
  const angle = turn(take.yaw - opening.camera[4]);
  const yaw = angle + turn(alignment(from, to) - angle);
  const aligned = new Quaternion().setFromAxisAngle(Z, yaw);
  const duration = Math.min(take.count - 1, Math.round(take.fps * .5));
  return frame => {
    if (frame === 0) return opening;
    const sample = studyFrame(take, frame);
    if (frame >= duration) return sample;
    const u = frame / duration, t = u * u * (3 - 2*u);
    const pose = new Float32Array(stride);
    const center = from.center.clone().lerp(to.center, t);
    const spin = new Quaternion().setFromAxisAngle(Z, (t - 1) * yaw);
    for (const actor of [0, 1]) {
      const now = unpack(sample.pose, actor), result = [];
      for (const { slot, parent } of rig) {
        const a = before[actor][slot], b = now[slot], initial = first[actor][slot];
        const base = result[parent];
        const rotation = base ? a.local.clone() : aligned.clone().multiply(a.local);
        rotation.multiply(initial.local.clone().invert());
        const q = new Quaternion().slerp(rotation, 1 - t).multiply(b.local);
        q.premultiply(base ? base.q : spin);
        let p;
        if (!base) {
          const start = a.p.clone().sub(from.center).applyQuaternion(aligned);
          p = start.lerp(b.p.clone().sub(to.center), t).applyQuaternion(spin).add(center);
        } else {
          // Parent-relative offsets keep the limbs attached. Preserve the
          // length of each segment as its parent turns through the transfer.
          p = a.link.clone().lerp(b.link, t).setLength(mix(a.link.length(), b.link.length(), t));
          p.applyQuaternion(base.q);
          if (clearance[slot]) aboveMat(base, p, q, slot, mix(a.p.z, b.p.z, t));
          p.add(base.p);
        }
        result[slot] = { p, q };
      }
      for (const { slot, pivot } of rig) {
        const { p, q } = result[slot];
        writeJoint(pose, offset(actor, slot), pivot, p, q, before[actor][slot].stretch, now[slot].stretch, t);
      }
    }
    const camera = opening.camera.map((v, i) => mix(v, sample.camera[i], t));
    camera[4] = opening.camera[4] + t * angle;
    return {
      pose, camera,
      pressure: blendContacts(opening.pressure, sample.pressure, t, true),
      volume: blendContacts(opening.volume, sample.volume, t, false),
    };
  };
}
