import assert from 'node:assert/strict';
import test from 'node:test';
import reference from './fixtures/rotoedgeFishHook.json' with { type: 'json' };
import { load } from './helpers/studySurface.js';

// RotoEdge motion on the paired rig before dressing. Each row gives the
// zero-based frame and mat-plane coordinates in mm for the left knee,
// ankle, ball of the foot and the other fighter's right knee and ankle.
const take = load('take-elbow-escape-fish-hook');
const count = take.readUInt32LE(8);
const pose = new Float32Array(take.buffer, take.byteOffset + 104 + count * 16, count * 134 * 12);
function point(frame, bone, x, y, z) {
  const offset = (frame * 134 + bone) * 12;
  return [0, 4].map(row => {
    const j = offset + row;
    return pose[j] * x + pose[j+1] * y + pose[j+2] * z + pose[j+3];
  });
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const norm = v => Math.hypot(...v);
const across = (p, axis) => (p[0] * axis[1] - p[1] * axis[0]) / norm(axis);
function turnDegrees(u, v) {
  const dot = u[0] * v[0] + u[1] * v[1];
  const cross = u[0] * v[1] - u[1] * v[0];
  return Math.abs(Math.atan2(cross, dot)) * 180 / Math.PI;
}
const ankle = f => point(f, 57, 11.43051, -41.45003, 5.64683);
const ball = f => point(f, 58, 11.43051, -27.23005, -1.48317);
const blueKnee = f => point(f, 126, -11.43051, -36.31002, 51.23683);
const blueAnkle = f => point(f, 127, -11.43051, -41.45003, 5.64683);

test('Fish Hook tracks the recorded foot and both shins through transfer, hold and slide', () => {
  assert.equal(count, 324);
  assert.equal(reference.length, 203 - 106 + 1);
  for (const [index, [f, ...mm]] of reference.entries()) {
    assert.equal(f, index + 106);
    const [k, a, toe, bk, ba] = [0, 2, 4, 6, 8].map(i => [mm[i] / 10, mm[i+1] / 10]);
    const axis = sub(bk, ba);
    const shin = sub(blueKnee(f), blueAnkle(f));
    const knee = point(f, 56, 11.43051, -36.31002, 51.23683);
    const hold = f >= 114 && f <= 179;
    const check = (part, error, limit) => assert.ok(error <= limit, part + ' at frame ' + f + ' was off by ' + error);
    // Project onto the original shin so a rotated partner cannot disguise sideways drift.
    check('ankle lateral cm', Math.abs(across(sub(ankle(f), a), axis)), hold ? .18 : f < 111 ? 1.5 : .35);
    check('ankle cm', norm(sub(ankle(f), a)), hold ? .5 : f < 111 ? 1.75 : .85);
    check('forefoot cm', norm(sub(ball(f), toe)), f < 111 ? 1.2 : .85);
    check('left mid-shin cm', norm(sub(mid(knee, ankle(f)), mid(k, a))), hold ? 3 : 3.75);
    check('right mid-shin cm', norm(sub(mid(blueKnee(f), blueAnkle(f)), mid(bk, ba))), hold ? 5.25 : 6);
    check('right ankle cm', norm(sub(blueAnkle(f), ba)), hold ? 5 : 8);
    check('right shin degrees', turnDegrees(shin, axis), hold ? 2.25 : 6.25);
  }
});

test('Fish Hook ankle and forefoot cross the shin on the two delivered frames', () => {
  for (let f = 106; f <= 185; f++) {
    const axis = sub(blueKnee(f), blueAnkle(f));
    for (const [p, firstInside] of [[ankle(f), 109], [ball(f), 110]]) {
      assert.equal(across(sub(p, blueAnkle(f)), axis) > 0, f >= firstInside, 'transfer frame ' + f);
    }
  }
  const slide = sub(ankle(183), ankle(179));
  assert.ok(norm(sub(slide, [-3.27, 7.97])) < .3);
});
