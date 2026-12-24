import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Box3, Matrix4, Quaternion, Vector3 } from 'three';
import { fitLegacyCuffs, fitLegacyElbows, fitLegacyKnees, prepareCast, unpackGlb } from '../tools/animation_cast_models.mjs';
import { readPairedPose } from '../tools/readPairedPose.mjs';
import manifest from '../public/animations/bjj/manifest.json' with { type: 'json' };

const read = path => unpackGlb(readFileSync(new URL('../public' + path, import.meta.url)));
function view({ doc, bytes, offset }, id) {
  const v = doc.bufferViews[id], start = offset + (v.byteOffset || 0);
  return bytes.subarray(start, start + v.byteLength);
}

function part(model, name) {
  const { doc } = model;
  const node = doc.nodes.find(n => n.name === name), p = doc.meshes[node.mesh].primitives[0];
  function array(id) {
    const a = doc.accessors[id], bytes = view(model, a.bufferView);
    const Type = { 5121: Uint8Array, 5123: Uint16Array, 5126: Float32Array }[a.componentType];
    return new Type(bytes.buffer, bytes.byteOffset, bytes.length / Type.BYTES_PER_ELEMENT);
  }
  const skin = doc.skins[node.skin], pose = array(skin.inverseBindMatrices);
  const helper = skin.joints.map(id => {
    const name = doc.nodes[id].name;
    return name.endsWith('_cuff') ? skin.joints.findIndex(j => doc.nodes[j].name + '_cuff' === name) : -1;
  });
  const streams = Object.fromEntries(Object.entries(p.attributes).map(([name,id]) => [name,array(id)]));
  return { ...streams, helper, triangles:array(p.indices), bounds:doc.accessors[p.attributes.POSITION],
    spine:new Matrix4().fromArray(pose, 4 * 16) };
}

function checkTurns(model, move) {
  const { doc } = model;
  const turns = doc.skins.flatMap(skin => skin.joints.flatMap((id,i) => {
    const name = doc.nodes[id].name;
    if (!name.endsWith('_cuff')) return [];
    const tip = skin.joints.findIndex(j => doc.nodes[j].name + '_cuff' === name);
    const bytes = view(model,doc.accessors[skin.inverseBindMatrices].bufferView);
    const bind = new Float32Array(bytes.buffer,bytes.byteOffset,bytes.length/4);
    return [[tip-1,i,tip].map(k => ({node:skin.joints[k],bind:new Matrix4().fromArray(bind,k*16)}))];
  }));
  // These clips fold a wrist or ankle far enough to flatten a two-bone blend.
  if (['double_leg','trap_roll_escape','rear_naked_choke','triangle_choke'].includes(move)) {
    assert.ok(turns.length, move + ' missing midpoint turn');
  }
  if (!turns.length) return;
  const previous = new Map();
  const clip = readPairedPose(model.bytes);
  for (const time of clip.times) {
    const world = clip.sample(time);
    for (const chain of turns) {
      const [a,mid,b] = chain.map(({node,bind}) =>
        new Quaternion().setFromRotationMatrix(new Matrix4().extractRotation(world[node].clone().multiply(bind))).normalize());
      const local = a.clone().invert().multiply(mid);
      if (previous.has(chain)) assert.ok(local.angleTo(previous.get(chain)) < Math.PI/4, move + ' discontinuity');
      previous.set(chain,local);
      assert.ok(a.slerp(b,.5).angleTo(mid) < 1e-4, move + ' turn');
      const pos = i => new Vector3().setFromMatrixPosition(world[chain[i].node]);
      assert.ok(pos(1).distanceTo(pos(2)) < 1e-5, move + ' pivot');
    }
  }
}

// Each clip binds its legs in a different orientation. Measure both sides
// back in the same Y-up frame and check that the hem stays as open as the
// outer cloth immediately above the lining.
function checkTrouserHems(positions, toOpening, label) {
  const p = new Vector3();
  for (const side of [-1, 1]) {
    const rim = new Box3(), shin = new Box3();
    let instep = Infinity;
    for (let i = 0; i < positions.length; i += 3) {
      p.fromArray(positions, i).applyMatrix4(toOpening);
      if (p.x * side <= 0) continue;
      if (p.y < .166) {
        rim.expandByPoint(p);
        if (p.z > -.34) instep = Math.min(instep, p.y);
      }
      if (p.y > .19 && p.y < .24) shin.expandByPoint(p);
    }
    const size = rim.getSize(new Vector3()), above = shin.getSize(new Vector3());
    assert.ok(rim.min.y > .145 && rim.min.y < .16, label + ' hem height');
    const rise = instep - rim.min.y;
    assert.ok(rise > .006 && rise < .016, label + ' instep clearance');
    for (const axis of ['x', 'z']) {
      assert.ok(size[axis] > .165 && size[axis] < .19, label + ' open hem ' + axis);
      assert.ok(Math.abs(size[axis] - above[axis]) < .015, label + ' straight shin ' + axis);
    }
  }
}

