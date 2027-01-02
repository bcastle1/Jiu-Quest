import { Euler, MathUtils, Matrix4, Mesh, MeshStandardMaterial, Quaternion, Sphere, Vector3 } from 'three';
import { fitProfilePose } from './profilePose.js';
import { studyLook } from './studyCast.js';
import { loadProfileGeometry } from './studyPlayer.js';

const { smoothstep, lerp } = MathUtils;
const { PI, cos, sin, abs } = Math;
const point = (x, y, z) => new Vector3(x, y, z);
const sides = [-1, 1];

// The same fitted Profile head, jacket, patches and rank, with the feet
// parallel and the hands free to swing. Coordinates are in centimetres.
function walkingRig(geometry, blocks, face) {
  const { position, normal } = geometry.attributes;
  const bind = position.array.slice();
  fitProfilePose(geometry, blocks, face);
  geometry.deleteAttribute('portrait');
  const origin = new Vector3(), center = new Vector3(), fitted = new Vector3(), q = new Quaternion();
  const shoulder = point(21, 137, -2), elbow = point(27, 114, -6), wrist = point(27, 91, 4);
  const axis = point(1, 0, 0);
  const upper = new Quaternion().setFromUnitVectors(axis, elbow.clone().sub(shoulder).normalize());
  const lower = new Quaternion().setFromUnitVectors(axis, wrist.clone().sub(elbow).normalize());
  const hips = new Matrix4(), chest = new Matrix4(), head = new Matrix4();
  const limbs = sides.map(side => ({
    side, arm: new Matrix4(), forearm: new Matrix4(),
    thigh: new Matrix4(), shin: new Matrix4(), foot: new Matrix4(),
  }));
  // Store adjacent joint influences once. Each frame only needs two affine
  // transforms per vertex, and both renderers see the same normals.
  const joints = [], first = new Uint8Array(position.count), second = first.slice();
  const weights = new Float32Array(position.count);
  function joint(matrix) {
    const index = joints.indexOf(matrix.elements);
    return index === -1 ? joints.push(matrix.elements) - 1 : index;
  }
  function skin(i, a, b = a, blend = 0) {
    first[i] = joint(blend === 1 ? b : a);
    second[i] = joint(b);
    weights[i] = blend === 1 ? 0 : blend;
  }
  let start = 0, floor = 0, headStart;
  for (const { name, vertices } of blocks) {
    const end = start + vertices;
    const isHead = /^(face|hair|beard)-/.test(name);
    if (isHead && headStart == null) headStart = start;
    for (let i = start; i < end; i++) {
      const x = bind[3*i], y = bind[3*i+1], z = bind[3*i+2];
      const limb = limbs[Number(x < 0)]; // Profile faces +Z, the lobby faces -Z.
      if (isHead) skin(i, head);
      else if (name === 'pants' || (name === 'body' && y < 40)) {
        const height = position.getY(i);
        floor = Math.min(floor, height);
        const waist = smoothstep(height, 66, 86);
        position.setXYZ(i, lerp(x, position.getX(i), waist), height, lerp(z, position.getZ(i), waist));
        // Fade the inner seam to the common pelvis before it joins the
        // opposite leg. Ankle and wrist skin follow the corresponding cuff.
        if (height < 24) skin(i, limb.foot, limb.shin, smoothstep(height, 7, 22));
        else if (height < 62) skin(i, limb.shin, limb.thigh, smoothstep(height, 35, 57));
        else {
          const seam = smoothstep(abs(x), 0, 7);
          skin(i, hips, limb.thigh, seam * (1 - smoothstep(height, 58 + 17 * seam, 91)));
        }
      } else if ((name === 'jacket' && abs(x) > 17 && y > 125) || (name === 'body' && abs(x) > 50)) {
        let distance = abs(x) + (name === 'jacket' ? 5.6 * smoothstep(abs(x), 46, 66) : 0);
        let height = y;
        // Relax the four fingers toward the palm beyond their knuckles.
        // Leave the thumb on its own line along the outside of the hand.
        if (distance > 80.5 && z < 2.2) {
          const curl = (distance - 80.5) / 6;
          const radius = y - 141.4 + 6;
          distance = 80.5 + radius * sin(curl);
          height = 141.4 - 6 + radius * cos(curl);
        }
        const blend = smoothstep(distance, 37, 55);
        q.copy(upper).slerp(lower, blend);
        if (distance < 46.3) center.lerpVectors(shoulder, elbow, (distance - 21.2) / 25.1);
        else center.lerpVectors(elbow, wrist, (distance - 46.3) / 24.35);
        origin.set(0, height - 142.55, z + 3.3).applyQuaternion(q).add(center);
        origin.x *= Math.sign(x);
        const fall = smoothstep(distance, 17, 31);
        origin.lerp(fitted.fromBufferAttribute(position, i), 1 - fall);
        position.setXYZ(i, origin.x, origin.y, origin.z);
        if (distance < 37) skin(i, chest, limb.arm, fall);
        else skin(i, limb.arm, limb.forearm, blend);
      } else if (y > 141) skin(i, chest, head, smoothstep(y, 142, 154));
      else skin(i, hips, chest, smoothstep(position.getY(i), 99, 128));
    }
    start = end;
  }
  const authored = normal.array.slice(headStart * 3);
  geometry.computeVertexNormals();
  normal.array.set(authored, headStart * 3);
  geometry.rotateY(PI).translate(0, -floor, 0);
  geometry.boundingSphere = new Sphere(point(0, 90, 0), 122);
  const rest = position.array.slice(), directions = normal.array.slice();
  function deform() {
    for (let i = 0, j = 0; i < first.length; i++, j += 3) {
      const a = joints[first[i]], w = weights[i];
      const x = rest[j], y = rest[j+1], z = rest[j+2];
      const nx = directions[j], ny = directions[j+1], nz = directions[j+2];
      for (let k = 0; k < 3; k++) {
        let v = a[k]*x + a[k+4]*y + a[k+8]*z + a[k+12];
        let n = a[k]*nx + a[k+4]*ny + a[k+8]*nz;
        if (w) {
          const b = joints[second[i]];
          v += w * (b[k]*x + b[k+4]*y + b[k+8]*z + b[k+12] - v);
          n += w * (b[k]*nx + b[k+4]*ny + b[k+8]*nz - n);
        }
        position.array[j+k] = v;
        normal.array[j+k] = n;
      }
    }
    position.needsUpdate = normal.needsUpdate = true;
  }
  return { hips, chest, head, limbs, deform };
}

