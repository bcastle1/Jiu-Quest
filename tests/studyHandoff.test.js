import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { exchangePoses, positionPose } from '../src/arena/continuity.js';
import { createArenaState, getPositionForSide } from '../src/arena/outcome.js';
import { allMoves } from '../src/data/curriculum.js';
import { pairedStudies } from '../src/data/rotoEdge.js';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };
import { readStudy, seatedGuardFrame, studyFrame, studyHandoff } from '../src/unreal/studyHandoff.js';
import { isArenaClipStart } from '../src/unreal/techniqueIds.js';

const moves = pairedStudies.map(({ slug }) => allMoves.find(m => m.id === slug));
const knockdowns = ['right-rib-knockdown', 'front-kick-knockdown'];
const takes = new Map([...moves.map(m => m.id), ...knockdowns].map(id => {
  const file = new URL('../public/assets/study-cast/' + assets['take-' + id], import.meta.url);
  const raw = gunzipSync(readFileSync(file));
  return [id, readStudy(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))];
}));

test('an actor change carries the whole fitted pair, camera, eyes and contacts to the new role', () => {
  const previous = takes.get('elevator-sweep');
  const last = previous.count - 1;
  const pressure = [[[1, 2, 3, 4, 5, 6]], []], volume = [[.8, .95], [1, .86]];
  const data = { ...previous, pressure: { [last]: pressure }, volume: { [last]: volume } };
  const original = studyFrame(data, last);
  const escape = { ...takes.get('trap-roll-escape'), pressure: { 6: [[], [[4, 0, 2, 1, 0, 0]]] },
    volume: { 6: [[.95, 1], [.88, 1]] } };
  const next = studyHandoff(studyFrame(data, last, true), escape);
  const start = next(0);
  assert.deepEqual(start.camera, original.camera);
  assert.deepEqual(start.pressure, [pressure[1], pressure[0]]);
  assert.deepEqual(start.volume, [volume[1], volume[0]]);
  for (const [i, j, n] of [[0, 65, 65], [65, 0, 65], [130, 132, 2], [132, 130, 2]]) {
    assert.deepEqual(start.pose.subarray(i * 12, (i + n) * 12), original.pose.subarray(j * 12, (j + n) * 12));
  }
  const mid = next(6);
  assert.deepEqual(mid.pressure, escape.pressure[6]);
  assert.deepEqual(mid.volume, escape.volume[6]);
  next(40);
  assert.deepEqual(next(6), mid, 'seeking uses film time alone');
  assert.deepEqual(next(0), start);
});

test('holding the opening frame of this same take leaves the entire original take intact', () => {
  for (const take of takes.values()) {
    const sample = studyHandoff(studyFrame(take, 0), take);
    for (const i of [0, 1, 6, 12, take.count - 1]) assert.deepEqual(sample(i), studyFrame(take, i));
  }
});

// Bind-pose landmarks in centimetres. Measure in world space after skinning.
const landmarks = {
  1: [0, -37, 91.907], 4: [0, -32.01, 128.087], 54: [0, -34.44, 156.977],
  6: [21.2012, -39.24, 142.547], 7: [46.3012, -40, 142.547], 8: [70.6487, -39.24, 142.547],
  30: [-21.2012, -39.24, 142.547], 31: [-46.3012, -40, 142.547], 32: [-70.6487, -39.24, 142.547],
  55: [11.4305, -36.3, 94.1168], 56: [11.4305, -36.31, 51.2368], 57: [11.4305, -41.45, 5.6468],
  58: [11.4305, -27.23, -1.4832], 60: [-11.4305, -36.3, 94.1168], 61: [-11.4305, -36.31, 51.2368],
  62: [-11.4305, -41.45, 5.6468], 63: [-11.4305, -27.23, -1.4832],
};
function point(m, actor, slot) {
  const [x, y, z] = landmarks[slot], i = 12 * (actor * 65 + slot);
  return [i, i+4, i+8].map(j => m[j]*x + m[j+1]*y + m[j+2]*z + m[j+3]);
}
const distance = (a, b) => Math.hypot(...a.map((n, i) => n - b[i]));
const length = (m, actor, slot) => distance(point(m, actor, slot), point(m, actor, slot - 1));

