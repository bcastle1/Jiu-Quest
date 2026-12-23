import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Bone } from 'three';
import assets from '../src/unreal/stanceAssets.json' with { type: 'json' };
import { UNREAL_STANCES } from '../src/unreal/stances.js';
import { poseGuard } from '../src/unreal/studyPlayer.js';

const frameSize = 67 * 12; // 65 joints plus both eyes, each a 3 x 4 skinning matrix.
function track(id) {
  const path = new URL('../public/assets/study-cast/' + assets.files[id], import.meta.url);
  const data = gunzipSync(readFileSync(path));
  const poses = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
  assert.ok(poses.length >= 24 * frameSize && poses.length % frameSize === 0, id);
  assert.ok(poses.every(Number.isFinite), id);
  return poses;
}

// Transform the rig's bind landmarks in Unreal centimetres. Measuring in the
// chest frame keeps a torso lean or a tilted camera from faking a shoulder drop.
function position(frame, joint, x, y, z) {
  return [0, 4, 8].map(row => {
    const i = joint * 12 + row;
    return frame[i] * x + frame[i+1] * y + frame[i+2] * z + frame[i+3];
  });
}

test('the 3D library contains only the active stances and match greeting', () => {
  const choices = UNREAL_STANCES.map(stance => stance.id);
  assert.deepEqual(Object.keys(assets.cards), choices);
  assert.deepEqual(Object.keys(assets.files), [...choices, 'greeting']);
});

test('hair tips follow the correct head in stance cards, paired guards and the greeting', () => {
  const bones = Array.from({ length: 134 }, () => new Bone());
  for (const id of Object.keys(assets.files)) {
    const palette = track(id);
    for (let frame = 0; frame < palette.length / frameSize; frame++) {
      for (const actor of [0, 1]) {
        poseGuard(bones, { palette }, frame, actor, assets.spacing);
        const first = actor * 65;
        assert.ok(bones[first].matrixWorld.equals(bones[first + 54].matrixWorld),
          `${id} frame ${frame} actor ${actor}`);
      }
    }
    if (assets.cards[id]) {
      poseGuard(bones, { palette }, 0, 0, 0);
      assert.ok(bones[0].matrixWorld.equals(bones[54].matrixWorld), id);
    }
  }
});

test('both shoulders slope away from the neck throughout every selectable 3D guard', () => {
  for (const { id } of UNREAL_STANCES) {
    const poses = track(id);
    for (let i = 0; i < poses.length; i += frameSize) {
      const frame = poses.subarray(i, i + frameSize);
      const neck = position(frame, 53, 0, -36.84, 149.05);
      const chestUp = [2, 6, 10].map(k => frame[4 * 12 + k]);
      for (const [clavicle, side] of [[5, 1], [29, -1]]) {
        const root = position(frame, clavicle, side * 3.14, -29.35, 146.53);
        const shoulder = position(frame, clavicle + 1, side * 21.2, -39.24, 142.55);
        const drop = chestUp.reduce((sum, up, axis) => sum + up * (root[axis] - shoulder[axis]), 0);
        const label = id + ' frame ' + i / frameSize + ' clavicle ' + clavicle;
        assert.ok(drop > 6 && drop < 12, label + ' drop ' + drop);
        assert.ok(neck[2] - shoulder[2] > 8, label + ' too close to the ear');
      }
    }
  }
});

test('the fist bump starts and ends on the wrestling pose', () => {
  const greeting = track('greeting');
  const body = track('wrestling').subarray(0, 65 * 12);
  for (const start of [0, greeting.length - frameSize]) {
    assert.deepEqual(greeting.subarray(start, start + body.length), body);
  }
});
