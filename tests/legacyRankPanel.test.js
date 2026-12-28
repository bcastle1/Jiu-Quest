import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Color } from 'three';
import manifest from '../public/animations/bjj/manifest.json' with { type: 'json' };
import { fitLegacyRankPanels, prepareCast, unpackGlb } from '../tools/animation_cast_models.mjs';

const read = path => unpackGlb(readFileSync(new URL('../public' + path, import.meta.url)));
const parts = (doc, name) => doc.meshes[doc.nodes.find(n => n.name === name).mesh].primitives;
function field({ doc, bytes, offset }, index, width = 1) {
  const a = doc.accessors[index], view = doc.bufferViews[a.bufferView];
  const Type = a.componentType === 5126 ? Float32Array : Uint16Array;
  const start = bytes.byteOffset + offset + (view.byteOffset || 0) + (a.byteOffset || 0);
  return new Type(bytes.buffer, start, width * a.count);
}

test('Classic and personalized Unity clips keep a black panel when all four tape meshes are hidden', () => {
  const opening = read('/assets/orbit/straight-arm-lock-opening.glb');
  const [ref] = parts(opening.doc, 'UpperBelt');
  const xyz = field(opening, ref.attributes.POSITION, 3);
  const indices = field(opening, ref.indices);
  const cloth = [], panel = [];
  for (let i = 0; i < indices.length; i += 3) {
    const tri = indices.subarray(i, i + 3);
    const isTail = tri.every(k => xyz[3*k] > 0 && xyz[3*k+1] < .845);
    (isTail ? panel : cloth).push(...tri);
  }
  assert.ok(cloth.length && panel.length);
  for (const path of Object.values(manifest.animations)) {
    const fitted = fitLegacyRankPanels(read(path), opening);
    const { template } = prepareCast(fitted, path, 'lead');
    for (const role of ['JQ_Attacker_', 'JQ_Defender_']) {
      const belt = parts(fitted.doc, role + 'Belt');
      assert.deepEqual(parts(template, role + 'Belt'), belt);
      assert.equal(belt.length, 2);
      assert.deepEqual(field(fitted, belt[0].indices), Uint16Array.from(cloth));
      assert.deepEqual(field(fitted, belt[1].indices), Uint16Array.from(panel));
      const material = part => fitted.doc.materials[part.material];
      assert.equal(material(belt[0]).name, role + 'Belt');
      assert.equal(material(belt[1]).name, role + 'RankPanel');
      assert.deepEqual(material(belt[1]).pbrMetallicRoughness.baseColorFactor, [...new Color(0x121212).toArray(), 1]);
      for (let i = 1; i <= 4; i++) {
        const [face, edge] = parts(template, role + 'BeltStripe_' + i);
        assert.deepEqual(face.attributes, edge.attributes);
        assert.equal(material(face).name, role + 'RankTape');
        assert.equal(material(edge).name, role + 'BeltStripe');
        assert.equal(field(fitted, face.indices).length, 12);
        assert.equal(field(fitted, edge.indices).length, 24);
      }
    }
  }
});
