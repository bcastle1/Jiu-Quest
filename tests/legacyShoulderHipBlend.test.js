import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Box3, Matrix4, Vector3 } from 'three';
import { fitLegacyCollars, fitLegacyElbows, fitLegacyKnees, fitLegacyShouldersAndHips,
  fitLegacyUpperArms, unpackGlb } from '../tools/animation_cast_models.mjs';
import manifest from '../public/animations/bjj/manifest.json' with { type: 'json' };

function garment({ bytes, doc, offset }, name) {
  const node = doc.nodes.find(n => n.name === name);
  const part = doc.meshes[node.mesh].primitives[0];
  function array(index) {
    const a = doc.accessors[index], view = doc.bufferViews[a.bufferView];
    const Type = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[a.componentType];
    const start = bytes.byteOffset + offset + (a.byteOffset || 0) + (view.byteOffset || 0);
    assert.equal(view.byteStride, undefined);
    return new Type(bytes.buffer, start, view.byteLength / Type.BYTES_PER_ELEMENT);
  }
  const fields = Object.fromEntries(Object.entries(part.attributes).map(([key,id]) => [key,array(id)]));
  const bind = array(doc.skins[node.skin].inverseBindMatrices);
  return { ...fields, triangles: array(part.indices), bounds: doc.accessors[part.attributes.POSITION],
    spine: new Matrix4().fromArray(bind, 4 * 16) };
}

test('both legacy athletes blend across the shoulder, hem and inside leg seams', () => {
  const opening = unpackGlb(readFileSync(new URL('../public/assets/orbit/straight-arm-lock-opening.glb', import.meta.url)));
  const p = new Vector3(), q = new Vector3(), expected = new Vector3();
  for (const [move, path] of Object.entries(manifest.animations)) {
    const raw = unpackGlb(readFileSync(new URL('../public' + path, import.meta.url)));
    const collar = fitLegacyCollars(unpackGlb(Buffer.from(raw.bytes)), opening);
    const source = fitLegacyUpperArms(collar, opening);
    const fitted = fitLegacyShouldersAndHips(unpackGlb(Buffer.from(source.bytes)), opening);
    for (const model of [source, fitted]) {
      fitLegacyElbows(model);
      fitLegacyKnees(model);
    }
    for (const name of ['GiJacket', 'GiPantsMesh']) {
      const ref = garment(opening, 'Upper' + name);
      for (const role of ['JQ_Attacker_', 'JQ_Defender_']) {
        const label = move + ' ' + role + name;
        const initial = garment(raw, role + name);
        const original = garment(source, role + name);
        const g = garment(fitted, role + name);
        const bind = g.spine.clone().invert().multiply(ref.spine);
        const bounds = new Box3();
        const count = g.POSITION.length / 3;
        const left = new Float32Array(count), right = new Float32Array(count);
        const collar = new Uint8Array(count);
        let shoulder = 0, shaped = 0, seat = 0;
        for (let i = 0; i < count; i++) {
          const x = Math.abs(ref.POSITION[3*i]), y = ref.POSITION[3*i+1], z = ref.POSITION[3*i+2];
          const arm = name === 'GiJacket' && y > 1.21 && x < .33;
          const hip = y >= .69 && y <= .962;
          // The buried sleeve extends behind both lapels. The lapels retain
          // their original normals while the sleeve normals were blended.
          p.fromArray(g.NORMAL,3*i);
          const turned = p.distanceTo(q.fromArray(initial.NORMAL,3*i)) > 1e-5;
          collar[i] = arm && x < .12 && y > 1.28 && z > -.39 && !turned;
          const fixed = (!arm && !hip) || collar[i];
          let sum = 0;
          for (let k = 4*i; k < 4*i + 4; k++) {
            const j = g.JOINTS_0[k], w = g.WEIGHTS_0[k];
            if (fixed && (j !== original.JOINTS_0[k] || w !== original.WEIGHTS_0[k])) {
              assert.fail(label + ' changed an existing limb fit');
            }
            // Compare by bone, since Unity orders the four influences by weight.
            if (!fixed && w > 0) {
              let match = 0;
              for (let slot = 4*i; slot < 4*i+4; slot++) {
                if (ref.JOINTS_0[slot] === j) match += ref.WEIGHTS_0[slot];
              }
              if (Math.abs(match - w) > 1e-6) assert.fail(label + ' opening weight mismatch at vertex ' + i);
            }
            if (j === (y > 1.21 ? 6 : 55)) left[i] += w;
            if (j === (y > 1.21 ? 30 : 60)) right[i] += w;
            sum += w;
          }
          if (!(Math.abs(sum-1) < 1e-5)) assert.fail(label + ' unnormalized skin');
          if (arm) {
            expected.fromArray(ref.NORMAL,3*i).transformDirection(bind);
            if (p.distanceTo(expected) > 1e-5) assert.fail(label + ' opening normal mismatch at vertex ' + i);
          }
          if (arm && turned) {
            q.fromArray(g.TANGENT,4*i);
            assert.ok(Math.abs(p.length()-1) < 1e-5 && Math.abs(q.length()-1) < 1e-5 && Math.abs(p.dot(q)) < 1e-5, label);
            assert.equal(g.TANGENT[4*i+3], original.TANGENT[4*i+3]);
            shoulder++;
            if (p.equals(q.fromArray(original.NORMAL,3*i))) shaped++;
          }
          bounds.expandByPoint(p.fromArray(g.POSITION,3*i));
          const delta = p.distanceTo(q.fromArray(original.POSITION,3*i));
          if (arm || (name === 'GiPantsMesh' && y > .74 && y < 1.04)) {
            expected.fromArray(ref.POSITION,3*i).applyMatrix4(bind);
            if (p.distanceTo(expected) > 2e-6) assert.fail(label + ' opening position mismatch at vertex ' + i);
          }
          if (delta > 0) {
            assert.ok(name === 'GiPantsMesh' && y > .74 && y < 1.04 && delta < .012, label);
            seat++;
          }
        }
        assert.deepEqual(bounds.min.toArray(), g.bounds.min, label);
        assert.deepEqual(bounds.max.toArray(), g.bounds.max, label);
        if (name === 'GiJacket') {
          assert.ok(shoulder > 3000 && shaped > 1000 && !seat, label);
          assert.deepEqual(g.bounds, original.bounds, label);
        } else assert.ok(seat > 500 && !shoulder, label);
        // Abrupt switches on short edges used to pull the hem across the hip
        // and leave a pointed fold at the armpit.
        for (let i = 0; i < g.triangles.length; i += 3) {
          for (let k = 0; k < 3; k++) {
            const a = g.triangles[i+k], b = g.triangles[i+(k+1)%3];
            if (collar[a] && collar[b]) continue; // Both ends checked byte-for-byte above.
            if (p.fromArray(g.POSITION,3*a).distanceToSquared(q.fromArray(g.POSITION,3*b)) >= .0001) continue;
            const limit = ref.POSITION[3*a+1] > 1.21 ? .10 : .06;
            if (Math.max(Math.abs(left[a]-left[b]), Math.abs(right[a]-right[b])) > limit) {
              assert.fail(label + ' weight jump at edge ' + a + '/' + b);
            }
          }
        }
      }
    }
  }
});
