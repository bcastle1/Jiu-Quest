import assert from 'node:assert/strict';
import test from 'node:test';
import { crosses, load, mesh, touches } from './helpers/studySurface.js';

// Inclusive, zero-based windows on the paired 24 fps take. A is the lead,
// B the partner. L and R are anatomical sides, independent of the camera.
// The default is a 1.5 cm surface hold. A negative limit requires separation
// after a release or during flight. Mat measurements include the 3 cm recess.
const windows = {
  'americana-armlock': [
    ['ALfoot', 'BRleg', 0, 119, 2],
    ['ARfoot', 'mat', 0, 119, 3],
  ],
  'double-ankle-sweep': [
    ['ALfoot', 'ARfoot', 0, 16],
    ['ALfoot', 'ARfoot', 23, 27, -8],
    ['ARfoot', 'mat', 74, 94, 4.5],
  ],
  'double-leg-takedown': [
    ['ALshin', 'BLknee', 26, 38],
    ['ALthigh', 'BLthigh', 28, 48],
    ['ALthigh', 'BRshin', 60, 121],
    ['ARthigh', 'BLshin', 79, 103],
    ['ARknee', 'mat', 179, 200, 2],
  ],
  'elbow-escape-fish-hook': [
    ['ARfoot', 'BRshin', 58, 75],
    // The foot slides off the shin and brushes the edge of the knee.
    // Exclude the kneecap when timing the release from the shin.
    ['ALfoot', 'BRshin', 106, 195],
    ['ALfoot', 'BRcalf', 179, 195],
    ['ALfoot', 'BRcalf', 196, 207, -1.5],
    ['ALfoot', 'BRknee', 199, 204],
    ['ALfoot', 'BRshin', 205, 207, -1.5],
    ['ALshin', 'BRshin', 179, 203],
    ['ALshin', 'BRshin', 204, 207, -1.5],
    ['ARfoot', 'BRshin', 112, 118, -15],
    ['ALshin', 'Bwaist', 275, 323],
    ['ARshin', 'Bwaist', 275, 323],
    ['ALfoot', 'ARfoot', 275, 323, 0.75],
  ],
  'elevator-sweep': [
    ['ALshin', 'Bwaist', 0, 20],
    ['ARshin', 'Bwaist', 0, 20],
    ['ALfoot', 'ARfoot', 0, 16],
    ['ALfoot', 'ARfoot', 20, 25, -4],
    ['ALfoot', 'BRshin', 87, 93],
    ['ALfoot', 'BRshin', 98, 104, -15],
  ],
  'guillotine-choke': [
    ['ALfoot', 'ARfoot', 0, 20, -5],
    ['ALfoot', 'ARfoot', 68, 91],
    ['ALshin', 'Bwaist', 68, 96],
    ['ARshin', 'Bwaist', 68, 96],
  ],
  'guillotine-defense': [
    ['ARknee', 'BLleg', 54, 154],
    ['ARshin', 'BLshin', 56, 155],
    ['ARshin', 'BLshin', 170, 180, -5],
    ['ARknee', 'mat', 165, 210, 2.5],
  ],
  'headlock-escape-2': [
    ['ALleg', 'Bhead', 67, 120, 2],
    ['ARleg', 'Bchest', 70, 80, 2.5],
    ['ARleg', 'Bhead', 81, 120, 2],
    ['ARknee', 'mat', 81, 120, 1.5],
  ],
  'hip-toss': [
    ['BLfoot', 'mat', 35, 72, -8],
    ['BRfoot', 'mat', 44, 75, -8],
    ['BLshin', 'BRshin', 103, 120],
  ],
  'hook-sweep': [
    ['ALfoot', 'ARfoot', 0, 38],
    ['ALfoot', 'BRknee', 50, 61],
    ['ALfoot', 'BRknee', 68, 72, -15],
    ['ALshin', 'BRfoot', 87, 127],
  ],
  'kimura-guard': [
    ['ALfoot', 'ARfoot', 0, 10],
    ['ALfoot', 'mat', 0, 9, 6],
    ['ARfoot', 'mat', 0, 9, 6],
    ['ALfoot', 'ARfoot', 18, 178, -3],
    ['ALfoot', 'ARfoot', 183, 224],
  ],
  'purple-omoplata': [
    ['ALfoot', 'ARshin', 49, 67],
    ['ALfoot', 'ARshin', 162, 168],
    ['ARfoot', 'mat', 77, 106, 3],
    ['ARfoot', 'mat', 131, 168, 3],
  ],
  'rear-naked-choke': [
    ['ALshin', 'Bwaist', 0, 119],
    ['ARshin', 'Bwaist', 0, 119],
  ],
  'rear-takedown': [
    ['ALfoot', 'BLfoot', 0, 18, -3],
    ['ALfoot', 'BLfoot', 21, 31],
    ['ALfoot', 'BLfoot', 36, 48, -4],
    ['ALknee', 'mat', 33, 67, 3],
    ['ARfoot', 'BLleg', 73, 91, 3],
    ['ARshin', 'Bwaist', 92, 104, 2],
  ],
  'standing-headlock-defense': [
    ['ALfoot', 'BRfoot', 30, 35],
    ['ALfoot', 'BRfoot', 40, 50, -4],
    ['BLfoot', 'BRfoot', 78, 105],
    ['ARfoot', 'mat', 76, 144, 4.5],
  ],
  'straight-armlock-guard': [
    ['ALfoot', 'ARfoot', 0, 18],
    ['ALfoot', 'ARfoot', 25, 88, -3],
    ['ARshin', 'Bchest', 108, 127],
  ],
  'straight-armlock-mount': [
    ['ALshin', 'Bwaist', 0, 120, 2],
    ['ALleg', 'Bhead', 190, 292, 6],
    ['ARshin', 'Bchest', 190, 294, 2],
    ['ALfoot', 'mat', 310, 320, -6],
  ],
  'trap-roll-escape': [
    ['ALshin', 'BRfoot', 73, 79],
    ['ALshin', 'BRfoot', 82, 90, -4],
  ],
  'trap-roll-punch-block': [
    ['ALfoot', 'BRfoot', 110, 129],
    ['ARfoot', 'BLfoot', 110, 138],
    ['ARfoot', 'BLfoot', 154, 159, -15],
  ],
  'triangle-choke': [
    ['ALfoot', 'ARfoot', 0, 80],
    ['ALfoot', 'ARfoot', 90, 175, -4],
    ['ARfoot', 'ALshin', 212, 256, 5],
  ],
};

