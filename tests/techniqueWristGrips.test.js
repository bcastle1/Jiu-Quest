import assert from 'node:assert/strict';
import test from 'node:test';
import { Vector3 } from 'three';
import { crosses, load, mesh, touches } from './helpers/studySurface.js';

function rightWrist(pose) {
  const row = k => pose[k] * -70.64873 - pose[k+1] * 39.24 + pose[k+2] * 142.54688 + pose[k+3];
  const i = 32 * 12;
  return new Vector3(row(i), row(i+4), row(i+8));
}

for (const [slug, first, last] of [['purple-omoplata', 48, 168], ['trap-roll-escape', 40, 72]]) {
  test(slug + ' keeps the winner’s right hand on the captured wrist', () => {
    const roll = slug === 'trap-roll-escape';
    const bytes = load('take-' + slug);
    const frames = bytes.readUInt32LE(8);
    const hand = mesh('body', { select: x => x < -73 });
    const wrist = mesh('body', { select: x => x < -66 && x > -75 });
    const palm = !roll && mesh('body', { select: x => x < -73 && x > -81 });
    const fingers = !roll && mesh('body', { select: x => x < -82 });
    const left = roll && mesh('body', { select: x => x > 73 });
    const sleeve = roll && mesh('jacket', { drape: true, select: (x, y, z) => x < -34 && z > 120 });
    const all = new Float32Array(bytes.buffer, bytes.byteOffset + 104 + 16*frames, frames*134*12);
    for (let frame = first; frame <= last; frame++) {
      const lead = all.subarray(frame*134*12), other = lead.subarray(65*12);
      hand.skin(lead);
      wrist.skin(other);
      const label = slug + ' frame ' + frame;
      assert.ok(!crosses(hand, wrist), label + ' fingers inside the wrist');
      assert.ok(touches(hand, wrist, roll ? 1 : .9), label + ' lost wrist contact');
      // In the winner’s hand frame the target stays on the palm side.
      // The trap uses the fingers across the wrist and a second sleeve grip.
      const offset = rightWrist(other).sub(rightWrist(lead));
      const axis = k => new Vector3(lead[32*12+k], lead[32*12+k+4], lead[32*12+k+8]);
      const along = -offset.dot(axis(0)), across = offset.dot(axis(1));
      const depth = -offset.dot(axis(2));
      if (roll) {
        assert.ok(along > 8 && along < 17 && Math.abs(across) < 5 && depth > 8 && depth < 13,
          label + ' fingers turned away from the wrist');
        if (frame >= 45) {
          left.skin(lead);
          sleeve.skin(other);
          assert.ok(!crosses(left, sleeve), label + ' left hand inside the sleeve');
          assert.ok(touches(left, sleeve, .9), label + ' lost the sleeve grip');
        }
      } else {
        palm.skin(lead);
        fingers.skin(lead);
        assert.ok(touches(palm, wrist, 2) && touches(fingers, wrist, 1.3),
          label + ' let the wrist slip out of the fingers');
        assert.ok(along > 3 && along < 10 && Math.abs(across) < 3 && depth > 3 && depth < 9,
          label + ' lost the wrap');
      }
    }
  });
}

test('Kimura Guard holds both wrists through the finish', () => {
  const bytes = load('take-kimura-guard');
  const frames = bytes.readUInt32LE(8);
  assert.equal(frames, 225);
  const all = new Float32Array(bytes.buffer, bytes.byteOffset + 104 + 16*frames, frames*134*12);
  const left = mesh('body', { select: x => x > 73 });
  const right = mesh('body', { select: x => x < -73 });
  const ownWrist = mesh('body', { select: x => x > 65.5 && x < 76 });
  const trapped = mesh('body', { select: x => x < -65.5 && x > -76 });
  for (let frame = 166; frame < frames; frame++) {
    const lead = all.subarray(frame*134*12);
    left.skin(lead);
    right.skin(lead);
    ownWrist.skin(lead);
    trapped.skin(lead.subarray(65*12));
    const label = 'Kimura Guard frame ' + frame;
    assert.ok(!crosses(left, right), label + ' hands intersect');
    assert.ok(!crosses(left, trapped) && !crosses(right, ownWrist), label + ' crossed a wrist');
    assert.ok(touches(left, trapped, .8), label + ' left hand lost the opponent�s right wrist');
    assert.ok(touches(right, ownWrist, .8), label + ' right hand lost the lead athlete�s left wrist');
  }
});
