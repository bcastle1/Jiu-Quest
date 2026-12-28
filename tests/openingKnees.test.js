import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { AnimationMixer, Color, Group, LoopOnce, MathUtils, Matrix4, PerspectiveCamera, ShaderLib, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { blendOpeningSkin } from '../src/animation/openingSkin.js';
import { fitOpeningHair } from '../src/animation/openingHair.js';
import { prepareOpeningSleeves } from '../src/animation/openingSleeves.js';
import { jsonGlb, prepareCast, unpackGlb } from '../tools/animation_cast_models.mjs';
import { studyPair } from '../src/unreal/studyCast.js';
import { loadShavedHead } from '../src/unreal/studyPlayer.js';
import { dressOpeningBelt, onRankBar } from '../src/unreal/studyBelt.js';
import { loadState } from '../src/storage.js';
import { midtone } from '../src/unreal/neckShading.js';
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

test('the opening keeps a black panel on both Gus’s striped belt and a new purple belt', async () => {
  const { scene } = await loadModel(opening);
  const [gus, rival] = studyPair(loadState().fighters[0], { belt: 'purple', stripes: 0 });
  dressOpeningBelt(scene, 'Lower', gus);
  dressOpeningBelt(scene, 'Upper', rival);
  for (let i = 1; i <= 4; i++) {
    assert.equal(scene.getObjectByName('LowerBeltStripe_' + i).visible, i <= 2);
    assert.equal(scene.getObjectByName('UpperBeltStripe_' + i).visible, false);
  }
  const { color, position } = scene.getObjectByName('LowerBelt').geometry.attributes;
  const purple = scene.getObjectByName('UpperBelt').geometry.attributes.color;
  let bar = 0, edge = 0;
  for (let i = 0; i < position.count; i += 3) {
    const face = [i, i+1, i+2];
    const below = face.filter(j => position.getX(j) > 0 && position.getY(j) < .845).length;
    if (below === 3) bar++;
    else if (below) edge++;
    for (const j of face) {
      if (below === 3) {
        for (const cloth of [color, purple]) {
          assert.ok(cloth.getX(j) < .02 && cloth.getY(j) < .02 && cloth.getZ(j) < .02);
        }
      } else {
        assert.ok(color.getX(j) > .9);
        assert.ok(purple.getZ(j) > .9 && purple.getY(j) < .1);
      }
    }
  }
  assert.ok(bar > 50 && edge > 0);
});

test('the shared study belt always carries its own untinted black panel under the four tape slots', () => {
  const belt = load('belt');
  const start = 8 + 52 * belt.readUInt32LE(0);
  let panel = 0, edge = 0;
  for (let i = start; i < belt.length; i += 12) {
    const face = [i, i+4, i+8].map(j => 8 + 52 * belt.readUInt32LE(j));
    const below = face.filter(p => onRankBar(belt.readFloatLE(p), belt.readFloatLE(p+8))).length;
    if (below === 3) panel++;
    else if (below) edge++;
    for (const p of face) {
      if (below === 3) assert.deepEqual([...belt.subarray(p+24, p+28)], [18, 18, 18, 254]);
      else {
        assert.equal(belt[p+27], 255, 'every corner of a cloth face takes the rank color');
        assert.ok(belt[p+24] > 90, 'no baked black left on the cloth edge');
      }
    }
  }
  assert.ok(panel > 50 && edge > 0);
  for (let stripe = 1; stripe <= 4; stripe++) {
    const tape = load('stripe-' + stripe);
    for (let i = 0; i < tape.readUInt32LE(0); i++) {
      const p = 8 + 52*i;
      assert.ok(onRankBar(tape.readFloatLE(p), tape.readFloatLE(p+8)));
    }
  }
});

test('the orbit uses the study scalp, eyes, beard and pigment on either moving skeleton', async t => {
  t.mock.method(globalThis, 'fetch', async path => new Response(readFileSync(new URL('../public' + path, import.meta.url))));
  const source = unpackGlb(readFileSync(new URL('../public/assets/' + opening, import.meta.url)));
  const lead = prepareCast(source, '/source.glb', 'lead', true);
  const other = prepareCast(source, '/source.glb', 'other', true);
  assert.deepEqual(lead.collar, other.collar, 'both bodies share the same head cut');
  const sample = { look: 'unreal', athleteHair: 'shaved', athleteHairStyled: true };
  const pair = studyPair(
    { ...sample, athleteFace: 'omari', athleteSkinTone: '#f1c6a8', athleteFacialHair: 'goatee' },
    { ...sample, athleteFace: 'bruce', athleteSkinTone: '#120805' },
  );
  const tones = pair.map(look => '#' + look.split('.')[6]);
  const geometry = await Promise.all(pair.map(loadShavedHead));
  for (const [reversed, first, second] of [[false, true, true], [true, true, false], [true, false, true]]) {
    const { scene, animations } = await loadModel(opening);
    const player = scene.getObjectByName(reversed ? 'LowerBody' : 'UpperBody');
    const rival = scene.getObjectByName(reversed ? 'UpperBody' : 'LowerBody');
    const whole = rival.geometry.index.count;
    player.geometry = player.geometry.clone();
    const Index = player.geometry.index.array.constructor;
    player.geometry.setIndex(Array.from(new Index(lead.collar.buffer, lead.collar.byteOffset, lead.collar.length / Index.BYTES_PER_ELEMENT)));
    const head = (await loadModel('unreal-athlete/animated-heads/omari.glb')).scene.children[0];
    head.name = 'SelectedFighterHead';
    player.skeleton.bones[54].add(head);
    const portraits = fitOpeningHair(scene, [first && geometry[0], second && geometry[1]]);
    blendOpeningSkin(scene, reversed, ...tones, '#7f4f30', portraits);
    assert.equal(head.visible, !first);
    assert.equal(rival.geometry.index.count, second ? player.geometry.index.count : whole);
    for (const part of ['Crew', 'Slick', 'Eyes', 'Brows']) {
      assert.equal(scene.getObjectByName((reversed ? 'Upper' : 'Lower') + part).visible, !second);
    }
    const mixer = new AnimationMixer(scene);
    mixer.clipAction(animations[0]).play();
    for (const [i, body] of [player, rival].entries()) {
      const skin = new Color('#d9a285').multiply(body.material.color);
      assert.equal(skin.getHex(), midtone(tones[i]).getHex());
      if (!(i === 0 ? first : second)) continue;
      const portrait = portraits[i];
      assert.equal(portrait.geometry, geometry[i]);
      assert.equal(portrait.material.vertexColors, true);
      assert.equal(portrait.skeleton, body.skeleton);
      const shader = { ...ShaderLib.standard, uniforms: {} };
      portrait.material.onBeforeCompile(shader);
      assert.equal(shader.uniforms.neckTone.value.getHex(), skin.getHex());
      const { position } = portrait.geometry.attributes;
      let apex = 0;
      for (let v = 1; v < position.count; v++) if (position.getY(v) > position.getY(apex)) apex = v;
      for (const time of [0, .8, 2.6]) {
        mixer.setTime(time);
        scene.updateMatrixWorld(true);
        const expected = new Vector3().fromBufferAttribute(position, apex).applyMatrix4(body.skeleton.bones[54].matrixWorld);
        const actual = portrait.getVertexPosition(apex, new Vector3()).applyMatrix4(portrait.matrixWorld);
        assert.ok(actual.distanceTo(expected) < 1e-6);
      }
    }
  }
});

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
    const [portrait] = head.children;
    assert.equal(portrait.isSkinnedMesh, true);
    assert.equal(portrait.skeleton, skeleton);
    assert.equal(portrait.material, face.material);
    assert.equal(head.children.length, 1);
    assert.deepEqual(rival.geometry.attributes.position.array, previous);
    const rim = portrait.geometry.attributes.position;
    assert.notEqual(rim, skin);
    assert.ok(rim.count > skin.count);
    for (let i = 0; i < skin.count; i++) {
      // The facial features remain fixed to the skull.
      if (skin.getZ(i) < .055 || skin.getY(i) >= .086 || skin.getY(i) < -.051) continue;
      assert.equal(rim.getX(i), skin.getX(i));
      assert.equal(rim.getY(i), skin.getY(i));
      assert.equal(rim.getZ(i), skin.getZ(i));
    }
    const hair = scene.children.find(node => node.material === card.material);
    assert.equal(hair.skeleton, skeleton);
    const bind = new Vector3().fromBufferAttribute(hair.geometry.attributes.position, top);
    assert.ok(bind.applyMatrix4(skeleton.boneInverses[54]).distanceTo(original) < 1e-6);
    checkHair(hair, true);
  }
});

