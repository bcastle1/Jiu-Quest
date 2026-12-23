import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { Box3, Matrix4, Vector3 } from 'three';
import { fitLegacyCollars, fitLegacyElbows, fitLegacyKnees, unpackGlb } from '../tools/animation_cast_models.mjs';
import manifest from '../public/animations/bjj/manifest.json' with { type: 'json' };
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };

function attribute({ bytes, doc, offset }, index) {
  const a = doc.accessors[index], view = doc.bufferViews[a.bufferView];
  const Type = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[a.componentType];
  const start = bytes.byteOffset + offset + (a.byteOffset || 0) + (view.byteOffset || 0);
  assert.equal(view.byteStride, undefined);
  const width = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 }[a.type];
  return new Type(bytes.buffer, start, a.count * width);
}

function checkBend(fit, garment, bones, minCrossings, maxJump) {
  assert.equal(Object.keys(manifest.animations).length, 16);
  for (const [move, path] of Object.entries(manifest.animations)) {
    const original = readFileSync(new URL('../public' + path, import.meta.url));
    const source = unpackGlb(Buffer.from(original));
    const { doc } = source;
    fit(source);
    for (const role of ['JQ_Attacker', 'JQ_Defender']) {
      const node = doc.nodes.find(n => n.name === role + '_' + garment);
      const part = doc.meshes[node.mesh].primitives[0];
      const indices = attribute(source, part.indices);
      const joints = attribute(source, part.attributes.JOINTS_0);
      const weights = attribute(source, part.attributes.WEIGHTS_0);
      for (const side of ['l', 'r']) {
        const label = [move, role, side].join('/');
        const [upper, lower] = bones.map(name =>
          doc.skins[node.skin].joints.findIndex(i => doc.nodes[i].name === name + '_' + side));
        const blend = new Float32Array(weights.length / 4).fill(-1);
        for (let v = 0; v < blend.length; v++) {
          const i = v * 4;
          let above = 0, below = 0;
          for (let k = i; k < i + 4; k++) {
            if (joints[k] === upper) above += weights[k];
            if (joints[k] === lower) below += weights[k];
          }
          if (above > .02 && below > .02) {
            assert.ok(above + below >= .99999, label + ' bend pulled by an unrelated joint');
          }
          if (above + below < .99999) continue;
          assert.ok(above >= 0 && below >= 0 && above + below < 1.00001, label);
          blend[v] = below;
        }
        let peak = 0, crossing = 0;
        for (let i = 0; i < indices.length; i += 3) {
          const a = blend[indices[i]], b = blend[indices[i+1]], c = blend[indices[i+2]];
          const lo = Math.min(a,b,c), hi = Math.max(a,b,c);
          if (lo < 0) continue;
          if (lo < .5 && hi > .5) crossing++;
          peak = Math.max(peak, hi - lo);
        }
        assert.ok(crossing > minCrossings && peak < maxJump, label + ' peak weight jump ' + peak);
      }
      // Restore only these two attributes and verify all other GLB bytes,
      // including skin geometry, textures, bind matrices and motion keys.
      for (const field of [joints, weights]) {
        const start = field.byteOffset - source.bytes.byteOffset;
        original.copy(source.bytes, start, start, start + field.byteLength);
      }
    }
    assert.ok(original.equals(source.bytes), move);
  }
}

test('each paired clip distributes the bend over adjacent sleeve rings on all four elbows', () => {
  checkBend(fitLegacyElbows, 'GiJacket', ['upperarm', 'lowerarm'], 100, .14);
});

test('all paired trouser knees bend smoothly without pulling on the opposite leg', () => {
  checkBend(fitLegacyKnees, 'GiPantsMesh', ['thigh', 'calf'], 70, .19);
});

// Independently flood the published study jacket from both forearms to the
// shoulder seams. The legacy, orbit and study jackets share vertex order.
function studySleeves() {
  const data = gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + assets.jacket, import.meta.url)));
  const count = data.readUInt32LE(0), neighbors = Array.from({length: count}, () => []);
  const sleeves = new Set();
  for (let i = 0; i < count; i++) if (Math.abs(data.readFloatLE(8 + 52*i)) > 50) sleeves.add(i);
  for (let p = 8 + count*52; p < data.length; p += 12) {
    const a = data.readUInt32LE(p), b = data.readUInt32LE(p+4), c = data.readUInt32LE(p+8);
    neighbors[a].push(b); neighbors[b].push(c); neighbors[c].push(a);
  }
  for (const v of sleeves) for (const next of neighbors[v]) sleeves.add(next);
  assert.equal(sleeves.size, 7980);
  return sleeves;
}

