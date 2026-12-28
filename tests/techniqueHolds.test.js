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

test('Rear Naked Choke seats the supporting left hand behind the neck through the finish', () => {
  const left = hand(1);
  const nape = mesh('face-original', { select: (x, y, z) => y < -38 && z < 162 });
  const head = mesh('face-original');
  checkFrames('rear-naked-choke', 86, 119, (pose, frame, label) => {
    pose(left, 0);
    pose(nape, 1);
    pose(head, 1);
    assert.ok(!crosses(left, head), label + ' left hand crossed the head');
    assert.ok(touches(left, nape, 1.5), label + ' left hand lost the nape');

    // In the moving neck frame +Y points forward and +Z toward the crown.
    // A touch with the thumb alone must not allow the fingers over the head.
    const neck = 65 + 53;
    const point = (joint, x, y, z) => [0, 4, 8].map(row => {
      const i = joint*12 + row;
      return frame[i]*x + frame[i+1]*y + frame[i+2]*z + frame[i+3];
    });
    const origin = point(neck, 0, -36.84, 149.047);
    const relative = p => [0, 1, 2].map(k => p.reduce((sum, value, row) =>
      sum + (value - origin[row]) * frame[neck*12 + row*4 + k], 0));
    const [side, back, height] = relative(point(8, 78.65, -38.24, 141.05));
    const [reach, depth, tip] = relative(point(8, 86, -38.24, 140.55));
    assert.ok(Math.abs(side) < 9 && back < -6 && height > 3 && height < 12, label + ' palm off neck');
    assert.ok(Math.abs(reach) < 4 && depth < -7 && tip < height, label + ' fingers off nape');
  });
});

