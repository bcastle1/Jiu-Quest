import assert from 'node:assert/strict';
import test from 'node:test';
import { Vector3 } from 'three';
import release from './fixtures/rotoedgeRelease.json' with { type: 'json' };
import profiles from './fixtures/rotoedgeSupport.json' with { type: 'json' };
import { crosses, load, mesh, touches } from './helpers/studySurface.js';
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };

// RotoEdge on the paired rig, before the gi and contact passes. Each record
// gives inclusive start/end frames and height in tenths of a cm, rounded up.
// Constant intervals have one value. Never reproduce a below-floor position.
const shapes = new Map();
function support(id) {
  const side = id[1] === 'L' ? 1 : -1;
  const key = id.slice(1);
  if (!shapes.has(key)) {
    const region = id.endsWith('knee')
      ? mesh('pants', { select: (x, y, z) => x * side > 0 && z > 38 && z < 65 })
      : id.endsWith('heel')
        ? mesh('body', { select: (x, y, z) => x * side > 0 && z < 9 && y < -38 })
        : mesh('body', { select: (x, y, z) => x * side > 0 && z > -15 && z < 25 });
    shapes.set(key, region);
  }
  return shapes.get(key);
}

const punches = {
  'right-rib-punch': { fall: false, frames: 77 },
  'right-rib-knockdown': { fall: true, frames: 73 },
};
const kicks = ['front-kick', 'front-kick-knockdown'];

test('RotoEdge and Arena support checks cover the full paired library', () => {
  const all = Object.keys(assets).filter(k => k.startsWith('take-')).map(k => k.slice(5));
  assert.deepEqual([...Object.keys(profiles), ...Object.keys(punches), ...kicks].sort(), all.sort());
});

// Sole clearances in mm on the boxing rig, including the airborne frames.
// Pivoting the rear heel plants the toes a little deeper in the mat.
const approach = {
  ALfoot: [6, [9, 23, 41, 53, 54, 41, 23, 9]],
  ARfoot: [15, [10, 28, 47, 56, 47, 28, 10, 2, 2, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2]],
  BLfoot: [5, [7, 17, 29, 35, 35, 29, 17, 7]],
  BRfoot: [14, [9, 24, 37, 37, 24, 9]],
};
const reset = {
  ALfoot: [50, [7, 17, 32, 45, 52, 52, 45, 32, 17, 7]],
  ARfoot: [40, [8, 20, 36, 50, 56, 50, 36, 20, 8]],
  BLfoot: [43, [7, 17, 29, 37, 37, 29, 17, 7]],
  BRfoot: [34, [7, 17, 29, 38, 38, 29, 17, 7]],
};
const follow = {
  ALfoot: [51, [5, 11, 19, 26, 28, 26, 19, 11, 5]],
  ARfoot: [41, [6, 13, 21, 27, 27, 21, 13, 6]],
  BLfoot: [30, [3, 2, 2, 2, 3, 3, 4, 4, 4, 4, 4]],
  BRfoot: [30, [3, 3, 3, 4, 7, 13, 12, 10, 8, 7, 7]],
};
const smooth = (f, start, end) => {
  const t = Math.max(0, Math.min(1, (f - start) / (end - start)));
  return t*t*(3 - 2*t);
};

function strikeFrames(slug, frames) {
  const buf = load('take-' + slug), count = buf.readUInt32LE(8);
  if (frames) assert.equal(count, frames);
  const pose = new Float32Array(buf.buffer, buf.byteOffset + 104 + count * 16, count * 134 * 12);
  return (frame, actor = 0) => {
    assert.ok(frame >= 0 && frame < count);
    return pose.subarray((frame * 134 + actor * 65) * 12);
  };
}

function strikeHeights(slug, frames) {
  const motion = strikeFrames(slug, frames);
  return (frame, id) => {
    const region = support(id);
    region.skin(motion(frame, id[0] === 'A' ? 0 : 1));
    return region.refit(region.root).min.z + 3;
  };
}

