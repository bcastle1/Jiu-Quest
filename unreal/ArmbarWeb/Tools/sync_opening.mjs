// Apply the mounted study to the textured 80-frame opening.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Matrix3, Matrix4, Quaternion, Vector3 } from 'three';
import { unpackGlb, jsonGlb } from '../../../tools/animation_cast_models.mjs';
import { scalpCenter, weightOpeningHair } from '../../../src/animation/openingHair.js';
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

// glTF has no shear channel. Rotate the local axes to diagonalize the
// stretch, then undo that change of basis in the child joint. A one-sided
// Jacobi SVD seeded by the previous frame keeps equivalent axes from
// jumping when two singular values coincide or a sleeve relaxes.
function split(matrix, axes) {
  const linear = new Matrix3().setFromMatrix4(matrix);
  const columns = axes.map(v => v.clone().applyMatrix3(linear));
  for (let sweep = 0; sweep < 12; sweep++) {
    let done = true;
    for (const [i, j] of [[0, 1], [1, 2], [0, 2]]) {
      const a = columns[i], b = columns[j], dot = a.dot(b);
      if (Math.abs(dot) < 1e-6) continue;
      done = false;
      const delta = (b.lengthSq() - a.lengthSq()) / (2 * dot);
      const t = (delta < 0 ? -1 : 1) / (Math.abs(delta) + Math.hypot(1, delta));
      const c = 1 / Math.hypot(1, t), s = t * c;
      for (const basis of [columns, axes]) {
        const x = basis[i].clone();
        basis[i].multiplyScalar(c).addScaledVector(basis[j], -s);
        basis[j].multiplyScalar(c).addScaledVector(x, s);
      }
    }
    if (done) break;
  }
  const scale = new Vector3(...columns.map(v => v.length()));
  const left = new Matrix4().makeBasis(...columns.map(v => v.normalize()));
  const right = new Matrix4().makeBasis(...axes).transpose();
  const check = left.clone().scale(scale).multiply(right);
  assert.ok(left.determinant() > .99999 && check.elements.slice(0, 12).every(
    (x, i) => Math.abs(x - matrix.elements[i]) < 1e-5), 'Invalid sleeve deformation');
  return {
    rotation: new Quaternion().setFromRotationMatrix(left).normalize(), scale,
    counter: new Quaternion().setFromRotationMatrix(right).normalize(),
  };
}

// Finger links are rigid. Cancelling the two float32 skin matrices can
// leave a tiny shear. Splitting it into two rotations would let nearly
// identical poses pick different stretch axes between adjacent frames.
function fingerPose(matrix) {
  const rotation = new Quaternion().setFromRotationMatrix(matrix).normalize();
  const check = new Matrix4().makeRotationFromQuaternion(rotation);
  assert.ok(check.elements.slice(0, 12).every(
    (x, i) => Math.abs(x - matrix.elements[i]) < 4e-6), 'Non-rigid finger link');
  return { rotation, scale: new Vector3(1, 1, 1), counter: new Quaternion() };
}

function keys(node, path, values) {
  const width = path === 'rotation' ? 4 : 3;
  const initial = doc.nodes[node][path] ?? (path === 'scale' ? [1, 1, 1] : [0, 0, 0, 1]);
  const existing = animation.channels.find(c => c.target.node === node && c.target.path === path);
  const output = existing && track(node, path);
  const data = new Float32Array(count * width);
  let changed = false;
  for (let f = 0; f < count; f++) {
    const value = values[f];
    if (path === 'rotation' && f && values[f - 1].dot(value) < 0) {
      value.set(-value.x, -value.y, -value.z, -value.w);
    }
    value.toArray(data, f * width);
    const previous = output ? output.subarray(f * width, (f + 1) * width) : initial;
    const sign = path === 'rotation' && value.dot(new Quaternion().fromArray(previous)) < 0 ? -1 : 1;
    for (let i = 0; i < width; i++) {
      if (Math.abs(data[f * width + i] - previous[i] * sign) > 1e-6) changed = true;
    }
  }
  if (changed) (output || track(node, path)).set(data);
}

const sleeves = [12, 16, 20, 36, 40, 44];
const knees = new Map([[24, 56], [28, 56], [59, 56], [48, 61], [52, 61], [64, 61]]);
const parentOf = node => doc.nodes.findIndex(n => n.children?.includes(node));