// Test contact on the moving skin and gi throughout each sustained hold.
// The frame ranges exclude the release and the transfer to the next grip.
const holds = [
  ['americana-armlock', 0, 1, 'left wrist', 32, 119, 1],
  ['americana-armlock', 0, -1, 'left forearm', 61, 78],
  ['americana-armlock', 0, -1, 'own left wrist', 80, 119, 1],
  ['double-ankle-sweep', 0, 1, 'ankle', 26, 83],
  ['double-ankle-sweep', 0, -1, 'ankle', 30, 77],
  ['double-ankle-sweep', 0, -1, 'forearm', 131, 200],
  ['double-ankle-sweep', 0, -1, 'right wrist', 133, 144],
  ['double-ankle-sweep', 1, -1, 'chest', 136, 200],
  ['double-ankle-sweep', 1, 1, 'chest', 145, 200],
  ['double-ankle-sweep', 0, -1, 'right wrist', 168, 200],
  ['double-leg-takedown', 0, 1, 'jacket hem', 25, 29],
  ['double-leg-takedown', 0, 1, 'thigh', 28, 94],
  ['double-leg-takedown', 0, -1, 'thigh', 31, 55],
  ['double-leg-takedown', 0, 1, 'hands', 168, 198],
  ['elbow-escape-fish-hook', 0, -1, 'chest', 91, 111],
  ['elbow-escape-fish-hook', 0, -1, 'chest', 140, 161],
  ['elbow-escape-fish-hook', 0, 1, 'chest', 241, 323],
  ['elbow-escape-fish-hook', 0, 1, 'hands', 246, 248],
  ['elbow-escape-fish-hook', 0, -1, 'chest', 274, 323],
  ['elevator-sweep', 1, -1, 'chest', 0, 160],
  ['elevator-sweep', 0, -1, 'left upper arm', 65, 82],
  ['elevator-sweep', 1, 1, 'chest', 91, 160],
  ['elevator-sweep', 0, -1, 'chest', 91, 105],
  ['elevator-sweep', 0, 1, 'chest', 108, 160],
  ['guillotine-choke', 0, 1, 'chest', 0, 17],
  ['guillotine-choke', 0, 1, 'hands', 28, 96],
  ['guillotine-defense', 0, 1, 'right wrist', 0, 181],
  ['guillotine-defense', 1, 1, 'hands', 24, 141],
  ['guillotine-defense', 0, 1, 'right hand', 182, 185],
  ['guillotine-defense', 0, 1, 'wrist', 184, 210],
  ['guillotine-defense', 0, 1, 'right wrist', 186, 210],
  ['headlock-escape-2', 1, 1, 'hands', 0, 70],
  ['headlock-escape-2', 0, 1, 'hands', 28, 75],
  ['headlock-escape-2', 0, 1, 'forearm', 81, 120],
  ['headlock-escape-2', 0, -1, 'chest', 81, 120],
  ['hip-toss', 0, -1, 'belt', 0, 61],
  ['hip-toss', 0, 1, 'forearm', 0, 120],
  ['hip-toss', 1, 1, 'chest', 0, 50],
  ['hip-toss', 1, -1, 'chest', 0, 50],
  ['hook-sweep', 0, -1, 'ankle', 34, 60, 1],
  ['hook-sweep', 0, -1, 'foot', 57, 80],
  ['kimura-guard', 0, 1, 'forearm', 16, 24, 1],
  ['kimura-guard', 0, 1, 'right wrist', 21, 224, 1],
  ['kimura-guard', 0, -1, 'own left wrist', 64, 224],
  ['purple-omoplata', 0, 1, 'right wrist', 0, 28],
  ['purple-omoplata', 0, -1, 'left wrist', 0, 32],
  ['purple-omoplata', 0, 1, 'jacket', 112, 121],
  ['purple-omoplata', 0, 1, 'belt', 118, 121],
  ['purple-omoplata', 0, 1, 'belt', 137, 168],
  ['rear-naked-choke', 0, 1, 'hands', 0, 14, 1],
  ['rear-naked-choke', 0, 1, 'left hand', 15, 53],
  ['rear-takedown', 0, 1, 'hands', 0, 74],
  ['rear-takedown', 1, 1, 'hands', 49, 104],
  ['rear-takedown', 0, 1, 'chest', 66, 76, 1],
  ['rear-takedown', 0, -1, 'chest', 66, 77, 1],
  ['standing-headlock-defense', 1, 1, 'hands', 0, 144],
  ['standing-headlock-defense', 0, -1, 'left forearm', 15, 42],
  ['standing-headlock-defense', 0, 1, 'chest', 34, 103],
  ['straight-armlock-guard', 0, -1, 'head', 0, 12],
  ['straight-armlock-guard', 0, 1, 'right wrist', 102, 116],
  ['straight-armlock-guard', 0, -1, 'forearm', 104, 127],
  ['straight-armlock-guard', 0, 1, 'hands', 105, 127],
  ['straight-armlock-mount', 0, -1, 'left wrist', 8, 33],
  ['straight-armlock-mount', 0, 1, 'right wrist', 18, 32, 1],
  ['straight-armlock-mount', 1, -1, 'own chest', 45, 75],
  ['straight-armlock-mount', 1, 1, 'hands', 46, 78],
  ['straight-armlock-mount', 1, 1, 'own chest', 46, 73],
  ['straight-armlock-mount', 0, 1, 'chest', 122, 184],
  ['straight-armlock-mount', 0, 1, 'hands', 122, 198],
  ['straight-armlock-mount', 0, 1, 'right wrist', 210, 293],
  ['straight-armlock-mount', 0, -1, 'forearm', 210, 293, 1],
  ['straight-armlock-mount', 0, 1, 'right hand', 211, 289],
  ['trap-roll-escape', 0, 1, 'right wrist', 0, 17],
  ['trap-roll-escape', 0, 1, 'forearm', 0, 45],
  ['trap-roll-escape', 0, -1, 'left forearm', 0, 16],
  ['trap-roll-escape', 1, 1, 'chest', 0, 85],
  ['trap-roll-escape', 1, -1, 'chest', 0, 83],
  ['trap-roll-escape', 0, -1, 'right wrist', 39, 73],
  ['trap-roll-escape', 0, 1, 'upper arm', 46, 97],
  ['trap-roll-escape', 0, -1, 'right wrist', 96, 105],
  ['trap-roll-escape', 0, 1, 'forearm', 106, 112],
  ['trap-roll-escape', 0, -1, 'chest', 106, 112],
  ['trap-roll-punch-block', 0, 1, 'chest', 25, 57],
  ['trap-roll-punch-block', 0, -1, 'chest', 25, 57],
  ['trap-roll-punch-block', 0, 1, 'hands', 28, 57, 1],
  ['trap-roll-punch-block', 0, 1, 'right shoulder', 65, 110],
  ['trap-roll-punch-block', 0, -1, 'left shoulder', 67, 81],
  ['trap-roll-punch-block', 0, -1, 'chest', 96, 115],
  ['trap-roll-punch-block', 0, -1, 'chest', 127, 147],
  ['trap-roll-punch-block', 0, 1, 'upper arm', 152, 167],
  ['triangle-choke', 0, 1, 'forearm', 0, 61],
  ['triangle-choke', 0, -1, 'right wrist', 8, 191, 1],
  ['triangle-choke', 0, -1, 'forearm', 47, 78],
  ['triangle-choke', 0, 1, 'head', 75, 162],
  ['triangle-choke', 0, 1, 'hands', 216, 256],
  ['triangle-choke', 0, -1, 'head', 217, 256],
];

