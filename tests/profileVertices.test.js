import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { ATHLETE_FACES } from '../src/unreal/athleteHeadOptions.js';
import { applyProfileVertices } from '../src/unreal/profileVertices.js';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };

const pixels = new Uint8ClampedArray(1248 * 448 * 4);
// Red front, green side, blue rear make a wrong camera visible.
for (let i = 0; i < pixels.length; i += 4) {
  pixels[i + Math.floor((i / 4 % 1248) / 416)] = 255;
  pixels[i + 3] = 255;
}
const portrait = { id: 'original', crown: 53, pixels };
const rgb = (bytes, index) => [...bytes.subarray(52 * index + 24, 52 * index + 27)];

function part(...points) {
  const buffer = new SharedArrayBuffer(52 * points.length + 32);
  const data = new DataView(buffer, 16, 52 * points.length);
  for (const [index, [x, depth, height, joint = 54]] of points.entries()) {
    const i = index * 52;
    data.setFloat32(i, x, true);
    data.setFloat32(i + 4, depth - 36, true);
    data.setFloat32(i + 8, height, true);
    data.setUint32(i + 24, 0x5f5f5fff);
    data.setUint16(i + 28, joint, true);
  }
  return new Uint8Array(buffer, data.byteOffset, data.byteLength);
}

test('Unreal blends the three Profile cameras in linear light and limits skin spill on hair', () => {
  const face = part([0, 12, 158], [7, 4, 158], [0, -5, 172], [0, 6.35, 158]);
  assert.equal(applyProfileVertices(face, portrait), 3);
  assert.deepEqual(rgb(face, 0), [255, 0, 0]);
  assert.deepEqual(rgb(face, 1), [62, 208, 62]);
  assert.deepEqual(rgb(face, 2), [95, 95, 95]);
  assert.deepEqual(rgb(face, 3), [173, 173, 43]);
  const hair = part([0, -5, 172], [0, 4, 170]);
  assert.equal(applyProfileVertices(hair, portrait, true), 2);
  assert.deepEqual(rgb(hair, 0), [54, 54, 122]);
  assert.deepEqual(rgb(hair, 1), [54, 122, 54]);
});

test('the same jaw samples the selected mouth row and preserves transparent regions', () => {
  // The Standard lip at 201 projects to row 244. The other face's lip at
  // 222 projects to row 265 on the same 448-pixel camera.
  const bands = new Uint8ClampedArray(pixels.length);
  bands.fill(255, 243 * 1248 * 4, 246 * 1248 * 4);
  const jaw = part([0, 11, 154.15]);
  assert.equal(applyProfileVertices(jaw, { ...portrait, pixels: bands, id: 'jelena' }), 0);
  assert.deepEqual(rgb(jaw, 0), [95, 95, 95]);
  assert.equal(applyProfileVertices(jaw, { ...portrait, pixels: bands }), 1);
  assert.deepEqual(rgb(jaw, 0), [255, 255, 255]);
});

test('eyes, sockets, neck, malformed buffers and adjacent memory keep their original bytes', () => {
  const face = part([0, 10, 162, 130], [0, 10, 162, 133], [3.3, 10, 161.4], [0, 9, 147], [NaN, 9, 155]);
  const original = new Uint8Array(face.buffer).slice();
  assert.equal(applyProfileVertices(face, portrait), 0);
  assert.equal(applyProfileVertices(face.subarray(1), portrait), 0);
  assert.equal(applyProfileVertices(face, { ...portrait, pixels: pixels.subarray(4) }), 0);
  assert.deepEqual(new Uint8Array(face.buffer), original);
});

test('all fitted heads update only surface RGB on the original Unreal vertices', () => {
  for (const [index, { id }] of ATHLETE_FACES.entries()) {
    const file = assets['face-' + id];
    const bytes = gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + file, import.meta.url)));
    const vertices = bytes.subarray(8, 8 + 52 * bytes.readUInt32LE(0));
    for (let i = 0; i < vertices.length; i += 52) {
      const joint = vertices.readUInt16LE(i + 28);
      const role = index % 2;
      vertices.writeUInt16LE(joint < 65 ? joint + 65 * role : joint - 65 + 130 + 2 * role, i + 28);
    }
    const before = Buffer.from(bytes);
    const original = before.subarray(8, 8 + vertices.length);
    assert.ok(applyProfileVertices(vertices, { ...portrait, id }) > 100, id);
    // Undo just the permitted color edits and compare the entire packed part.
    for (let i = 0; i < vertices.length; i += 52) {
      if (original.readUInt16LE(i + 28) < 130) original.copy(vertices, i + 24, i + 24, i + 27);
    }
    assert.deepEqual(bytes, before, id + ' preserves the eyes, alpha, skinning and topology');
  }
});
