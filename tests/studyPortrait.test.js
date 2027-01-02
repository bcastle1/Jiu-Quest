import test from 'node:test';
import assert from 'node:assert/strict';
import { BufferGeometry, Float32BufferAttribute, MeshStandardMaterial } from 'three';
import { ATHLETE_FACES } from '../src/unreal/athleteHeadOptions.js';
import { sheetFor, studioLook } from '../src/unreal/profileTake.js';
import { studyLook, studyPair, studyProfiles } from '../src/unreal/studyCast.js';
import { mapPortraits, studyPortraits } from '../src/unreal/studyPortrait.js';

test('the paired models and orbit cameras select the same heads without copying account data', () => {
  const old = { look: 'classic', gender: 'girl', hairStyle: 'bald', name: 'Private' };
  for (const { id } of ATHLETE_FACES) {
    const fighter = { look: 'unreal', athleteFace: id, athleteSkinTone: '#6f432f', id: 'private' };
    const profiles = studyProfiles(fighter, old);
    const wardrobe = studyPair(fighter, old);
    assert.deepEqual(profiles.map(p => studioLook(p).id), wardrobe.map(w => w.split('.')[0]));
    assert.equal(studioLook(profiles[0]).nativeTake, studioLook(fighter).nativeTake);
    assert.equal(studioLook(profiles[0]).skin, fighter.athleteSkinTone);
    assert.equal(studioLook(profiles[1]).hair, 'shaved');
    assert.doesNotMatch(JSON.stringify(profiles), /private/i);
  }
  const cameras = [0, 90, 165].map(angle => sheetFor(10, angle));
  assert.ok(cameras.every(camera => camera.name === '10-000'));
  assert.equal(new Set(cameras.map(c => c.row * 4 + c.column)).size, 3);
});

test('a clean shave changes the profile texture even when the wardrobe code stays the same', () => {
  const native = { look: 'unreal', athleteFace: 'isaiah' };
  const shaved = { ...native, athleteFacialHair: 'none' };
  assert.equal(studyLook(native), studyLook(shaved));
  const [first, second] = studyProfiles(native, shaved);
  assert.equal(studioLook(first).nativeTake, 'isaiah');
  assert.equal(studioLook(second).nativeTake, null);
  assert.notDeepEqual(first, second);
});

test('head materials isolate the two actors, skip missing views and release the atlas', async t => {
  const controller = new AbortController();
  controller.abort();
  assert.equal(await studyPortraits(studyProfiles(), controller.signal), null);
  const draw = t.mock.fn();
  const original = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => ({ drawImage: draw }) }) };
  t.after(() => { if (original) globalThis.document = original; else delete globalThis.document; });
  const blocks = ['body', 'face-trey', 'hair-fringe', 'beard-trey-goatee', 'face-tuya', 'hair-curly-bob', 'jacket']
    .map((name, i) => ({ name, actor: Number(i >= 4), vertices: 1 }));
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(new Float32Array(3 * blocks.length), 3));
  const material = new MeshStandardMaterial();
  const views = [{ id: 'trey', canvas: {}, crown: 48 }, { id: 'tuya', canvas: {}, crown: 54 }];
  assert.equal(mapPortraits(geometry, blocks, [null, null], material), undefined);
  mapPortraits(geometry, blocks, [null, views[1]], material);
  assert.deepEqual([...geometry.attributes.profileRole.array], [0, 0, 0, 0, 2, 4, 0]);
  const compile = mapPortraits(geometry, blocks, views, material);
  assert.deepEqual([...geometry.attributes.profileRole.array], [0, 1, 3, 1, 2, 4, 0]);
  const shader = { vertexShader: '#include <begin_vertex>', fragmentShader: '#include <color_fragment>', uniforms: {} };
  compile(shader);
  assert.deepEqual(shader.uniforms.profileLandmarks.value.map(v => v.z), [48, 54]);
  assert.deepEqual(draw.mock.calls.map(c => c.arguments[2]), [448, 0, 448]);
  const dispose = t.mock.fn();
  shader.uniforms.profileHeads.value.addEventListener('dispose', dispose);
  material.dispose();
  assert.equal(dispose.mock.callCount(), 1);
  geometry.dispose();
});