// During a transfer the new grip can be correct while the old one
// lingers. Check both sides of the transition on the same source clock.
const separated = [
  ['double-ankle-sweep', 0, -1, 'ankle', 78, 90],
  ['double-ankle-sweep', 0, 1, 'ankle', 84, 96],
  ['double-leg-takedown', 0, -1, 'thigh', 56, 67],
  ['double-leg-takedown', 0, 1, 'thigh', 95, 105],
  ['double-leg-takedown', 0, 1, 'hands', 199, 200],
  ['elbow-escape-fish-hook', 0, 1, 'hands', 250, 323],
  ['elevator-sweep', 0, -1, 'left upper arm', 83, 90],
  ['guillotine-choke', 0, 1, 'chest', 21, 26],
  ['guillotine-defense', 1, 1, 'hands', 146, 165],
  ['headlock-escape-2', 1, 1, 'hands', 71, 85],
  ['headlock-escape-2', 0, 1, 'hands', 76, 95],
  ['hip-toss', 0, -1, 'belt', 62, 81],
  ['hook-sweep', 0, -1, 'foot', 81, 100],
  ['purple-omoplata', 0, 1, 'right wrist', 32, 42],
  ['purple-omoplata', 0, -1, 'left wrist', 36, 45],
  ['purple-omoplata', 0, 1, 'belt', 126, 132],
  ['rear-naked-choke', 0, 1, 'hands', 15, 33],
  ['rear-naked-choke', 0, 1, 'left hand', 59, 75],
  ['standing-headlock-defense', 0, -1, 'left forearm', 49, 59],
  ['straight-armlock-guard', 0, -1, 'head', 15, 25],
  ['straight-armlock-mount', 0, 1, 'right wrist', 37, 44],
  ['straight-armlock-mount', 0, -1, 'left wrist', 37, 44],
  ['straight-armlock-mount', 1, 1, 'hands', 84, 91],
  ['straight-armlock-mount', 0, 1, 'chest', 185, 198],
  ['straight-armlock-mount', 0, 1, 'hands', 202, 208],
  ['straight-armlock-mount', 0, 1, 'right wrist', 295, 310],
  ['trap-roll-escape', 0, -1, 'right wrist', 74, 95],
  ['trap-roll-escape', 0, -1, 'right wrist', 106, 112],
  ['trap-roll-punch-block', 0, 1, 'hands', 62, 70],
  ['triangle-choke', 0, -1, 'right wrist', 0, 7],
  ['triangle-choke', 0, 1, 'forearm', 62, 70],
  ['triangle-choke', 0, -1, 'right wrist', 194, 220],
];