for (const [slug, { fall, frames }] of Object.entries(punches)) {
  test(slug + ' keeps the planted foot down and follows each lift and landing', () => {
    const measure = strikeHeights(slug, frames);
    const source = fall && strikeHeights('double-ankle-sweep');
    for (let f = 0; f < frames; f++) {
      for (const id of ['ALfoot', 'ARfoot', 'BLfoot', 'BRfoot', 'BLknee', 'BRknee', 'BLheel', 'BRheel']) {
        const z = measure(f, id);
        const label = slug + ' ' + id + ' frame ' + f + ', height ' + z.toFixed(3) + ' cm';
        assert.ok(z >= 0, label);
        if (fall && id[0] === 'B' && f >= 41) {
          // Once blended into the original breakfall, the body rises back
          // to its recorded height as the hips meet the mat.
          const ref = source(f + 19, id) - 2.15 * (1 - smooth(f, 46, 51));
          assert.ok(Math.abs(z - ref) < .15, label);
        } else if (id.endsWith('foot')) {
          const [enter, inStep] = approach[id];
          const [leave, outStep] = (fall ? follow : reset)[id];
          const expected = inStep[f - enter] ?? outStep[f - leave] ?? 3;
          assert.ok(Math.abs(z - expected / 10) < .15, label);
        }
      }
    }
  });
}

// The right foot sweeps in low. The defender's left foot lifts briefly
// after contact in both takes. All clearances are measured in mm.
const kickStep = {
  ALfoot: [6, [8, 23, 41, 53, 53, 41, 23, 8]],
  ARfoot: [15, [
    12, 17, 21, 33, 48, 65, 87, 112, 139, 169, 196, 219,
    237, 247, 250, 251, 269, 257, 247, 224, 195, 181, 178, 178,
    178, 166, 140, 115, 95, 75, 56, 39, 20, 9, 13, 10,
  ]],
  BLfoot: approach.BLfoot,
  BRfoot: approach.BRfoot,
};
const kickReset = {
  ALfoot: [51, [7, 17, 31, 45, 54, 54, 45, 31, 17, 7]],
  BLfoot: [32, [18, 49, 75, 74, 46, 16, ...Array(12).fill(3), ...approach.BLfoot[1]]],
  BRfoot: [40, [6, 14, 25, 35, 39, 35, 25, 14, 6]],
};
const kickFall = {
  BLfoot: [32, [18, 49, 75, 70, 40, 12, 3, 3, 4, 4, 4, 4, 4]],
  BRfoot: [37, [4, 4, 5, 6, 6, 5, 6, 7]],
};

