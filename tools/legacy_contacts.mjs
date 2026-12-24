// Apply the offline contact fit to the shared, fully dressed Classic motion.
// The deltas are in world metres (root) and radians (joint rotation vectors).
// Each row follows the clip's original key clock, attacker then defender.
import assert from 'node:assert/strict';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { jsonGlb, unpackGlb } from './animation_cast_models.mjs';
import { readPairedPose } from './readPairedPose.mjs';
import contacts from './legacy_contacts.json' with { type: 'json' };

const controls = ['root', 'spine_01', 'neck_01', 'upperarm_l', 'upperarm_r', 'thigh_l', 'thigh_r', 'calf_l', 'calf_r'];
const rotation = matrix => new Quaternion().setFromRotationMatrix(new Matrix4().extractRotation(matrix)).normalize();

export function fitLegacyContacts(model, name, keys = contacts[name]) {
  assert.ok(keys, 'Missing Classic contact track for ' + name);
  if (!keys.length) return model;
  const { doc, offset, bytes } = model;
  const clip = readPairedPose(bytes);
  // The held rear choke uses one planted stance throughout the take.
  if (name === 'rear_naked_choke.glb' && keys.length === 1) {
    keys = Array(clip.times.length).fill(keys[0]);
  }
  assert.equal(keys.length, clip.times.length, name);
  const animation = doc.animations[0];
  const { input } = animation.samplers.find(s => doc.accessors[s.input].count === keys.length);
  const parents = [];
  doc.nodes.forEach((node, parent) => node.children?.forEach(child => { parents[child] = parent; }));
  const frames = clip.times.map(clip.sample);
  const binary = [bytes.subarray(offset)];
  assert.equal(doc.buffers[0].byteLength, binary[0].length);

  function write(node, path, values) {
    const channel = animation.channels.find(c => c.target.node === node && c.target.path === path);
    const outputData = Float32Array.from(values.flatMap(v => v.toArray()));
    const bufferView = doc.bufferViews.push({
      buffer: 0, byteOffset: doc.buffers[0].byteLength, byteLength: outputData.byteLength,
    }) - 1;
    const output = doc.accessors.push({
      bufferView, componentType: 5126, count: frames.length, type: path === 'rotation' ? 'VEC4' : 'VEC3',
    }) - 1;
    animation.samplers[channel.sampler] = { input, output, interpolation: 'LINEAR' };
    doc.buffers[0].byteLength += outputData.byteLength;
    binary.push(Buffer.from(outputData.buffer));
  }

  for (const [a, role] of ['JQ_Attacker', 'JQ_Defender'].entries()) {
    const { joint } = clip.actor(role);
    for (const [c, bone] of controls.entries()) {
      const node = joint(bone);
      const at = (a * controls.length + c) * 3;
      if (!keys.some(row => row[at] || row[at+1] || row[at+2])) continue;
      let prev;
      const values = frames.map((world, i) => {
        assert.equal(keys[i].length, controls.length * 6);
        const delta = new Vector3().fromArray(keys[i], at).multiplyScalar(.0001);
        const parent = world[parents[node]];
        if (c === 0) {
          return delta.add(new Vector3().setFromMatrixPosition(world[node])).applyMatrix4(parent.clone().invert());
        }
        // Convert in the authored parent frame. A change at an ancestor
        // then carries every descendant, including the cuff helper bones.
        const change = new Quaternion().setFromAxisAngle(delta.clone().normalize(), delta.length());
        const q = rotation(parent).invert().multiply(change).multiply(rotation(world[node])).normalize();
        if (prev && q.dot(prev) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
        prev = q;
        return q;
      });
      write(node, c === 0 ? 'translation' : 'rotation', values);
    }
  }

  const chunk = Buffer.alloc(8);
  chunk.writeUInt32LE(doc.buffers[0].byteLength);
  chunk.write('BIN', 4);
  const result = Buffer.concat([jsonGlb(doc), chunk, ...binary]);
  result.writeUInt32LE(result.length, 8);
  return unpackGlb(result);
}
