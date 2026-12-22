import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fitLegacyElbows, fitLegacyKnees, unpackGlb } from '../tools/animation_cast_models.mjs';
import manifest from '../public/animations/bjj/manifest.json' with { type: 'json' };

function attribute({ bytes, doc, offset }, index) {
  const a = doc.accessors[index], view = doc.bufferViews[a.bufferView];
  const Type = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[a.componentType];
  const start = bytes.byteOffset + offset + (a.byteOffset || 0) + (view.byteOffset || 0);
  assert.equal(view.byteStride, undefined);
  return new Type(bytes.buffer, start, a.count * (a.type === 'SCALAR' ? 1 : 4));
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