test('the jaw closes beneath the chin and the nape follows the collar for every portrait and role', async () => {
  const ids = Object.keys(assets).filter(name => name.startsWith('face-'));
  assert.equal(ids.length, 19);
  for (const role of ['Upper', 'Lower']) {
    const { scene, animations } = await loadModel(opening);
    const body = scene.getObjectByName(role + 'Body');
    const original = body.geometry;
    const mixer = new AnimationMixer(scene);
    const action = mixer.clipAction(animations[0]).setLoop(LoopOnce, 1);
    action.clampWhenFinished = true;
    const point = new Vector3();
    for (const id of ids) {
      action.reset().play();
      const { scene: source } = await loadModel('unreal-athlete/animated-heads/' + id.slice(5) + '.glb');
      const head = new Group();
      head.name = 'SelectedFighterHead';
      head.add(source.getObjectByProperty('isMesh', true));
      body.skeleton.bones[54].add(head);
      fitOpeningHair(scene);
      const portrait = head.children[0];
      const { position, skinWeight, normal } = portrait.geometry.attributes;
      const faces = portrait.geometry.index.array;
      const open = new Set();
      for (let i = 0; i < faces.length; i++) {
        const a = faces[i], b = faces[i % 3 === 2 ? i-2 : i+1];
        if (position.getY(a) > -.060 || position.getY(b) > -.060 || position.getZ(a) < .045 || position.getZ(b) < .045) continue;
        if (!open.delete(b * position.count + a)) open.add(a * position.count + b);
      }
      assert.equal(open.size, 0, id + ' has a continuous underside from chin to throat');
      const nape = [];
      for (let i = 0; i < position.count; i++) {
        if (Math.abs(position.getX(i)) > .022 || position.getY(i) >= -.048 || position.getZ(i) > -.02) continue;
        nape.push(i);
        assert.ok(position.getZ(i) > -.068, id + ' has no projecting back rim');
        assert.ok(Math.abs(skinWeight.getX(i) + skinWeight.getY(i) + skinWeight.getZ(i) - 1) < 1e-5);
        assert.ok(point.fromBufferAttribute(normal, i).length() > .99);
      }
      assert.ok(nape.length > 20, id + ' has enough points around the neck curve');
      const rim = nape.reduce((a,b) => position.getY(a) < position.getY(b) ? a : b);
      assert.ok(position.getY(rim) < -.065 && skinWeight.getZ(rim) > .24, id + ' reaches the upper spine');
      const offsets = [];
      for (const time of animations[0].tracks[0].times) {
        mixer.setTime(time);
        scene.updateMatrixWorld(true);
        offsets.push(portrait.getVertexPosition(rim, point).z);
      }
      assert.ok(Math.max(...offsets) - Math.min(...offsets) > .01, id + ' follows the neck as the head turns');
      head.removeFromParent();
      body.geometry = original;
    }
  }
});