for (const slug of kicks) {
  const fall = slug === 'front-kick-knockdown';
  test(slug + ' keeps mat support through the step, extension and recovery', () => {
    const measure = strikeHeights(slug, 77);
    const source = fall && strikeHeights('double-ankle-sweep');
    for (let f = 0; f < 77; f++) {
      for (const id of ['ALfoot', 'ARfoot', 'BLfoot', 'BRfoot', 'ALknee', 'ARknee', 'BLknee', 'BRknee', 'BLheel', 'BRheel']) {
        const z = measure(f, id);
        const label = slug + ' ' + id + ' frame ' + f + ', height ' + z.toFixed(3) + ' cm';
        assert.ok(z >= 0, label);
        if (fall && id[0] === 'B' && f >= 45) {
          // The kick lands four frames later than the punch. Preserve the
          // same breakfall phase, including both heels and trouser knees.
          const ref = source(f + 15, id) - 2.15 * (1 - smooth(f, 50, 55));
          assert.ok(Math.abs(z - ref) < .15, label);
        } else if (id.endsWith('foot')) {
          const [enter, inStep] = kickStep[id];
          const exit = (fall ? kickFall : kickReset)[id];
          const expected = inStep[f - enter] ?? (exit && exit[1][f - exit[0]]) ?? 3;
          assert.ok(Math.abs(z - expected / 10) < .15, label);
        }
      }
    }
  });

  test(slug + ' arcs the right foot into the left lead shin and retracts over a planted left foot', () => {
    const motion = strikeFrames(slug, 77);
    const foot = support('ARfoot');
    const forefoot = mesh('body', { select: (x, y, z) => x < 0 && y > -33 && z < 6 });
    const shin = mesh('pants', { select: (x, y, z) => x > 0 && z > 18 && z < 36 });
    const kickingLeg = mesh('pants', { select: (x, y, z) => x < 0 && z < 68 });
    const leadLeg = mesh('pants', { select: (x, y, z) => x > 0 && z < 68 });
    const point = (pose, joint, x, y, z) => new Vector3(...[0, 4, 8].map(row => {
      const i = joint * 12 + row;
      return pose[i]*x + pose[i+1]*y + pose[i+2]*z + pose[i+3];
    }));
    const planted = pose => point(pose, 58, 11.4305, -27.23, -1.4832);
    const ball = pose => point(pose, 63, -11.4305, -27.23, -1.4832);
    const knee = pose => point(pose, 61, -11.4305, -36.31, 51.2368);
    const hips = pose => point(pose, 1, 0, -37, 91.907).z;
    for (let f = 0; f < 77; f++) {
      const pose = motion(f), defender = motion(f, 1);
      const label = slug + ' frame ' + f;
      assert.ok(hips(pose) > 65, label + ' kicker must remain standing');
      if (f <= 31 || (!fall && f >= 45)) assert.ok(hips(defender) > 65, label + ' defender must be standing');
      if (!fall && f > 31 && f < 45) assert.ok(hips(defender) > 63, label + ' defender dropped too far');
      if (fall && f >= 56) assert.ok(hips(defender) < 18, label + ' defender must stay grounded');
      if (f >= 51) assert.ok(ball(pose).distanceTo(ball(motion(76))) < .5, label + ' rear foot slides after recovery');
      if (f < 15 || f > 49) continue;
      assert.ok(planted(pose).distanceTo(planted(motion(31))) < .5, label + ' planted foot slides');
      if (!fall && f >= 38) {
        assert.ok(planted(defender).distanceTo(planted(motion(38, 1))) < .5, label + ' lead foot slides on recovery');
      }
      const head = point(pose, 54, 0, -34.44, 156.977).z;
      for (const side of [1, -1]) {
        const fist = point(pose, side === 1 ? 8 : 32, side * 79.6, -39.24, 142.547);
        assert.ok(Math.abs(fist.z - head) < 10, label + ' keep both fists up');
      }
      const thigh = knee(pose).sub(point(pose, 60, -11.4305, -36.3, 94.1168));
      const calf = point(pose, 62, -11.4305, -41.45, 5.6468).sub(knee(pose));
      assert.ok(Math.abs(thigh.length() - 42.88) < .1 && Math.abs(calf.length() - 45.88) < .1, label + ' leg stretched');
      const bend = thigh.angleTo(calf) * 180 / Math.PI;
      if (f === 25 || f === 40) assert.ok(bend > 90 && bend < 105, label + ' chamber or retract the knee');
      foot.skin(pose);
      kickingLeg.skin(pose);
      leadLeg.skin(defender);
      assert.ok(!crosses(foot, leadLeg) && !crosses(kickingLeg, leadLeg), label + ' leg meshes intersect');
      if (f >= 31 && f <= 33) {
        forefoot.skin(pose);
        shin.skin(defender);
        assert.ok(bend > 12 && bend < 25, label + ' retain a slight knee bend');
        assert.ok(ball(pose).z > 23 && ball(pose).z < 32, label + ' forefoot height');
        assert.ok(touches(forefoot, shin, .45), label + ' right forefoot must reach the left shin');
      } else {
        assert.ok(!touches(foot, leadLeg, 2), label + ' contact outside impact frames');
      }
    }
    assert.ok(ball(motion(28)).x < ball(motion(31)).x - 12, 'sweep inward from outside the lead leg');
    assert.ok(hips(motion(37, 1)) < hips(motion(31, 1)) - 9, 'defender buckles after impact');
    assert.ok(knee(motion(25)).z > knee(motion(0)).z + 30, 'raise knee before extension');
    assert.ok(knee(motion(76)).z < 65, 'return right leg to stance');
  });
}

