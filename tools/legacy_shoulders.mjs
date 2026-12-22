// Fit the authored paired clips when publishing the browser cast. The glTF
// files used to validate the original Unity player stay byte-for-byte intact.
import assert from 'node:assert/strict';
import { MathUtils, Quaternion, Vector3 } from 'three';
import { jsonGlb, unpackGlb } from './animation_cast_models.mjs';
import { readPairedPose } from './readPairedPose.mjs';

const point = m => new Vector3().setFromMatrixPosition(m);
const rotation = m => new Quaternion().setFromRotationMatrix(m).normalize();

// The upper spine follows the athlete through sweeps and reversals. Work in
// that frame in metres. Fade out the adjustment on a post or overhead reach.
function fitArm(world, spine, clav, arm, forearm) {
  const up = new Vector3(0, 1, 0).transformDirection(world[spine]);
  const forward = new Vector3(0, 0, 1).transformDirection(world[spine]);
  const root = point(world[clav]), socket = point(world[arm]), elbow = point(world[forearm]);
  const collar = socket.clone().sub(root), upper = elbow.clone().sub(socket);
  const raised = MathUtils.smoothstep(upper.dot(up) / upper.length(), 0, .65);
  const free = MathUtils.smoothstep(Math.min(socket.y, elbow.y), .09, .17) * (1 - raised);
  const target = collar.clone().addScaledVector(up, -.052 * free)
    .addScaledVector(forward, .024 * free).setLength(collar.length());

  // Preserve clavicle length. Keep compression at a pinned elbow under
  // 10% of the upper arm, including when the arm hangs straight down.
  const delta = target.sub(collar);
  let swing;
  for (let i = 0; i < 3; i++) {
    swing = collar.clone().add(delta).setLength(collar.length());
    const change = Math.abs(swing.clone().add(root).distanceTo(elbow) - upper.length());
    if (change < .024) break;
    delta.multiplyScalar(.023 / change);
  }
  const moved = elbow.sub(root).sub(swing);
  const clavQ = new Quaternion().setFromUnitVectors(collar.normalize(), swing.normalize()).multiply(rotation(world[clav]));
  const armQ = new Quaternion().setFromUnitVectors(upper.normalize(), moved.clone().normalize()).multiply(rotation(world[arm]));
  const inverseArm = armQ.clone().invert();
  // Re-express the original elbow in the new parent frame so the wrist,
  // fingers and any grip retain their authored world transforms.
  return [
    rotation(world[spine]).invert().multiply(clavQ),
    clavQ.invert().multiply(armQ),
    inverseArm.clone().multiply(rotation(world[forearm])),
    moved.applyQuaternion(inverseArm),
  ];
}

export function fitLegacyShoulders(bytes) {
  const { doc, offset } = unpackGlb(bytes);
  const clip = readPairedPose(bytes);
  const animation = doc.animations[0];
  const { input } = animation.samplers.find(s => doc.accessors[s.input].count === clip.times.length);
  const frames = clip.times.map(clip.sample);
  const binary = [bytes.subarray(offset)];
  assert.equal(doc.buffers[0].byteLength, binary[0].length);
  // Several static channels share two-sample accessors. Add private curves
  // on the original frame clock instead of changing those shared bytes.
  function write(node, path, values) {
    const channel = animation.channels.find(c => c.target.node === node && c.target.path === path);
    // q and -q describe the same pose. Use the nearest sign so a player
    // interpolating separate quaternion components cannot spin between keys.
    if (path === 'rotation') {
      for (let i = 1; i < values.length; i++) {
        const q = values[i];
        if (q.dot(values[i-1]) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
      }
    }
    const data = new Float32Array(values.flatMap(v => v.toArray()));
    const bufferView = doc.bufferViews.push({
      buffer: 0, byteOffset: doc.buffers[0].byteLength, byteLength: data.byteLength,
    }) - 1;
    const output = doc.accessors.push({
      bufferView, componentType: 5126, count: frames.length, type: path === 'rotation' ? 'VEC4' : 'VEC3',
    }) - 1;
    animation.samplers[channel.sampler] = { input, output, interpolation: 'LINEAR' };
    doc.buffers[0].byteLength += data.byteLength;
    binary.push(Buffer.from(data.buffer));
  }
  for (const role of ['JQ_Attacker', 'JQ_Defender']) {
    const { joint } = clip.actor(role);
    for (const side of ['l', 'r']) {
      const clav = joint('clavicle_' + side), arm = joint('upperarm_' + side), forearm = joint('lowerarm_' + side);
      const fitted = frames.map(world => fitArm(world, joint('spine_03'), clav, arm, forearm));
      write(clav, 'rotation', fitted.map(key => key[0]));
      write(arm, 'rotation', fitted.map(key => key[1]));
      write(forearm, 'rotation', fitted.map(key => key[2]));
      write(forearm, 'translation', fitted.map(key => key[3]));
    }
  }
  const chunk = Buffer.alloc(8);
  chunk.writeUInt32LE(doc.buffers[0].byteLength);
  chunk.write('BIN', 4);
  const result = Buffer.concat([jsonGlb(doc), chunk, ...binary]);
  result.writeUInt32LE(result.length, 8);
  return result;
}