test('the opening keeps both players’ sleeves on opposite sides of each elbow crease, including between keys', async () => {
  const { scene, animations } = await loadModel(opening);
  const mixer = new AnimationMixer(scene);
  mixer.clipAction(animations[0]).play();
  const jackets = ['Upper', 'Lower'].map(role => scene.getObjectByName(role + 'GiJacket'));
  const originals = jackets.map(mesh => mesh.clone());
  const update = prepareOpeningSleeves(scene);
  const repaired = new Set();
  const point = new Vector3(), normal = new Vector3();
  for (const frame of [0, 7.5, 28, 57.5, 76, 0]) {
    mixer.setTime(frame / 24);
    update();
    for (const [actor, mesh] of jackets.entries()) {
      const original = originals[actor];
      const rest = original.geometry.attributes.position;
      const surface = mesh.geometry.clone();
      surface.computeVertexNormals();
      for (const i of [3443, 3465, 3478, 3756, 3786, 3798]) {
        assert.deepEqual(mesh.getVertexPosition(i, point), original.getVertexPosition(i, normal));
      }
      for (const [side, joint] of [[1, 6], [-1, 30]]) {
        const matrices = mesh.skeleton.boneMatrices;
        const a = new Matrix4().fromArray(matrices, 16 * joint);
        const b = new Matrix4().fromArray(matrices, 16 * (joint + 1));
        const axis = m => new Vector3().setFromMatrixColumn(m, 0).normalize().multiplyScalar(side);
        if (axis(a).dot(axis(b)) > .6) continue; // Relaxed arm.
        const across = axis(a).add(axis(b)).normalize();
        const pivot = new Vector3(side * .4630115, 1.4254688, -.4);
        const center = pivot.clone().applyMatrix4(a).lerp(pivot.applyMatrix4(b), .5);
        for (let i = 0; i < rest.count; i++) {
          const d = side * rest.getX(i) - .463881;
          if (Math.abs(d) < .005 || Math.abs(d) > .09) continue;
          const depth = jacket => jacket.getVertexPosition(i, point).sub(center).dot(across) * Math.sign(d);
          if (depth(original) < -.005) repaired.add(mesh.name + side);
          assert.ok(depth(mesh) > 0, `${mesh.name} frame ${frame} vertex ${i}`);
          normal.fromBufferAttribute(mesh.geometry.attributes.normal, i).normalize();
          assert.ok(normal.dot(point.fromBufferAttribute(surface.attributes.normal, i)) > .9);
        }
      }
    }
  }
  assert.equal(repaired.size, 4);
});