// Both roles use the same hair vertex buffers. Rewrite only skin indices
// and weights, leaving the original silhouette, normals and UVs intact.
for (const cut of ['Crew', 'Slick']) {
  const node = doc.nodes.find(n => n.name === 'Upper' + cut);
  const attrs = doc.meshes[node.mesh].primitives[0].attributes;
  function stream(key, type, width, ArrayType) {
    const a = doc.accessors[attrs[key]], view = doc.bufferViews[a.bufferView];
    assert.deepEqual([a.componentType, a.type, view.byteStride], [type, 'VEC' + width, undefined]);
    return new ArrayType(bytes.buffer, bytes.byteOffset + offset + (view.byteOffset || 0) + (a.byteOffset || 0), a.count * width);
  }
  weightOpeningHair(stream('POSITION', 5126, 3, Float32Array),
    stream('JOINTS_0', 5121, 4, Uint8Array), stream('WEIGHTS_0', 5126, 4, Float32Array));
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
  assert.equal(bind.length, 65);
  // The study reuses the unused skin slot 0. Preserve the static root
  // itself and all its children, especially the independent cloth controls.
  const root = doc.nodes.findIndex(n => n.name === skin.name + '_root');
  const head = skin.joints[54], hair = skin.name + '_hair';
  assert.ok(root >= 0 && doc.nodes[head].name === skin.name + '_Head');
  if (skin.joints[0] === root) {
    skin.joints[0] = doc.nodes.push({ name: hair }) - 1;
    (doc.nodes[head].children ??= []).push(skin.joints[0]);
  }
  const control = skin.joints[0];
  assert.equal(doc.nodes[control].name, hair);
  const mount = parentOf(control);
  assert.equal(doc.nodes[mount].name === hair + '_basis' ? parentOf(mount) : mount, head);
  // Center the directional stretch on the scalp, in the head's rest axes.
  // The same two rotations as the sleeves encode its full affine matrix.
  bind[0].copy(bind[54]).setPosition(scalpCenter);
  bind[0].clone().invert().toArray(rest);
  function attach(joint, ancestor) {
    let child = skin.joints[joint];
    let parent = parentOf(child);
    if (doc.nodes[parent].name === doc.nodes[child].name + '_sleeve_basis') {
      child = parent;
      parent = parentOf(child);
    }
    const target = ancestor === 0 ? root : skin.joints[ancestor];
    if (parent === target) return;
    const old = doc.nodes[parent];
    old.children = old.children.filter(i => i !== child);
    if (!old.children.length) delete old.children;
    doc.nodes[target].children.push(child);
  }
  // Keep the cloth controls independent of personalized hand scaling and
  // toe movement while retaining the original joint IDs.
  for (const index of [...sleeves, ...knees.keys()]) {
    assert.match(doc.nodes[skin.joints[index]].name, /_leaf_/);
    attach(index, 0);
  }
  // Center the interpolation on the knee instead of the former leaf pivot.
  for (const [joint, calf] of knees) {
    rest.copyWithin(16 * joint, 16 * calf, 16 * (calf + 1));
    bind[joint].copy(bind[calf]);
  }
  // The two sleeve sections compress independently. Express both and the
  // hand in the same rigid frame so one stretch cannot pull the next joint
  // out of its grip during interpolation.
  for (const clavicle of [5, 29]) {
    attach(clavicle + 2, clavicle);
    attach(clavicle + 3, clavicle);
  }
  for (const [joint, node] of skin.joints.entries()) {
    const name = doc.nodes[node].name + (joint === 0 ? '_basis' : '_sleeve_basis');
    let parent = parentOf(node), basis = -1;
    if (doc.nodes[parent]?.name === name) {
      basis = parent;
      parent = parentOf(basis);
    }
    const index = skin.joints.indexOf(parent);
    assert.ok(index >= 0 || parent === root);
    const local = Array.from({ length: count }, (_, f) => {
      const target = world(f, joint);
      return index < 0 ? target : world(f, index).invert().multiply(target);
    });
    const axes = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)];
    const finger = /_(?:thumb|index|middle|ring|pinky)_0[123]_[lr]$/.test(doc.nodes[node].name);
    const parts = finger ? local.map(fingerPose) : local.map(m => split(m, axes));
    const position = local.map(m => new Vector3().setFromMatrixPosition(m));
    if (basis < 0 && parts.some(p => p.counter.angleTo(new Quaternion()) > 1e-6)) {
      assert.ok(parent >= 0);
      basis = doc.nodes.push({ name, children: [node] }) - 1;
      const siblings = doc.nodes[parent].children;
      siblings[siblings.indexOf(node)] = basis;
    }
    if (basis >= 0) {
      keys(node, 'translation', local.map(() => new Vector3()));
      keys(node, 'rotation', parts.map(p => p.counter));
      keys(node, 'scale', local.map(() => new Vector3(1, 1, 1)));
    }
    const outer = basis >= 0 ? basis : node;
    keys(outer, 'translation', position);
    keys(outer, 'rotation', parts.map(p => p.rotation));
    keys(outer, 'scale', parts.map(p => p.scale));
    if (knees.has(joint) && basis < 0) {
      // Static previews can display the model before the first mixer update.
      doc.nodes[node].translation = position[0].toArray();
      doc.nodes[node].rotation = parts[0].rotation.toArray();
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
