import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { AnimationMixer, LoopOnce, MathUtils, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { fitOpeningHair } from '../src/animation/openingHair.js';
import { jsonGlb, unpackGlb } from '../tools/animation_cast_models.mjs';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };

const load = key => gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + assets[key], import.meta.url)));

function checkHair(mesh, portrait = false) {
  const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
  let responsive = false;
  for (let i = 0; i < position.count; i++) {
    const r = Math.max((1.642 - position.getY(i)) / .063,
      Math.hypot(position.getX(i) / .0955, (position.getY(i) - 1.642) / .1245,
        (position.getZ(i) + .332) / .113));
    let w = Math.min(1, (1 - 1 / Math.max(1, r)) / (portrait ? .72 : .85));
    if (portrait) {
      const fringe = MathUtils.smoothstep(position.getZ(i), -.272, -.192)
        * MathUtils.smoothstep(position.getY(i), 1.602, 1.662);
      w += .07 * (1 - w) * fringe;
      assert.ok(position.getY(i) >= 1.462 - 1e-6);
      assert.ok(position.getZ(i) >= -.479 - 1e-6);
    }
    assert.equal(skinIndex.getX(i), 54);
    assert.equal(skinIndex.getY(i), 0);
    assert.ok(Math.abs(skinWeight.getX(i) - (1-w)) < 1e-6);
    assert.ok(Math.abs(skinWeight.getY(i) - w) < 1e-6);
    responsive ||= w > 0;
  }
  assert.ok(responsive, mesh.name);
}

const opening = 'orbit/straight-arm-lock-opening.glb';
function loadModel(path) {
  const { doc, bytes, offset } = unpackGlb(readFileSync(new URL('../public/assets/' + path, import.meta.url)));
  // Let Three.js load the shipped skeleton and clips without a browser image decoder.
  delete doc.images;
  delete doc.textures;
  doc.materials = doc.materials.map(({ name }) => ({ name }));
  const glb = Buffer.concat([jsonGlb(doc), bytes.subarray(offset - 8)]);
  glb.writeUInt32LE(glb.length, 8);
  return new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength), '');
}

test('selected hair follows its own scalp and leaves the rival’s neck and hair untouched', async () => {
  for (const role of ['Upper', 'Lower']) {
    const { scene } = await loadModel(opening);
    const { skeleton } = scene.getObjectByName(role + 'Body');
    const rival = scene.getObjectByName((role === 'Upper' ? 'Lower' : 'Upper') + 'Body');
    const previous = rival.geometry.attributes.position.array.slice();
    const head = (await loadModel('unreal-athlete/animated-heads/tuya.glb')).scene.children[0];
    const [face, card] = head.children;
    const skin = face.geometry.attributes.position;
    const crown = card.geometry.attributes.position;
    let top = 0;
    for (let i = 1; i < crown.count; i++) if (crown.getY(i) > crown.getY(top)) top = i;
    const original = new Vector3().fromBufferAttribute(crown, top);
    head.name = 'SelectedFighterHead';
    skeleton.bones[54].add(head);
    fitOpeningHair(scene);
    assert.deepEqual(head.children, [face]);
    assert.deepEqual(rival.geometry.attributes.position.array, previous);
    const rim = face.geometry.attributes.position;
    let tucked = false;
    for (let i = 0; i < skin.count; i++) {
      assert.equal(rim.getY(i), skin.getY(i));
      if (skin.getY(i) >= -.015 || skin.getZ(i) >= .055) {
        assert.equal(rim.getX(i), skin.getX(i));
        assert.equal(rim.getZ(i), skin.getZ(i));
      } else tucked ||= rim.getZ(i) > skin.getZ(i);
    }
    assert.ok(tucked);
    const hair = scene.children.find(node => node.material === card.material);
    assert.equal(hair.skeleton, skeleton);
    const bind = new Vector3().fromBufferAttribute(hair.geometry.attributes.position, top);
    assert.ok(bind.applyMatrix4(skeleton.boneInverses[54]).distanceTo(original) < 1e-6);
    checkHair(hair, true);
  }
});

