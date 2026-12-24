// Apply the offline contact fit to the shared, fully dressed Classic motion.
// The deltas are in world metres (root) and radians (joint rotation vectors).
// Each row follows the clip's original key clock, attacker then defender.
import assert from 'node:assert/strict';
import { Matrix3, Matrix4, Quaternion, Vector3 } from 'three';
import { jsonGlb, unpackGlb } from './animation_cast_models.mjs';
import { readPairedPose } from './readPairedPose.mjs';
import held from './legacy_held_skin.json' with { type: 'json' };
import contacts from './legacy_contacts.json' with { type: 'json' };
import selfContacts from './legacy_self_contacts.json' with { type: 'json' };

const controls = ['root', 'spine_01', 'neck_01', 'upperarm_l', 'upperarm_r', 'thigh_l', 'thigh_r', 'calf_l', 'calf_r'];
const rotation = matrix => new Quaternion().setFromRotationMatrix(new Matrix4().extractRotation(matrix)).normalize();
const vector = (row, at) => new Vector3().fromArray(row, at).multiplyScalar(.0001);
const turn = delta => new Quaternion().setFromAxisAngle(delta.clone().normalize(), delta.length());

export function fitLegacyContacts(model, name, keys = contacts[name], { fitSkin = true, fitArms = true } = {}) {
  assert.ok(keys, 'Missing Classic contact track for ' + name);
  const arms = fitArms && selfContacts[name];
  if (!keys.length && !arms) return model;
  const { doc, offset, bytes } = model;
  const clip = readPairedPose(bytes);
  if (!keys.length) keys = Array(clip.times.length).fill(Array(controls.length * 6).fill(0));
  if (arms) assert.equal(arms.length, clip.times.length, name);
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
    const sampler = { input, output, interpolation: 'LINEAR' };
    if (channel) animation.samplers[channel.sampler] = sampler;
    else animation.channels.push({ target: { node, path }, sampler: animation.samplers.push(sampler) - 1 });
    doc.buffers[0].byteLength += outputData.byteLength;
    binary.push(Buffer.from(outputData.buffer));
  }

  for (const [a, role] of ['JQ_Attacker', 'JQ_Defender'].entries()) {
    const { joint } = clip.actor(role);
    for (const [c, bone] of controls.entries()) {
      const node = joint(bone);
      const at = (a * controls.length + c) * 3;
      // Keep each sleeve, elbow, cuff and hand on one rigid chain. The arm
      // correction was fitted after the spine turn, in world space. Each row
      // holds a rotation vector and shoulder shift per arm, left then right.
      const start = (a * 2 + c - 3) * 6;
      const swing = arms && (c === 3 || c === 4) &&
        arms.some(row => row.slice(start, start + 6).some(Boolean));
      if (!swing && !keys.some(row => row[at] || row[at+1] || row[at+2])) continue;
      const positions = [];
      let prev;
      const values = frames.map((world, i) => {
        assert.equal(keys[i].length, controls.length * 6);
        const delta = vector(keys[i], at);
        const parent = world[parents[node]];
        if (c === 0) {
          return delta.add(new Vector3().setFromMatrixPosition(world[node])).applyMatrix4(parent.clone().invert());
        }
        // Convert in the authored parent frame. A change at an ancestor
        // then carries every descendant, including the cuff helper bones.
        const change = turn(delta);
        if (swing) {
          assert.equal(arms[i].length, 24);
          const spine = turn(vector(keys[i], (a * controls.length + 1) * 3));
          const inverse = spine.clone().invert();
          const shift = vector(arms[i], start + 3).applyQuaternion(inverse);
          positions.push(shift.add(new Vector3().setFromMatrixPosition(world[node])).applyMatrix4(parent.clone().invert()));
          change.premultiply(inverse.multiply(turn(vector(arms[i], start))).multiply(spine));
        }
        const q = rotation(parent).invert().multiply(change).multiply(rotation(world[node])).normalize();
        if (prev && q.dot(prev) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
        prev = q;
        return q;
      });
      write(node, c === 0 ? 'translation' : 'rotation', values);
      if (swing) write(node, 'translation', positions);
    }
  }

  if (fitSkin && name === 'rear_naked_choke.glb') fitHeldSkin(doc, frames, write);
  const chunk = Buffer.alloc(8);
  chunk.writeUInt32LE(doc.buffers[0].byteLength);
  chunk.write('BIN', 4);
  const result = Buffer.concat([jsonGlb(doc), chunk, ...binary]);
  result.writeUInt32LE(result.length, 8);
  return unpackGlb(result);
}

// The rear choke has a fixed base and a hand-over-arm grip. The skin follows
// the original rotations, finger animation and planted feet. Offset the skin
// between the two jackets instead of opening the grip with shoulder rotations.
// Each key stores world offsets in tenths of a millimetre for pelvis, chest,
// head and the two upper arm / forearm / hand chains, attacker then defender.
function fitHeldSkin(doc, frames, write) {
  const animation = doc.animations[0], channels = animation.channels.slice();
  assert.equal(held.length, frames.length);
  assert.equal(doc.skins.length, 2);
  const samples = held.map(row => {
    assert.equal(row.length, 54);
    return Array.from({ length: 18 }, (_, i) => new Vector3().fromArray(row, 3*i).multiplyScalar(.0001));
  });
  for (const [a, skin] of doc.skins.entries()) {
    const ids = skin.joints.slice();
    assert.equal(ids.length, 68 + a);
    // The fitted cast scales fingers about their wrist. Reuse the original
    // finger channels below the fitted wrist so that all fingers follow it.
    function fingers(id, wrist) {
      const index = ids.indexOf(id);
      assert.ok(index > wrist && index <= wrist + 20);
      const old = doc.nodes[id], node = { ...old, name: 'Contact_' + old.name };
      const dst = doc.nodes.push(node) - 1;
      skin.joints[index] = dst;
      for (const { sampler, target } of channels) {
        if (target.node === id) animation.channels.push({ sampler, target: { ...target, node: dst } });
      }
      if (old.children) node.children = old.children.map(child => fingers(child, wrist));
      return dst;
    }
    function offset(j, u, v = u, amount = 0) {
      const parent = ids[j], bone = doc.nodes[parent];
      const values = samples.map((row, i) => {
        const delta = row[9*a + u].clone().lerp(row[9*a + v], amount);
        return delta.applyMatrix3(new Matrix3().setFromMatrix4(frames[i][parent]).invert());
      });
      const helper = { name: 'Contact_' + bone.name };
      const dst = doc.nodes.push(helper) - 1;
      if (j === 8 || j === 32) helper.children = bone.children.map(child => fingers(child, j));
      (bone.children ??= []).push(dst);
      skin.joints[j] = dst;
      write(dst, 'translation', values);
    }
    offset(0, 0);
    offset(1, 0);
    offset(2, 0, 1, .35);
    offset(3, 0, 1, .67);
    offset(4, 1);
    offset(53, 1, 2, .6);
    offset(54, 2);
    for (const [side, clavicle] of [5, 29].entries()) {
      const arm = 3 + 3*side;
      offset(clavicle, 1, arm, .6);
      offset(clavicle + 1, arm);
      offset(clavicle + 2, arm + 1);
      offset(clavicle + 3, arm + 2);
      offset(65 + (a ? 2 : 1)*side, arm, arm + 1, .8);
    }
    if (a) {
      offset(66, 3);
      offset(68, 6);
    } else {
      offset(67, 4, 5, .55);
    }
  }
}