function checkHandoff({ slug, opponentWins, end, seated }, move) {
  const previous = takes.get(slug), take = takes.get(move.id);
  const opening = seated ? seatedGuardFrame(previous, opponentWins)
    : studyFrame(previous, end ? previous.count - 1 : 0, opponentWins);
  const sample = studyHandoff(opening, take);
  const duration = Math.round(take.fps / 2);
  const label = slug + ' → ' + move.id;
  assert.deepEqual(sample(0), opening, label);
  assert.deepEqual(sample(duration), studyFrame(take, duration), label);
  assert.deepEqual(sample(take.count - 1), studyFrame(take, take.count - 1), label);
  let yaw = opening.camera[4], sweep = 0;
  for (let i = 1; i <= duration; i++) {
    const frame = sample(i);
    const { pose, camera } = frame;
    const recorded = studyFrame(take, i);
    // The two athletes are checked for surface intersections together in
    // studyOpponentContact. Every moving frame must use that whole sample.
    assert.deepEqual(frame, recorded, label + ' changed paired contacts at ' + i);
    const original = recorded.pose;
    assert.ok(pose.every(Number.isFinite) && camera.every(Number.isFinite), label);
    // A linear matrix blend can collapse or turn inside out near 180°.
    for (let j = 0; j < pose.length; j += 12) {
      const [a, b, c, , d, e, f, , g, h, k] = pose.subarray(j, j + 12);
      const determinant = a*(e*k - f*h) - b*(d*k - f*g) + c*(d*h - e*g);
      assert.ok(determinant > 0, label + ' collapsed at ' + i + ' joint ' + j/12);
    }
    const d = camera[4] - yaw;
    sweep += Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
    yaw = camera[4];
    for (const actor of [0, 1]) {
      for (const slot of Object.keys(landmarks).map(Number)) {
        assert.ok(point(pose, actor, slot)[2] >= -3, label + ' below the mat at ' + i + ' joint ' + slot);
      }
      for (const slot of [7, 8, 31, 32, 56, 57, 61, 62]) {
        const a = length(opening.pose, actor, slot), b = length(original, actor, slot);
        const actual = length(pose, actor, slot);
        assert.ok(actual >= Math.min(a, b) - .001 && actual <= Math.max(a, b) + .001,
          label + ' changed limb length at ' + i + ' joint ' + slot);
      }
    }
    for (const slot of [1, 4, 54]) {
      assert.ok(distance(point(pose, 0, slot), point(pose, 1, slot)) > 20, label + ' overlap at ' + i);
    }
  }
  assert.ok(sweep <= Math.PI + .001, label + ' spun the camera the long way');
}

test('seated open guard keeps the opponent standing and carries into both sweeps', () => {
  const take = takes.get('hook-sweep');
  const original = take.poses.slice();
  const seat = seatedGuardFrame(take);
  const swapped = seatedGuardFrame(take, true);
  assert.ok(point(seat.pose, 0, 1)[2] < 20, 'seated hips');
  assert.ok(point(seat.pose, 0, 54)[2] > 50, 'head raised');
  assert.ok(point(seat.pose, 0, 32)[2] < 10, 'hand posted');
  assert.ok(point(seat.pose, 1, 54)[2] > 120, 'standing partner');
  for (const [i, j, n] of [[0, 65, 65], [65, 0, 65], [130, 132, 2], [132, 130, 2]]) {
    assert.deepEqual(seat.pose.subarray(i * 12, (i + n) * 12), swapped.pose.subarray(j * 12, (j + n) * 12));
  }
  for (const move of moves.filter(m => m.starts.includes('open-guard-bottom'))) {
    checkHandoff({ slug: 'hook-sweep', seated: true }, move);
  }
  assert.deepEqual(take.poses, original, 'the training animation stays intact');
});

test('knockdowns carry the fallen fighter into both open guard reversals', () => {
  for (const slug of knockdowns) {
    for (const move of moves.filter(m => m.starts.includes('open-guard-bottom'))) {
      checkHandoff({ slug, end: true, opponentWins: true }, move);
    }
  }
});

test('all filmed follow-ups keep the exact held pair and resume on intact Unreal frames', () => {
  for (const move of moves) {
    for (const position of move.starts.filter(start => isArenaClipStart(move, start))) {
      const reference = positionPose(createArenaState(position));
      if (reference) checkHandoff(reference, move);
    }
    if (move.isSubmission) continue;
    const start = createArenaState(move.starts[0]), end = createArenaState(move.endsIn);
    const { endPose } = exchangePoses(null, { start, end, move, startedFrom: move.starts[0], actorIsPlayer: true });
    if (!endPose?.end || endPose.slug !== move.id) continue;
    for (const next of moves) {
      for (const actor of ['fighter', 'opponent']) {
        if (isArenaClipStart(next, getPositionForSide(end, actor))) {
          checkHandoff({ ...endPose, opponentWins: actor === 'opponent' }, next);
        }
      }
    }
  }
});
