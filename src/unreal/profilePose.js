import { BufferAttribute, MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import { hasFeminineBody } from './athleteBody.js';
import { portraitFeatures } from './portraitSkin.js';

const { smoothstep, lerp } = MathUtils;
const point = (x, y, z) => new Vector3(x, y, z);
const along = direction => new Quaternion().setFromUnitVectors(point(1, 0, 0), direction.normalize());

// Fit one side of the T-pose in centimetres, then mirror it. The sleeve
// turns gradually through the elbow, keeping the cuff round at the wrist.
const shoulder = point(21, 139, -2);
const elbow = point(33, 120, -1);
const wrist = point(24, 104, 9);
const upper = along(elbow.clone().sub(shoulder));
const lower = along(wrist.clone().sub(elbow));
const fingers = point(-.74, -.55, .37).normalize();
const palm = fingers.clone().cross(point(-.55, .83, 0)).negate().normalize();
const hand = new Quaternion().setFromRotationMatrix(
  new Matrix4().makeBasis(fingers, palm, fingers.clone().cross(palm))
);

function poseArm(p, rotation, center, sleeve) {
  const distance = p.x + (sleeve ? 5.6 * smoothstep(p.x, 46, 66) : 0);
  const bend = smoothstep(distance, 37, 55);
  rotation.copy(upper).slerp(lower, bend);
  if (distance < 46.3) center.lerpVectors(shoulder, elbow, (distance - 21.2) / 25.1);
  else center.lerpVectors(elbow, wrist, (distance - 46.3) / 24.35);
  if (distance > 66) {
    rotation.slerp(hand, smoothstep(distance, 66, 75));
    center.copy(wrist).addScaledVector(point(1, 0, 0).applyQuaternion(rotation), distance - 70.65);
  }
  const offset = lerp(-3.24, -4, 1 - Math.abs(distance - 46.3) / 25.1);
  const spread = sleeve ? .96 : 1;
  p.set(0, p.y - 142.55, p.z - offset).multiplyScalar(spread).applyQuaternion(rotation).add(center);
}

// Open the rear foot away from the camera and set the leading foot forward.
// Share the ankle movement with the trouser leg, fading to zero at the hip.
const leadFoot = { x: 17, z: 5, yaw: .14 };
const rearFoot = { x: -19, z: -17, yaw: -.93 };
export const profileFoot = side => side > 0 ? leadFoot : rearFoot;

function poseLeg(p, side) {
  const stance = profileFoot(side);
  const step = 1 - smoothstep(p.y, 9, 86);
  const yaw = stance.yaw * (1 - smoothstep(p.y, 10, 65));
  const x = p.x - side * 12, z = p.z + 4;
  p.x = lerp(side * 12, stance.x, step) + x * Math.cos(yaw) + z * Math.sin(yaw);
  p.z = lerp(-4, stance.z, step) - x * Math.sin(yaw) + z * Math.cos(yaw);
}

const headPivot = point(0, 156, 1.5);
const lift = new Quaternion().setFromAxisAngle(point(1, 0, 0), -.045);

// The profile has a wider, planted stance than the combat bind pose.
// Do the fitting once on the local copy, never on the cached wardrobe bytes.
export function fitProfilePose(geometry, blocks, face) {
  const fitted = hasFeminineBody(face);
  const { position, normal, color, skinWeight, skinIndex } = geometry.attributes;
  const portrait = new BufferAttribute(new Float32Array(position.count * 3), 3);
  const { eyes, mouth } = portraitFeatures(face);
  const p = new Vector3(), center = new Vector3(), original = new Vector3();
  const rotation = new Quaternion();
  let vertex = 0, headStart;
  for (const { name, vertices } of blocks) {
    if (name.startsWith('face-')) headStart = vertex;
    const head = /^(face|hair|beard)-/.test(name);
    const top = name === 'jacket' || name.startsWith('patch-');
    const belt = name === 'belt' || name.startsWith('stripe-');
    const end = vertex + vertices;
    for (; vertex < end; vertex++) {
      p.fromBufferAttribute(position, vertex);
      const side = p.x < 0 ? -1 : 1;
      if (head || (name === 'body' && p.y > 141 && Math.abs(p.x) < 15)) {
        // The study rig shares an eye line and lip height in bind space.
        // Register the portrait on the face itself, falling back to the
        // authored surface at the temples, below the jaw and behind the ears.
        if (head && !name.startsWith('hair-')) {
          const v = eyes + (161.4 - p.y) * (mouth - eyes) / 7.25 + 14 * (1 - smoothstep(p.y, 149, 154));
          const weight = smoothstep(p.z, 3.5, 7.2) * (1 - smoothstep(Math.abs(p.x), 5.7, 7.4))
            * smoothstep(p.y, 149, 152) * (1 - smoothstep(p.y, 165, 169));
          portrait.setXYZ(vertex, .5 + p.x * 9.6 / 256, 1 - v / 288, weight);
        }
        const amount = smoothstep(p.y, 147, 153);
        original.copy(p);
        p.sub(headPivot).applyQuaternion(lift).add(headPivot);
        // Account for the lower hairline and shorter jaw in the portrait.
        // Keep the groom and facial hair locked to the skull.
        p.y += 3.3 - 2.1 * smoothstep(p.y, 151, 173);
        p.x *= 1 + .05 * smoothstep(p.y, 151, 156);
        p.lerp(original, 1 - amount);
        if (head) {
          original.fromBufferAttribute(normal, vertex).applyQuaternion(lift);
          normal.setXYZ(vertex, original.x, original.y, original.z);
        }
      } else if (name === 'pants' || (name === 'body' && p.y < 40)) {
        if (name === 'pants') p.y -= 13 * (1 - smoothstep(p.y, 12, 70));
        else p.y -= 1.6 * (1 - smoothstep(p.z, -5, 14)) * (1 - smoothstep(p.y, 2, 13));
        poseLeg(p, side);
      } else if (name === 'body' && Math.abs(p.x) > 50) {
        p.x *= side;
        poseArm(p, rotation, center, false);
        p.x *= side;
      } else if (name === 'jacket' && Math.abs(p.x) > 11 && p.y > 125) {
        let weight = 0;
        for (let k = 0; k < 4; k++) {
          const joint = skinIndex.getComponent(vertex, k);
          if (joint === 6 || joint === 30) weight += skinWeight.getComponent(vertex, k);
        }
        p.x *= side;
        original.copy(p);
        poseArm(p, rotation, center, true);
        p.lerp(original, 1 - Math.max(weight, smoothstep(original.x, 17, 26)));
        p.x *= side;
      }
      if (name === 'body' && Math.abs(p.x) < 12 && p.y > 115 && p.y < 143) {
        p.z -= 2.4 * (1 - smoothstep(p.y, 138, 143));
      }
      if (top) {
        if (name.startsWith('patch-')) p.z += .18;
        p.y -= 5 * smoothstep(Math.abs(p.x), 7, 24) * smoothstep(p.y, 124, 149);
        p.y += 7 * (1 - smoothstep(p.y, 80, 101));
        // Raise the collar around the neck and draw the lapels together.
        p.y += 1.6 * smoothstep(p.y, 141, 151) * (1 - smoothstep(Math.abs(p.x), 6, 16));
        const fold = smoothstep(p.z, 6, 11) * smoothstep(p.y, 115, 137)
          * (1 - smoothstep(p.y, 139, 150)) * (1 - smoothstep(Math.abs(p.x), 3, 11));
        p.x -= fold * (p.x * .7 + 1.6);
        const wrap = smoothstep(p.z, 8, 14) * (1 - smoothstep(Math.abs(p.x), 2, 15));
        p.x -= 5.8 * wrap * smoothstep(p.y, 102, 117) * (1 - smoothstep(p.y, 117, 146));
        p.z -= 1.2 * wrap * (1 - smoothstep(Math.abs(p.y - 102), 3, 9));
      }
      if (belt) {
        // Tip the knot and curve both woven ends. Tape follows the same
        // bend as the panel so it remains flush around the full turn.
        const tail = 1 - smoothstep(p.y, 76, 100);
        const knot = smoothstep(p.z, 13, 16) * smoothstep(p.y, 97, 101);
        p.y += .12 * p.x * knot + .19 * (p.x - side * 5) * tail;
        p.z -= 1.1 * tail + .6 * knot;
        p.x += (p.y - 102) * .24 * knot - 1.6 * smoothstep(p.z, 13.9, 15.9);
      }
      if (name === 'jacket' || name === 'pants' || name === 'belt') {
        // Keep the weave attached to the garment as the camera turns.
        portrait.setXYZ(vertex, p.x + .75 * p.z, p.y, -1);
        const occlusion = name === 'pants' ? 1 - .58 * smoothstep(p.y, 67, 88) : name === 'belt' ? .84 : .95;
        color.setXYZ(vertex, color.getX(vertex) * occlusion, color.getY(vertex) * occlusion, color.getZ(vertex) * occlusion);
      } else if (name === 'body' || name.startsWith('face-')) {
        // The chin occludes the studio fill at the top of the collar.
        const shade = 1 - .55 * smoothstep(p.y, 145, 151) * (1 - smoothstep(p.y, 152, 156))
          * smoothstep(p.z, -2, 5);
        color.setXYZ(vertex, .81 * shade * color.getX(vertex), .94 * shade * color.getY(vertex), .84 * shade * color.getZ(vertex));
      }
      if (fitted && !head) {
        const taper = smoothstep(p.y, 62, 102) * (1 - smoothstep(p.y, 141, 152));
        p.x *= 1 - .11 * taper;
        p.z *= 1 - .08 * taper;
      }
      position.setXYZ(vertex, p.x, p.y, p.z);
    }
  }
  // Preserve the authored skin, eye and groom normals across their UV seams.
  const headNormals = normal.array.slice(headStart * 3);
  geometry.computeVertexNormals();
  normal.array.set(headNormals, headStart * 3);
  geometry.setAttribute('portrait', portrait);
  for (const key of ['skinWeight', 'skinIndex', 'neckRole']) geometry.deleteAttribute(key);
  return geometry;
}
