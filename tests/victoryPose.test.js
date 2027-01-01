import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { Matrix4, Vector3 } from 'three';
import assets from '../src/unreal/stanceAssets.json' with { type: 'json' };
import wardrobe from '../src/unreal/studyAssets.json' with { type: 'json' };
import { fitVictoryBelt, standingHairFit } from '../src/unreal/studyPlayer.js';
import { VICTORY_SECONDS, victoryPose } from '../src/unreal/victoryPose.js';
import { crosses, mesh } from './helpers/studySurface.js';

const url = new URL('../public/assets/study-cast/' + assets.files.boxing, import.meta.url);
const bytes = gunzipSync(readFileSync(url));
const boxing = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
const matrix = (m, i) => new Matrix4().set(...m.subarray(i*12, i*12 + 12), 0, 0, 0, 1);
const point = (m, i, x, y, z) => new Vector3(x, y, z).applyMatrix4(matrix(m, i));
const fist = (m, side) => point(m, side > 0 ? 9 : 33, side*82.389, -35.176, 141.831);
const head = m => point(m, 54, 0, -34.44, 156.977);

test('the victory wrap clears the lapels and both ends tuck into the knot without moving the panel', () => {
  const belt = gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + wardrobe.belt, import.meta.url)));
  const positions = new Float32Array(3 * belt.readUInt32LE(0));
  for (let i = 0; i < positions.length / 3; i++) {
    const p = 8 + 52*i;
    positions.set([belt.readFloatLE(p), -belt.readFloatLE(p+4), belt.readFloatLE(p+8)], i*3);
  }
  const fitted = positions.slice();
  fitVictoryBelt(fitted);
  const roots = new Set();
  let knotBottom = Infinity, front = Infinity, width = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], depth = positions[i+1], z = positions[i+2];
    if (z < 94 || z > 100 && depth < 22) assert.deepEqual(fitted.subarray(i,i+3), positions.subarray(i,i+3));
    if (depth < 22 && z > 100) knotBottom = Math.min(knotBottom, z);
    if (depth < 21 && z > 99 && z < 100) roots.add(i);
    if (depth >= 22) {
      front = Math.min(front, fitted[i+1]);
      width = Math.max(width, Math.abs(fitted[i]));
    }
  }
  assert.ok(front < 21.2 && width > 17.2);
  assert.deepEqual(new Set([...roots].map(i => Math.sign(fitted[i]))), new Set([-1, 1]));
  for (const i of roots) assert.ok(fitted[i+2] > knotBottom && Math.abs(fitted[i]) < 3.8);
});

test('the winner’s loose hair clears both raised shoulders and fists through the salute', () => {
  const jacket = mesh('jacket', { drape: true });
  const fists = mesh('body', { select: x => Math.abs(x) > 62 });
  const styles = ['curly-bob', 'messy-bob', 'straight-bangs'].map(id => ({
    hair: mesh('hair-' + id), fit: standingHairFit(id, 'boxing'),
  }));
  assert.equal(standingHairFit('curly-fade', 'boxing'), null);
  for (let frame = 0; frame <= VICTORY_SECONDS * assets.fps; frame++) {
    const pose = victoryPose(boxing, frame / assets.fps);
    jacket.skin(pose);
    fists.skin(pose);
    for (const { hair, fit } of styles) {
      // Mirror poseGuard's copy of the head into the loose hair slot.
      const { elements } = matrix(pose, 54).multiply(fit);
      for (let i = 0; i < 12; i++) pose[i] = elements[4 * (i % 4) + Math.floor(i / 4)];
      hair.skin(pose);
      assert.ok(!crosses(hair, jacket) && !crosses(hair, fists), hair.name + ' at frame ' + frame);
    }
  }
});

test('the fitted winner lifts both fists, pumps one, and holds the final salute', () => {
  const at = t => victoryPose(boxing, t);
  const start = at(0), up = at(1), windup = at(2.12), punch = at(2.48), last = at(VICTORY_SECONDS);
  for (const side of [1, -1]) {
    assert.ok(fist(start, side).z < head(start).z);
    for (const m of [up, punch, last]) {
      const hand = fist(m, side);
      assert.ok(hand.z > head(m).z + 20 && side * hand.x > 25);
    }
  }
  assert.ok(fist(windup, 1).z < head(windup).z + 8);
  assert.ok(fist(windup, -1).z > head(windup).z + 18);
  assert.ok(fist(punch, 1).z - fist(windup, 1).z > 38);
  assert.ok(matrix(last, 54).elements[6] > matrix(start, 54).elements[6], 'lifted gaze');
  assert.deepEqual(at(VICTORY_SECONDS + .5), last);
});

test('the raised left fist faces the crowd through the lift, pump and final hold', () => {
  // The curled index finger should point toward the camera (+Y) from its knuckle.
  for (let i = 0; i <= VICTORY_SECONDS * assets.fps; i++) {
    const m = victoryPose(boxing, i / assets.fps);
    const knuckle = fist(m, 1);
    if (knuckle.z <= head(m).z + 20) continue;
    const curl = point(m, 10, 85.648, -35.222, 141.706).sub(knuckle).normalize();
    assert.ok(curl.y > .7, 'left fist facing forward at frame ' + i);
  }
});

test('throughout the celebration, the stance stays planted and the sleeves and fists follow the arm joints', () => {
  const source = boxing.slice();
  let previous;
  for (let i = 0; i <= VICTORY_SECONDS * assets.fps; i++) {
    const m = victoryPose(boxing, i / assets.fps);
    assert.equal(m.length, 67*12);
    for (let j = 0; j < 67; j++) {
      assert.ok(Math.abs(matrix(m, j).determinant() - 1) < .001, 'rigid joint ' + j);
    }
    for (const j of [1, 24, 28, 48, 52, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64]) {
      assert.ok(matrix(m, j).equals(matrix(boxing, j)), 'planted base ' + j);
    }
    for (const side of [1, -1]) {
      const arm = side > 0 ? 6 : 30;
      const elbow = slot => point(m, slot, side*46.3012, -40, 142.547);
      for (const slot of [arm+1, arm+6, arm+10, arm+14]) {
        assert.ok(elbow(arm).distanceTo(elbow(slot)) < .001);
      }
      const wrist = slot => point(m, slot, side*70.6487, -39.24, 142.547);
      assert.ok(wrist(arm+1).distanceTo(wrist(arm+2)) < .001);
      const length = wrist(arm+2).distanceTo(fist(m, side));
      const rest = point(boxing, arm+2, side*70.6487, -39.24, 142.547).distanceTo(fist(boxing, side));
      assert.ok(Math.abs(length - rest) < .001, 'recorded grip');
      assert.ok(fist(m, side).distanceTo(head(m)) > 23);
      if (previous) assert.ok(fist(m, side).distanceTo(fist(previous, side)) < 18);
    }
    previous = m;
  }
  assert.deepEqual(boxing, source);
});