test('the orbit view matches the mounted hair, collar, knees, arms and finger grips for both athletes', async () => {
  const { scene, animations } = await loadModel(opening);
  const mixer = new AnimationMixer(scene);
  const action = mixer.clipAction(animations[0]).setLoop(LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
  const pants = load('pants');
  const motion = load('take-straight-armlock-mount');
  const frames = motion.readUInt32LE(8), stride = motion.readUInt32LE(24);
  const joints = [24, 28, 59, 48, 52, 64];
  const fingers = [];
  const players = ['Upper', 'Lower'].map(role => scene.getObjectByName(role + 'GiPantsMesh'));
  const jacket = load('jacket');
  for (const role of ['Upper', 'Lower']) {
    for (const cut of ['Crew', 'Slick']) checkHair(scene.getObjectByName(role + cut));
    const { position, skinIndex, skinWeight } = scene.getObjectByName(role + 'GiJacket').geometry.attributes;
    // Both inner lips and the two seams should land on the same chest
    // landmarks when returning from the orbit view to the technique.
    for (const i of [3443, 3465, 3478, 3756, 3786, 3798]) {
      const at = 8 + 52 * i;
      for (const [k, axis] of [0, 2, 1].entries()) {
        assert.ok(Math.abs(100 * position.getComponent(i, axis) - jacket.readFloatLE(at + k * 4)) < .001);
      }
      for (let k = 0; k < 4; k++) {
        assert.equal(skinIndex.getComponent(i, k), jacket.readUInt16LE(at + 28 + k * 2));
        assert.ok(Math.abs(skinWeight.getComponent(i, k) - jacket.readFloatLE(at + 36 + k * 4)) < 1e-5);
      }
    }
  }
  for (const { geometry, skeleton } of players) {
    const root = skeleton.bones[1].parent;
    assert.match(root.name, /_root$/);
    const mount = skeleton.bones[0].parent;
    assert.equal(mount.name.endsWith('_hair_basis') ? mount.parent : mount, skeleton.bones[54]);
    const { skinIndex, skinWeight } = geometry.attributes;
    assert.equal(skinIndex.count, pants.readUInt32LE(0));
    const used = new Set();
    for (let i = 0; i < skinIndex.count; i++) {
      const at = 8 + 52 * i;
      for (let k = 0; k < 4; k++) {
        const weight = skinWeight.getComponent(i, k);
        assert.ok(Math.abs(weight - pants.readFloatLE(at + 36 + k * 4)) < 1e-5);
        if (weight > 0) {
          const slot = skinIndex.getComponent(i, k);
          assert.equal(slot, pants.readUInt16LE(at + 28 + k * 2));
          used.add(slot);
        }
      }
    }
    for (const slot of joints) {
      assert.ok(used.has(slot));
      assert.equal(skeleton.bones[slot].parent, root, 'independent of fitted hands, feet and hair');
    }
    // A fitted hand scales around the wrist. All three links of each
    // digit must stay attached, with no independent stretch between keys.
    for (const wrist of [8, 32]) for (const first of [1, 5, 9, 13, 17]) {
      for (let link = 0; link < 3; link++) {
        const slot = wrist + first + link;
        const bone = skeleton.bones[slot];
        assert.equal(bone.parent, skeleton.bones[link ? slot - 1 : wrist], bone.name);
        fingers.push(bone);
      }
    }
  }
  const times = animations[0].tracks[0].times;
  assert.equal(times.length, 80);
  for (const [frame, time] of times.entries()) {
    assert.ok(Math.abs(time - frame / 24) < 1e-6);
    mixer.setTime(time);
    scene.updateMatrixWorld(true);
    for (const bone of fingers) {
      assert.ok(bone.scale.toArray().every(v => Math.abs(v - 1) < 1e-6), bone.name);
    }
    for (const [actor, { skeleton }] of players.entries()) {
      skeleton.update();
      assert.equal(skeleton.bones.length, 65);
      for (let slot = 0; slot < skeleton.bones.length; slot++) {
        const at = 104 + 16 * frames + 48 * (frame * stride + actor * 65 + slot);
        // Unreal uses row-major Z-up centimetres, Three uses column-major Y-up metres.
        const axes = [0, 2, 1, 3];
        for (let row = 0; row < 3; row++) for (let col = 0; col < 4; col++) {
          const expected = motion.readFloatLE(at + row * 16 + col * 4) / (col === 3 ? 100 : 1);
          const actual = skeleton.boneMatrices[16 * slot + 4 * axes[col] + axes[row]];
          assert.ok(Math.abs(actual - expected) < 1e-5, `frame ${frame} actor ${actor} joint ${slot}`);
        }
      }
    }
  }
});
