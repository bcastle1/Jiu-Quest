import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Vector3 } from 'three';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };

// Mean clavicle drop (cm) per role before fitting. A choke, a post and a
// takedown need different arm heights, so compare each to its own performance.
const original = {
  'americana-armlock': [0.97, 2.78],
  'double-ankle-sweep': [1.60, 0.85],
  'double-leg-takedown': [4.39, 2.29],
  'elevator-sweep': [4.88, -1.27],
  'guillotine-choke': [1.40, 2.70],
  'headlock-escape-2': [1.25, 3.08],
  'hip-toss': [4.44, 0.78],
  'hook-sweep': [2.06, 3.45],
  'kimura-guard': [0.67, 5.39],
  'purple-omoplata': [2.64, 0.66],
  'rear-naked-choke': [-0.63, 2.53],
  'rear-takedown': [3.53, 1.37],
  'standing-headlock-defense': [3.31, -0.96],
  'straight-armlock-guard': [1.30, 2.95],
  'straight-armlock-mount': [1.75, 1.75],
  'trap-roll-escape': [2.32, 1.52],
  'trap-roll-punch-block': [0.82, 2.43],
  'triangle-choke': [-0.07, 1.83],
};

function landmark(pose, bone, x, y, z) {
  const at = bone * 12;
  const row = i => pose[i] * x + pose[i + 1] * y + pose[i + 2] * z + pose[i + 3];
  return new Vector3(row(at), row(at + 4), row(at + 8));
}

test('both roles keep their fitted limb joints, shoulder drop and sightlines', () => {
  const tracks = createHash('sha256');
  for (const [slug, baseline] of Object.entries(original)) {
    const url = new URL('../public/assets/study-cast/' + assets['take-' + slug], import.meta.url);
    const data = gunzipSync(readFileSync(url));
    const count = data.readUInt32LE(8);
    const poses = data.subarray(104 + count * 16);
    assert.equal(poses.length, count * 134 * 48);
    const drop = [0, 0];
    for (let f = 0; f < count; f++) {
      const start = f * 134 * 48;
      const frame = new Float32Array(poses.buffer, poses.byteOffset + start, 134 * 12);
      assert.ok(frame.every(Number.isFinite), slug);
      // Pin the hair contact fit and tracks outside the shoulder girdles, including each finger,
      // sleeve and knee controls, fitted forearms and shins, feet, heads and eyes.
      for (const [a, b] of [[0, 5], [7, 29], [31, 70], [72, 94], [96, 134]]) {
        tracks.update(poses.subarray(start + 48 * a, start + 48 * b));
      }
      for (const actor of [0, 1]) {
        const pose = frame.subarray(actor * 65 * 12);
        // Keep the wrist and cuff aligned to .001 cm in every take.
        // The native mount retains its authored ankle translations.
        for (const [joint, x, y, z] of [
          [8, 70.64873, -39.24, 142.54689], [32, -70.64872, -39.24, 142.54688],
          [57, 11.43051, -41.45003, 5.64683], [62, -11.43051, -41.45003, 5.64683],
        ]) {
          if (slug === 'straight-armlock-mount' && joint >= 57) continue;
          const cuff = landmark(pose, joint - 1, x, y, z);
          const limb = landmark(pose, joint, x, y, z);
          assert.ok(cuff.distanceTo(limb) < .001, `${slug} role ${actor} joint ${joint} frame ${f}`);
        }
        const up = new Vector3(pose[50], pose[54], pose[58]);
        for (const [clav, side] of [[5, 1], [29, -1]]) {
          const root = landmark(pose, clav, side * 3.14, -29.35, 146.53);
          const socket = landmark(pose, clav + 1, side * 21.20, -39.24, 142.55);
          const elbow = landmark(pose, clav + 2, side * 46.30, -40, 142.55);
          const arm = elbow.distanceTo(socket);
          assert.ok(arm > 20 && arm < 31, slug + ' arm length at frame ' + f);
          drop[actor] += root.sub(socket).dot(up);
        }
      }
    }
    for (const actor of [0, 1]) {
      const change = drop[actor] / (2 * count) - baseline[actor];
      assert.ok(change > .3 && change < 4.5, slug + ' role ' + actor + ' drop change ' + change);
    }
  }
  // Includes the knee and shin controls fitted for sleeve and heel clearance.
  // The Americana grips, foot pivots, gaze and hair tracks are unchanged.
  assert.equal(tracks.digest('hex'), '95ac15d4af7ddc91d7961458593aea988f9321012e994c2f52c5705fb59c0004');
});
