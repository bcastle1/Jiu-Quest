import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { sleeveContacts } from '../src/unreal/sleeveBend.js';
import { wristContacts } from '../src/unreal/wristVolume.js';
import { crosses, load, mesh, touches } from './helpers/studySurface.js';

const table = name => readFileSync(
  new URL('../unreal/ArmbarWeb/Source/ArmbarWeb/' + name + 'Contacts.inl', import.meta.url), 'utf8');
const sleeves = table('Sleeve'), wrists = table('Wrist');

function checkFrames(slug, first, last, verify) {
  const data = load('take-' + slug);
  const count = data.readUInt32LE(8);
  assert.ok(last < count);
  const pressure = sleeveContacts(sleeves, slug), volume = wristContacts(wrists, slug);
  const poses = new Float32Array(data.buffer, data.byteOffset + 104 + count*16, count*134*12);
  for (let f = first; f <= last; f++) {
    const frame = poses.subarray(f*134*12);
    const pose = (part, actor) =>
      part.skin(frame.subarray(actor*65*12), pressure[f]?.[actor], volume[f]?.[actor]);
    verify(pose, frame, slug + ' frame ' + f, f);
  }
}

const hand = side => mesh('body', { select: x => side*x > 70 });
const sleeve = select => mesh('jacket', { drape: true, select });

test('Lion Killer closes the right hand on the inside of the left biceps', () => {
  const right = hand(-1);
  const fingers = mesh('body', { select: x => x < -81 });
  const biceps = sleeve((x, y, z) => x > 26 && x < 42 && z > 124);
  checkFrames('rear-naked-choke', 81, 119, (pose, frame, label, f) => {
    pose(right, 0);
    pose(fingers, 0);
    pose(biceps, 0);
    assert.ok(!crosses(right, biceps), label + ' hand went through the upper arm');
    assert.ok(touches(fingers, biceps, f === 119 ? .75 : 1.5), label + ' fingers lost the biceps');
    // In this grounded finish, the palm must approach from below the
    // upper arm. Touching the outside of the sleeve would also pass a
    // distance check alone.
    const height = (joint, x, y, z) => {
      const i = joint*12+8;
      return frame[i]*x + frame[i+1]*y + frame[i+2]*z + frame[i+3];
    };
    const palm = height(32, -78.65, -38.24, 141.05);
    const shoulder = height(6, 21.20, -39.24, 142.55);
    const elbow = height(7, 46.30, -40, 142.55);
    assert.ok(palm < .38*shoulder + .62*elbow - 3, label + ' palm on outside of arm');
  });
});