function animate({ hips, chest, head, limbs, deform }) {
  const rotation = new Quaternion(), angles = new Euler();
  const temp = new Vector3(), direction = new Vector3(), bend = new Vector3();
  const hip = new Vector3(), knee = new Vector3(), ankle = new Vector3(), anchor = new Vector3();
  const down = point(0, -1, 0);
  function place(matrix, x, y, z, target) {
    matrix.makeRotationFromQuaternion(rotation);
    temp.set(x, y, z).applyQuaternion(rotation);
    matrix.setPosition(temp.subVectors(target, temp));
  }
  function rotate(matrix, x, y, z, pitch, yaw, roll, parent) {
    rotation.setFromEuler(angles.set(pitch, yaw, roll));
    place(matrix, x, y, z, anchor.set(x, y, z));
    if (parent) matrix.premultiply(parent);
  }
  return function pose({ phase = 0, forward = 0, right = 0, air = 0, vertical = 0, time = 0 } = {}) {
    const speed = Math.min(1, Math.hypot(forward, right));
    const step = speed * (1 - air), lateral = abs(right);
    const swing = cos(phase - .2) * (1 - air);
    const tuck = air * (1 - .35 * Math.min(1, abs(vertical) / 350));
    const sway = 2.4 * step * sin(phase - .2);
    const drop = step * (3.8 + 2.6 * swing * swing) + 3 * tuck;
    const turn = .105 * swing * forward;
    rotate(hips, 0, 92, 3, 0, turn, .033 * sway);
    hips.elements[12] += sway;
    hips.elements[13] -= drop;
    rotate(chest, 0, 100, 0, -.073 * forward - .13 * tuck + .006 * sin(time * 2.3), -turn, -.058 * right);
    chest.elements[12] += sway;
    chest.elements[13] += .32 * sin(time * 2.3) - drop;
    rotate(head, 0, 149, 0, .055 * forward + .1 * tuck, .85 * turn, .04 * right, chest);

    for (const { side, arm, forearm, thigh, shin, foot } of limbs) {
      // Plant the supporting foot for just over half a stride. The returning
      // ankle clears the mat and slows into the next heel strike.
      const t = (phase / (2 * PI) + (side < 0 ? .5 : 0) + 2) % 1;
      const flight = Math.max(0, (t - .56) / .44);
      const reach = (t < .56 ? 1 - 2 * t / .56 : 2 * smoothstep(flight, 0, 1) - 1) * (1 - air);
      const lift = sin(flight * PI) ** 2 * step;
      const stride = reach * forward;
      const width = side * (12 + 13 * lateral) + right * 14 * reach;
      ankle.set(width, 11 + 12 * lift + (side > 0 ? 15 : 24) * tuck, 4 - 33 * stride + side * 12 * tuck);
      hip.set(side * 12, 93, 4).applyMatrix4(hips);
      // Two equal links with the knee bending toward the toes. The knee
      // stays on this plane when the athlete reverses or changes direction.
      direction.subVectors(ankle, hip);
      const extension = direction.length() * .5;
      direction.normalize();
      bend.set(.09 * side, 0, -1);
      bend.addScaledVector(direction, -bend.dot(direction)).normalize();
      knee.lerpVectors(hip, ankle, .5).addScaledVector(bend, Math.sqrt(Math.max(0, 41*41 - extension*extension)));
      rotation.setFromUnitVectors(down, direction.subVectors(knee, hip).normalize());
      place(thigh, side * 12, 93, 4, hip);
      rotation.setFromUnitVectors(down, direction.subVectors(ankle, knee).normalize());
      place(shin, side * 12, 11, 4, ankle);
      rotation.setFromEuler(angles.set(-.26 * lift - .43 * tuck, -side * .1, 0));
      place(foot, side * 12, 11, 4, ankle);
      const pump = side * swing * forward;
      rotate(arm, side * 21, 140, 2, -.34 * pump + .7 * tuck, 0, side * (.04 + .24 * tuck) - .15 * right, chest);
      rotate(forearm, side * 27, 117, 6, .14 * Math.max(0, -pump) + .23 * tuck, 0, 0, arm);
    }
    deform();
  };
}

export async function createLobbyAthlete(fighter, rank, signal = new AbortController().signal) {
  const look = studyLook(fighter, 'fighter', rank);
  const { geometry, blocks } = await loadProfileGeometry(look, signal, true);
  const pose = animate(walkingRig(geometry, blocks, look.split('.')[0]));
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 1 });
  const mesh = new Mesh(geometry, material);
  mesh.castShadow = mesh.receiveShadow = true;
  pose({});
  return { mesh, pose, dispose() { geometry.dispose(); material.dispose(); } };
}
