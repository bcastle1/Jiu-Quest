import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Box3, Matrix4, Vector3 } from 'three';
import { fitLegacyUpperArms, unpackGlb } from '../tools/animation_cast_models.mjs';
import manifest from '../public/animations/bjj/manifest.json' with { type: 'json' };

function floats({ doc, bytes, offset }, index) {
  const a = doc.accessors[index], view = doc.bufferViews[a.bufferView];
  assert.equal(a.componentType, 5126);
  assert.equal(view.byteStride, undefined);
  return new Float32Array(bytes.buffer, bytes.byteOffset + offset + (view.byteOffset || 0) +
    (a.byteOffset || 0), a.count * { VEC3:3, VEC4:4, MAT4:16 }[a.type]);
}

test('both legacy athletes retain the sleeve folds through the elbow without changing cuffs or grips', () => {
  const opening = unpackGlb(readFileSync(new URL('../public/assets/orbit/straight-arm-lock-opening.glb', import.meta.url)));
  const jacket = opening.doc.nodes.find(n => n.name === 'UpperGiJacket');
  const ref = opening.doc.meshes[jacket.mesh].primitives[0].attributes;
  const refPos = floats(opening,ref.POSITION), refNormals = floats(opening,ref.NORMAL);
  const refTangents = floats(opening,ref.TANGENT);
  const refBind = floats(opening,opening.doc.skins[jacket.skin].inverseBindMatrices);
  for (const [move, path] of Object.entries(manifest.animations)) {
    const original = unpackGlb(readFileSync(new URL('../public' + path, import.meta.url)));
    const copy = unpackGlb(Buffer.from(original.bytes));
    const model = fitLegacyUpperArms(copy, opening), { doc } = model;
    for (const role of ['JQ_Attacker', 'JQ_Defender']) {
      const label = move + '/' + role;
      const node = doc.nodes.find(n => n.name === role + '_GiJacket');
      const { POSITION, NORMAL, TANGENT } = doc.meshes[node.mesh].primitives[0].attributes;
      const p = floats(model, POSITION), before = floats(original, POSITION);
      const normals = floats(model, NORMAL), tangents = floats(model, TANGENT);
      const oldNormals = floats(original, NORMAL), oldTangents = floats(original, TANGENT);
      const skin = doc.skins[node.skin], bind = floats(model, skin.inverseBindMatrices);
      // Both armatures bind the upper spine at joint 4.
      const fromOpening = new Matrix4().fromArray(bind,4*16).invert().multiply(new Matrix4().fromArray(refBind,4*16));
      function origin(name) {
        const j = skin.joints.findIndex(id => doc.nodes[id].name === name);
        return new Vector3().setFromMatrixPosition(new Matrix4().fromArray(bind, j*16).invert());
      }
      const left = origin('upperarm_l'), right = origin('upperarm_r');
      const axis = left.clone().sub(right).normalize(), center = left.lerp(right,.5);
      const up = center.clone().sub(origin('pelvis')).normalize();
      const depth = new Vector3().crossVectors(axis,up).normalize();
      const bands = [-.465,-.32,-.245,.245,.32,.465].map(at => ({ at, box:new Box3() }));
      const bounds = new Box3(), point = new Vector3(), old = new Vector3();
      const n = new Vector3(), t = new Vector3(), expected = new Vector3();
      for (let i = 0; i < p.length/3; i++) {
        bounds.expandByPoint(point.fromArray(p,i*3));
        old.fromArray(before,i*3);
        const changed = !old.equals(point);
        const d = Math.abs(refPos[i*3]);
        const elbow = d >= .455 && d < .506;
        n.fromArray(normals,i*3);
        t.fromArray(tangents,i*4);
        assert.equal(tangents[i*4+3],oldTangents[i*4+3],label);
        if (d >= .506) {
          assert.ok(!changed && n.equals(expected.fromArray(oldNormals,i*3)) &&
            t.equals(expected.fromArray(oldTangents,i*4)), label + ' cuff changed');
        } else if (elbow) {
          assert.ok(point.distanceTo(expected.fromArray(refPos,i*3).applyMatrix4(fromOpening)) < 1e-6, label);
          assert.ok(n.distanceTo(expected.fromArray(refNormals,i*3).transformDirection(fromOpening)) < 1e-6, label);
          expected.fromArray(refTangents,i*4).transformDirection(fromOpening).projectOnPlane(n).normalize();
          assert.ok(t.distanceTo(expected) < 1e-6, label + ' elbow tangent');
        }
        point.sub(center);
        const x = point.dot(axis), y = point.dot(up), z = point.dot(depth);
        for (const { at, box } of bands) {
          if (Math.abs(x-at) < .01 && y > -.18) box.expandByPoint(new Vector3(x,y,z));
        }
        if (!changed && !elbow) continue;
        assert.ok(Math.abs(x) > .13 && Math.abs(x) < .506 && y > -.14, label);
        assert.ok(Math.abs(old.sub(center).dot(axis) - x) < 1e-6, label);
        assert.ok(point.distanceTo(old) <= .03, label);
        assert.ok(Math.abs(n.length()-1) + Math.abs(t.length()-1) + Math.abs(n.dot(t)) < 1e-5, label);
      }
      assert.deepEqual(bounds.min.toArray(),doc.accessors[POSITION].min,label);
      assert.deepEqual(bounds.max.toArray(),doc.accessors[POSITION].max,label);
      const sizes = bands.map(({ box }) => box.getSize(new Vector3()));
      for (const [elbow,biceps,shoulder] of [sizes.slice(0,3),sizes.slice(3).reverse()]) {
        for (const k of ['y','z']) {
          assert.ok(elbow[k] > .14 && elbow[k] < biceps[k] && biceps[k] < shoulder[k] &&
            shoulder[k] < 1.18*elbow[k], label + ' upper sleeve proportions');
        }
      }
      for (const id of [POSITION,NORMAL,TANGENT]) floats(model,id).set(floats(original,id));
    }
    // Compare binary payloads independently of the updated JSON bounds.
    assert.ok(model.bytes.subarray(model.offset).equals(original.bytes.subarray(original.offset)),move);
  }
});