// Test contact on the moving skin and gi throughout each sustained hold.
// The frame ranges exclude the release and the transfer to the next grip.
for (const [slug, actor, side, target, first, last, limit = 1.5] of [
  ['americana-armlock', 0, 1, 'left wrist', 32, 119, 1],
  ['americana-armlock', 0, -1, 'own left wrist', 80, 119, 1],
  ['double-ankle-sweep', 0, 1, 'ankle', 31, 77],
  ['double-ankle-sweep', 0, -1, 'ankle', 31, 76],
  ['double-ankle-sweep', 0, -1, 'right wrist', 133, 144],
  ['double-ankle-sweep', 0, -1, 'right wrist', 168, 200],
  ['double-ankle-sweep', 0, -1, 'forearm', 132, 200],
  ['double-leg-takedown', 0, 1, 'thigh', 33, 90],
  ['double-leg-takedown', 0, -1, 'thigh', 33, 54],
  ['elbow-escape-fish-hook', 0, 1, 'hands', 276, 314],
  ['guillotine-defense', 1, 1, 'hands', 32, 138],
  ['guillotine-defense', 0, 1, 'right wrist', 49, 138],
  ['headlock-escape-2', 1, 1, 'hands', 0, 65],
  ['headlock-escape-2', 0, 1, 'hands', 33, 70],
  ['hip-toss', 0, -1, 'belt', 14, 56],
  ['hook-sweep', 0, -1, 'ankle', 34, 60, 1],
  // The lead captures the forearm, then the wrist. The second hand
  // threads through to complete the figure four and stays to the finish.
  ['kimura-guard', 0, 1, 'forearm', 16, 24, 1],
  ['kimura-guard', 0, 1, 'right wrist', 21, 224, 1],
  ['kimura-guard', 0, -1, 'own left wrist', 64, 224],
  ['purple-omoplata', 0, 1, 'right wrist', 0, 28],
  ['purple-omoplata', 0, -1, 'left wrist', 0, 32],
  ['rear-naked-choke', 0, 1, 'hands', 0, 14, 1],
  ['rear-takedown', 0, 1, 'hands', 0, 74],
  ['rear-takedown', 0, 1, 'chest', 66, 76, 1],
  ['rear-takedown', 0, -1, 'chest', 66, 77, 1],
  ['standing-headlock-defense', 1, 1, 'hands', 18, 73],
  ['straight-armlock-guard', 0, 1, 'right wrist', 102, 116],
  ['straight-armlock-mount', 0, 1, 'right hand', 211, 289],
  ['straight-armlock-mount', 0, 1, 'right wrist', 210, 293],
  ['straight-armlock-mount', 0, -1, 'forearm', 210, 293, 1],
  ['trap-roll-punch-block', 0, 1, 'hands', 28, 57, 1],
  ['trap-roll-punch-block', 0, 1, 'chest', 25, 57],
  ['trap-roll-punch-block', 0, -1, 'chest', 25, 57],
  ['rear-takedown', 1, 1, 'hands', 49, 104],
  ['standing-headlock-defense', 1, 1, 'hands', 92, 144],
  ['double-leg-takedown', 0, 1, 'hands', 170, 196],
  ['guillotine-choke', 0, 1, 'hands', 28, 96],
  ['guillotine-defense', 0, 1, 'wrist', 184, 210],
  ['straight-armlock-guard', 0, -1, 'forearm', 104, 127],
  ['straight-armlock-guard', 0, 1, 'hands', 105, 127],
  ['trap-roll-punch-block', 0, -1, 'chest', 96, 115],
  ['trap-roll-punch-block', 0, 1, 'upper arm', 152, 167],
  ['elbow-escape-fish-hook', 0, -1, 'chest', 91, 111],
  ['elbow-escape-fish-hook', 0, -1, 'chest', 140, 161],
  ['triangle-choke', 0, 1, 'forearm', 0, 44],
  ['triangle-choke', 0, -1, 'forearm', 47, 78],
  ['triangle-choke', 0, 1, 'hands', 240, 256],
  ['triangle-choke', 0, -1, 'head', 227, 256],
]) {
  test(slug + (side > 0 ? ' left hand' : ' right hand') + ' maintains contact at the ' + target + ' from frame ' + first, () => {
    const source = hand(side);
    // Test the head hold against a dressed scalp. Hair occupies space
    // between the bare face mesh and the hand.
    const wrist = sign => mesh('body', { select: x => x*sign > 65 && x*sign < 76 });
    const other = {
      'left wrist': () => wrist(1),
      'own left wrist': () => wrist(1),
      'right wrist': () => wrist(-1),
      'right hand': () => hand(-1),
      ankle: () => mesh('pants', { select: (x, y, z) => x*side < 0 && z < 36 }),
      thigh: () => mesh('pants', { select: (x, y, z) => x*side < 0 && z > 47 && z < 98 }),
      belt: () => mesh('belt'),
      hands: () => hand(-side),
      wrist: () => mesh('body', { select: x => x < -65 && x > -81 }),
      forearm: () => sleeve((x, y, z) => x < -42 && z > 120),
      'upper arm': () => sleeve((x, y, z) => x < -23 && x > -54 && z > 120),
      chest: () => sleeve((x, y, z) => Math.abs(x) < 27 && z > 96),
      head: () => mesh('hair-curly-fade'),
    }[target]();
    checkFrames(slug, first, last, (pose, frame, label) => {
      pose(source, actor);
      pose(other, target === 'hands' || target.startsWith('own ') ? actor : 1-actor);
      assert.ok(!crosses(source, other), label + ' crossed the ' + target);
      assert.ok(touches(source, other, limit), label + ' lost contact at the ' + target);
    });
  });
}

test('Rear Takedown releases the waist clasp on frame 75 so the hands can post', () => {
  const left = hand(1), right = hand(-1);
  checkFrames('rear-takedown', 75, 79, (pose, frame, label) => {
    pose(left, 0);
    pose(right, 0);
    assert.ok(!touches(left, right, 1.5), label + ' held the clasp past the release');
  });
});