test('the orbit opening supports the wrist without pulling the fingertips off their tracks', async () => {
  const { scene, animations } = await loadModel(opening);
  const mixer = new AnimationMixer(scene);
  mixer.clipAction(animations[0]).play();
  const bodies = ['UpperBody','LowerBody'].map(name => scene.getObjectByName(name));
  const originals = bodies.map(mesh => mesh.clone());
  const update = prepareOpeningSleeves(scene);
  const a = new Vector3(), b = new Vector3();
  for (const frame of [0, 11.5, 35, 70, 0]) {
    mixer.setTime(frame/24);
    update();
    for (const [actor,body] of bodies.entries()) {
      const original = originals[actor], rest = original.geometry.attributes.position;
      for (const side of [-1,1]) {
        const ring = [], fingers = [];
        for (let i = 0; i < rest.count; i++) {
          const x = side*rest.getX(i);
          if (Math.abs(x-.7032873) < .00005) ring.push(i);
          if (x > .8) fingers.push(i);
        }
        assert.ok(ring.length > 35 && fingers.length > 100);
        const lo = ring.reduce((i,j) => rest.getY(i) < rest.getY(j) ? i : j);
        const hi = ring.reduce((i,j) => rest.getY(i) > rest.getY(j) ? i : j);
        const depth = body.getVertexPosition(hi,a).distanceTo(body.getVertexPosition(lo,b));
        assert.ok(depth > .047 && depth < .055, body.name + ' lost wrist thickness at frame ' + frame);
        for (const i of fingers) {
          assert.deepEqual(body.getVertexPosition(i,a),original.getVertexPosition(i,b));
        }
      }
    }
  }
});

test('the opening keeps one skin swatch and light direction across the moving jaw in either role', async () => {
  for (const reversed of [false, true]) {
    const { scene, animations } = await loadModel(opening);
    const player = scene.getObjectByName(reversed ? 'LowerBody' : 'UpperBody');
    const rival = scene.getObjectByName(reversed ? 'UpperBody' : 'LowerBody');
    // The raw asset has different base color factors on the same skin atlas.
    player.material.color.setRGB(.54, .33, .22);
    rival.material.color.setRGB(1, .90, .82);
    blendOpeningSkin(scene, reversed, '#d99b71', '#d99b71');
    assert.deepEqual(player.material.color, rival.material.color);

    const head = (await loadModel('unreal-athlete/animated-heads/celeste.glb')).scene.children[0];
    head.name = 'SelectedFighterHead';
    player.skeleton.bones[54].add(head);
    const skin = head.children[0], eyes = skin.clone();
    eyes.material = skin.material.clone();
    head.add(eyes);
    skin.material.name = 'JQ_Cast_Skin_Ref_e1a678';
    fitOpeningHair(scene);
    const light = '#eaba97', dark = '#563624';
    blendOpeningSkin(scene, reversed, reversed ? light : dark, reversed ? dark : light, '#e1a678');
    assert.equal(player.material.color.r > rival.material.color.r, reversed);
    assert.equal(eyes.material.color.getHex(), 0xffffff);
    assert.equal(eyes.material.onBeforeCompile, rival.material.onBeforeCompile);

    const mixer = new AnimationMixer(scene);
    mixer.clipAction(animations[0]).play();
    const camera = new PerspectiveCamera();
    const point = new Vector3(.035, -.06, -.025);
    const portrait = head.children.find(mesh => mesh.material === skin.material);
    const pair = [portrait, player].map(mesh => {
      const shader = { ...ShaderLib.standard, uniforms: {} };
      mesh.material.onBeforeCompile(shader);
      assert.notEqual(shader.fragmentShader, ShaderLib.standard.fragmentShader);
      return { mesh, uniforms: shader.uniforms };
    });
    assert.deepEqual(pair[0].uniforms.neckTone.value, pair[1].uniforms.neckTone.value);
    const extremities = new Color('#d9a285').multiply(player.material.color);
    assert.equal(extremities.getHex(), pair[0].uniforms.neckTone.value.getHex());
    for (let i = 0; i < 80; i++) {
      mixer.setTime(i / 24);
      scene.updateMatrixWorld(true);
      camera.position.set(Math.sin(i / 10), 1, Math.cos(i / 10));
      camera.lookAt(0, .5, 0);
      camera.updateMatrixWorld();
      const view = point.clone().applyMatrix4(head.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
      for (const { mesh, uniforms } of pair) {
        mesh.onBeforeRender(null, scene, camera);
        const joint = view.clone().applyMatrix4(uniforms.headFromCamera.value);
        assert.ok(point.distanceTo(joint) < 1e-6, 'lighting slipped at frame ' + i);
      }
    }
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