for (const [slug, parts] of Object.entries(profiles)) {
  test(slug + ' follows the source knee and foot heights through each plant', () => {
    const buf = load('take-' + slug);
    const count = buf.readUInt32LE(8);
    const pose = new Float32Array(buf.buffer, buf.byteOffset + 104 + count * 16, count * 134 * 12);
    for (const [id, windows] of Object.entries(parts)) {
      const region = support(id);
      for (const [start, end, heights] of windows) {
        assert.ok(start >= 0 && end >= start && end < count);
        if (Array.isArray(heights)) assert.equal(heights.length, end - start + 1);
        for (let f = start; f <= end; f++) {
          const shift = id[0] === 'A' ? 0 : 65;
          region.skin(pose.subarray((f * 134 + shift) * 12));
          const ref = (Array.isArray(heights) ? heights[f - start] : heights) / 10;
          // The visible mat is at -3 cm. Allow for gi thickness and the
          // different proportions of the dressed fighters.
          const z = region.refit(region.root).min.z;
          assert.ok(z >= -3 && z <= ref + 2.001,
            slug + ' ' + id + ' frame ' + f + ' is ' + (z - ref).toFixed(2) + ' cm above source');
        }
      }
    }
  });
}

// Delivered motion mapped onto the study rig, measured in mm above the mat.
// Include the airborne frames so a delayed crossover cannot pass a floor test.
for (const [slug, { first, last, ...tracks }] of Object.entries(release)) {
  test(slug + ' follows the RotoEdge heel path on every frame of the transfer', () => {
    const buf = load('take-' + slug);
    const count = buf.readUInt32LE(8);
    const pose = new Float32Array(buf.buffer, buf.byteOffset + 104 + count * 16, count * 134 * 12);
    for (const [id, mm] of Object.entries(tracks)) {
      const region = support(id);
      assert.equal(mm.length, last - first + 1);
      for (let f = first; f <= last; f++) {
        region.skin(pose.subarray(f * 134 * 12));
        const height = region.refit(region.root).min.z + 3;
        assert.ok(Math.abs(height - mm[f - first] / 10) < .15, slug + ' ' + id + ' frame ' + f);
      }
    }
  });
}

test('the mounted armbar passes the left foot under the right on the source frames', () => {
  const buf = load('take-straight-armlock-mount');
  const count = buf.readUInt32LE(8);
  const pose = new Float32Array(buf.buffer, buf.byteOffset + 104 + count * 16, count * 134 * 12);
  const point = (f, bone, x, y, z) => [0, 4, 8].map(row => {
    const j = (f * 134 + bone) * 12 + row;
    return pose[j] * x + pose[j+1] * y + pose[j+2] * z + pose[j+3];
  });
  const gaps = [];
  for (let f = 302; f < count; f++) {
    const left = point(f, 57, 11.43051, -41.45003, 5.64683);
    const right = point(f, 62, -11.43051, -41.45003, 5.64683);
    const a = point(f, 55, 11.43, -36.30, 94.12);
    const b = point(f, 60, -11.43, -36.30, 94.12);
    const offset = left.map((x, i) => x - right[i]);
    gaps.push(Math.hypot(...offset));
    assert.equal(offset[2] < 0, f >= 307, 'right ankle above left at ' + f);
    const across = offset[0] * (a[0] - b[0]) + offset[1] * (a[1] - b[1]);
    assert.equal(across < 0, f >= 312, 'ankles crossed at ' + f);
  }
  assert.equal(302 + gaps.indexOf(Math.min(...gaps)), 310);
  assert.ok(Math.abs(gaps[8] - 18.0) < 1 && Math.abs(gaps.at(-1) - 42.3) < 1);
});