for (const [slug, actor, side, target, first, last, limit = 1.5, free = false] of [
  ...holds,
  ...separated.map(row => [...row, 1.5, true]),
]) {
  const role = actor ? 'partner' : 'lead';
  const label = side > 0 ? 'left' : 'right';
  const action = free ? 'stays clear of' : 'holds';
  test(`${slug} ${role} ${label} hand ${action} ${target} at frames ${first}–${last}`, () => {
    const source = hand(side);
    // Test the head hold against a dressed scalp. Hair occupies space
    // between the bare face mesh and the hand.
    const wrist = sign => mesh('body', { select: x => x*sign > 65 && x*sign < 76 });
    const other = {
      'left wrist': () => wrist(1),
      'own left wrist': () => wrist(1),
      'right wrist': () => wrist(-1),
      'right hand': () => hand(-1),
      'left hand': () => hand(1),
      'left forearm': () => sleeve((x, y, z) => x > 42 && z > 120),
      'left upper arm': () => sleeve((x, y, z) => x > 23 && x < 54 && z > 120),
      'left shoulder': () => sleeve((x, y, z) => x > 12 && x < 47 && z > 119),
      'right shoulder': () => sleeve((x, y, z) => x < -12 && x > -47 && z > 119),
      jacket: () => mesh('jacket', { drape: true }),
      'jacket hem': () => sleeve((x, y, z) => Math.abs(x) < 26 && z > 70 && z < 98),
      'own chest': () => sleeve((x, y, z) => Math.abs(x) < 27 && z > 96),
      foot: () => mesh('body', { select: (x, y, z) => x*side < 0 && z < 25 }),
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
      const message = free ? ' stayed attached to ' : ' lost contact at ';
      assert.equal(touches(source, other, limit), !free, label + message + target);
    });
  });
}

test('Rear Takedown hooks all four fingers of each hand with the right palm underneath', () => {
  const left = mesh('body', { select: x => x > 82 });
  const right = mesh('body', { select: x => x < -82 });
  checkFrames('rear-takedown', 0, 74, (pose, frame, label, f) => {
    pose(left, 0);
    pose(right, 0);
    assert.ok(touches(left, right, .6), label + ' hooks separated');
    // Bind-space +Z faces out of the back of each hand. Check the
    // opening orientation and follow the rotating clasp in the fall.
    const dot = (a, b, col) => [0, 4, 8].reduce((sum, row) =>
      sum + frame[12*a + row + col] * frame[12*b + row + col], 0);
    if (f <= 17) {
      assert.ok(frame[12*8 + 10] > .75 && frame[12*32 + 10] < -.75, label + ' palms reversed');
    }
    assert.ok(dot(8, 32, 2) < -.95, label + ' palms not opposed');
    for (const wrist of [8, 32]) {
      // The last phalanx must point back toward the wrist. Straight
      // fingers touching at their tips used to pass the contact test.
      for (const tip of [3, 7, 11, 15]) {
        assert.ok(dot(wrist, wrist + tip, 0) < -.7, label + ' open finger ' + (wrist + tip));
      }
    }
  });
});

test('Rear Takedown releases the waist clasp on frame 75 so the hands can post', () => {
  const left = hand(1), right = hand(-1);
  checkFrames('rear-takedown', 75, 79, (pose, frame, label) => {
    pose(left, 0);
    pose(right, 0);
    assert.ok(!touches(left, right, 1.5), label + ' held the clasp past the release');
  });
});

test('Fish Hook moves the right palm to the nape while the left stays on the upper back', () => {
  checkFrames('elbow-escape-fish-hook', 269, 323, (pose, frame, label, f) => {
    // Distinguish the nape from a shoulder contact on the same jacket.
    const point = (joint, x, y, z) => [0, 1, 2].map(row => {
      const i = joint*12 + row*4;
      return frame[i]*x + frame[i+1]*y + frame[i+2]*z + frame[i+3];
    });
    const neck = point(119, 0, -34.44, 156.98);
    const right = point(32, -77.65, -38.24, 141.05);
    const [side, back, height] = [0, 1, 2].map(k =>
      neck.reduce((sum, h, j) => sum + (right[j] - h)*frame[119*12+j*4+k], 0));
    if (f === 269) assert.ok(Math.abs(side) > 12, label);
    if (f >= 275) assert.ok(Math.abs(side) < 5 && back < -12 && Math.abs(height) < 3, label);
    if (f === 323) {
      const left = point(8, 77.65, -38.24, 141.05);
      assert.ok(Math.hypot(...left.map((x, k) => x - neck[k])) > 30, label);
    }
  });
});