test('legacy wrists and ankles meet their lined cuffs without moving the grips, feet or other bends', () => {
  const opening = read('/assets/orbit/straight-arm-lock-opening.glb');
  const point = new Vector3(), expected = new Vector3(), tangent = new Vector3();
  for (const [move,path] of Object.entries(manifest.animations)) {
    const before = read(path);
    fitLegacyElbows(before);
    fitLegacyKnees(before);
    const model = fitLegacyCuffs(before, opening), { doc } = model;
    assert.equal(doc.buffers[0].byteLength, model.bytes.length - model.offset);
    const originalAnimation = before.doc.animations[0];
    for (const key of ['channels','samplers']) {
      assert.deepEqual(doc.animations[0][key].slice(0,originalAnimation[key].length),originalAnimation[key]);
    }
    assert.deepEqual(doc.materials, before.doc.materials);
    for (const image of doc.images) assert.ok(view(before,image.bufferView).equals(view(model,image.bufferView)),move);
    for (const { input,output } of originalAnimation.samplers) for (const id of [input,output]) {
      const slot = doc.accessors[id].bufferView;
      assert.ok(view(before,slot).equals(view(model,slot)),move);
    }
    checkTurns(model,move);
    for (const name of ['Body','GiJacket','GiPantsMesh']) {
      const ref = part(opening,'Upper' + name);
      for (const role of ['JQ_Attacker_', 'JQ_Defender_']) {
        const label = move + '/' + role + name;
        const original = part(before,role + name), g = part(model,role + name);
        const bind = g.spine.clone().invert().multiply(ref.spine);
        if (name === 'GiPantsMesh') checkTrouserHems(g.POSITION, bind.clone().invert(), label);
        const bounds = new Box3();
        assert.equal(g.POSITION.length,ref.POSITION.length,label);
        assert.deepEqual(g.triangles,ref.triangles,label);
        assert.deepEqual(g.TEXCOORD_0,ref.TEXCOORD_0,label);
        assert.deepEqual(g.COLOR_0,ref.COLOR_0,label);
        assert.ok(g.COLOR_0.some(c => c < 240),label);
        if (name === 'Body') {
          assert.ok(g.POSITION.length > original.POSITION.length + 3000,label);
          for (const [id,tip] of g.helper.entries()) {
            if (tip !== -1) assert.ok(g.JOINTS_0.includes(id),label + ' unused midpoint');
          }
        }
        for (let i = 0; i < g.POSITION.length / 3; i++) {
          bounds.expandByPoint(point.fromArray(g.POSITION,i*3));
          expected.fromArray(ref.POSITION,i*3);
          const x = Math.abs(expected.x), y = expected.y;
          // Check all four openings, including every vertex on the extended rings.
          const joint = i*3 >= original.POSITION.length || (x > .50 && x < .75) || (y > .01 && y < .27);
          if (!joint) {
            if (!point.equals(expected.fromArray(original.POSITION,i*3))) assert.fail(label + ' moved outside cuff');
            for (let k = 4*i; k < 4*i+4; k++) {
              if (g.JOINTS_0[k] !== original.JOINTS_0[k] || g.WEIGHTS_0[k] !== original.WEIGHTS_0[k]) {
                assert.fail(label + ' changed another joint');
              }
            }
            continue;
          }
          if (point.distanceTo(expected.applyMatrix4(bind)) > 2e-6) assert.fail(label + ' cuff position');
          expected.fromArray(ref.NORMAL,i*3).transformDirection(bind);
          point.fromArray(g.NORMAL,i*3);
          tangent.fromArray(g.TANGENT,i*4);
          if (point.distanceTo(expected) > 1e-5 || Math.abs(tangent.length()-1) + Math.abs(point.dot(tangent)) > 1e-5) {
            assert.fail(label + ' cuff shading');
          }
          if (name !== 'Body') {
            const lower = x > .50 ? (ref.POSITION[i*3] > 0 ? 7 : 31) : (ref.POSITION[i*3] > 0 ? 56 : 61);
            if ((x > .56 || y < .24) && (g.JOINTS_0[i*4] !== lower || g.WEIGHTS_0[i*4] !== 1)) {
              assert.fail(label + ' a hand or foot pulls the rim');
            }
            continue;
          }
          // A halfway turn contributes equally to the two original bones.
          for (let k = 4*i; k < 4*i+4; k++) {
            if (!ref.WEIGHTS_0[k]) continue;
            let mass = 0;
            const expectedBone = ref.JOINTS_0[k];
            for (let j = 4*i; j < 4*i+4; j++) {
              const bone = g.JOINTS_0[j], tip = g.helper[bone];
              if (bone === expectedBone) mass += g.WEIGHTS_0[j];
              if (tip === expectedBone || tip - 1 === expectedBone) mass += .5 * g.WEIGHTS_0[j];
            }
            if (Math.abs(ref.WEIGHTS_0[k]-mass) > 1e-6) assert.fail(label + ' wrist or ankle weight');
          }
        }
        assert.deepEqual(bounds.min.toArray(),g.bounds.min,label);
        assert.deepEqual(bounds.max.toArray(),g.bounds.max,label);
      }
    }
    // A custom face trims only the head. Keep the new final ring on the fitted body.
    for (const role of ['lead','other']) {
      const { template, collar } = prepareCast(model,path,role,false,[role]);
      const body = template.nodes.find(n => n.name === (role === 'lead' ? 'JQ_Attacker_Body' : 'JQ_Defender_Body'));
      const p = template.meshes[body.mesh].primitives[0], a = template.accessors[p.indices];
      const indices = new Uint16Array(collar.buffer,collar.byteOffset + template.bufferViews[a.bufferView].byteOffset,a.count);
      assert.ok(indices.includes(template.accessors[p.attributes.POSITION].count-1),move);
    }
  }
});