function surface(id) {
  const side = id[1] === 'L' ? 1 : -1;
  const region = id.slice('LR'.includes(id[1]) ? 2 : 1);
  const pants = (lo, hi) => mesh('pants', { select: (x, y, z) => side*x > 0 && z > lo && z < hi });
  switch (region) {
    case 'foot': return [mesh('body', { select: (x, y, z) => side*x > 0 && z < 50 })];
    case 'calf': return [pants(0, 53)];
    case 'shin': return [pants(0, 56)];
    case 'knee': return [pants(40, 72)];
    case 'thigh': return [pants(48, 98)];
    case 'leg': return [pants(0, 98)];
    case 'waist': return [mesh('jacket', { select: (x, y, z) => Math.abs(x) < 26 && z < 120 }), mesh('belt')];
    case 'head': return [mesh('face-original'), mesh('hair-curly-fade')];
    case 'chest': return [mesh('jacket', { select: (x, y, z) => Math.abs(x) < 26 && z > 96 })];
    default: throw new Error(id);
  }
}

function check(slug, rows, data, record) {
  const n = data.readUInt32LE(8);
  const frames = new Float32Array(data.buffer, data.byteOffset + 104 + n*16, n*134*12);
  const parts = new Map();
  function pose(id, f) {
    if (!parts.has(id)) parts.set(id, surface(id));
    const meshes = parts.get(id);
    const shift = id[0] === 'B' ? 65 : 0;
    for (const part of meshes) part.skin(frames.subarray((f*134 + shift)*12));
    return meshes;
  }
  for (const [from, to, start, end, limit = 1.5] of rows) {
    assert.ok(start >= 0 && start <= end && end < n, slug);
    for (let f = start; f <= end; f++) {
      const a = pose(from, f);
      let near, crossed;
      if (to === 'mat') {
        const z = a[0].refit(a[0].root).min.z + 3;
        crossed = z < 0;
        near = z <= Math.abs(limit);
      } else {
        const b = pose(to, f);
        crossed = a.some(x => b.some(y => crosses(x, y)));
        near = a.some(x => b.some(y =>
          touches(x, y, Math.abs(limit)) || touches(y, x, Math.abs(limit))));
      }
      const failure = crossed ? 'intersection' : near === (limit < 0) ? (near ? 'late release' : 'gap') : '';
      record(failure, from, to, f);
    }
  }
}

for (const [slug, rows] of Object.entries(windows)) {
  test(slug + ' keeps leg contact and release timing', () => {
    check(slug, rows, load('take-' + slug), (failure, from, to, f) => {
      assert.ok(!failure, slug + ' frame ' + f + ' ' + from + ' / ' + to + ' ' + failure);
    });
  });
}
