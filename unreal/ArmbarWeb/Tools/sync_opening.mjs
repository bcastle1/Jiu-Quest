// Update the separate 80-frame orbit view from the mounted study. The two
// players share the bind pose and clock. Only the arm chains need new keys.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { unpackGlb, jsonGlb } from '../../../tools/animation_cast_models.mjs';
import assets from '../../../src/unreal/studyAssets.json' with { type: 'json' };

const file = new URL('../../../public/assets/orbit/straight-arm-lock-opening.glb', import.meta.url);
const { doc, bytes, offset } = unpackGlb(readFileSync(file));
const study = new URL('../../../public/assets/study-cast/' + assets['take-straight-armlock-mount'], import.meta.url);
const data = gunzipSync(readFileSync(study));
const frames = data.readUInt32LE(8);
const bones = data.readUInt32LE(24);
const poses = new Float32Array(data.buffer, data.byteOffset + 104 + 16 * frames, frames * bones * 12);
const animation = doc.animations[0];
const input = animation.samplers[0].input;
const count = doc.accessors[input].count;
assert.deepEqual([count, frames, bones, data.readFloatLE(12)], [80, 321, 134, 24]);
const chunks = [bytes.subarray(offset)];
assert.equal(chunks[0].length, doc.buffers[0].byteLength);

function track(node, path) {
  const width = path === 'rotation' ? 4 : 3;
  const type = 'VEC' + width;
  const channel = animation.channels.find(c => c.target.node === node && c.target.path === path);
  if (channel) {
    const sampler = animation.samplers[channel.sampler];
    const a = doc.accessors[sampler.output], view = doc.bufferViews[a.bufferView];
    assert.deepEqual([sampler.input, a.count, a.componentType, a.type, view.byteStride], [input, count, 5126, type, undefined]);
    return new Float32Array(bytes.buffer, bytes.byteOffset + offset + (view.byteOffset || 0) + (a.byteOffset || 0), count * width);
  }
  const values = new Float32Array(count * width);
  const byteOffset = doc.buffers[0].byteLength;
  const bufferView = doc.bufferViews.push({ buffer: 0, byteOffset, byteLength: values.byteLength }) - 1;
  const output = doc.accessors.push({ bufferView, componentType: 5126, count, type }) - 1;
  const sampler = animation.samplers.push({ input, output, interpolation: 'LINEAR' }) - 1;
  animation.channels.push({ sampler, target: { node, path } });
  doc.buffers[0].byteLength += values.byteLength;
  chunks.push(Buffer.from(values.buffer));
  return values;
}

for (const [actor, skin] of doc.skins.entries()) {
  const inv = doc.accessors[skin.inverseBindMatrices];
  const at = offset + (doc.bufferViews[inv.bufferView].byteOffset || 0) + (inv.byteOffset || 0);
  const rest = new Float32Array(bytes.buffer, bytes.byteOffset + at, inv.count * 16);
  const bind = skin.joints.map((_, i) => new Matrix4().fromArray(rest, i * 16).invert());
  function world(frame, joint) {
    // Convert Unreal Z-up centimetres to glTF Y-up metres and undo skinning.
    const p = (frame * bones + 65 * actor + joint) * 12;
    const m = poses.subarray(p, p + 12);
    return new Matrix4().set(
      m[0], m[2], m[1], m[3] / 100,
      m[8], m[10], m[9], m[11] / 100,
      m[4], m[6], m[5], m[7] / 100,
      0, 0, 0, 1
    ).multiply(bind[joint]);
  }
  // Recompute the local elbow keys against the moved arm to keep the whole
  // forearm and the grip stationary in world space.
  for (const clav of [5, 29]) {
    for (const joint of [clav, clav + 1, clav + 2]) {
      const parent = joint === clav ? 4 : joint - 1;
      const node = skin.joints[joint];
      assert.ok(doc.nodes[skin.joints[parent]].children.includes(node));
      const rotations = track(node, 'rotation');
      const translations = track(node, 'translation');
      for (let f = 0; f < count; f++) {
        const local = world(f, parent).invert().multiply(world(f, joint));
        new Quaternion().setFromRotationMatrix(local).normalize().toArray(rotations, f * 4);
        new Vector3().setFromMatrixPosition(local).toArray(translations, f * 3);
      }
    }
  }
}

const header = jsonGlb(doc);
const binary = Buffer.alloc(8);
binary.writeUInt32LE(doc.buffers[0].byteLength, 0);
binary.write('BIN', 4);
const result = Buffer.concat([header, binary, ...chunks]);
result.writeUInt32LE(result.length, 8);
writeFileSync(file, result);