test('each legacy pair wears the fitted opening collar without changing sleeves, head or motion', () => {
  const sleeves = studySleeves();
  const opening = unpackGlb(readFileSync(new URL('../public/assets/orbit/straight-arm-lock-opening.glb', import.meta.url)));
  function part(model, name) {
    const node = model.doc.nodes.find(n => n.name === name);
    const attrs = model.doc.meshes[node.mesh].primitives[0].attributes;
    const binds = attribute(model, model.doc.skins[node.skin].inverseBindMatrices);
    return {
      spine: new Matrix4().fromArray(binds, 4 * 16),
      bounds: model.doc.accessors[attrs.POSITION], positions: attribute(model, attrs.POSITION),
      joints: attribute(model, attrs.JOINTS_0), weights: attribute(model, attrs.WEIGHTS_0),
    };
  }
  // Check both opening jackets at the left, right and rear collar edges.
  for (const name of ['UpperGiJacket', 'LowerGiJacket']) {
    const { positions, joints, weights } = part(opening, name);
    for (const i of [11288, 11176, 11232]) {
      const y = positions[i*3+1];
      assert.ok(i === 11232 ? y > 1.508 && y < 1.51 : y > 1.5 && y < 1.502, name + ' collar height');
      const head = joints.subarray(i*4, i*4+4).indexOf(54);
      assert.ok(head < 0 || weights[i*4+head] < .06, name + ' collar lifted by head');
    }
  }
  for (const [move, path] of Object.entries(manifest.animations)) {
    const raw = readFileSync(new URL('../public' + path, import.meta.url));
    const original = unpackGlb(raw), fitted = fitLegacyCollars(unpackGlb(Buffer.from(raw)), opening);
    const before = raw.subarray(original.offset), after = fitted.bytes.subarray(fitted.offset);
    assert.equal(fitted.bytes.readUInt32LE(8), fitted.bytes.length);
    for (const role of ['JQ_Attacker_', 'JQ_Defender_']) for (const name of ['GiJacket', 'Body']) {
      const ref = part(opening, 'Upper' + name), target = part(fitted, role + name);
      const toReference = ref.spine.clone().invert().multiply(target.spine);
      const point = new Vector3(), expected = new Vector3(), bounds = new Box3();
      const jacket = name === 'GiJacket';
      let moved = 0;
      for (let i = 0; i < target.bounds.count; i++) {
        bounds.expandByPoint(point.fromArray(target.positions, i * 3));
        // Keep all 7,980 sleeve vertices in the final exact byte comparison.
        if (jacket && sleeves.has(i)) continue;
        expected.fromArray(ref.positions, i * 3);
        const { x, y, z } = expected;
        if (jacket ? Math.abs(x) >= .12 || y <= 1.28 || z <= -.48 || (z <= -.39 && y <= 1.47)
          : Math.abs(x) >= .08 || y <= 1.24 || y >= 1.495 || z <= -.34) continue;
        assert.ok(point.applyMatrix4(toReference).distanceTo(expected) < .000002, move);
        if (jacket) {
          const slots = [0,1,2,3].map(k => i*4+k).sort((a,b) => ref.weights[b]-ref.weights[a]);
          for (let k = 0; k < 4; k++) {
            assert.equal(target.joints[i*4+k], ref.joints[slots[k]]);
            assert.equal(target.weights[i*4+k], ref.weights[slots[k]]);
          }
          if (i === 3443 || i === 3756) assert.ok(y > 1.48 && y < 1.49);
        }
        // Undo only the permitted neckline ranges for a byte-level comparison.
        function restore(field, width) {
          const size = width * field.BYTES_PER_ELEMENT;
          const start = field.byteOffset - after.byteOffset + i * size;
          if (field === target.positions && !before.subarray(start,start+size).equals(after.subarray(start,start+size))) moved++;
          before.copy(after, start, start, start+size);
        }
        restore(target.positions,3);
        if (jacket) { restore(target.joints,4); restore(target.weights,4); }
      }
      // The open V now includes the first folds of the tapered front panels.
      assert.ok(jacket ? moved === 1374 : moved > 200, move + ' ' + name + ' moved ' + moved);
      assert.deepEqual(target.bounds.min, bounds.min.toArray());
      assert.deepEqual(target.bounds.max, bounds.max.toArray());
    }
    assert.ok(after.equals(before), move + ' changed outside the neckline');
  }
});
